import { nightlyBooks } from "./books";
import { brandQueueJobs } from "./brand-publish";
import { runBrandJobs } from "./brand-measure";
import { sendMondayReports } from "./brand-measure-routes";
import { isModuleEnabled } from "./modules";
import { prismaFor } from "./db";
import { warmupJobs } from "./brand-missions";
import { runAskedEval } from "./ai-eval";
import { forgetOldAlerts, report, tellTeam } from "./alerts";
import { backupBases, backupDatabase, backupFiles } from "./backup";
import { checkDatabaseSize } from "./db-health";
import type { Env } from "./env";
import { purgeOrphanFiles } from "./campaign-files";
import { closeDue as closeDueLives, stopOverrun } from "./live-offers";
import { liveRunner } from "./live-runner";
import { sendLiveReminders } from "./market-lives";
import { eraseFiles } from "./account-deletion";
import { purgeStaleUploads } from "./campaign-uploads";
import { sendNotificationMails } from "./notification-mails";
import { sendPushes } from "./push";
import { eraseOldCaptures, eraseOldIdentityChecks } from "./retention";
import { archiveAuditLog } from "./audit-archive";
import { closeDueCampaigns, fetchViews, sendCaptureReminders, sendReminders } from "./post-jobs";
import { allAccountD1s, shardsOn } from "./shards";
import { dbDate } from "./wallet";
import { syncOpenDeliveries } from "./zedeka";
import { nightlyLearning } from "./learning/train";

// Background work without a long-running process. The backend runs its jobs
// with setInterval (posts.scheduler.ts every 10 minutes, live-offers timers);
// on Workers a Cron Trigger (wrangler.jsonc, "triggers") calls scheduled()
// instead. Each run must be short and safe to repeat, since a run can be
// retried or overlap the next one.
//
// The probe job: sessions that ended more than 7 days ago and sign-in codes
// (a phone number or an e-mail each) older than that are deleted, and account
// locks that are over are lifted. Plain UPDATE/DELETE with a WHERE,
// so two runs at once do the same work once.
const KEEP_ENDED_SESSIONS_MS = 7 * 24 * 3600 * 1000;

export async function runJobs(env: Env, now = new Date()) {
  const cutoff = dbDate(new Date(now.getTime() - KEEP_ENDED_SESSIONS_MS));
  const totals = { sessionsDeleted: 0, locksLifted: 0, codesDeleted: 0 };
  // Sessions, codes and the whole account are in the base of each account
  // (src/shards.ts): the same three statements in each of them.
  for (const d1 of allAccountD1s(env)) {
    const [sessions, locks, codes] = await d1.batch([
      d1.prepare(`DELETE FROM "Session" WHERE "expiresAt" < ?1 OR ("revokedAt" IS NOT NULL AND "revokedAt" < ?1)`).bind(cutoff),
      d1.prepare(`UPDATE "User" SET "lockedUntil" = NULL, "failedLogins" = 0 WHERE "lockedUntil" < ?`).bind(dbDate(now)),
      d1.prepare(`DELETE FROM "OtpChallenge" WHERE "createdAt" < ?`).bind(cutoff),
    ]);
    totals.sessionsDeleted += sessions.meta.changes;
    totals.locksLifted += locks.meta.changes;
    totals.codesDeleted += codes.meta.changes;
  }
  // The lock is on the card too (src/accounts.ts).
  if (shardsOn(env)) {
    await env.DB.prepare(`UPDATE "User" SET "lockedUntil" = NULL WHERE "lockedUntil" < ?`).bind(dbDate(now)).run();
  }
  return totals;
}

/**
 * Every 10 minutes, as posts.scheduler.ts: proof reminders, view counts,
 * closing campaigns and live offers that are over (live-offers.service.ts
 * every 5 minutes), Zedeka deliveries whose webhook was missed
 * (market-delivery.service.ts every 5 minutes), orphan campaign files, captures at the end
 * of their keeping time (src/retention.ts), files of deleted accounts, and the
 * daily backup (src/backup.ts), the nightly check of the books (src/books.ts), and the journal's old months
 * sent to R2 (src/audit-archive.ts). One failing step does not stop the others; the
 * team is told (src/alerts.ts).
 */
export async function runAllJobs(env: Env, now = new Date()) {
  return runSteps(env, now, [
    ["housekeeping", () => runJobs(env, now)],
    ["reminders", () => sendReminders(env, now)],
    ["captureReminders", () => sendCaptureReminders(env, now)],
    ["views", () => fetchViews(env, now)],
    ["closedCampaigns", () => closeDueCampaigns(env, now)],
    ["brandAccounts", () => runBrandJobs(env, now)],
    ["brandReports", async () => ((await isModuleEnabled(prismaFor(env), "COMPTES_MARQUE")) ? sendMondayReports(env, now) : "module off")],
    ["closedLives", () => closeDueLives(env, now, stopOverrun(env, liveRunner(env), now))],
    ["deliveries", () => syncOpenDeliveries(env)],
    ["orphanFiles", () => purgeOrphanFiles(env, now)],
    ["staleUploads", () => purgeStaleUploads(env, now)],
    ["oldCaptures", () => eraseOldCaptures(env, now)],
    ["oldIdentityChecks", () => eraseOldIdentityChecks(env, now)],
    ["filesToErase", () => eraseFiles(env)],
    ["backupDatabase", () => backupDatabase(env, now)],
    // The account and feed bases, with SHARDS on (src/shards.ts).
    ["backupBases", () => backupBases(env, now)],
    ["backupFiles", () => backupFiles(env, now)],
    // Journal rows older than 6 months, to R2, once the day's copy exists.
    ["auditArchive", () => archiveAuditLog(env, now)],
    ["books", () => nightlyBooks(env, now)],
    ["databaseSize", () => checkDatabaseSize(env, now)],
    // Our own models learn from what the AI and the team decided (src/learning).
    ["learning", () => nightlyLearning(env, now)],
    ["brandWarmups", async () => ((await isModuleEnabled(prismaFor(env), "COMPTES_MARQUE")) ? warmupJobs(env, now) : "off")],
    ["oldAlerts", () => forgetOldAlerts(env, now)],
    ["alerts", () => tellTeam(env, now)],
  ]);
}

async function runSteps(env: Env, now: Date, steps: [string, () => Promise<unknown>][]) {
  const out: Record<string, unknown> = {};
  for (const [name, step] of steps) {
    try {
      out[name] = await step();
    } catch (e) {
      console.error(`job ${name} failed`, e);
      out[name] = "failed";
      await report(env, `tâche ${name}`, e, now);
    }
  }
  return out;
}

/** Every minute: "Me rappeler" of the Marché's lives, and notifications by e-mail. */
export const EVERY_MINUTE = "* * * * *";

async function runMinuteJobs(env: Env, now: Date) {
  return runSteps(env, now, [
    ["liveReminders", () => sendLiveReminders(env, now.getTime())],
    // Comptes Marque: posts released at the start of their window, late ones followed.
    ["brandQueue", () => brandQueueJobs(env, now)],
    ["notificationMails", () => sendNotificationMails(env, now)],
    ["pushes", () => sendPushes(env, now)],
  ]);
}

export async function scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
  const now = new Date(controller.scheduledTime);
  const run = controller.cron === EVERY_MINUTE ? runMinuteJobs(env, now) : runAllJobs(env, now);
  // Beta only: a quality check of the AI models, beside the minute jobs so it never holds them up.
  if (controller.cron === EVERY_MINUTE) {
    ctx.waitUntil(runAskedEval(env, now).catch((e) => report(env, "tâche aiEval", e, now)));
  }
  ctx.waitUntil(run.then((r) => console.log(`jobs ${controller.cron}`, JSON.stringify(r))));
}
