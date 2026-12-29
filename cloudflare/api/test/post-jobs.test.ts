import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { closeDueCampaigns, fetchViews, sendCaptureReminders } from "../src/post-jobs";
import type { ViewCounter } from "../src/view-counters";
import { makeUser, tokenFor } from "./helpers";

const db = () => prismaFor(env);
const DAY = 86_400_000;

async function campaignWithPost(opts: { endsAt?: Date; budget?: number; spent?: number } = {}) {
  const owner = await makeUser();
  const campaign = await db().campaign.create({
    data: {
      code: `VZ${Math.floor(Math.random() * 1e9)}`,
      advertiserId: owner.user.id,
      title: "Lancement",
      objective: "AWARENESS",
      package: "BASIC",
      contentCase: "READY",
      budget: opts.budget ?? 40_000,
      spent: opts.spent ?? 0,
      language: "fr",
      status: "ACTIVE",
      fundedAt: new Date(),
      startsAt: new Date(Date.now() - 3 * DAY),
      endsAt: opts.endsAt ?? new Date(Date.now() + 7 * DAY),
      countries: JSON.stringify(["TG"]),
      tasks: { create: { network: "YOUTUBE", contentType: "PROVIDED_ASSETS", budget: opts.budget ?? 40_000, position: 0, creatorRatePer1000: 450 } },
    },
    include: { tasks: true },
  });
  const creator = await makeUser();
  const post = await db().taskAssignment.create({
    data: {
      taskId: campaign.tasks[0].id,
      creatorId: creator.user.id,
      status: "SUBMITTED",
      submittedAt: new Date(Date.now() - 2 * 3600_000),
      postUrl: "https://www.youtube.com/watch?v=abcdefghijk",
    },
  });
  return { owner, campaign, creator, post };
}

describe("campaign report", () => {
  it("shows validated views, groups and the gallery to the owner only", async () => {
    const { owner, campaign, post } = await campaignWithPost();
    await db().taskAssignment.update({ where: { id: post.id }, data: { reviewStatus: "VALIDATED", validViews: 2000, earned: 900 } });
    await db().viewSnapshot.create({ data: { assignmentId: post.id, views: 2000, source: "STAFF" } });
    await db().campaign.update({ where: { id: campaign.id }, data: { spent: 2000 } });
    const token = await tokenFor(owner.email);
    const res = await SELF.fetch(`https://api.test/me/campaigns/${campaign.id}/report`, { headers: { authorization: `Bearer ${token}` } });
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      verifiedViews: 2000,
      costPer1000: 1000,
      posts: { total: 1, validated: 1, toReview: 0, rejected: 0 },
      byNetwork: [{ network: "YOUTUBE", views: 2000, posts: 1 }],
      byCountry: [{ country: "TG", views: 2000, posts: 1 }],
      gallery: [{ id: post.id, views: 2000, imageUrl: null, dispute: null }],
    });
    expect(body.daily.at(-1).views).toBe(2000);
    const other = await makeUser();
    const hidden = await SELF.fetch(`https://api.test/me/campaigns/${campaign.id}/report`, {
      headers: { authorization: `Bearer ${await tokenFor(other.email)}` },
    });
    expect(hidden.status).toBe(404);
  });

  it("never shows a creator's WhatsApp number", async () => {
    const { owner, campaign, creator, post } = await campaignWithPost();
    await db().campaignTask.update({ where: { id: campaign.tasks[0].id }, data: { network: "WHATSAPP_STATUS" } });
    await db().socialAccount.create({
      data: {
        userId: creator.user.id,
        network: "WHATSAPP_STATUS",
        handle: "+22890123456",
        handleKey: "+22890123456",
        verificationCode: "VZ-ABCDEF",
        status: "ELIGIBLE",
      },
    });
    await db().taskAssignment.update({ where: { id: post.id }, data: { reviewStatus: "VALIDATED", validViews: 2000, earned: 900 } });
    const res = await SELF.fetch(`https://api.test/me/campaigns/${campaign.id}/report`, {
      headers: { authorization: `Bearer ${await tokenFor(owner.email)}` },
    });
    const text = await res.text();
    expect(JSON.parse(text).gallery).toMatchObject([{ network: "WHATSAPP_STATUS", handle: null }]);
    expect(text).not.toContain("90123456");
  });
});

describe("post jobs", () => {
  it("closes an ended campaign once and gives back what is left", async () => {
    const { owner, campaign } = await campaignWithPost({ endsAt: new Date(Date.now() - 3 * DAY), spent: 15_000 });
    // The only post is still waiting: the campaign stays open.
    expect(await closeDueCampaigns(env)).toBe(0);
    await db().taskAssignment.updateMany({ where: { task: { campaignId: campaign.id } }, data: { reviewStatus: "VALIDATED" } });
    const runs = await Promise.all([closeDueCampaigns(env), closeDueCampaigns(env)]);
    expect(runs.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(1);
    const after = await db().campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(after).toMatchObject({ status: "COMPLETED", refunded: 25_000 });
    const refunds = await db().transaction.findMany({ where: { campaignId: campaign.id, type: "REFUND" } });
    expect(refunds.map((r) => [r.userId, r.amount])).toEqual([[owner.user.id, 25_000]]);
    expect(await db().auditLog.count({ where: { entityId: campaign.id, action: "campaign.complete" } })).toBe(1);
  });

  it("sends each dated screenshot reminder once", async () => {
    const { creator, post } = await campaignWithPost();
    // Two runs at once (other tests' posts may get theirs too).
    await Promise.all([sendCaptureReminders(env), sendCaptureReminders(env)]);
    expect((await db().taskAssignment.findUniqueOrThrow({ where: { id: post.id } })).captureRemindersSent).toBe(1);
    expect(await db().notification.count({ where: { userId: creator.user.id, type: "PROOF_REMINDER" } })).toBe(1);
  });

  it("records view counts read from the platforms, at most hourly", async () => {
    const { post } = await campaignWithPost();
    const counter: ViewCounter = {
      network: "YOUTUBE",
      enabled: true,
      count: async (posts) => new Map(posts.filter((p) => p.assignmentId === post.id).map((p) => [p.assignmentId, 1234])),
    };
    expect(await fetchViews(env, new Date(), [counter])).toBe(1);
    expect(await fetchViews(env, new Date(), [counter])).toBe(0);
    const snap = await db().viewSnapshot.findFirstOrThrow({ where: { assignmentId: post.id, source: "API" } });
    expect(snap.views).toBe(1234);
  });
});
