import { ProtoMessageFetchResult } from "tiktok-live-proto/v3";

/**
 * What tiktok-live-connector does before it opens the WebSocket, with plain
 * fetch so that it runs in a Worker: find the room of a username, then ask the
 * Euler sign server for the first batch of messages, the cookies and the push
 * server. Every step is recorded so that the phase 1 test shows where TikTok
 * or Euler refuses a request coming from Cloudflare.
 */

export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const EULER = "https://api.eulerstream.com";
const LIBRARY_IDENTITY = "ttlive-node";

export interface Step {
  step: string;
  ok: boolean;
  status?: number;
  ms: number;
  detail?: string;
}

/** Records one step: its result, its duration and what went wrong. */
export async function timed<T>(steps: Step[], step: string, run: () => Promise<T & { status?: number }>) {
  const start = Date.now();
  try {
    const result = await run();
    steps.push({ step, ok: true, status: result.status, ms: Date.now() - start });
    return result;
  } catch (err) {
    const e = err as Error & { status?: number };
    steps.push({ step, ok: false, status: e.status, ms: Date.now() - start, detail: e.message.slice(0, 300) });
    return null;
  }
}

class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** "@nom", "nom" or a full TikTok link → "nom". */
export function normalizeUsername(input: string) {
  return input
    .replace(/^https?:\/\/(www\.)?tiktok\.com\//, "")
    .replace(/\/live.*$/, "")
    .replace(/^@/, "")
    .trim();
}

/** Room id from the live page (SIGI_STATE), as the library tries first. */
export async function roomIdFromHtml(username: string) {
  const res = await fetch(`https://www.tiktok.com/@${encodeURIComponent(username)}/live`, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "fr-FR,fr;q=0.9" },
  });
  if (!res.ok) throw new HttpError(`tiktok.com a répondu ${res.status}`, res.status);
  const html = await res.text();
  const match = html.match(/<script id="SIGI_STATE" type="application\/json">(.*?)<\/script>/s);
  if (!match) throw new HttpError("pas de SIGI_STATE (bloqué ou captcha)", res.status);
  const state = JSON.parse(match[1]) as { LiveRoom?: { liveRoomUserInfo?: { user?: { roomId?: string } } } };
  const roomId = state.LiveRoom?.liveRoomUserInfo?.user?.roomId;
  if (!roomId) throw new HttpError("pas de live en cours sur ce compte", res.status);
  return { roomId, status: res.status };
}

/** Room id from TikTok's api-live endpoint, the library's second try. */
export async function roomIdFromApi(username: string) {
  const params = new URLSearchParams({
    aid: "1988",
    app_name: "tiktok_web",
    device_platform: "web_pc",
    uniqueId: username,
    sourceType: "54",
  });
  const res = await fetch(`https://www.tiktok.com/api-live/user/room/?${params}`, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
  });
  if (!res.ok) throw new HttpError(`api-live a répondu ${res.status}`, res.status);
  const body = (await res.json().catch(() => null)) as {
    statusCode?: number;
    message?: string;
    data?: { user?: { roomId?: string } };
  } | null;
  if (!body) throw new HttpError("réponse illisible (bloqué ?)", res.status);
  if (body.statusCode) throw new HttpError(`erreur TikTok ${body.statusCode} ${body.message ?? ""}`, res.status);
  const roomId = body.data?.user?.roomId;
  if (!roomId) throw new HttpError("pas de live en cours sur ce compte", res.status);
  return { roomId, status: res.status };
}

/** Room id from Euler, the last resort (needs a business plan at Euler). */
export async function roomIdFromEuler(username: string, apiKey: string) {
  const res = await fetch(`${EULER}/webcast/anchors/${encodeURIComponent(username)}/room_id`, {
    headers: { "x-api-key": apiKey, Accept: "application/json" },
  });
  const body = (await res.json().catch(() => null)) as { room_id?: string; message?: string } | null;
  if (!res.ok || !body?.room_id) {
    throw new HttpError(`Euler a répondu ${res.status} ${body?.message ?? ""}`, res.status);
  }
  return { roomId: body.room_id, status: res.status };
}

export interface SignedConnect {
  status: number;
  roomId: string;
  cookie: string;
  fetchResult: ProtoMessageFetchResult;
}

/** Asks Euler for the signed first fetch: messages, cookies, push server. */
export async function signedConnect(roomId: string, apiKey: string): Promise<SignedConnect> {
  const params = new URLSearchParams({
    client: LIBRARY_IDENTITY,
    user_agent: USER_AGENT,
    client_enter: "true",
    platform: "web",
  });
  const res = await fetch(`${EULER}/webcast/rooms/${encodeURIComponent(roomId)}/connect?${params}`, {
    headers: { "x-api-key": apiKey, Accept: "application/protobuf,application/json" },
  });
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (res.status !== 200) {
    throw new HttpError(`Euler a répondu ${res.status} ${new TextDecoder().decode(bytes).slice(0, 200)}`, res.status);
  }
  const setCookie = res.headers.get("x-set-tt-cookie");
  if (!setCookie) throw new HttpError("Euler n'a pas renvoyé de cookies", res.status);
  return {
    status: res.status,
    roomId: res.headers.get("x-room-id") || roomId,
    cookie: cookieHeader(setCookie),
    fetchResult: ProtoMessageFetchResult.decode(bytes),
  };
}

/** "a=1; Path=/, b=2; Domain=x" or "a=1; b=2" → "a=1; b=2". */
export function cookieHeader(setCookie: string) {
  const pairs = new Map<string, string>();
  const attributes = /^(path|domain|expires|max-age|samesite|secure|httponly|priority)$/i;
  for (const part of setCookie.split(/[;,]/)) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || attributes.test(name) || /^\d/.test(name)) continue;
    pairs.set(name, part.slice(eq + 1).trim());
  }
  return [...pairs].map(([k, v]) => `${k}=${v}`).join("; ");
}

/** The WebSocket address, with the parameters the web client sends. */
export function pushUrl(fetchResult: ProtoMessageFetchResult, roomId: string) {
  const params = new URLSearchParams({
    version_code: "180800",
    aid: "1988",
    app_language: "fr-FR",
    app_name: "tiktok_web",
    browser_platform: "Win32",
    browser_language: "fr-FR",
    browser_name: "Mozilla",
    browser_version: USER_AGENT.replace("Mozilla/", ""),
    browser_online: "true",
    cookie_enabled: "true",
    tz_name: "Africa/Lome",
    device_platform: "web",
    identity: "audience",
    live_id: "12",
    webcast_language: "fr-FR",
    ws_direct: "0",
    sup_ws_ds_opt: "1",
    update_version_code: "2.0.0",
    did_rule: "3",
    screen_height: "1080",
    screen_width: "1920",
    heartbeat_duration: "0",
    resp_content_type: "protobuf",
    history_comment_count: "6",
    client_enter: "1",
    last_rtt: "150",
    compress: "gzip",
    room_id: roomId,
    internal_ext: fetchResult.internalExt,
    cursor: fetchResult.cursor,
  });
  for (const [key, value] of Object.entries(fetchResult.routeParams ?? {})) if (value) params.set(key, value);
  // Workers open WebSockets with fetch and an https:// address.
  const base = fetchResult.pushServer.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
  return `${base}?${params}&version_code=270000`;
}
