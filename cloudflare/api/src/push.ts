import { dbDate } from "./db";
import type { Env } from "./env";
import { allAccountD1s } from "./shards";

// Step 6 of the audit, lot C: notifications pushed to the app through
// Firebase Cloud Messaging (HTTP v1). notify() only marks them (pushDue),
// so an action never waits for Google; the minute cron sends them here.
//
// Without FCM_SERVICE_ACCOUNT nothing is marked and nothing is sent: the
// bell of the app stays as it was.

/** Pushes claimed per account base and per minute, under the subrequests of one run. */
export const PUSH_PER_BASE = 100;
// A push about something this old would only confuse.
const GIVE_UP_MS = 3600 * 1000;
const SENT_AT_ONCE = 20;

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

export const pushOn = (env: Pick<Env, "FCM_SERVICE_ACCOUNT">) => !!env.FCM_SERVICE_ACCOUNT;

function serviceAccount(env: Pick<Env, "FCM_SERVICE_ACCOUNT">): ServiceAccount {
  const sa = JSON.parse(env.FCM_SERVICE_ACCOUNT!) as ServiceAccount;
  if (!sa.project_id || !sa.client_email || !sa.private_key) throw new Error("FCM_SERVICE_ACCOUNT: project_id, client_email, private_key expected");
  return sa;
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const b64urlText = (s: string) => b64url(new TextEncoder().encode(s));

let cached: { email: string; token: string; until: number } | null = null;

/** A Google access token for FCM, kept in memory until a minute before it ends. */
async function accessToken(sa: ServiceAccount, now = Date.now()) {
  if (cached && cached.email === sa.client_email && cached.until > now) return cached.token;
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const iat = Math.floor(now / 1000);
  const unsigned = `${b64urlText(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64urlText(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat,
      exp: iat + 3600,
    }),
  )}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${b64url(signature)}`,
    }),
  });
  if (!res.ok) throw new Error(`Google token: HTTP ${res.status}`);
  const { access_token, expires_in } = (await res.json()) as { access_token: string; expires_in: number };
  cached = { email: sa.client_email, token: access_token, until: now + (expires_in - 60) * 1000 };
  return access_token;
}

/** For tests. */
export const forgetPushToken = () => (cached = null);

type Outcome = "sent" | "gone" | "failed";

async function sendOne(sa: ServiceAccount, token: string, to: string, n: { title: string; body: string; link: string | null }): Promise<Outcome> {
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: {
        token: to,
        notification: { title: n.title, body: n.body },
        // The app opens this page when the push is tapped.
        data: { link: n.link ?? "/notifications" },
        android: { priority: "high" },
        // Browsers (frontend/web/public/push-sw.js): delivered at once, kept a day.
        webpush: { headers: { Urgency: "high", TTL: "86400" } },
      },
    }),
  });
  if (res.ok) return "sent";
  // The app was removed or its token replaced: never try it again.
  if (res.status === 404 || res.status === 400) return "gone";
  return "failed";
}

interface Due {
  id: string;
  userId: string;
  title: string;
  body: string;
  link: string | null;
  createdAt: string | number;
}

/** Every minute: the pushes due, in every account base. */
export async function sendPushes(env: Env, now = new Date()) {
  if (!pushOn(env)) return 0;
  const sa = serviceAccount(env);
  let sent = 0;
  let failed = 0;
  for (const d1 of allAccountD1s(env)) {
    // Claimed and read in one statement: an overlapping run never takes the same ones.
    const { results } = await d1
      .prepare(
        `UPDATE "Notification" SET "pushDue" = 0 WHERE "id" IN
         (SELECT "id" FROM "Notification" WHERE "pushDue" = 1 ORDER BY "createdAt" LIMIT ?1)
         RETURNING "id", "userId", "title", "body", "link", "createdAt"`,
      )
      .bind(PUSH_PER_BASE)
      .all<Due>();
    const due = results.filter((n) => now.getTime() - new Date(n.createdAt).getTime() <= GIVE_UP_MS);
    if (!due.length) continue;
    const devices = await devicesOf(d1, [...new Set(due.map((n) => n.userId))], now);
    const jobs = due.flatMap((n) => (devices.get(n.userId) ?? []).map((d) => ({ n, d })));
    if (!jobs.length) continue;
    const token = await accessToken(sa, now.getTime());
    const gone: string[] = [];
    for (let i = 0; i < jobs.length; i += SENT_AT_ONCE) {
      const outcomes = await Promise.all(
        jobs.slice(i, i + SENT_AT_ONCE).map(({ n, d }) => sendOne(sa, token, d.pushToken, n).catch((): Outcome => "failed")),
      );
      outcomes.forEach((o, j) => {
        if (o === "sent") sent++;
        else if (o === "gone") gone.push(jobs[i + j].d.id);
        else failed++;
      });
    }
    for (let i = 0; i < gone.length; i += 90) {
      const part = gone.slice(i, i + 90);
      await d1
        .prepare(`UPDATE "Session" SET "pushToken" = NULL WHERE "id" IN (${part.map(() => "?").join(",")})`)
        .bind(...part)
        .run();
    }
  }
  // A push lost is not worth a retry: the bell still has it. The team hears of many.
  if (failed && !sent) throw new Error(`${failed} pushes refused by Firebase`);
  return sent;
}

/** The devices still signed in that gave a Firebase token, by person. */
async function devicesOf(d1: D1Database, userIds: string[], now: Date) {
  const out = new Map<string, { id: string; pushToken: string }[]>();
  for (let i = 0; i < userIds.length; i += 90) {
    const part = userIds.slice(i, i + 90);
    const { results } = await d1
      .prepare(
        `SELECT "id", "userId", "pushToken" FROM "Session"
         WHERE "userId" IN (${part.map((_, k) => `?${k + 2}`).join(",")})
           AND "pushToken" IS NOT NULL AND "revokedAt" IS NULL AND "expiresAt" > ?1`,
      )
      .bind(dbDate(now), ...part)
      .all<{ id: string; userId: string; pushToken: string }>();
    for (const r of results) out.set(r.userId, [...(out.get(r.userId) ?? []), { id: r.id, pushToken: r.pushToken }]);
  }
  return out;
}
