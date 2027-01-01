import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { productionProblems } from "../src/config-check";
import { prismaFor } from "../src/db";
import type { Env } from "../src/env";
import { isFakeMail } from "../src/mail";
import { sendNotificationMails, sendQueuedMail, type MailMessage } from "../src/notification-mails";
import { notify } from "../src/notifications";
import { consumeFailedJobs, consumeJobs, type JobMessage } from "../src/view-queue";
import { makeUser } from "./helpers";

// Step 3 of the audit, lot B: notification mails through Cloudflare Queues.

const db = () => prismaFor(env);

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

async function mailDue(title = "Retrait envoyé") {
  const { user } = await makeUser();
  await notify(env, user.id, { type: "WITHDRAWAL_UPDATED", title, body: "…" });
  const n = await db().notification.findFirstOrThrow({ where: { userId: user.id } });
  expect(n.emailDue).toBe(true);
  return { user, n };
}

function mailsLogged(run: () => Promise<unknown>) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  return run().then(() => {
    const mails = log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith("[mail]"));
    log.mockRestore();
    return mails;
  });
}

describe("notification mails through the queue", () => {
  beforeEach(async () => {
    await db().notification.updateMany({ data: { emailDue: false } });
  });

  it("claims the mails due, one message each; overlapping runs never take one twice", async () => {
    const due = [await mailDue(), await mailDue(), await mailDue()];
    const { queue, sent } = fakeQueue();
    const on = { ...env, JOBS_QUEUE: "on", JOBS: queue } as Env;
    const runs = await Promise.all([sendNotificationMails(on), sendNotificationMails(on)]);
    expect(runs[0] + runs[1]).toBe(3);
    expect((sent as MailMessage[]).map((m) => m.id).sort()).toEqual(due.map((d) => d.n.id).sort());
    expect(sent.every((m) => m.kind === "mail" && m.base === 0)).toBe(true);
    expect(await db().notification.count({ where: { emailDue: true } })).toBe(0);
    expect(await sendNotificationMails(on)).toBe(0);
  });

  it("gives the mails back to the cron when the queue refuses", async () => {
    const { n } = await mailDue();
    const on = { ...env, JOBS_QUEUE: "on", JOBS: fakeQueue(true).queue } as Env;
    await expect(sendNotificationMails(on)).rejects.toThrow("could not be put in the queue");
    expect((await db().notification.findUniqueOrThrow({ where: { id: n.id } })).emailDue).toBe(true);
  });

  it("sends the mail of a message and acks it; skips an old or unproven one", async () => {
    const { user, n } = await mailDue();
    const old = await mailDue("Ancien");
    await db().notification.update({ where: { id: old.n.id }, data: { createdAt: new Date(Date.now() - 7 * 3600_000) } });
    const unproven = await mailDue("Sans adresse prouvée");
    await db().user.update({ where: { id: unproven.user.id }, data: { emailVerifiedAt: null } });

    const { batch, outcome } = batchOf("viewzo-jobs", [n, old.n, unproven.n].map((x) => ({ kind: "mail", base: 0, id: x.id })));
    const mails = await mailsLogged(() => consumeJobs(batch, env));
    expect(mails).toEqual([`[mail] to ${user.email}: Retrait envoyé`]);
    expect(outcome.sort()).toEqual(["ack 0", "ack 1", "ack 2"]);
    expect(await sendQueuedMail(env, { kind: "mail", base: 0, id: "missing" })).toBe(false);
  });

  it("retries when the provider is down, then gives the mail back and tells the team", async () => {
    const { n } = await mailDue();
    await db().notification.update({ where: { id: n.id }, data: { emailDue: false } });
    const message: MailMessage = { kind: "mail", base: 0, id: n.id };
    const down = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("down"));
    const quiet = [vi.spyOn(console, "error").mockImplementation(() => {}), vi.spyOn(console, "warn").mockImplementation(() => {})];
    const { batch, outcome } = batchOf("viewzo-jobs", [message]);
    await consumeJobs(batch, { ...env, MAIL_PROVIDER: "cloudflare" } as never);
    down.mockRestore();
    quiet.forEach((q) => q.mockRestore());
    expect(outcome).toEqual(["retry 0"]);

    await env.DB.prepare(`DELETE FROM "OpsAlert" WHERE "key" = 'file viewzo-jobs mails'`).run();
    const failed = batchOf("viewzo-jobs-echecs", [message]);
    await consumeFailedJobs(failed.batch, env);
    expect(failed.outcome).toEqual(["ackAll"]);
    expect((await db().notification.findUniqueOrThrow({ where: { id: n.id } })).emailDue).toBe(true);
    const row = await env.DB.prepare(`SELECT "message" FROM "OpsAlert" WHERE "key" = 'file viewzo-jobs mails'`).first<{ message: string }>();
    expect(row?.message).toContain("1 mails");
  });

  it("only skips mails to simulated accounts of the beta's load test", () => {
    const beta = { ...env, FAKE_MAIL: "on" } as Env;
    expect(isFakeMail(beta, "a@loadtest.invalid")).toBe(true);
    expect(isFakeMail(beta, "a@viewzo.test")).toBe(false);
    expect(isFakeMail({ ...beta, ENVIRONMENT: "production" } as Env, "a@loadtest.invalid")).toBe(false);
    expect(isFakeMail(env as Env, "a@loadtest.invalid")).toBe(false);
    expect(productionProblems({ ...env, ENVIRONMENT: "production", FAKE_MAIL: "on" } as Env).join(" ")).toContain("FAKE_MAIL");
  });
});
