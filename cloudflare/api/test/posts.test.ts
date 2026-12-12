import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { makeUser, tokenFor } from "./helpers";

async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const db = () => prismaFor(env);

/** A funded, active campaign with one TikTok task and its submitted posts. */
async function campaignWithPosts(opts: { creators?: number; budget?: number; taskBudget?: number; level?: number } = {}) {
  const owner = await makeUser();
  const budget = opts.budget ?? 100_000;
  const campaign = await db().campaign.create({
    data: {
      code: `VZ${Math.floor(Math.random() * 1e9)}`,
      advertiserId: owner.user.id,
      title: "Lancement",
      objective: "AWARENESS",
      package: "BASIC",
      contentCase: "READY",
      budget,
      language: "fr",
      status: "ACTIVE",
      fundedAt: new Date(),
      startsAt: new Date(Date.now() - 60_000),
      endsAt: new Date(Date.now() + 7 * 86_400_000),
      countries: JSON.stringify(["TG"]),
      tasks: {
        create: {
          network: "TIKTOK",
          contentType: "PROVIDED_ASSETS",
          budget: opts.taskBudget ?? budget,
          position: 0,
          creatorRatePer1000: 450,
        },
      },
    },
    include: { tasks: true },
  });
  const posts = [];
  for (let i = 0; i < (opts.creators ?? 1); i++) {
    const creator = await makeUser({ level: opts.level ?? 2 });
    const post = await db().taskAssignment.create({
      data: {
        taskId: campaign.tasks[0].id,
        creatorId: creator.user.id,
        status: "SUBMITTED",
        submittedAt: new Date(),
        postUrl: "https://www.tiktok.com/@ama/video/1",
      },
    });
    posts.push({ post, creator, token: await tokenFor(creator.email) });
  }
  const moderator = await makeUser({ staffRole: "MODERATOR" });
  return { campaign, posts, owner, ownerToken: await tokenFor(owner.email), mod: await tokenFor(moderator.email) };
}

const review = (token: string, id: string, body: Record<string, unknown>) => call("POST", `/staff/posts/${id}/review`, token, body);

async function earnings(assignmentId: string) {
  return db().transaction.findMany({ where: { assignmentId, type: "EARNING" }, orderBy: { createdAt: "asc" } });
}

describe("post review and earnings", () => {
  it("pays validated views once, even with two moderators at the same time", async () => {
    const { campaign, posts, mod } = await campaignWithPosts();
    const id = posts[0].post.id;
    const results = await Promise.all([review(mod, id, { decision: "VALIDATE", views: 2000 }), review(mod, id, { decision: "VALIDATE", views: 2000 })]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const tx = await earnings(id);
    expect(tx.map((t) => t.amount)).toEqual([900]);
    expect(await db().taskAssignment.findUniqueOrThrow({ where: { id } })).toMatchObject({ validViews: 2000, earned: 900, reviewStatus: "VALIDATED" });
    expect((await db().campaign.findUniqueOrThrow({ where: { id: campaign.id } })).spent).toBe(2000);

    // More views later: only the difference is paid.
    const more = await review(mod, id, { decision: "VALIDATE", views: 3000 });
    expect(more.body).toMatchObject({ validViews: 3000, earned: 1350, reviewStatus: "VALIDATED" });
    expect((await earnings(id)).map((t) => t.amount)).toEqual([900, 450]);
    expect((await review(mod, id, { decision: "VALIDATE", views: 100 })).body.message).toBe("Déjà 3000 vues validées pour cette publication");
    // The second click of the pair still logs its (unchanged) reading, as the backend does.
    expect(await db().postReview.count({ where: { assignmentId: id, action: "VIEWS" } })).toBe(3);
    expect(await db().auditLog.count({ where: { entityId: id, action: "POST_VIEWS" } })).toBe(3);
  });

  it("records views from the wallet screen too", async () => {
    const { posts, mod } = await campaignWithPosts();
    const id = posts[0].post.id;
    const res = await call("POST", `/staff/assignments/${id}/views`, mod, { totalViews: 2000 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id, validViews: 2000, earned: 900, unpaidViews: 0 });
    expect((await call("POST", `/staff/assignments/${id}/views`, mod, { totalViews: -1 })).body.message).toEqual([
      "totalViews must not be less than 0",
    ]);
  });

  it("never spends more than the task budget across creators", async () => {
    const { campaign, posts, mod } = await campaignWithPosts({ creators: 2, taskBudget: 3000 });
    await Promise.all(posts.map((p) => review(mod, p.post.id, { decision: "VALIDATE", views: 2000 })));
    const rows = await db().taskAssignment.findMany({ where: { taskId: campaign.tasks[0].id } });
    expect(rows.reduce((s, r) => s + r.validViews, 0)).toBe(3000);
    expect((await db().campaign.findUniqueOrThrow({ where: { id: campaign.id } })).spent).toBe(3000);
    const paid = await db().transaction.aggregate({ where: { campaignId: campaign.id, type: "EARNING" }, _sum: { amount: true } });
    expect(paid._sum.amount).toBe(rows.reduce((s, r) => s + r.earned, 0));
  });

  it("caps level 1 creators and asks a reason to fix or refuse", async () => {
    const { posts, mod } = await campaignWithPosts({ level: 1 });
    const id = posts[0].post.id;
    // 30 000 views would pay 13 500; level 1 stops at 10 000.
    expect((await review(mod, id, { decision: "VALIDATE", views: 30_000 })).body.earned).toBe(10_000);
    expect((await review(mod, id, { decision: "NEEDS_FIX" })).body.message).toEqual([
      "reason must be a string",
      "reason must be shorter than or equal to 500 characters",
    ]);
    expect((await review(mod, id, { decision: "NEEDS_FIX", reason: "  " })).body.message).toBe("Indique la raison");
    const fix = await review(mod, id, { decision: "NEEDS_FIX", reason: "Capture floue" });
    expect(fix.body).toMatchObject({ reviewStatus: "NEEDS_FIX", reviewReason: "Capture floue" });
  });

  it("takes back held earnings and the campaign cost when a post is refused", async () => {
    const { campaign, posts, mod } = await campaignWithPosts();
    const id = posts[0].post.id;
    await review(mod, id, { decision: "VALIDATE", views: 2000 });
    const rejected = await review(mod, id, { decision: "REJECT", reason: "Faux compte" });
    expect(rejected.status).toBe(200);
    expect(rejected.body).toMatchObject({ reviewStatus: "REJECTED", validViews: 0, earned: 0 });
    expect((await earnings(id)).map((t) => t.status)).toEqual(["CANCELLED"]);
    expect((await db().campaign.findUniqueOrThrow({ where: { id: campaign.id } })).spent).toBe(0);
    // A refused post can be validated again (re-opened).
    expect((await review(mod, id, { decision: "VALIDATE", views: 1000 })).body).toMatchObject({ reviewStatus: "VALIDATED", earned: 450 });
  });

  it("refuses to take back earnings the creator can already withdraw", async () => {
    const { posts, mod } = await campaignWithPosts();
    const id = posts[0].post.id;
    await review(mod, id, { decision: "VALIDATE", views: 2000 });
    await db().transaction.updateMany({ where: { assignmentId: id }, data: { availableAt: new Date(Date.now() - 1000) } });
    const res = await review(mod, id, { decision: "REJECT", reason: "Trop tard" });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("Gains déjà disponibles pour le créateur, refus impossible");
    expect((await db().taskAssignment.findUniqueOrThrow({ where: { id } })).reviewStatus).toBe("VALIDATED");
  });

  it("checks validated posts at 30 days once, taking back only what is still held", async () => {
    const { posts, mod } = await campaignWithPosts();
    const id = posts[0].post.id;
    await review(mod, id, { decision: "VALIDATE", views: 2000 });
    await review(mod, id, { decision: "VALIDATE", views: 4000 });
    // The first earning (900) is free to withdraw, the second (900) still held.
    const [first] = await earnings(id);
    await db().transaction.update({ where: { id: first.id }, data: { availableAt: new Date(Date.now() - 1000) } });
    await db().taskAssignment.update({ where: { id }, data: { submittedAt: new Date(Date.now() - 31 * 86_400_000) } });

    const queue = await call("GET", "/staff/posts?status=ONLINE_CHECK", mod);
    expect(queue.body.items.map((i: { id: string }) => i.id)).toContain(id);
    const removed = () => review(mod, id, { decision: "REMOVED", reason: "Supprimée" });
    const results = await Promise.all([removed(), removed()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    const ok = results.find((r) => r.status === 200)!.body;
    expect(ok).toMatchObject({ reviewStatus: "REJECTED", stillOnline: false, earned: 900, validViews: 2000 });
    expect((await earnings(id)).map((t) => t.status)).toEqual(["COMPLETED", "CANCELLED"]);
  });

  it("shows a post file and a creator file to the team", async () => {
    const { posts, mod } = await campaignWithPosts();
    const id = posts[0].post.id;
    const file = await call("GET", `/staff/posts/${id}`, mod);
    expect(file.body).toMatchObject({ id, reviewStatus: "TO_REVIEW", campaign: { mandatoryElements: [] }, timeline: [{ label: "Tâche acceptée" }] });
    const list = await call("GET", "/staff/posts", mod);
    expect(list.body.items.map((i: { id: string }) => i.id)).toContain(id);
    expect((await call("GET", "/staff/posts?status=NOPE", mod)).status).toBe(400);
    const creator = await call("GET", `/staff/creators/${posts[0].creator.user.id}`, mod);
    expect(creator.body).toMatchObject({ id: posts[0].creator.user.id, earned: 0, posts: [{ id }] });
  });
});

describe("disputes", () => {
  it("freezes earnings while open, once per side, and releases them on KEEP", async () => {
    const { posts, mod, ownerToken } = await campaignWithPosts();
    const { post, token } = posts[0];
    expect((await call("POST", `/me/posts/${post.id}/disputes`, token, { reason: "Pas assez de vues" })).body.message).toBe(
      "Seul un refus ou un nombre de vues validé peut être contesté",
    );
    await review(mod, post.id, { decision: "VALIDATE", views: 2000 });
    const open = () => call("POST", `/me/posts/${post.id}/disputes`, token, { reason: "Pas assez de vues" });
    const results = await Promise.all([open(), open()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const dispute = results.find((r) => r.status === 201)!.body;
    expect(dispute).toMatchObject({ side: "CREATOR", status: "OPEN" });
    expect((await earnings(post.id)).every((t) => t.frozen)).toBe(true);
    expect((await call("POST", `/me/posts/${post.id}/disputes`, ownerToken, { reason: "Faux compte" })).status).toBe(409);

    const queue = await call("GET", "/staff/disputes", mod);
    expect(queue.body.items.find((i: { id: string }) => i.id === dispute.id)).toMatchObject({ overdue: false, post: { id: post.id } });
    const decide = () => call("POST", `/staff/disputes/${dispute.id}/decide`, mod, { outcome: "KEEP", reason: "Vues confirmées" });
    const decided = await Promise.all([decide(), decide()]);
    expect(decided.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await earnings(post.id)).every((t) => !t.frozen)).toBe(true);
    // The creator already contested; the advertiser still can.
    expect((await call("POST", `/me/posts/${post.id}/disputes`, token, { reason: "Encore" })).body.message).toBe(
      "Tu as déjà contesté cette publication",
    );
  });

  it("corrects the views, or refuses the post, from a dispute", async () => {
    const { posts, mod, ownerToken } = await campaignWithPosts();
    const { post } = posts[0];
    await review(mod, post.id, { decision: "VALIDATE", views: 2000 });
    const dispute = (await call("POST", `/me/posts/${post.id}/disputes`, ownerToken, { reason: "Vues achetées" })).body;
    expect(dispute.side).toBe("ADVERTISER");
    const missing = await call("POST", `/staff/disputes/${dispute.id}/decide`, mod, { outcome: "SET_VIEWS", reason: "Recompté" });
    expect(missing.body.message).toEqual(["views must be an integer number", "views must not be less than 0", "views must not be greater than 1000000000"]);

    const rejected = await call("POST", `/staff/disputes/${dispute.id}/decide`, mod, { outcome: "REJECT_POST", reason: "Vues achetées" });
    expect(rejected.body).toMatchObject({ status: "RESOLVED", outcome: "REJECT_POST" });
    expect(await db().taskAssignment.findUniqueOrThrow({ where: { id: post.id } })).toMatchObject({ reviewStatus: "REJECTED", earned: 0 });
    expect((await earnings(post.id)).map((t) => t.status)).toEqual(["CANCELLED"]);

    const other = await campaignWithPosts();
    await review(other.mod, other.posts[0].post.id, { decision: "VALIDATE", views: 2000 });
    const d2 = (await call("POST", `/me/posts/${other.posts[0].post.id}/disputes`, other.posts[0].token, { reason: "Il en manque" })).body;
    const set = await call("POST", `/staff/disputes/${d2.id}/decide`, other.mod, { outcome: "SET_VIEWS", reason: "Recompté", views: 3000 });
    expect(set.body.outcome).toBe("SET_VIEWS");
    const tx = await earnings(other.posts[0].post.id);
    expect(tx.map((t) => [t.amount, t.frozen])).toEqual([
      [900, false],
      [450, false],
    ]);
  });
});
