import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { makeUser, tokenFor } from "./helpers";

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** A user with the advertiser profile at the given level. */
async function advertiser(level = 1, balance = 0) {
  const { user, email } = await makeUser({ balance });
  await prismaFor(env).userProfile.create({ data: { userId: user.id, type: "ADVERTISER", level } });
  return { user, token: await tokenFor(email) };
}

const day = 86_400_000;
const form = (extra: Record<string, unknown> = {}) => ({
  title: "Lancement boutique",
  objective: "AWARENESS",
  countries: ["TG"],
  startsAt: new Date(Date.now() - 60_000).toISOString(),
  endsAt: new Date(Date.now() + 7 * day).toISOString(),
  package: "BASIC",
  budget: 40_000,
  platforms: [{ network: "TIKTOK", contentType: "PROVIDED_ASSETS" }],
  contentCase: "READY",
  assetUrls: ["https://drive.example.com/dossier"],
  keyMessage: "Nouvelle boutique à Lomé",
  language: "fr",
  ...extra,
});

const png = () =>
  new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(60).fill(1)])], "logo.png");

async function upload(token: string, file: File, purpose?: string) {
  const body = new FormData();
  body.append("file", file);
  if (purpose) body.append("purpose", purpose);
  const res = await SELF.fetch("https://api.test/me/campaign-files", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body,
  });
  return { status: res.status, body: (await res.json()) as any };
}

describe("campaigns", () => {
  beforeEach(async () => {
    await prismaFor(env).allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
  });

  it("checks the form and its nested platforms like class-validator", async () => {
    const { token } = await advertiser();
    const res = await call("POST", "/campaigns", token, form({ title: "ab", platforms: [{ network: "MYSPACE" }] }));
    expect(res.status).toBe(400);
    expect(res.body.message).toEqual([
      "title must be longer than or equal to 3 characters",
      expect.stringMatching(/^platforms\.0\.network must be one of the following values: /),
      expect.stringMatching(/^platforms\.0\.contentType must be one of the following values: /),
    ]);
  });

  it("creates a campaign with its tasks and files, then shows it to its owner only", async () => {
    const { token } = await advertiser();
    const file = await upload(token, png());
    expect(file.status).toBe(201);
    expect(file.body).toMatchObject({ purpose: "ASSET", kind: "IMAGE", name: "logo.png", mimeType: "image/png" });

    const created = await call("POST", "/campaigns", token, form({ fileIds: [file.body.id] }));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      status: "PENDING_PAYMENT",
      countries: ["TG"],
      fundedAt: null,
      platforms: [{ network: "TIKTOK", contentType: "PROVIDED_ASSETS", budget: 40_000, creators: 0 }],
      files: [{ id: file.body.id }],
    });
    expect(created.body.code).toMatch(/^VZ\d+$/);

    // The signed link opens the file; a changed signature does not.
    const link = new URL(created.body.files[0].url);
    const opened = await SELF.fetch(`https://api.test${link.pathname}${link.search}`);
    expect(opened.status).toBe(200);
    expect(opened.headers.get("content-type")).toBe("image/png");
    // Change the first character of the signature, to one it surely is not.
    const forgedSearch = link.search.replace(/sig=(.)/, (_, ch: string) => `sig=${ch === "A" ? "B" : "A"}`);
    const forged = await SELF.fetch(`https://api.test${link.pathname}${forgedSearch}`);
    expect(forged.status).toBe(404);

    const other = await advertiser();
    expect((await call("GET", `/me/campaigns/${created.body.id}`, other.token)).status).toBe(404);
    // A file already used by a campaign can't be taken by another advertiser.
    const stolen = await call("POST", "/campaigns", other.token, form({ fileIds: [file.body.id] }));
    expect(stolen.body.message).toBe("Fichier introuvable : envoie-le à nouveau");
    expect((await call("GET", "/me/campaigns", token)).body).toHaveLength(1);
  });

  it("holds unverified advertisers to the monthly cap, even with parallel requests", async () => {
    const { token, user } = await advertiser(1);
    const send = () => call("POST", "/campaigns", token, form({ budget: 60_000 }));
    const results = await Promise.all([send(), send()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 403]);
    expect(results.find((r) => r.status === 403)!.body.message).toBe(
      "Budget maximum de 100 000 FCFA par mois avant vérification",
    );
    // A draft does not count until it is sent.
    const draft = await call("POST", "/campaigns", token, form({ budget: 60_000, draft: true }));
    expect(draft.status).toBe(201);
    expect(draft.body.status).toBe("DRAFT");
    const sent = await call("POST", `/campaigns/${draft.body.id}/send`, token);
    expect(sent.body.message).toBe("Budget maximum de 100 000 FCFA par mois avant vérification");
    expect(await prismaFor(env).campaign.count({ where: { advertiserId: user.id } })).toBe(2);
    expect(await prismaFor(env).campaignTask.count({ where: { campaign: { advertiserId: user.id } } })).toBe(2);
  });

  it("edits, sends and deletes a campaign until it is paid", async () => {
    const { token } = await advertiser(2);
    const draft = (await call("POST", "/campaigns", token, form({ draft: true }))).body;
    const edited = await call(
      "PUT",
      `/campaigns/${draft.id}`,
      token,
      form({
        draft: true,
        package: "PRO",
        budget: 60_000,
        platforms: [
          { network: "TIKTOK", contentType: "PROVIDED_ASSETS", budget: 35_000 },
          { network: "FACEBOOK", contentType: "PROVIDED_ASSETS", budget: 25_000 },
        ],
      }),
    );
    expect(edited.status).toBe(200);
    expect(edited.body.platforms.map((p: { network: string; budget: number }) => [p.network, p.budget])).toEqual([
      ["TIKTOK", 35_000],
      ["FACEBOOK", 25_000],
    ]);
    expect(await prismaFor(env).campaignTask.count({ where: { campaignId: draft.id } })).toBe(2);

    expect((await call("POST", `/campaigns/${draft.id}/send`, token)).body.status).toBe("PENDING_PAYMENT");
    expect((await call("POST", `/campaigns/${draft.id}/send`, token)).body.message).toBe("Campagne déjà envoyée");

    // Paid: no more changes.
    await prismaFor(env).campaign.update({ where: { id: draft.id }, data: { fundedAt: new Date(), status: "PENDING_REVIEW" } });
    const late = await call("PUT", `/campaigns/${draft.id}`, token, form());
    expect(late.status).toBe(409);
    expect((await call("DELETE", `/campaigns/${draft.id}`, token)).status).toBe(409);

    const other = (await call("POST", "/campaigns", token, form())).body;
    expect((await call("DELETE", `/campaigns/${other.id}`, token)).status).toBe(204);
    expect((await call("GET", `/me/campaigns/${other.id}`, token)).status).toBe(404);
  });

  it("refunds the escrow once when a paid campaign is rejected", async () => {
    const { token, user } = await advertiser(2, 50_000);
    const campaign = (await call("POST", "/campaigns", token, form())).body;
    const paid = await call("POST", `/campaigns/${campaign.id}/pay`, token, { method: "WALLET" });
    expect(paid.status).toBeLessThan(300);
    const db = prismaFor(env);
    expect((await db.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status).toBe("PENDING_REVIEW");
    expect((await call("GET", "/me/wallet", token)).body.available).toBe(10_000);

    const moderator = await makeUser({ staffRole: "MODERATOR" });
    const modToken = await tokenFor(moderator.email);
    const queue = await call("GET", "/staff/campaigns", modToken);
    expect(queue.body.find((q: { id: string }) => q.id === campaign.id)).toMatchObject({ advertiserId: user.id });
    expect((await call("GET", "/staff/campaigns?status=NOPE", modToken)).status).toBe(400);

    const reject = () =>
      call("POST", `/staff/campaigns/${campaign.id}/review`, modToken, { status: "REJECTED", reason: "Visuel flou" });
    const results = await Promise.all([reject(), reject()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 200)!.body).toMatchObject({ status: "REJECTED", statusReason: "Visuel flou" });

    expect((await call("GET", "/me/wallet", token)).body.available).toBe(50_000);
    expect(await db.transaction.count({ where: { campaignId: campaign.id, type: "REFUND" } })).toBe(1);
    expect(await db.campaignReview.count({ where: { campaignId: campaign.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: campaign.id, action: "CAMPAIGN_REJECT" } })).toBe(1);
  });

  it("opens the tasks of an approved campaign to matching creators", async () => {
    const { token } = await advertiser(2, 50_000);
    const campaign = (await call("POST", "/campaigns", token, form())).body;
    await call("POST", `/campaigns/${campaign.id}/pay`, token, { method: "WALLET" });
    const moderator = await makeUser({ staffRole: "MODERATOR" });
    const approved = await call("POST", `/staff/campaigns/${campaign.id}/review`, await tokenFor(moderator.email), {
      status: "ACTIVE",
    });
    expect(approved.body.status).toBe("ACTIVE");

    const creator = await makeUser({ level: 1 });
    const db = prismaFor(env);
    await db.creatorSkills.create({
      data: { userId: creator.user.id, taskTypes: JSON.stringify(["POST_PROVIDED_VIDEO"]), showsFace: false, tasksPerWeek: 3 },
    });
    const creatorToken = await tokenFor(creator.email);
    // Without a TikTok account the task shows, locked.
    const locked = await call("GET", "/me/tasks", creatorToken);
    const task = locked.body.find((t: { campaign: { hashtag: string } }) => t.campaign.hashtag === `#${campaign.code}`);
    expect(task).toMatchObject({ locked: true, network: "TIKTOK" });
    expect(task.campaign.budget).toBeUndefined();
    expect((await call("POST", `/tasks/${task.id}/accept`, creatorToken)).status).toBe(403);

    await db.socialAccount.create({
      data: {
        userId: creator.user.id,
        network: "TIKTOK",
        handle: "@ama",
        handleKey: `ama${crypto.randomUUID().slice(0, 6)}`,
        verificationCode: crypto.randomUUID(),
        status: "ELIGIBLE",
      },
    });
    const accepted = await call("POST", `/tasks/${task.id}/accept`, creatorToken);
    expect(accepted.status).toBe(201);
    expect(accepted.body).toMatchObject({ status: "ACCEPTED", task: { id: task.id, locked: false } });
    expect((await call("POST", `/tasks/${task.id}/accept`, creatorToken)).status).toBe(409);
    expect((await call("GET", "/me/assignments", creatorToken)).body).toHaveLength(1);

    // The owner can pause and resume, once each.
    expect((await call("POST", `/campaigns/${campaign.id}/pause`, token)).body.status).toBe("PAUSED");
    expect((await call("POST", `/campaigns/${campaign.id}/pause`, token)).status).toBe(409);
    expect((await call("POST", `/campaigns/${campaign.id}/resume`, token)).body.status).toBe("ACTIVE");
  });
});
