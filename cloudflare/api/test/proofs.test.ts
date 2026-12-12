import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { MAX_PROOF_BYTES } from "../src/proofs";
import { makeUser, tokenFor } from "./helpers";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);

async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function screenshot(token: string, id: string, bytes: Uint8Array, fields: Record<string, string> = { declaredViews: "1200" }) {
  const form = new FormData();
  form.append("file", new File([bytes], "capture.png", { type: "image/png" }));
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await SELF.fetch(`https://api.test/me/assignments/${id}/proofs`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "x-device-id": "phone-1" },
    body: form,
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** A creator holding an accepted TikTok task of an active, paid campaign. */
async function acceptedTask() {
  const db = prismaFor(env);
  const owner = await makeUser();
  const campaign = await db.campaign.create({
    data: {
      code: `VZ${Math.floor(Math.random() * 1e6)}`,
      advertiserId: owner.user.id,
      title: "Lancement",
      objective: "AWARENESS",
      package: "BASIC",
      contentCase: "READY",
      budget: 40_000,
      language: "fr",
      status: "ACTIVE",
      fundedAt: new Date(),
      startsAt: new Date(Date.now() - 60_000),
      endsAt: new Date(Date.now() + 7 * 86_400_000),
      countries: JSON.stringify(["TG"]),
      tasks: { create: { network: "TIKTOK", contentType: "PROVIDED_ASSETS", budget: 40_000, position: 0, creatorRatePer1000: 450 } },
    },
    include: { tasks: true },
  });
  const creator = await makeUser();
  const assignment = await db.taskAssignment.create({ data: { taskId: campaign.tasks[0].id, creatorId: creator.user.id } });
  return { token: await tokenFor(creator.email), assignment, creator };
}

describe("proofs", () => {
  beforeEach(async () => {
    await prismaFor(env).allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
  });

  it("takes the post link, checks its network and returns the assignment", async () => {
    const { token, assignment } = await acceptedTask();
    const wrong = await call("POST", `/me/assignments/${assignment.id}/submit`, token, { postUrl: "https://youtube.com/watch?v=1" });
    expect(wrong.body.message).toBe("Ce lien n'est pas une publication du bon réseau");
    const bad = await call("POST", `/me/assignments/${assignment.id}/submit`, token, { postUrl: "pas un lien" });
    expect(bad.body.message).toEqual(["postUrl must be a URL address"]);

    const ok = await call("POST", `/me/assignments/${assignment.id}/submit`, token, {
      postUrl: "https://www.tiktok.com/@ama/video/7300000000000000000",
    });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ id: assignment.id, status: "SUBMITTED", postUrl: expect.stringContaining("tiktok.com") });
    expect(ok.body.proofs).toEqual([expect.objectContaining({ kind: "LINK", fileUrl: null })]);
    expect(ok.body.capturePlan).not.toBeNull();

    const other = await makeUser();
    expect((await call("POST", `/me/assignments/${assignment.id}/submit`, await tokenFor(other.email), { postUrl: "https://tiktok.com/x" })).status).toBe(404);
  });

  it("stores screenshots in R2, records the views and serves them by signed link", async () => {
    const { token, assignment } = await acceptedTask();
    const sent = await screenshot(token, assignment.id, PNG);
    expect(sent.status).toBe(201);
    expect(sent.body).toEqual({ ok: true });

    const db = prismaFor(env);
    const proof = await db.postProof.findFirstOrThrow({ where: { assignmentId: assignment.id } });
    expect(proof).toMatchObject({ kind: "SCREENSHOT", declaredViews: 1200, deviceId: "phone-1", mimeType: "image/png" });
    expect(await db.viewSnapshot.count({ where: { proofId: proof.id, views: 1200, source: "CREATOR" } })).toBe(1);
    expect((await db.taskAssignment.findUniqueOrThrow({ where: { id: assignment.id } })).status).toBe("SUBMITTED");

    const mine = (await call("GET", "/me/assignments", token)).body[0];
    expect(mine.declaredViews).toBe(1200);
    const link = new URL(mine.proofs[0].fileUrl);
    const opened = await SELF.fetch(`https://api.test${link.pathname}${link.search}`);
    expect(opened.status).toBe(200);
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(PNG);
    const forged = await SELF.fetch(`https://api.test${link.pathname}?exp=${link.searchParams.get("exp")}&sig=AAAA`);
    expect(forged.status).toBe(401);
  });

  it("checks the screenshot and its fields like the backend", async () => {
    const { token, assignment } = await acceptedTask();
    expect((await screenshot(token, assignment.id, new TextEncoder().encode("<html>not an image</html>"))).body.message).toBe(
      "Envoie une image JPEG, PNG ou WebP",
    );
    expect((await screenshot(token, assignment.id, PNG, { declaredViews: "-1" })).body.message).toEqual([
      "declaredViews must not be less than 0",
    ]);
    expect((await screenshot(token, assignment.id, PNG, { declaredViews: "5", extra: "x" })).body.message).toEqual([
      "property extra should not exist",
    ]);
    const big = new Uint8Array(MAX_PROOF_BYTES + 1);
    big.set(PNG);
    expect((await screenshot(token, assignment.id, big)).status).toBe(413);
  });

  it("stops at 20 proofs, even with uploads at the same time, and after a refusal", async () => {
    const { token, assignment } = await acceptedTask();
    const db = prismaFor(env);
    await db.postProof.createMany({
      data: Array.from({ length: 18 }, () => ({ assignmentId: assignment.id, kind: "LINK" as const, url: "https://tiktok.com/x" })),
    });
    const results = await Promise.all([1, 2, 3].map(() => screenshot(token, assignment.id, PNG)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 400]);
    expect(await db.postProof.count({ where: { assignmentId: assignment.id } })).toBe(20);

    await db.taskAssignment.update({ where: { id: assignment.id }, data: { reviewStatus: "REJECTED" } });
    expect((await screenshot(token, assignment.id, PNG)).body.message).toBe("Publication refusée, envoi impossible");
  });

  it("puts a post to fix back in review and counts results", async () => {
    const { token, assignment } = await acceptedTask();
    const db = prismaFor(env);
    await db.taskAssignment.update({
      where: { id: assignment.id },
      data: { status: "SUBMITTED", submittedAt: new Date(), reviewStatus: "NEEDS_FIX", reviewReason: "Capture floue" },
    });
    await screenshot(token, assignment.id, PNG);
    expect(await db.taskAssignment.findUniqueOrThrow({ where: { id: assignment.id } })).toMatchObject({
      reviewStatus: "TO_REVIEW",
      reviewReason: null,
    });
    expect((await call("GET", "/me/results", token)).body).toEqual({
      validViews: 0,
      earned: 0,
      earnedThisMonth: 0,
      toReview: 1,
      needsFix: 0,
      validated: 0,
      rejected: 0,
      validationRate: null,
    });
  });
});
