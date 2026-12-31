import type { Env } from "./env";
import { sendMail } from "./mail";
import { accountDbOf, allAccountD1s, type AccountDb } from "./shards";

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
