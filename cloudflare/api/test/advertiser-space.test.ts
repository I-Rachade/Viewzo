import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { purgeOrphanFiles } from "../src/campaign-files";
import { closeDueCampaigns } from "../src/post-jobs";
import { signJwt } from "../src/sessions";
import { makeUser, tokenFor } from "./helpers";

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function advertiser(level = 2, balance = 0) {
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

async function upload(token: string) {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(60).fill(1)];
  const body = new FormData();
  body.append("file", new File([new Uint8Array(png)], "logo.png"));
  const res = await SELF.fetch("https://api.test/me/campaign-files", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body,
  });
  return ((await res.json()) as { id: string }).id;
}

/** A paid, running campaign on two networks. */
async function running(level = 2, balance = 200_000, extra: Record<string, unknown> = {}) {
  const who = await advertiser(level, balance);
  const created = await call(
    "POST",
    "/campaigns",
    who.token,
    form(
      level < 2
        ? extra
        : {
            package: "PRO",
            budget: 60_000,
            platforms: [
              { network: "TIKTOK", contentType: "PROVIDED_ASSETS", budget: 35_000 },
              { network: "FACEBOOK", contentType: "PROVIDED_ASSETS", budget: 25_000 },
            ],
            ...extra,
          },
    ),
  );
  const id = created.body.id as string;
  expect((await call("POST", `/campaigns/${id}/pay`, who.token, { method: "WALLET" })).body).toEqual({ funded: true });
  await prismaFor(env).campaign.update({ where: { id }, data: { status: "ACTIVE" } });
  return { ...who, id };
}

const available = async (token: string) => (await call("GET", "/me/wallet", token)).body.available as number;

describe("advertiser space", () => {
  beforeEach(async () => {
    await prismaFor(env).allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
  });

  it("saves an unfinished draft and says what is missing when it is sent", async () => {
    const { token } = await advertiser();
    const empty = { title: "", platforms: [], keyMessage: "", assetUrls: [], draft: true };
    const draft = await call("POST", "/campaigns", token, form(empty));
    expect(draft.status).toBe(201);
    expect(draft.body).toMatchObject({ status: "DRAFT", title: "", platforms: [] });
    // Without "draft", the same form is refused.
    expect((await call("POST", "/campaigns", token, form({ ...empty, draft: false }))).status).toBe(400);

    const id = draft.body.id;
    const send = async () => (await call("POST", `/campaigns/${id}/send`, token)).body.message;
    const save = (extra: object) => call("PUT", `/campaigns/${id}`, token, form({ ...empty, ...extra }));
    expect(await send()).toBe("Donne un nom à ta campagne");
    await save({ title: "Ouverture" });
    expect(await send()).toBe("Choisis au moins un réseau");
    const platforms = [{ network: "TIKTOK", contentType: "PROVIDED_ASSETS" }];
    await save({ title: "Ouverture", platforms });
    expect(await send()).toBe("Écris le message de ta campagne");
    // A link half typed is kept, and asked for again when sending.
    const half = await save({ title: "Ouverture", platforms, keyMessage: "On ouvre samedi", assetUrls: ["drive.goo"] });
    expect(half.body.assetUrls).toEqual(["drive.goo"]);
    expect(await send()).toBe("Un lien vers tes fichiers n’est pas une adresse valable");
    // Too little money for the network is saved but not sent.
    const full = { title: "Ouverture", platforms, keyMessage: "On ouvre samedi", assetUrls: ["https://drive.example.com/a"] };
    expect((await save({ ...full, budget: 20_000 })).status).toBe(200);
    expect((await call("POST", `/campaigns/${id}/send`, token)).status).toBe(400);
    await save(full);
    const sent = await call("POST", `/campaigns/${id}/send`, token);
    expect(sent.status).toBe(200);
    expect(sent.body.status).toBe("PENDING_PAYMENT");
    // Opened again before paying, it is a draft again.
    expect((await save(full)).body.status).toBe("DRAFT");
  });

  it("makes a refused campaign again with its brief and files, once", async () => {
    const { token, user } = await advertiser();
    const db = prismaFor(env);
    const fileId = await upload(token);
    const source = (await call("POST", "/campaigns", token, form({ fileIds: [fileId], assetUrls: [] }))).body;
    expect((await call("POST", `/campaigns/${source.id}/copy`, token)).status).toBe(409);
    await db.campaign.update({ where: { id: source.id }, data: { status: "REJECTED", statusReason: "Logo illisible" } });
    const todo = async () => (await call("GET", "/me/notifications/todo", token)).body as { link: string; title: string }[];
    expect((await todo()).some((t) => t.link === `/campaigns/new?corriger=${source.id}`)).toBe(true);

    const other = await advertiser();
    expect((await call("POST", `/campaigns/${source.id}/copy`, other.token)).status).toBe(404);
    const copy = await call("POST", `/campaigns/${source.id}/copy`, token);
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({
      status: "DRAFT",
      title: source.title,
      keyMessage: source.keyMessage,
      platforms: [{ network: "TIKTOK", budget: 40_000 }],
      corrects: { id: source.id, reason: "Logo illisible" },
    });
    expect(copy.body.files).toHaveLength(1);
    expect(copy.body.files[0].id).not.toBe(fileId);
    expect(copy.body.code).not.toBe(source.code);
    // Dates that are over move forward, as long as before.
    const length = (x: { startsAt: string; endsAt: string }) => Date.parse(x.endsAt) - Date.parse(x.startsAt);
    expect(Date.parse(copy.body.startsAt)).toBeGreaterThan(Date.now());
    expect(length(copy.body)).toBe(length(source));
    const again = await call("POST", `/campaigns/${source.id}/copy`, token);
    expect(again.body.id).toBe(copy.body.id);
    expect((await todo()).some((t) => t.link.includes("corriger="))).toBe(false);
    const list = (await call("GET", "/me/campaigns", token)).body as { id: string; copyId: string | null }[];
    expect(list.find((x) => x.id === source.id)!.copyId).toBe(copy.body.id);

    // The file stays as long as one of the two campaigns shows it.
    const old = new Date(Date.now() - 30 * day);
    await db.campaignFile.update({ where: { id: fileId }, data: { campaignId: null, createdAt: old } });
    const { key } = await db.campaignFile.findUniqueOrThrow({ where: { id: fileId } });
    await purgeOrphanFiles(env);
    expect(await db.campaignFile.count({ where: { ownerId: user.id } })).toBe(1);
    expect(await env.FILES.head(key)).not.toBeNull();
    await db.campaignFile.updateMany({ where: { ownerId: user.id }, data: { campaignId: null, createdAt: old } });
    await purgeOrphanFiles(env);
    expect(await env.FILES.head(key)).toBeNull();
  });

  it("adds budget to a running campaign from the wallet, shared between networks", async () => {
    const { token, id, user } = await running();
    const db = prismaFor(env);
    const top = (amount: number, who = token) => call("POST", `/campaigns/${id}/budget`, who, { amount });
    expect((await top(4_999)).status).toBe(400);
    expect((await top(5_000, (await advertiser()).token)).status).toBe(404);
    expect((await top(500_000)).body.message).toBe("Solde insuffisant");
    expect(await available(token)).toBe(140_000);

    expect((await top(10_001)).body).toEqual({ budget: 70_001 });
    expect(await available(token)).toBe(129_999);
    const tasks = await db.campaignTask.findMany({ where: { campaignId: id }, orderBy: { position: "asc" } });
    expect(tasks.map((t) => t.budget)).toEqual([40_834, 29_167]);
    const wallet = (await call("GET", "/me/wallet", token)).body;
    expect(wallet.escrows).toMatchObject([{ id, left: 70_001, budget: 70_001, title: "Lancement boutique" }]);
    expect(await db.auditLog.count({ where: { entityId: id, action: "CAMPAIGN_TOP_UP" } })).toBe(1);

    // Two at once: each one is either whole or refused.
    const both = await Promise.all([top(5_000), top(5_000)]);
    const passed = both.filter((r) => r.status === 200).length;
    expect(both.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect((await db.campaign.findUniqueOrThrow({ where: { id } })).budget).toBe(70_001 + passed * 5_000);
    expect(await available(token)).toBe(129_999 - passed * 5_000);

    // Closed: everything left comes back, and nothing more can be added.
    await db.campaign.update({ where: { id }, data: { endsAt: new Date(Date.now() - 60 * day) } });
    await closeDueCampaigns(env);
    expect(await available(token)).toBe(200_000);
    expect((await top(5_000)).status).toBe(409);
    expect(user.id).toBeTruthy();
  });

  it("holds an unverified advertiser's added budget to the monthly cap", async () => {
    const { token, id } = await running(1);
    const res = await call("POST", `/campaigns/${id}/budget`, token, { amount: 60_001 });
    expect(res.status).toBe(403);
    expect(await available(token)).toBe(160_000);
    expect((await call("POST", `/campaigns/${id}/budget`, token, { amount: 60_000 })).body).toEqual({ budget: 100_000 });
  });

  it("shares a report without screenshots, contests or, if asked, money", async () => {
    const { token, id, user } = await running();
    const other = await advertiser();
    expect((await call("POST", `/me/campaigns/${id}/report/share`, other.token, { amounts: true })).status).toBe(404);
    const share = async (amounts: boolean) =>
      (await call("POST", `/me/campaigns/${id}/report/share`, token, { amounts })).body.token as string;
    const without = await call("GET", `/reports/${await share(false)}`);
    expect(without.status).toBe(200);
    expect(without.body).toMatchObject({ title: "Lancement boutique", money: null, verifiedViews: 0 });
    for (const key of ["id", "budget", "spent", "unbilledViews"]) expect(without.body).not.toHaveProperty(key);
    const link = await share(true);
    expect((await call("GET", `/reports/${link}`)).body.money).toMatchObject({ budget: 60_000, spent: 0 });
    // The link opens the report and nothing else; other tokens don't open it.
    expect((await call("GET", "/me/wallet", link)).status).toBe(401);
    expect((await call("GET", `/reports/${token}`)).status).toBe(404);
    const old = await signJwt(env, { purpose: "report", campaign: id, owner: user.id, amounts: true }, -10);
    expect((await call("GET", `/reports/${old}`)).status).toBe(404);
  });

  it("estimates views per network from what creators do there", async () => {
    const { token } = await advertiser();
    const quote = await call(
      "GET",
      "/campaigns/quote?package=PRO&budget=130000&platforms=TIKTOK,INSTAGRAM&contentTypes=PROVIDED_ASSETS,FACECAM",
      token,
    );
    expect(quote.body.allocation).toEqual([
      { network: "TIKTOK", budget: 65_000, estimatedViews: 65_000, creatorRatePer1000: 450 },
      { network: "INSTAGRAM", budget: 65_000, estimatedViews: 50_000, creatorRatePer1000: 585 },
    ]);
    expect(quote.body.estimatedViews).toBe(115_000);
  });

  it("lists more campaigns than one query can name", async () => {
    const { token, user } = await advertiser();
    const first = (await call("POST", "/campaigns", token, form())).body;
    const db = prismaFor(env);
    const { id: _, code: __, ...row } = await db.campaign.findUniqueOrThrow({ where: { id: first.id } });
    await Promise.all(
      Array.from({ length: 119 }, (_, i) => db.campaign.create({ data: { ...row, code: `T${user.priorityRank}-${i}` } as never })),
    );
    const list = await call("GET", "/me/campaigns", token);
    expect(list.status).toBe(200);
    expect(list.body.length).toBe(120);
  });
});
