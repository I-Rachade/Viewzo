import Anthropic from "@anthropic-ai/sdk";
import { DurableObject } from "cloudflare:workers";
import {
  HeartBeatMessage,
  ProtoMessageFetchResult,
  WebcastChatMessage,
  WebcastControlMessage,
  WebcastImEnterRoomMessage,
  WebcastPushFrame,
  WebcastRoomUserSeqMessage,
} from "tiktok-live-proto/v3";
import { aiAllowed, recordAiUsage } from "./ai-budget";
import { prismaFor } from "./db";
import { feedDb } from "./shards";
import type { Env } from "./env";
import { isViewerSpike } from "./live-billing";
import { IntentClassifier, type LiveCommentIn } from "./live-intent";
import { liveLearner } from "./learning/live-intent";
import type { RunnableSession } from "./live-runner";
import { catalogForAi, customersForAi, recordComment, recordIntent, setSource, setViewers } from "./live-sales";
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
// While a session runs, the alarm checks the connection this often.
const WATCH_MS = 60_000;
// Reconnections tried in a row before the reader gives up.
const MAX_RECONNECTS = 10;
const STREAM_ENDED = 3;

// Simulated live to try the module without TikTok (backend/src/live/sources).
const DEMO: [string, string][] = [
  ["ama_lome", "Bonsoir tout le monde 👋"],
  ["kossi.tg", "C'est combien le sac noir ?"],
  ["edem228", "Je prends 2 pagnes wax svp"],
  ["afi_b", "trop beau 😍😍"],
  ["yao_kpalime", "Vous livrez à Agoè ?"],
  ["mawuli", "moi je veux les chaussures taille 42"],
  ["sena.k", "🔥🔥🔥"],
  ["dzifa", "Le prix des savons svp"],
  ["komla_99", "Salut de Bè !"],
  ["akpene", "je commande 1 sac rouge, comment payer ?"],
  ["essi", "c'est dispo en bleu ?"],
  ["kodjo", "On peut payer par Flooz ?"],
  ["abla.tg", "ça dure combien de temps la livraison ?"],
  ["selom", "Bravo pour le live"],
  ["enyonam", "Réserve-moi le grand modèle stp"],
  ["kafui", "Je prends 1 pagne, mon WhatsApp 90 12 34 56"],
];

/** A session being read, kept in storage so an evicted reader resumes it. */
interface Run extends RunnableSession {
  // Last viewer count, to spot sudden jumps.
  viewers: number | null;
  // Next demo comment.
  demoIndex: number;
  // The live ended on TikTok (or the demo ran out): nothing more to read.
  ended: boolean;
  reconnects: number;
}

/**
 * One instance per running TikTok live (backend/src/live/live-runner.service.ts
 * and sources/). It holds the WebSocket to TikTok for the hours the live
 * lasts, saves the comments to D1 and has Claude read them in batches.
 *
 * tiktok-live-connector, used by the backend, does not load in Workers (its
 * HTTP client needs Node's net and http2 internals). What it does on top of
 * the protocol is small and is redone here with fetch (src/tiktok.ts): find
 * the room, get the signed first fetch from Euler, open the WebSocket, enter
 * the room, send heartbeats and acknowledgements, decode protobuf frames.
 *
 * The server of the backend loses its connections on a restart and the
 * seller presses "Reprendre". Here the run is kept in storage and an alarm
 * reconnects a reader Cloudflare moved or restarted. Comments still waiting
 * for Claude at that moment stay saved, without an intent.
 *
 * The phase 1 probe (src/probe.ts) uses the same connection and keeps the
 * comments in the object's own SQLite instead (connectLive, comments).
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
  // Session mode only.
  private run: Run | null = null;
  private classifier: IntentClassifier | null = null;
  private readonly pending = new Set<Promise<unknown>>();
  // Comments with a phone number, still waiting for the AI.
  private readonly phoneSeen = new Set<string>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS comment (id TEXT PRIMARY KEY, user TEXT, nickname TEXT, text TEXT, at INTEGER)`,
    );
    void ctx.blockConcurrencyWhile(async () => {
      this.run = (await ctx.storage.get<Run>("run")) ?? null;
    });
  }

  // --- Sessions of the live selling module -----------------------------------

  /**
   * Starts (or resumes) reading a session. Callers check who may start it;
   * this only connects. False when TikTok could not be read.
   */
  async startSession(session: RunnableSession) {
    if (this.run?.id === session.id && (this.socket || (this.run.demo && !this.run.ended))) return true;
    this.closeSocket();
    this.run = {
      ...session,
      viewers: null,
      demoIndex: this.run?.id === session.id ? this.run.demoIndex : 0,
      ended: false,
      reconnects: 0,
    };
    await this.save();
    if (session.demo) {
      await this.onStatus("connected", "Mode démo : live simulé.");
      await this.onViewers(87);
      await this.ctx.storage.setAlarm(Date.now() + this.demoInterval());
      return true;
    }
    const opened = await this.openTikTok(session.tiktokUsername);
    if (!opened.ok) {
      const run = this.run;
      this.run = null;
      await this.ctx.storage.delete("run");
      await setSource(
        prismaFor(this.env),
        run.id,
        "error",
        `Impossible de lire le live de @${run.tiktokUsername} : vérifie qu’il est bien en direct. (${opened.reason})`,
      );
      return false;
    }
    await this.onStatus("connected", `Connecté au live de @${session.tiktokUsername}.`);
    await this.ctx.storage.setAlarm(Date.now() + WATCH_MS);
    return true;
  }

  /** Ends the connection, waiting for the comments still being read. */
  async stopSession() {
    this.closeSocket();
    this.run = null;
    await this.ctx.storage.delete("run");
    await this.ctx.storage.deleteAlarm();
    await Promise.allSettled([...this.pending]);
    await this.classifier?.stop();
    this.classifier = null;
  }

  isReading() {
    return this.run != null;
  }

  /** Next demo comment, or a check of the TikTok connection. */
  async alarm() {
    const run = this.run;
    if (!run || run.ended) return;
    if (run.demo) {
      const sample = DEMO[run.demoIndex];
      if (!sample) {
        run.ended = true;
        await this.save();
        await this.onStatus("ended", "Démo terminée.");
        return;
      }
      run.demoIndex += 1;
      await this.save();
      const [user, text] = sample;
      await this.track(this.onComment({ id: `demo-${run.demoIndex}`, user, nickname: user, text, at: Date.now() }));
      await this.ctx.storage.setAlarm(Date.now() + this.demoInterval());
      return;
    }
    if (!this.socket) {
      if (run.reconnects >= MAX_RECONNECTS) {
        await this.onStatus("error", "Connexion au live perdue : clique sur « Reprendre ».");
        this.run = null;
        await this.ctx.storage.delete("run");
        return;
      }
      run.reconnects += 1;
      await this.save();
      const opened = await this.openTikTok(run.tiktokUsername);
      if (opened.ok) {
        run.reconnects = 0;
        await this.save();
        await this.onStatus("connected", `Connecté au live de @${run.tiktokUsername}.`);
      }
    }
    await this.ctx.storage.setAlarm(Date.now() + WATCH_MS);
  }

  private demoInterval() {
    return Number(this.env.LIVE_DEMO_INTERVAL_MS ?? 1800);
  }

  private save() {
    return this.run ? this.ctx.storage.put("run", this.run) : this.ctx.storage.delete("run");
  }

  private track(p: Promise<unknown>) {
    const tracked = p.catch((err: Error) => console.warn(`Live ${this.run?.id}: ${err.message}`));
    this.pending.add(tracked);
    void tracked.finally(() => this.pending.delete(tracked));
    return tracked;
  }

  private getClassifier(run: Run) {
    if (this.classifier) return this.classifier;
    const db = prismaFor(this.env);
    const feed = feedDb(this.env);
    const ref = { id: run.id, liveId: run.liveId };
    const model = this.env.LIVE_AI_MODEL ?? "claude-opus-5-5";
    this.classifier = new IntentClassifier({
      client: this.env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY }) : null,
      model,
      allowAi: () => aiAllowed(this.env, "live-intent"),
      onUsage: (usage) => recordAiUsage(this.env, "live-intent", model, usage),
      learner: liveLearner(this.env),
      getCatalog: () => catalogForAi(db, feed, run.liveId),
      getCustomers: (users) => customersForAi(feed, run.id, users),
      onResult: async (comment, result) => {
        await recordIntent(db, feed, ref, comment, result, this.phoneSeen.delete(comment.id));
      },
      onError: (err) => console.warn(`Live ${run.id}: ${(err as Error).message}`),
    });
    return this.classifier;
  }

  private async onComment(c: LiveCommentIn) {
    const run = this.run;
    if (!run) return;
    const saved = await recordComment(feedDb(this.env), { id: run.id, liveId: run.liveId }, c);
    if (!saved) return;
    if (saved.phoneSeen) this.phoneSeen.add(c.id);
    this.getClassifier(run).add(saved.comment);
  }

  private async onViewers(n: number) {
    const run = this.run;
    if (!run) return;
    // The first count of a resumed reading is not a jump.
    const spike = run.viewers != null && isViewerSpike(run.viewers, n);
    run.viewers = n;
    run.peakViewers = Math.max(run.peakViewers, n);
    await this.save();
    await setViewers(prismaFor(this.env), run.id, n, run.peakViewers, spike ? "Hausse brutale de spectateurs" : undefined);
  }

  private async onStatus(state: string, message: string) {
    if (!this.run) return;
    if (state === "ended") {
      this.run.ended = true;
      await this.save();
    }
    await setSource(prismaFor(this.env), this.run.id, state, message);
  }

  // --- Phase 1 probe ---------------------------------------------------------

  /**
   * Connects to the live of a TikTok username, step by step. Returns every
   * step with its status and duration, so a refusal is easy to locate.
   */
  async connectLive(input: string) {
    this.stop();
    const opened = await this.openTikTok(normalizeUsername(input));
    if (!opened.ok) this.state = `échec : ${opened.reason}`;
    return this.status();
  }

  stop() {
    this.closeSocket();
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

  comments(limit = 50) {
    return this.ctx.storage.sql
      .exec(`SELECT id, user, nickname, text, at FROM comment ORDER BY at DESC LIMIT ?`, limit)
      .toArray();
  }

  // --- TikTok connection -----------------------------------------------------

  private async openTikTok(username: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    this.steps = [];
    this.frames = 0;
    this.closedWith = "";
    this.startedAt = Date.now();
    this.state = "connecting";
    const fail = (reason: string) => ({ ok: false as const, reason });

    const room =
      (await timed(this.steps, "room id (page du live)", () => roomIdFromHtml(username))) ??
      (await timed(this.steps, "room id (api-live)", () => roomIdFromApi(username))) ??
      (this.env.EULER_API_KEY
        ? await timed(this.steps, "room id (Euler)", () => roomIdFromEuler(username, this.env.EULER_API_KEY!))
        : null);
    if (!room) return fail("aucun moyen de trouver le live");
    if (!this.env.EULER_API_KEY) return fail("EULER_API_KEY manquant : pas de signature possible");

    const signed = await timed(this.steps, "signature Euler", () => signedConnect(room.roomId, this.env.EULER_API_KEY!));
    if (!signed) return fail("Euler n'a pas signé la connexion");
    this.roomId = signed.roomId;
    await this.dispatch(signed.fetchResult);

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
    if (!opened) return fail("TikTok a refusé le WebSocket");

    const ws = opened.ws;
    ws.accept();
    ws.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) void this.handleFrame(new Uint8Array(event.data));
    });
    ws.addEventListener("close", (event) => {
      if (this.socket !== ws) return;
      this.closedWith = `${event.code} ${event.reason}`.trim();
      this.state = "closed";
      this.clearHeartbeat();
      this.socket = null;
      // The alarm reconnects a session whose live goes on.
      if (this.run && !this.run.ended) void this.track(this.onStatus("disconnected", "Déconnecté du live."));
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
    return { ok: true };
  }

  /** Decodes one push frame, acknowledges it if asked, handles its messages. */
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
    return this.dispatch(result);
  }

  /** Chat, viewer counts and the end of the live; returns the comments seen. */
  private async dispatch(result: ProtoMessageFetchResult) {
    let comments = 0;
    for (const message of result.messages) {
      if (message.method === "WebcastChatMessage") {
        const chat = WebcastChatMessage.decode(message.payload);
        const user = chat.user?.displayId || "inconnu";
        const comment = {
          id: message.msgId || `${Date.now()}-${Math.random()}`,
          user,
          nickname: chat.user?.nickname || user,
          text: chat.content,
          at: Date.now(),
        };
        comments++;
        if (this.run) {
          void this.track(this.onComment(comment));
        } else {
          this.ctx.storage.sql.exec(
            `INSERT OR IGNORE INTO comment VALUES (?, ?, ?, ?, ?)`,
            comment.id,
            comment.user,
            comment.nickname,
            comment.text,
            comment.at,
          );
        }
      } else if (message.method === "WebcastRoomUserSeqMessage" && this.run) {
        const seq = WebcastRoomUserSeqMessage.decode(message.payload);
        const viewers = Number(seq.total);
        if (Number.isFinite(viewers)) void this.track(this.onViewers(viewers));
      } else if (message.method === "WebcastControlMessage" && this.run) {
        const control = WebcastControlMessage.decode(message.payload);
        if (control.action === STREAM_ENDED) void this.track(this.onStatus("ended", "Le live est terminé."));
      }
    }
    return comments;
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

  private closeSocket() {
    this.clearHeartbeat();
    const ws = this.socket;
    this.socket = null;
    try {
      ws?.close(1000, "stop");
    } catch {
      // already closed
    }
  }

  private clearHeartbeat() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }
}

function isGzip(data: Uint8Array) {
  return data.length > 2 && data[0] === 0x1f && data[1] === 0x8b && data[2] === 0x08;
}

async function gunzip(data: Uint8Array) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
