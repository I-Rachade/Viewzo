import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import type { Env } from "../src/env";
import { notifier, type NotifyMessage } from "../src/notify-queue";
import { sendCaptureReminders } from "../src/post-jobs";
import { consumeFailedJobs, consumeJobs, type JobMessage } from "../src/view-queue";
import { makeUser } from "./helpers";

// Step 3 of the audit, lot C: reminders of the cron written through the queue.

const db = () => prismaFor(env);
const DAY = 86_400_000;

function fakeQueue(refuse = false) {
  const sent: JobMessage[] = [];
  const queue = {
    sendBatch: async (msgs: Iterable<MessageSendRequest<JobMessage>>) => {
      if (refuse) throw new Error("queue down");
      for (const m of msgs) sent.push(m.body);
    },
  } as unknown as Queue<JobMessage>;
  return { queue, sent };
}

function batchOf(queueName: string, bodies: JobMessage[]) {
  const outcome: string[] = [];
  const messages = bodies.map((body, i) => ({
    id: String(i),
    timestamp: new Date(),
    body,
    attempts: 1,
    ack: () => outcome.push(`ack ${i}`),
    retry: () => outcome.push(`retry ${i}`),
  }));
  const batch = { queue: queueName, messages, ackAll: () => outcome.push("ackAll") } as unknown as MessageBatch<JobMessage>;
  return { batch, outcome };
}

/** A post on YouTube sent 2 hours ago: its H+1 capture reminder is due. */
async function postDue() {
  const owner = await makeUser();
  const creator = await makeUser();
  const campaign = await db().campaign.create({
    data: {
      code: `VZ${Math.floor(Math.random() * 1e9)}`,
      advertiserId: owner.user.id,
      title: "Rappels",
      objective: "AWARENESS",
      package: "BASIC",
      contentCase: "READY",
      budget: 40_000,
      language: "fr",
      status: "ACTIVE",
      fundedAt: new Date(),
      startsAt: new Date(Date.now() - 3 * DAY),
      endsAt: new Date(Date.now() + 7 * DAY),
      countries: JSON.stringify(["TG"]),
      tasks: { create: { network: "YOUTUBE", contentType: "PROVIDED_ASSETS", budget: 40_000, position: 0, creatorRatePer1000: 450 } },
    },
    include: { tasks: true },
  });
  const post = await db().taskAssignment.create({
    data: {
      taskId: campaign.tasks[0].id,
      creatorId: creator.user.id,
      status: "SUBMITTED",
      submittedAt: new Date(Date.now() - 2 * 3600_000),
      postUrl: `https://www.youtube.com/watch?v=rappel${Math.floor(Math.random() * 1e6)}`,
    },
  });
  return { post, creatorId: creator.user.id, code: campaign.code };
}

const remindersOf = (userId: string) => db().notification.findMany({ where: { userId, type: "PROOF_REMINDER" } });

describe("reminders through the queue", () => {
  it("claims the reminder, puts it in the queue, and the consumer writes it once", async () => {
    const { post, creatorId, code } = await postDue();
    const { queue, sent } = fakeQueue();
    const on = { ...env, JOBS_QUEUE: "on", JOBS: queue } as Env;
    await sendCaptureReminders(on);
    const mine = (sent as NotifyMessage[]).filter((m) => m.userId === creatorId);
    expect(mine).toHaveLength(1);
    expect(mine[0].input.title).toBe(`Capture H+1 · #${code}`);
    expect((await db().taskAssignment.findUniqueOrThrow({ where: { id: post.id } })).captureRemindersSent).toBe(1);
    expect(await remindersOf(creatorId)).toHaveLength(0);

    // Delivered twice: one notification, with the id fixed at the claim.
    const { batch, outcome } = batchOf("viewzo-jobs", [mine[0], mine[0]]);
    await consumeJobs(batch, env);
    expect(outcome.sort()).toEqual(["ack 0", "ack 1"]);
    const rows = await remindersOf(creatorId);
    expect(rows.map((r) => r.id)).toEqual([mine[0].id]);

    // The next run finds nothing left to remind.
    await sendCaptureReminders(on);
    expect((sent as NotifyMessage[]).filter((m) => m.userId === creatorId)).toHaveLength(1);
  });

  it("writes the reminder at once when the queue refuses", async () => {
    const { creatorId } = await postDue();
    const on = { ...env, JOBS_QUEUE: "on", JOBS: fakeQueue(true).queue } as Env;
    const quiet = console.error;
    console.error = () => {};
    await sendCaptureReminders(on);
    console.error = quiet;
    expect(await remindersOf(creatorId)).toHaveLength(1);
  });

  it("writes at once without the switch", async () => {
    const { creatorId } = await postDue();
    const out = notifier(env as Env);
    await out.add(creatorId, { type: "PROOF_REMINDER", title: "Sans file", body: "…" });
    expect(await out.flush()).toBe(0);
    expect((await remindersOf(creatorId)).map((r) => r.title)).toEqual(["Sans file"]);
  });

  it("tells the team about reminders that failed every retry", async () => {
    await env.DB.prepare(`DELETE FROM "OpsAlert" WHERE "key" = 'file viewzo-jobs rappels'`).run();
    const message: NotifyMessage = { kind: "notify", id: "x", userId: "nobody", input: { type: "LIVE_REMINDER", title: "t", body: "b" } };
    const { batch, outcome } = batchOf("viewzo-jobs-echecs", [message]);
    await consumeFailedJobs(batch, env);
    expect(outcome).toEqual(["ackAll"]);
    const row = await env.DB.prepare(`SELECT "message" FROM "OpsAlert" WHERE "key" = 'file viewzo-jobs rappels'`).first<{ message: string }>();
    expect(row?.message).toContain("LIVE_REMINDER");
  });
});
