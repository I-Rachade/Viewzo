import { fillContacts } from "./accounts";
import type { Env } from "./env";
import { dbDate, prismaFor } from "./db";
import { sendMail } from "./mail";
import { notifyMany } from "./notifications";
import { feedD1 } from "./shards";

// Tells the team when something fails, instead of leaving it in the logs: a
// 500 of the API, a job of src/jobs.ts, a backup. Each kind of problem is one
// row of "OpsAlert" that counts how often it happened; one message groups
// what is new, so a broken page does not send a hundred mails.

const MINUTE = 60 * 1000;
// Two messages about the same problem, and two messages at all, are at
// least this far apart.
const SAME_PROBLEM_MS = 60 * MINUTE;
const ANY_MESSAGE_MS = 5 * MINUTE;
const FORGET_AFTER_MS = 30 * 24 * 60 * MINUTE;

/** One line without what could identify a person: mails, long numbers. */
export function clean(message: string) {
  return message
    .replace(/\s+/g, " ")
    .replace(/[^\s"'<>]+@[^\s"'<>]+/g, "[e-mail]")
    .replace(/\+?\d[\d ]{6,}\d/g, "[numéro]")
    .trim()
    .slice(0, 300);
}

/** The path of a request with its ids taken out, so one page is one problem. */
export const routeOf = (path: string) =>
  path
    .split("/")
    .map((p) => (/\d/.test(p) || p.length > 30 ? ":id" : p))
    .join("/")
    .slice(0, 120);

const describe = (problem: unknown) =>
  clean(problem instanceof Error ? `${problem.name}: ${problem.message}` : String(problem));

// The alerts are in the feed base when there are several (src/shards.ts).
const alerts = (env: Env) => feedD1(env);

/** Counts a problem and tells the team. Never throws: it runs where something already failed. */
// When D1 is overloaded every request fails, and each failure wrote twice to
// D1: the alerts made the overload worse. A Worker instance now writes a
// problem at most once a minute and adds up the times in between.
let writeEveryMs = MINUTE;
const unwritten = new Map<string, { since: number; count: number }>();

/** Tests write every call (0), or check the grouping. */
export function setAlertWriteEvery(ms: number) {
  writeEveryMs = ms;
  unwritten.clear();
}

export async function report(env: Env, key: string, problem: unknown, now = new Date()) {
  const message = describe(problem);
  const held = unwritten.get(key);
  if (held && now.getTime() - held.since < writeEveryMs) {
    held.count++;
    return;
  }
  const count = (held?.count ?? 0) + 1;
  unwritten.set(key, { since: now.getTime(), count: 0 });
  if (unwritten.size > 500) unwritten.delete(unwritten.keys().next().value!);
  try {
    const stamp = dbDate(now);
    await alerts(env).prepare(
      `INSERT INTO "OpsAlert" ("key", "message", "count", "toldCount", "firstAt", "lastAt") VALUES (?1, ?2, ?4, 0, ?3, ?3)
       ON CONFLICT ("key") DO UPDATE SET "message" = ?2, "count" = "count" + ?4, "lastAt" = ?3`,
    )
      .bind(key, message, stamp, count)
      .run();
    await tellTeam(env, now);
  } catch (e) {
    console.error(`alert ${key} not recorded`, e);
    await withoutDatabase(env, key, message);
  }
}

/** Sends what the team has not heard yet. Also called every 10 minutes, for what had to wait. */
export async function tellTeam(env: Env, now = new Date()) {
  const ago = (ms: number) => dbDate(new Date(now.getTime() - ms));
  // Claimed in one statement: of two runs at once, only one gets the rows.
  const { results: news } = await alerts(env).prepare(
    `UPDATE "OpsAlert" SET "toldAt" = ?1, "toldCount" = "count"
     WHERE "count" > "toldCount" AND ("toldAt" IS NULL OR "toldAt" <= ?2)
       AND NOT EXISTS (SELECT 1 FROM "OpsAlert" WHERE "toldAt" > ?3)
     RETURNING "key", "message", "count"`,
  )
    .bind(dbDate(now), ago(SAME_PROBLEM_MS), ago(ANY_MESSAGE_MS))
    .all<{ key: string; message: string; count: number }>();
  if (!news.length) return 0;

  const lines = news.map((n) => `${n.key}${n.count > 1 ? ` (${n.count} fois)` : ""} : ${n.message}`);
  const team = await prismaFor(env).user.findMany({
    where: { role: "STAFF", staffRole: "SUPER_ADMIN" },
    select: { id: true, email: true, emailVerifiedAt: true },
  });
  await fillContacts(env, team);
  await notifyMany(
    env,
    team.map((u) => u.id),
    { type: "OPS_ALERT", title: "Message technique de Viewzo", body: lines.join("\n").slice(0, 1000) },
  );
  const mails = new Set([
    ...fixedRecipients(env),
    ...team.filter((u) => u.email && u.emailVerifiedAt).map((u) => u.email!.toLowerCase()),
  ]);
  const sent = await Promise.allSettled([...mails].map((to) => mail(env, to, lines)));
  if (mails.size && sent.every((s) => s.status === "rejected")) {
    // Told again with the next problem or in an hour.
    await alerts(env).batch(
      news.map((n) => alerts(env).prepare(`UPDATE "OpsAlert" SET "toldCount" = 0 WHERE "key" = ?`).bind(n.key)),
    );
  }
  return news.length;
}

/** Problems that have not come back for a month. */
export const forgetOldAlerts = async (env: Env, now = new Date()) =>
  (
    await alerts(env).prepare(`DELETE FROM "OpsAlert" WHERE "lastAt" < ?`)
      .bind(dbDate(new Date(now.getTime() - FORGET_AFTER_MS)))
      .run()
  ).meta.changes;

const fixedRecipients = (env: Env) =>
  (env.ALERT_EMAIL ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

const mail = (env: Env, to: string, lines: string[]) =>
  sendMail(env, {
    to,
    subject: `Viewzo${env.ENVIRONMENT === "production" ? "" : ` (${env.ENVIRONMENT ?? "test"})`} : message technique`,
    text: `${lines.map((l) => `- ${l}`).join("\n")}\n\nDétails : Cloudflare, Workers, viewzo-api, Logs.\nUn même problème n’est signalé qu’une fois par heure.`,
  });

/** The database itself is down: ALERT_EMAIL only, once an hour per data centre. */
async function withoutDatabase(env: Env, key: string, message: string) {
  try {
    const seen = new Request("https://alerts.viewzo.internal/database");
    if (await caches.default.match(seen)) return;
    await caches.default.put(seen, new Response("1", { headers: { "cache-control": "max-age=3600" } }));
    await Promise.all(
      fixedRecipients(env).map((to) => mail(env, to, ["La base de données ne répond pas.", `${key} : ${message}`])),
    );
  } catch (e) {
    console.error("alert not sent", e);
  }
}
