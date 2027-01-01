import { dbDate } from "./db";
import type { Env } from "./env";
import { isFakeMail, sendMail } from "./mail";
import { accountDbOf, allAccountD1s, type AccountDb } from "./shards";
import { queueOn, type JobMessage } from "./view-queue";

// Notifications that also go out by e-mail. notify() only marks them, so an
// action never waits for the mail provider; the Cron Trigger sends them here
// every minute.
const PER_RUN = 30;
// A mail about something this old would only confuse.
const GIVE_UP_MS = 6 * 3600 * 1000;

const escape = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function notificationMail(webUrl: string, n: { title: string; body: string; link: string | null }) {
  const open = `${webUrl}${n.link?.startsWith("/") ? n.link : "/notifications"}`;
  const why = "Tu peux choisir ce que tu reçois dans Viewzo, page Notifications";
  return {
    subject: n.title,
    text: `${n.title}\n\n${n.body}\n\nOuvrir Viewzo : ${open}\n\n${why} : ${webUrl}/notifications`,
    html:
      `<h2 style="font-family:sans-serif">${escape(n.title)}</h2><p style="font-family:sans-serif">${escape(n.body)}</p>` +
      `<p><a href="${escape(open)}" style="font-family:sans-serif;background:#5b3df5;color:#fff;padding:12px 18px;border-radius:12px;text-decoration:none">Ouvrir Viewzo</a></p>` +
      `<p style="font-family:sans-serif;color:#6b6a78;font-size:13px">${why} : <a href="${webUrl}/notifications">${webUrl.replace(/^https?:\/\//, "")}/notifications</a></p>`,
  };
}

export async function sendNotificationMails(env: Env, now = new Date()) {
  if (queueOn(env)) return queueNotificationMails(env, now);
  const webUrl = (env.WEB_ORIGIN ?? "http://localhost:3000").split(",")[0].trim();
  let sent = 0;
  // Messages are in the base of each account (src/shards.ts).
  for (const d1 of allAccountD1s(env)) {
    sent += await sendFrom(env, accountDbOf(d1), webUrl, now);
  }
  return sent;
}

async function sendFrom(env: Env, db: AccountDb, webUrl: string, now: Date) {
  const due = await db.notification.findMany({
    where: { emailDue: true },
    orderBy: { createdAt: "asc" },
    take: PER_RUN,
    include: { user: { select: { email: true, emailVerifiedAt: true, deletedAt: true } } },
  });
  let sent = 0;
  let failed: unknown;
  for (const n of due) {
    // Claimed first: an overlapping run never sends it twice.
    const claimed = await db.notification.updateMany({ where: { id: n.id, emailDue: true }, data: { emailDue: false } });
    if (!claimed.count) continue;
    const { email, emailVerifiedAt, deletedAt } = n.user;
    if (!email || !emailVerifiedAt || deletedAt || now.getTime() - n.createdAt.getTime() > GIVE_UP_MS) continue;
    try {
      await sendMail(env, { to: email, ...notificationMail(webUrl, n) });
      sent++;
    } catch (e) {
      failed = e;
      await db.notification.updateMany({ where: { id: n.id }, data: { emailDue: true } });
      // The provider is down: the next ones wait for the next run.
      break;
    }
  }
  // The team hears about it (src/alerts.ts).
  if (failed) throw failed;
  return sent;
}

// Step 3 of the audit, lot B: with JOBS_QUEUE=on the cron only claims the
// mails due and puts them in the queue viewzo-jobs, one message per mail, so
// each one is retried alone. Consumers send them many at once.

/** Mails claimed per account base and per minute. */
export const QUEUE_MAILS = 1000;
const MESSAGES_PER_SEND = 100;

export interface MailMessage {
  kind: "mail";
  /** Position of the account base in allAccountD1s. */
  base: number;
  id: string;
}

/** Gives mails back to the cron: emailDue again, by groups under D1's 100 bound values. */
async function giveBack(d1: D1Database, ids: string[]) {
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    await d1
      .prepare(`UPDATE "Notification" SET "emailDue" = 1 WHERE "id" IN (${part.map(() => "?").join(",")})`)
      .bind(...part)
      .run();
  }
}

export async function queueNotificationMails(env: Env & { JOBS: Queue<JobMessage> }, now = new Date()) {
  let queued = 0;
  for (const [base, d1] of allAccountD1s(env).entries()) {
    // Claimed and read in one statement: an overlapping run never takes the same ones.
    const { results } = await d1
      .prepare(
        `UPDATE "Notification" SET "emailDue" = 0 WHERE "id" IN
         (SELECT "id" FROM "Notification" WHERE "emailDue" = 1 ORDER BY "createdAt" LIMIT ?1) RETURNING "id"`,
      )
      .bind(QUEUE_MAILS)
      .all<{ id: string }>();
    const ids = results.map((r) => r.id);
    for (let i = 0; i < ids.length; i += MESSAGES_PER_SEND) {
      const part = ids.slice(i, i + MESSAGES_PER_SEND);
      try {
        await env.JOBS.sendBatch(part.map((id) => ({ body: { kind: "mail", base, id } satisfies MailMessage })));
      } catch (e) {
        // Back to the cron, which tries again next minute; the team hears of it.
        await giveBack(d1, ids.slice(i));
        throw new Error(`${ids.length - i} mails could not be put in the queue: ${(e as Error).message}`);
      }
      queued += part.length;
    }
  }
  return queued;
}

/** One mail of the queue. Throws to have it retried; returns false when there was nothing to send. */
export async function sendQueuedMail(env: Env, message: MailMessage, now = new Date()) {
  const d1 = allAccountD1s(env)[message.base];
  if (!d1) return false;
  const db = accountDbOf(d1);
  const n = await db.notification.findUnique({
    where: { id: message.id },
    include: { user: { select: { email: true, emailVerifiedAt: true, deletedAt: true } } },
  });
  if (!n) return false;
  const { email, emailVerifiedAt, deletedAt } = n.user;
  if (!email || !emailVerifiedAt || deletedAt || now.getTime() - n.createdAt.getTime() > GIVE_UP_MS) return false;
  const webUrl = (env.WEB_ORIGIN ?? "http://localhost:3000").split(",")[0].trim();
  await sendMail(env, { to: email, ...notificationMail(webUrl, n) });
  // Load test of the beta only: marks the made-up mail as gone, so the test can count them.
  if (isFakeMail(env, email)) {
    await d1.prepare(`UPDATE "Notification" SET "readAt" = ?1 WHERE "id" = ?2`).bind(dbDate(now), n.id).run();
  }
  return true;
}

/** Mails that failed every retry: back to the cron, which tries again until they are 6 hours old. */
export async function giveBackFailedMails(env: Env, messages: MailMessage[]) {
  const bases = allAccountD1s(env);
  const byBase = new Map<number, string[]>();
  for (const m of messages) byBase.set(m.base, [...(byBase.get(m.base) ?? []), m.id]);
  for (const [base, ids] of byBase) if (bases[base]) await giveBack(bases[base], ids);
}
