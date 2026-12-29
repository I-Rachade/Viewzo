import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import type { CampaignPackage, ContentType, SocialNetwork } from "../src/generated/prisma/client";
import { makeUser, tokenFor } from "./helpers";

const DAY = 86_400_000;

async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** A paid campaign open now, with one task. */
async function openCampaign(
  contentType: ContentType,
  extra: { package?: CampaignPackage; faceRequired?: boolean; network?: SocialNetwork } = {},
) {
  const { user } = await makeUser();
  return prismaFor(env).campaign.create({
    data: {
      advertiserId: user.id,
      code: `VZ${Math.floor(Math.random() * 1e9)}`,
      title: `Campagne ${contentType}`,
      objective: "AWARENESS",
      countries: '["TG"]',
      cities: "[]",
      startsAt: new Date(Date.now() - DAY),
      endsAt: new Date(Date.now() + 7 * DAY),
      package: extra.package ?? "BASIC",
      budget: 40_000,
      status: "ACTIVE",
      fundedAt: new Date(),
      contentCase: "READY",
      assetUrls: "[]",
      keyMessage: "Nouveau",
      language: "fr",
      faceRequired: extra.faceRequired ?? false,
      mandatoryElements: "[]",
      forbiddenElements: "[]",
      examples: "[]",
      tasks: {
        create: { network: extra.network ?? "TIKTOK", contentType, budget: 40_000, creatorRatePer1000: 450, position: 0 },
      },
    },
    include: { tasks: true },
  });
}

async function creator(level = 1) {
  const { user, email } = await makeUser({ level });
  return { user, token: await tokenFor(email) };
}

const find = (list: { id: string }[], campaign: { tasks: { id: string }[] }) =>
  list.find((t) => t.id === campaign.tasks[0].id);

describe("creator space", () => {
  beforeEach(async () => {
    await prismaFor(env).allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
  });

  it("shows provided-file tasks to someone who has not filled in their skills", async () => {
    const campaign = await openCampaign("PROVIDED_ASSETS");
    const { token } = await creator();
    expect(find((await call("GET", "/me/tasks", token)).body, campaign)).toMatchObject({ locked: true });
    expect(find((await call("GET", "/me/tasks/closed", token)).body, campaign)).toBeUndefined();
  });

  it("says what is missing for each closed task, without the brief or the budget", async () => {
    const [vlog, face, pro] = [
      await openCampaign("VLOG_DEMO_UNBOXING"),
      await openCampaign("PROVIDED_ASSETS", { faceRequired: true }),
      await openCampaign("PROVIDED_ASSETS", { package: "PRO" }),
    ];
    const first = await creator(1);
    const closed = (await call("GET", "/me/tasks/closed", first.token)).body;
    expect(find(closed, vlog)).toEqual({
      id: vlog.tasks[0].id,
      network: "TIKTOK",
      contentType: "VLOG_DEMO_UNBOXING",
      creatorRatePer1000: 450,
      campaign: { title: vlog.title, endsAt: vlog.endsAt.toISOString() },
      needs: ["IDENTITY", "ORIGINAL", "SPECIALTY"],
      faceRequired: false,
      specialties: ["VLOG", "PRODUCT_DEMO", "UNBOXING"],
      hasAccount: false,
    });
    expect(find(closed, face)).toMatchObject({ needs: ["FACE"] });
    expect(find(closed, pro)).toMatchObject({ needs: ["IDENTITY"] });

    const second = await creator(2);
    const skills = {
      taskTypes: ["CREATE_ORIGINAL_VIDEO"],
      specialties: ["VLOG"],
      exampleLinks: ["https://a.co/1", "https://a.co/2", "https://a.co/3"],
      showsFace: true,
      languages: ["Français"],
      countries: ["TG"],
      tasksPerWeek: 5,
    };
    // Themes are optional.
    expect((await call("PUT", "/me/skills", second.token, skills)).status).toBe(200);
    expect(find((await call("GET", "/me/tasks", second.token)).body, vlog)).toMatchObject({ locked: true });
    // Only making videos closes the tasks with provided files.
    expect(find((await call("GET", "/me/tasks/closed", second.token)).body, pro)).toMatchObject({ needs: ["PROVIDED"] });
  });

  it("tells when money opens, what each line paid and where a withdrawal went", async () => {
    const db = prismaFor(env);
    const campaign = await openCampaign("PROVIDED_ASSETS");
    const { user, token } = await creator(2);
    const post = await db.taskAssignment.create({
      data: {
        taskId: campaign.tasks[0].id,
        creatorId: user.id,
        status: "SUBMITTED",
        submittedAt: new Date(Date.now() - DAY),
        reviewStatus: "VALIDATED",
        validViews: 14_200,
        earned: 6_390,
      },
    });
    const soon = new Date(Date.now() + 3 * DAY);
    const row = { userId: user.id, type: "EARNING" as const, campaignId: campaign.id, assignmentId: post.id };
    await db.transaction.createMany({
      data: [
        { ...row, amount: 6_000, availableAt: soon },
        { ...row, amount: 390, availableAt: soon },
        { ...row, amount: 500, availableAt: new Date(Date.now() + 30 * DAY) },
        { ...row, amount: 5_000, availableAt: new Date(Date.now() - DAY) },
      ],
    });
    await db.identityCheck.create({
      data: { userId: user.id, provider: "local", status: "APPROVED", fullName: "Ama Mensah", reviewedAt: new Date() },
    });
    const wallet = (await call("GET", "/me/wallet", token)).body;
    expect(wallet).toMatchObject({
      available: 5_000,
      nextRelease: { at: soon.toISOString(), amount: 6_390 },
      verifiedName: "Ama Mensah",
    });

    const asked = await call("POST", "/me/wallet/withdrawals", token, { amount: 2_000, beneficiaryName: "Ama Mensah" });
    expect(asked.body).toMatchObject({ phone: user.phone, beneficiaryName: "Ama Mensah", status: "REQUESTED" });
    const lines = (await call("GET", "/me/wallet/transactions", token)).body;
    expect(lines.find((l: { type: string }) => l.type === "WITHDRAWAL").payment).toEqual({
      reference: asked.body.reference,
      status: "REQUESTED",
      provider: "local",
    });
    expect(lines.find((l: { amount: number }) => l.amount === 6_000)).toMatchObject({
      campaign: { title: campaign.title, code: campaign.code },
      views: 14_200,
      payment: null,
    });
    // The post says when the team looks again.
    const [mine] = (await call("GET", "/me/assignments", token)).body;
    expect(mine.onlineCheck).toEqual({
      dueAt: new Date(post.submittedAt!.getTime() + 30 * DAY).toISOString(),
      doneAt: null,
    });
  });
});
