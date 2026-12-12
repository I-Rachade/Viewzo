import { DurableObject } from "cloudflare:workers";
import {
  HeartBeatMessage,
  ProtoMessageFetchResult,
  WebcastChatMessage,
  WebcastImEnterRoomMessage,
  WebcastPushFrame,
} from "tiktok-live-proto/v3";
import type { Env } from "./env";
import {
  normalizeUsername,
  pushUrl,
  roomIdFromApi,
  roomIdFromEuler,
  roomIdFromHtml,
  signedConnect,
  timed,
  USER_AGENT,
  type Step,
} from "./tiktok";

const HEARTBEAT_MS = 10_000;

/**
 * One instance per running TikTok live. It holds the WebSocket to TikTok for
 * the hours the live lasts and keeps the comments in its own SQLite storage.
 *
 * tiktok-live-connector, used by backend/src/live, does not load in Workers
 * (its HTTP client needs Node's net and http2 internals). What it does on top
 * of the protocol is small and is redone here with fetch (src/tiktok.ts): find
 * the room, get the signed first fetch from Euler, open the WebSocket, enter
 * the room, send heartbeats and acknowledgements, decode protobuf frames.
 */
export class LiveReader extends DurableObject<Env> {
  private socket: WebSocket | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private seq = 1;
  private roomId = "";
  private state = "idle";
  private steps: Step[] = [];
  private frames = 0;
  private startedAt = 0;
  private closedWith = "";

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS comment (id TEXT PRIMARY KEY, user TEXT, nickname TEXT, text TEXT, at INTEGER)`,
    );
  }

  /**
   * Connects to the live of a TikTok username, step by step. Returns every
   * step with its status and duration, so a refusal is easy to locate.
   */
  async connectLive(input: string) {
    this.stop();
    const username = normalizeUsername(input);
    this.steps = [];
    this.frames = 0;
    this.closedWith = "";
    this.startedAt = Date.now();
    this.state = "connecting";

    const room =
      (await timed(this.steps, "room id (page du live)", () => roomIdFromHtml(username))) ??
      (await timed(this.steps, "room id (api-live)", () => roomIdFromApi(username))) ??
      (this.env.EULER_API_KEY
        ? await timed(this.steps, "room id (Euler)", () => roomIdFromEuler(username, this.env.EULER_API_KEY!))
        : null);
    if (!room) return this.fail("aucun moyen de trouver le live");
    if (!this.env.EULER_API_KEY) return this.fail("EULER_API_KEY manquant : pas de signature possible");

    const signed = await timed(this.steps, "signature Euler", () =>
      signedConnect(room.roomId, this.env.EULER_API_KEY!),
    );
    if (!signed) return this.fail("Euler n'a pas signé la connexion");
    this.roomId = signed.roomId;
    this.store(signed.fetchResult);

    const opened = await timed(this.steps, "WebSocket TikTok", async () => {
      const res = await fetch(pushUrl(signed.fetchResult, signed.roomId), {
        headers: { Upgrade: "websocket", Cookie: signed.cookie, "User-Agent": USER_AGENT },
      });
      if (!res.webSocket) {
        const why = res.headers.get("handshake-msg") ?? (await res.text()).slice(0, 200);
        throw Object.assign(new Error(`refusé : ${why}`), { status: res.status });
      }
      return { ws: res.webSocket, status: res.status };
    });
    if (!opened) return this.fail("TikTok a refusé le WebSocket");

    const ws = opened.ws;
    ws.accept();
    ws.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) void this.handleFrame(new Uint8Array(event.data));
    });
    ws.addEventListener("close", (event) => {
      this.closedWith = `${event.code} ${event.reason}`.trim();
      this.state = "closed";
      this.clearHeartbeat();
      this.socket = null;
    });
    this.socket = ws;
    this.seq = 1;
    this.send({
      payloadType: "im_enter_room",
      payload: WebcastImEnterRoomMessage.encode({
        roomId: this.roomId,
        roomTag: "",
        liveRegion: "",
        liveId: "12",
        identity: "audience",
        cursor: "",
        accountType: "0",
        enterUniqueId: String(Date.now()) + String(Math.floor(Math.random() * 1e6)),
        filterWelcomeMsg: "0",
        isAnchorContinueKeepMsg: false,
      }).finish(),
    });
    this.heartbeat = setInterval(() => this.sendHeartbeat(), HEARTBEAT_MS);
    this.state = "connected";
    return this.status();
  }

  stop() {
    this.clearHeartbeat();
    this.socket?.close(1000, "stop");
    this.socket = null;
    if (this.state !== "idle") this.state = "stopped";
    return this.status();
  }

  status() {
    const count = this.ctx.storage.sql.exec(`SELECT COUNT(*) AS n FROM comment`).one().n as number;
    return {
      state: this.state,
      roomId: this.roomId || null,
      steps: this.steps,
      frames: this.frames,
      comments: count,
      connectedForSeconds: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : 0,
      closedWith: this.closedWith || null,
    };
  }

  /** Decodes one push frame, acknowledges it if asked, stores the chat. */
  async handleFrame(bytes: Uint8Array) {
    this.frames++;
    const frame = WebcastPushFrame.decode(bytes);
    if (frame.payloadType !== "msg" || !frame.payload?.length) return 0;
    const payload = isGzip(frame.payload) ? await gunzip(frame.payload) : frame.payload;
    const result = ProtoMessageFetchResult.decode(payload);
    if (result.needAck && frame.logId && result.internalExt) {
      this.send({
        logId: frame.logId,
        payloadType: "ack",
        payload: new TextEncoder().encode(result.internalExt),
      });
    }
    return this.store(result);
  }

  comments(limit = 50) {
    return this.ctx.storage.sql
      .exec(`SELECT id, user, nickname, text, at FROM comment ORDER BY at DESC LIMIT ?`, limit)
      .toArray();
  }

  private store(result: ProtoMessageFetchResult) {
    let stored = 0;
    for (const message of result.messages) {
      if (message.method !== "WebcastChatMessage") continue;
      const chat = WebcastChatMessage.decode(message.payload);
      const user = chat.user?.displayId || "inconnu";
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO comment VALUES (?, ?, ?, ?, ?)`,
        message.msgId || crypto.randomUUID(),
        user,
        chat.user?.nickname || user,
        chat.content,
        Date.now(),
      );
      stored++;
    }
    return stored;
  }

  private sendHeartbeat() {
    this.send({
      payloadType: "hb",
      payload: HeartBeatMessage.encode({ roomId: this.roomId, sendPacketSeqId: String(this.seq++) }).finish(),
    });
  }

  private send(fields: { payloadType: string; payload: Uint8Array; logId?: string }) {
    if (!this.socket) return;
    const frame = WebcastPushFrame.encode({
      seqId: "0",
      logId: fields.logId ?? "0",
      service: "",
      method: "",
      headers: [],
      payloadEncoding: "pb",
      payloadType: fields.payloadType,
      payload: fields.payload as Buffer,
    }).finish();
    try {
      this.socket.send(frame);
    } catch {
      // A closed socket is reported by the close event.
    }
  }

  private clearHeartbeat() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private fail(reason: string) {
    this.state = `échec : ${reason}`;
    return this.status();
  }
}

function isGzip(data: Uint8Array) {
  return data.length > 2 && data[0] === 0x1f && data[1] === 0x8b && data[2] === 0x08;
}

async function gunzip(data: Uint8Array) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
