import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { productionProblems } from "../src/config-check";
import { prismaFor } from "../src/db";
import type { Env } from "../src/env";
import { fetchViews } from "../src/post-jobs";
import type { ViewCounter } from "../src/view-counters";
import { consumeFailedJobs, consumeJobs, readViews, sendGroups, sendViewMessages, viewMessages, type JobMessage, type ViewsMessage } from "../src/view-queue";
import { makeUser } from "./helpers";

// Step 3 of the audit: view counts through Cloudflare Queues.

const db = () => prismaFor(env);
const DAY = 86_400_000;

async function campaignWithPosts(network: "YOUTUBE" | "TELEGRAM", n: number, url: (i: number) => string) {
  const owner = await makeUser();
  const campaign = await db().campaign.create({
    data: {
      code: `VZ${Math.floor(Math.random() * 1e9)}`,
      advertiserId: owner.user.id,
      title: "File",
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
      tasks: { create: { network, contentType: "PROVIDED_ASSETS", budget: 40_000, position: 0, creatorRatePer1000: 450 } },
    },
    include: { tasks: true },
  });
  const posts = [];
  for (let i = 0; i < n; i++) {
    const creator = await makeUser();
    posts.push(
      await db().taskAssignment.create({
        data: {
          taskId: campaign.tasks[0].id,
          creatorId: creator.user.id,
          status: "SUBMITTED",
          submittedAt: new Date(Date.now() - 2 * 3600_000),
          postUrl: url(i),
        },
      }),
    );
  }
  return posts;
}

/** A queue that keeps what it is sent. */
function fakeQueue() {
  const sent: JobMessage[] = [];
  const queue = {
    send: async (body: JobMessage) => void sent.push(body),
    sendBatch: async (msgs: Iterable<MessageSendRequest<JobMessage>>) => {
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
  const batch = {
    queue: queueName,
    messages,
    ackAll: () => outcome.push("ackAll"),
    retryAll: () => outcome.push("retryAll"),
  } as unknown as MessageBatch<JobMessage>;
  return { batch, outcome };
}

describe("view counts through the queue", () => {
  it("claims the posts due and sends them by 20; the next run sends nothing", async () => {
    const posts = await campaignWithPosts("YOUTUBE", 23, (i) => `https://www.youtube.com/watch?v=queue${String(i).padStart(6, "0")}`);
    const ids = new Set(posts.map((p) => p.id));
    const { queue, sent } = fakeQueue();
    const on = { ...env, JOBS_QUEUE: "on", JOBS: queue } as Env;
    const counter: ViewCounter = { network: "YOUTUBE", enabled: true, count: async () => new Map() };

    await fetchViews(on, new Date(), [counter]);
    const mine = (sent as ViewsMessage[]).map((m) => m.posts.filter((p) => ids.has(p.assignmentId))).filter((l) => l.length);
    expect(mine.flat()).toHaveLength(23);
    expect(Math.max(...(sent as ViewsMessage[]).map((m) => m.posts.length))).toBeLessThanOrEqual(20);
    // Claimed: the posts wait an hour before being sent again.
    const claimed = await db().taskAssignment.findMany({ where: { id: { in: [...ids] } } });
    expect(claimed.every((a) => a.viewsFetchedAt)).toBe(true);

    sent.length = 0;
    await fetchViews(on, new Date(), [counter]);
    expect((sent as ViewsMessage[]).flatMap((m) => m.posts).filter((p) => ids.has(p.assignmentId))).toHaveLength(0);
  });

  it("writes one snapshot even when a message comes twice", async () => {
    const [post] = await campaignWithPosts("YOUTUBE", 1, () => "https://www.youtube.com/watch?v=twice000001");
    const [message] = viewMessages([{ assignmentId: post.id, creatorId: post.creatorId, url: post.postUrl!, network: "YOUTUBE" }], new Date());
    const counter: ViewCounter = { network: "YOUTUBE", enabled: true, count: async () => new Map([[post.id, 4321]]) };
    expect(await readViews(env, message, [counter])).toBe(1);
    expect(await readViews(env, message, [counter])).toBe(0);
    const snaps = await db().viewSnapshot.findMany({ where: { assignmentId: post.id, source: "API" } });
    expect(snaps.map((s) => s.views)).toEqual([4321]);
  });

  it("acks what was read and retries what failed", async () => {
    const [good] = await campaignWithPosts("TELEGRAM", 1, () => "https://loadtest.invalid/p/1");
    const fake = { ...env, FAKE_VIEW_COUNTER: "on" } as Env;
    const now = new Date();
    const ok = viewMessages([{ assignmentId: good.id, creatorId: good.creatorId, url: good.postUrl!, network: "TELEGRAM" }], now)[0];
    // A link that is not a URL makes the counter throw.
    const broken: ViewsMessage = { ...ok, posts: [{ ...ok.posts[0], url: "not a link" }] };
    const { batch, outcome } = batchOf("viewzo-beta-jobs", [ok, broken]);
    await consumeJobs(batch, fake);
    expect(outcome.sort()).toEqual(["ack 0", "retry 1"]);
    expect(await db().viewSnapshot.count({ where: { assignmentId: good.id, source: "API" } })).toBe(1);
  });

  it("tells the team about what failed every retry", async () => {
    await env.DB.prepare(`DELETE FROM "OpsAlert" WHERE "key" = 'file viewzo-jobs'`).run();
    const message: ViewsMessage = { kind: "views", network: "TIKTOK", takenAt: new Date().toISOString(), posts: [] };
    const { batch, outcome } = batchOf("viewzo-beta-jobs-echecs", [message, message]);
    await consumeFailedJobs(batch, env);
    expect(outcome).toEqual(["ackAll"]);
    const row = await env.DB.prepare(`SELECT "message" FROM "OpsAlert" WHERE "key" = 'file viewzo-jobs'`).first<{ message: string }>();
    expect(row?.message).toContain("TIKTOK");
  });

  it("keeps every sendBatch under 100 messages and 256 KB", () => {
    const posts = Array.from({ length: 10_000 }, (_, i) => ({
      assignmentId: crypto.randomUUID().replaceAll("-", ""),
      creatorId: crypto.randomUUID(),
      url: `https://loadtest.invalid/p/${crypto.randomUUID()}-${i}`,
      network: "TELEGRAM",
    }));
    const groups = sendGroups(viewMessages(posts, new Date()));
    expect(groups.flat().flatMap((m) => m.posts)).toHaveLength(10_000);
    for (const g of groups) {
      expect(g.length).toBeLessThanOrEqual(100);
      expect(g.reduce((n, m) => n + JSON.stringify(m).length + 100, 0)).toBeLessThan(256_000);
    }
  });

  it("gives the claim back when the queue refuses", async () => {
    const [post] = await campaignWithPosts("YOUTUBE", 1, () => "https://www.youtube.com/watch?v=refused0001");
    const refusing = { sendBatch: async () => { throw new Error("queue down"); } } as unknown as Queue<JobMessage>;
    const on = { ...env, JOBS_QUEUE: "on", JOBS: refusing } as Env;
    const counter: ViewCounter = { network: "YOUTUBE", enabled: true, count: async () => new Map() };
    await expect(fetchViews(on, new Date(), [counter])).rejects.toThrow("could not be put in the queue");
    expect((await db().taskAssignment.findUniqueOrThrow({ where: { id: post.id } })).viewsFetchedAt).toBeNull();
    expect(await sendViewMessages(refusing, [])).toEqual([]);
  });

  it("never makes up views in production", () => {
    const prod = { ...env, ENVIRONMENT: "production", FAKE_VIEW_COUNTER: "on" } as Env;
    expect(productionProblems(prod).join(" ")).toContain("FAKE_VIEW_COUNTER");
  });
});
