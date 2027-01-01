import { randomUUID } from "node:crypto";
import { report } from "./alerts";
import { connectionsFor } from "./connections";
import { dbDate } from "./db";
import type { Env } from "./env";
import { readCampaignProof, type FraudMessage } from "./fraud-reading";
import { giveBackFailedMails, sendQueuedMail, type MailMessage } from "./notification-mails";
import { deliverNotification, type NotifyMessage } from "./notify-queue";
import { refreshRisk } from "./proofs";
import { viewCounters, type PostRef, type ViewCounter } from "./view-counters";

// Step 3 of the audit: view counts through Cloudflare Queues. The cron of
// every 10 minutes only picks the posts due and claims them; the reading is
// done by queue consumers, many at once, with retries and a queue for what
// keeps failing (viewzo-jobs-echecs, which alerts the team).
//
// JOBS_QUEUE=on with a JOBS binding turns it on; otherwise fetchViews reads
// the views itself, as before (src/post-jobs.ts).

/** Posts in one message: one consumer call reads them one after the other. */
export const POSTS_PER_MESSAGE = 20;
/** sendBatch takes at most 100 messages and 256 KB in all: we stay well under both. */
const MESSAGES_PER_SEND = 100;
const BYTES_PER_SEND = 200_000;

export interface ViewsMessage {
  kind: "views";
  network: string;
  /** When the cron claimed the posts: the snapshot's time, so a message delivered twice writes once. */
  takenAt: string;
  posts: PostRef[];
}

export type JobMessage = ViewsMessage | MailMessage | NotifyMessage | FraudMessage;

export const queueOn = (env: Env): env is Env & { JOBS: Queue<JobMessage> } => env.JOBS_QUEUE === "on" && !!env.JOBS;

/** Messages of at most 20 posts of one network. */
export function viewMessages(posts: (PostRef & { network: string })[], takenAt: Date): ViewsMessage[] {
  const byNetwork = new Map<string, PostRef[]>();
  for (const { network, ...post } of posts) {
    const list = byNetwork.get(network) ?? [];
    list.push(post);
    byNetwork.set(network, list);
  }
  const messages: ViewsMessage[] = [];
  for (const [network, list] of byNetwork) {
    for (let i = 0; i < list.length; i += POSTS_PER_MESSAGE) {
      messages.push({ kind: "views", network, takenAt: takenAt.toISOString(), posts: list.slice(i, i + POSTS_PER_MESSAGE) });
    }
  }
  return messages;
}

/** Groups of messages that each fit in one sendBatch call. */
export function sendGroups(messages: ViewsMessage[]) {
  const groups: ViewsMessage[][] = [];
  let group: ViewsMessage[] = [];
  let bytes = 0;
  for (const m of messages) {
    const size = JSON.stringify(m).length + 100;
    if (group.length && (group.length >= MESSAGES_PER_SEND || bytes + size > BYTES_PER_SEND)) {
      groups.push(group);
      group = [];
      bytes = 0;
    }
    group.push(m);
    bytes += size;
  }
  if (group.length) groups.push(group);
  return groups;
}

/**
 * Sends the messages; returns the posts of the messages that could not be
 * sent (empty when all went), so the caller gives their claim back.
 */
export async function sendViewMessages(queue: Queue<JobMessage>, messages: ViewsMessage[]) {
  const groups = sendGroups(messages);
  for (const [i, group] of groups.entries()) {
    try {
      await queue.sendBatch(group.map((body) => ({ body })));
    } catch (e) {
      console.error(`jobs: sending views failed: ${(e as Error).message}`);
      return groups.slice(i).flat().flatMap((m) => m.posts.map((p) => p.assignmentId));
    }
  }
  return [];
}

/**
 * One snapshot per post and per claim: INSERT only if the same post has no
 * snapshot from the API at that exact time yet. Queues delivers at least once,
 * so a message may come twice; the second one writes nothing.
 */
function snapshotStatement(env: Env, assignmentId: string, views: number, takenAt: string) {
  const at = dbDate(new Date(takenAt));
  return env.DB.prepare(
    `INSERT INTO "ViewSnapshot" ("id", "assignmentId", "views", "source", "takenAt")
     SELECT ?1, ?2, ?3, 'API', ?4
     WHERE NOT EXISTS (SELECT 1 FROM "ViewSnapshot" WHERE "assignmentId" = ?2 AND "source" = 'API' AND "takenAt" = ?4)`,
  ).bind(randomUUID(), assignmentId, views, at);
}

/** Reads one message's posts and records their views. Throws to have it retried. */
export async function readViews(env: Env, message: ViewsMessage, counters?: ViewCounter[]) {
  const all = counters ?? viewCounters(env, connectionsFor(env));
  const counter = all.find((c) => c.network === message.network && c.enabled);
  // The network was switched off since the claim: nothing to read.
  if (!counter) return 0;
  const counts = await counter.count(message.posts);
  if (!counts.size) return 0;
  const results = await env.DB.batch([...counts].map(([id, views]) => snapshotStatement(env, id, views, message.takenAt)));
  let written = 0;
  for (const [i, [assignmentId]] of [...counts].entries()) {
    if (!results[i].meta.changes) continue;
    written++;
    await refreshRisk(env, assignmentId);
  }
  return written;
}

/** The consumer of viewzo-jobs: each message alone, retried later if it fails. */
export async function consumeJobs(batch: MessageBatch<JobMessage>, env: Env) {
  await Promise.all(
    batch.messages.map(async (msg) => {
      try {
        if (msg.body.kind === "views") await readViews(env, msg.body);
        else if (msg.body.kind === "mail") await sendQueuedMail(env, msg.body);
        else if (msg.body.kind === "notify") await deliverNotification(env, msg.body);
        else if (msg.body.kind === "fraud-read") await readCampaignProof(env, msg.body.proofId);
        msg.ack();
      } catch (e) {
        console.warn(`jobs ${msg.body.kind} (attempt ${msg.attempts}): ${(e as Error).message}`);
        // 30 s, 2 min, 8 min: the network's API gets time to come back.
        msg.retry({ delaySeconds: 30 * 4 ** Math.min(msg.attempts - 1, 2) });
      }
    }),
  );
}

/**
 * viewzo-jobs-echecs: messages that failed every retry. The team hears of it;
 * the posts are read again within the hour, the mails go back to the cron;
 * a reminder is lost, the team sees how many.
 */
export async function consumeFailedJobs(batch: MessageBatch<JobMessage>, env: Env) {
  const views = batch.messages.flatMap((m) => (m.body.kind === "views" ? [m.body] : []));
  const mails = batch.messages.flatMap((m) => (m.body.kind === "mail" ? [m.body] : []));
  if (views.length) {
    const posts = views.reduce((n, v) => n + v.posts.length, 0);
    const networks = [...new Set(views.map((v) => v.network))];
    await report(env, "file viewzo-jobs", `${posts} publications non relues après 3 essais (${networks.join(", ")})`);
  }
  const notes = batch.messages.flatMap((m) => (m.body.kind === "notify" ? [m.body] : []));
  if (notes.length) {
    const titles = [...new Set(notes.map((n) => n.input.type))];
    await report(env, "file viewzo-jobs rappels", `${notes.length} rappels non écrits après 3 essais (${titles.join(", ")})`);
  }
  const reads = batch.messages.filter((m) => m.body.kind === "fraud-read").length;
  if (reads) {
    // Those captures stay unread by the AI: the team checks them by hand, as before.
    await report(env, "file viewzo-jobs lecture IA", `${reads} captures non lues par l’IA après 3 essais`);
  }
  if (mails.length) {
    await giveBackFailedMails(env, mails);
    await report(env, "file viewzo-jobs mails", `${mails.length} mails non envoyés après 3 essais, remis en attente`);
  }
  batch.ackAll();
}
