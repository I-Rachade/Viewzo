import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { brandVerificationCode, loginEmailFor } from "../src/brand-accounts";
import { prismaFor } from "../src/db";
import { displayName, gainedLastHour } from "../src/live-wall";
import { makeUser, tokenFor } from "./helpers";

const db = () => prismaFor(env);
const HOUR = 3600_000;
const DAY = 24 * HOUR;

async function get(path: string, token?: string) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function staff(role: string, countries: string[] = []) {
  const { user, email } = await makeUser({ staffRole: role });
  if (countries.length) await db().user.update({ where: { id: user.id }, data: { staffCountries: JSON.stringify(countries) } });
  return { user, token: await tokenFor(email) };
}

/** A campaign post submitted 2 hours ago, with a capture and two view readings. */
async function campaignPost(country = "TG", firstName = "Edem") {
  const { user: owner } = await makeUser();
  const code = `VZ${Math.floor(Math.random() * 1e9)}`;
  const campaign = await db().campaign.create({
    data: {
      code,
      advertiserId: owner.id,
      title: `Lancement ${code}`,
      objective: "AWARENESS",
      package: "BASIC",
      contentCase: "READY",
      budget: 40_000,
      language: "fr",
      status: "ACTIVE",
      fundedAt: new Date(),
      startsAt: new Date(Date.now() - 3 * DAY),
      endsAt: new Date(Date.now() + 7 * DAY),
      countries: JSON.stringify([country]),
      tasks: { create: { network: "TIKTOK", contentType: "FACECAM", budget: 40_000, position: 0, creatorRatePer1000: 585 } },
    },
    include: { tasks: true },
  });
  const { user: creator } = await makeUser({ level: 2 });
  await db().user.update({ where: { id: creator.id }, data: { firstName, country } });
  const post = await db().taskAssignment.create({
    data: {
      taskId: campaign.tasks[0]!.id,
      creatorId: creator.id,
      status: "SUBMITTED",
      submittedAt: new Date(Date.now() - 2 * HOUR),
      postUrl: "https://www.tiktok.com/@edem/video/1",
      snapshots: {
        create: [
          { views: 1000, source: "CREATOR", takenAt: new Date(Date.now() - 90 * 60_000) },
          { views: 1800, source: "CREATOR", takenAt: new Date(Date.now() - 5 * 60_000) },
        ],
      },
      proofs: { create: { kind: "SCREENSHOT", fileKey: `proofs/${code}.png`, mimeType: "image/png" } },
    },
  });
  return { campaign, creator, post };
}

/** A brand account with a running warm-up session and a sent screen video. */
async function warmups(country = "TG") {
  const { user: advertiser } = await makeUser();
  const { user: creator } = await makeUser({ level: 2 });
  await db().user.update({ where: { id: creator.id }, data: { firstName: "Esi" } });
  const order = await db().brandAccountOrder.create({
    data: { advertiserId: advertiser.id, code: `CM-${crypto.randomUUID().slice(0, 8)}`, brandName: "Kiosque", network: "TIKTOK", country, quantity: 1 },
  });
  const account = await db().brandAccount.create({
    data: {
      orderId: order.id,
      network: "TIKTOK",
      country,
      city: "Lomé",
      creatorId: creator.id,
      loginEmail: loginEmailFor(env, "Kiosque", "Lomé"),
      verificationCode: await brandVerificationCode(db()),
      status: "WARMUP" as never,
    },
  });
  const running = await db().warmupSession.create({
    data: { accountId: account.id, creatorId: creator.id, day: 4, localDate: "2026-12-30", startedAt: new Date(Date.now() - 5 * 60_000) },
  });
  const sent = await db().warmupSession.create({
    data: {
      accountId: account.id,
      creatorId: creator.id,
      day: 3,
      localDate: "2026-12-29",
      startedAt: new Date(Date.now() - 3 * HOUR),
      endedAt: new Date(Date.now() - 3 * HOUR + 15 * 60_000),
      minutes: 15,
      videoKey: "warmups/video.mp4",
      status: "SUBMITTED",
    },
  });
  return { account, running, sent };
}

describe("Mur en direct · règles", () => {
  it("shows the first name to the team and only an initial in the showcase", () => {
    expect(displayName("ama", true)).toBe("ama");
    expect(displayName("ama", false)).toBe("A.");
    expect(displayName(null, false)).toBe("Créateur");
  });

  it("counts the views of the last hour from the last reading at least an hour old", () => {
    const now = new Date("2026-12-30T10:00:00Z");
    const snaps = [
      { views: 1800, takenAt: new Date("2026-12-30T09:55:00Z") },
      { views: 1000, takenAt: new Date("2026-12-30T08:30:00Z") },
    ];
    expect(gainedLastHour(1800, snaps, new Date("2026-12-30T08:00:00Z"), now)).toBe(800);
    // Younger than an hour: everything is new.
    expect(gainedLastHour(300, [snaps[0]!], new Date("2026-12-30T09:30:00Z"), now)).toBe(300);
    // Older post without an old reading: unknown.
    expect(gainedLastHour(300, [snaps[0]!], new Date("2026-12-30T07:00:00Z"), now)).toBeNull();
  });
});

describe("Mur en direct · routes", () => {
  it("needs a signed-in account, and the team version needs a team member", async () => {
    expect((await get("/live-wall")).status).toBe(401);
    const { email } = await makeUser();
    const token = await tokenFor(email);
    expect((await get("/live-wall", token)).status).toBe(200);
    expect((await get("/staff/live-wall", token)).status).toBe(403);
  });

  it("gives the team names, captures, links, warm-up timers and screen videos", async () => {
    const { post, campaign } = await campaignPost();
    const { running, sent } = await warmups();
    const admin = await staff("SUPER_ADMIN");
    const { status, body } = await get("/staff/live-wall", admin.token);
    expect(status).toBe(200);
    const published = body.tiles.find((t: any) => t.id === `a:${post.id}`);
    expect(published).toMatchObject({
      kind: "PUBLISHED",
      who: "Edem",
      network: "TIKTOK",
      country: "TG",
      views: 1800,
      viewsLastHour: 800,
      label: campaign.title,
      postUrl: "https://www.tiktok.com/@edem/video/1",
    });
    expect(published.shotUrl).toContain("/files/proofs/");
    expect(body.tiles.find((t: any) => t.id === `w:${running.id}`)).toMatchObject({ kind: "WARMUP", who: "Esi", day: 4 });
    expect(body.tiles.find((t: any) => t.id === `v:${sent.id}`)).toMatchObject({
      kind: "PROOF",
      videoUrl: `/staff/brand-review/warmups/${sent.id}/video`,
    });
    expect(body.totals.activeCreators).toBeGreaterThanOrEqual(2);
    expect(body.totals.warmupsRunning).toBeGreaterThanOrEqual(1);
    expect(body.totals.viewsToday).toBeGreaterThanOrEqual(0);
  });

  it("keeps the showcase to public posts: initial, no brand, no file, no link, no warm-up", async () => {
    const { post } = await campaignPost();
    await warmups();
    const { email } = await makeUser();
    const { body } = await get("/live-wall", await tokenFor(email));
    const tile = body.tiles.find((t: any) => t.id === `a:${post.id}`);
    expect(tile).toMatchObject({ kind: "PUBLISHED", who: "E.", views: 1800 });
    for (const t of body.tiles) {
      expect(t.kind).toBe("PUBLISHED");
      expect(t).not.toHaveProperty("label");
      expect(t).not.toHaveProperty("postUrl");
      expect(t).not.toHaveProperty("shotUrl");
      expect(t).not.toHaveProperty("videoUrl");
    }
    expect(body.totals.warmupsRunning).toBe(0);
  });

  it("limits a country manager to their countries, and leaves out refused posts", async () => {
    const tg = await campaignPost("TG");
    const ci = await campaignPost("CI", "Yao");
    const refused = await campaignPost("TG", "Kofi");
    await db().taskAssignment.update({ where: { id: refused.post.id }, data: { reviewStatus: "REJECTED" } });
    const manager = await staff("COUNTRY_MANAGER", ["CI"]);
    const ids = (await get("/staff/live-wall", manager.token)).body.tiles.map((t: any) => t.id);
    expect(ids).toContain(`a:${ci.post.id}`);
    expect(ids).not.toContain(`a:${tg.post.id}`);
    // Asking for another country gives nothing.
    expect((await get("/staff/live-wall?country=TG", manager.token)).body.tiles).toEqual([]);
    const admin = await staff("SUPER_ADMIN");
    const all = (await get("/staff/live-wall?country=TG", admin.token)).body.tiles.map((t: any) => t.id);
    expect(all).toContain(`a:${tg.post.id}`);
    expect(all).not.toContain(`a:${refused.post.id}`);
    expect(all).not.toContain(`a:${ci.post.id}`);
  });
});
