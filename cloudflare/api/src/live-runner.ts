import type { Env } from "./env";
import type { LiveReader } from "./live";

// Reaches the live reader of a session (src/live.ts): one Durable Object per
// session, in the EU jurisdiction like the data.

export interface RunnableSession {
  id: string;
  liveId: string;
  tiktokUsername: string;
  demo: boolean;
  peakViewers: number;
}

export interface LiveRunner {
  start(session: RunnableSession): Promise<boolean>;
  detach(sessionId: string): Promise<void>;
  isRunning(sessionId: string): Promise<boolean>;
}

export function readerFor(env: Env, sessionId: string) {
  // workerd (local tests) has no jurisdictions.
  const ns = env.LIVE_READER_JURISDICTION === "none" ? env.LIVE_READER : env.LIVE_READER.jurisdiction("eu");
  return ns.get(ns.idFromName(`session:${sessionId}`)) as DurableObjectStub<LiveReader>;
}

export function liveRunner(env: Env): LiveRunner {
  return {
    start: (session) => readerFor(env, session.id).startSession(session),
    detach: (sessionId) => readerFor(env, sessionId).stopSession(),
    isRunning: (sessionId) => readerFor(env, sessionId).isReading(),
  };
}
