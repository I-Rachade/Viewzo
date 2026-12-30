import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { brandVerificationCode, loginEmailFor } from "../src/brand-accounts";
import { brandQueueJobs } from "../src/brand-publish";
import { purgeOrphanFiles } from "../src/campaign-files";
import { prismaFor } from "../src/db";
import { makeUser, tokenFor } from "./helpers";

// Comptes Marque, phase 7: contents, queue and publishing, through the API.

const db = () => prismaFor(env);
const H = 3600 * 1000;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function publish(token: string, postId: string, fields: Record<string, string>, withFile = true) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  if (withFile) form.set("file", new File([PNG], "capture.png", { type: "image/png" }));
  const res = await SELF.fetch(`https://api.test/me/brand-posts/${postId}/publish`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function setModule(enabled: boolean) {
  await db().platformModule.upsert({
    where: { key: "COMPTES_MARQUE" },
    create: { key: "COMPTES_MARQUE", enabled },
    update: { enabled },
  });
}

let n = 0;
/** An active order with its accounts, each held by a creator. */
async function setup(cities: string[] = ["Lomé", "Lomé"]) {
  const brand = await makeUser();
  const order = await db().brandAccountOrder.create({
    data: { advertiserId: brand.user.id, code: `CM-${crypto.randomUUID().slice(0, 8)}`, brandName: "Kiosque", network: "TIKTOK", country: "TG", quantity: cities.length, status: "ACTIVE", language: "fr" },
  });
  const accounts = [];
  for (const city of cities) {
    const creator = await makeUser({ level: 2 });
    n++;
    const account = await db().brandAccount.create({
      data: {
        orderId: order.id,
        network: "TIKTOK",
        country: "TG",
        city,
        handle: `kiosque.t${n}`,
        handleKey: `kiosque.t${n}`,
        loginEmail: loginEmailFor(env, "Kiosque", city),
        verificationCode: await brandVerificationCode(db()),
        status: "ACTIVE",
        creatorId: creator.user.id,
        operators: { create: { creatorId: creator.user.id, postPay: 400 } },
      },
    });
    accounts.push({ account, creator, token: await tokenFor(creator.email) });
  }
  return { brand: { ...brand, token: await tokenFor(brand.email) }, order, accounts };
}

async function videoFile(ownerId: string, createdAt = new Date()) {
  return db().campaignFile.create({
    data: { ownerId, purpose: "ASSET", kind: "VIDEO", name: "promo.mp4", key: `campaigns/${crypto.randomUUID()}.mp4`, mimeType: "video/mp4", sizeBytes: 1000, sha256: "x", createdAt },
  });
}

async function approvedContent(token: string, orderId: string, ownerId: string, title: string, extra: Record<string, unknown> = {}) {
  const file = await videoFile(ownerId);
  const created = await call("POST", `/me/brand-orders/${orderId}/contents`, token, { title, fileIds: [file.id], caption: "Fin d’année chez Kiosque #lome", ...extra });
  expect(created.status).toBe(201);
  expect((await call("POST", `/me/brand-orders/${orderId}/contents/${created.body.id}/approve`, token, {})).status).toBe(200);
  return created.body.id as string;
}

const tomorrow = () => new Date(Date.now() + 24 * H).toISOString().slice(0, 10);

beforeEach(() => setModule(true));

describe("Comptes Marque · interrupteur", () => {
  it("module éteint : 404 MODULE_OFF pour la marque et le créateur", async () => {
    const { brand, order, accounts } = await setup(["Lomé"]);
    await setModule(false);
    const res = await call("GET", `/me/brand-orders/${order.id}/contents`, brand.token);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("MODULE_OFF");
    expect((await call("GET", "/me/brand-posts", accounts[0].token)).body.code).toBe("MODULE_OFF");
    expect(await brandQueueJobs(env)).toMatchObject({ released: 0 });
  });
});

describe("Dépôt et validation (étapes 61, 62)", () => {
  it("un contenu naît brouillon, ne part pas, puis la validation crée la variante Original", async () => {
    const { brand, order } = await setup(["Lomé"]);
    const file = await videoFile(brand.user.id);
    const created = await call("POST", `/me/brand-orders/${order.id}/contents`, brand.token, { title: "Promo", fileIds: [file.id], aiGenerated: true });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe("DRAFT");

    const draftPlan = await call("POST", `/me/brand-orders/${order.id}/schedule`, brand.token, { fromDay: tomorrow(), days: 1, perDay: 1 });
    expect(draftPlan.body.created).toBe(0);
    expect(draftPlan.body.shortages).toHaveLength(1);

    expect((await call("POST", `/me/brand-orders/${order.id}/contents/${created.body.id}/approve`, brand.token, {})).status).toBe(200);
    const list = await call("GET", `/me/brand-orders/${order.id}/contents`, brand.token);
    expect(list.body[0]).toMatchObject({ status: "APPROVED", aiGenerated: true, variants: [{ label: "Original", status: "APPROVED" }] });
    expect(list.body[0].files[0].url).toContain("/files/campaign/");

    const locked = await call("PATCH", `/me/brand-orders/${order.id}/contents/${created.body.id}`, brand.token, { caption: "autre" });
    expect(locked.status).toBe(409);
    expect(locked.body.code).toBe("CONTENT_LOCKED");
    const copy = await call("POST", `/me/brand-orders/${order.id}/contents/${created.body.id}/copy`, brand.token);
    expect(copy.status).toBe(201);
    expect((await db().brandContent.findUnique({ where: { id: copy.body.id } }))?.status).toBe("DRAFT");

    const journal = await db().auditLog.findMany({ where: { entity: "BrandContent", entityId: created.body.id } });
    expect(journal.map((j) => j.action)).toContain("brandcontent.approved");
  });

  it("refuse le fichier d’un autre et une autre commande", async () => {
    const { brand, order } = await setup(["Lomé"]);
    const other = await makeUser();
    const theirs = await videoFile(other.user.id);
    expect((await call("POST", `/me/brand-orders/${order.id}/contents`, brand.token, { title: "X", fileIds: [theirs.id] })).status).toBe(400);
    expect((await call("GET", `/me/brand-orders/${order.id}/contents`, await tokenFor(other.email))).status).toBe(404);
  });

  it("les fichiers d’un contenu ne sont pas effacés comme orphelins", async () => {
    const { brand, order } = await setup(["Lomé"]);
    const old = new Date(Date.now() - 3 * 24 * H);
    const kept = await videoFile(brand.user.id, old);
    const orphan = await videoFile(brand.user.id, old);
    await call("POST", `/me/brand-orders/${order.id}/contents`, brand.token, { title: "Gardé", fileIds: [kept.id] });
    await db().campaignFile.update({ where: { id: kept.id }, data: { createdAt: old } });
    await purgeOrphanFiles(env);
    expect(await db().campaignFile.findUnique({ where: { id: kept.id } })).not.toBeNull();
    expect(await db().campaignFile.findUnique({ where: { id: orphan.id } })).toBeNull();
  });
});

describe("File, rythme, sans doublon (étapes 63 à 66)", () => {
  it("planifie sur deux comptes de la même ville sans jamais doubler un contenu le même jour", async () => {
    const { brand, order } = await setup(["Lomé", "Lomé", "Kara"]);
    for (const t of ["A", "B", "C", "D"]) await approvedContent(brand.token, order.id, brand.user.id, t);
    const res = await call("POST", `/me/brand-orders/${order.id}/schedule`, brand.token, { fromDay: tomorrow(), days: 3, perDay: 2, evening: true });
    expect(res.status).toBe(201);
    const posts = await db().brandPost.findMany({ where: { account: { orderId: order.id } } });
    expect(posts.length).toBe(res.body.created);
    expect(posts.length).toBeGreaterThan(0);
    const keys = posts.map((p) => `${p.contentId}|${p.city}|${p.localDay}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(posts.every((p) => p.status === "QUEUED" && p.dedupeKey)).toBe(true);
    // 2 par jour au plus et par compte, comme demandé.
    const perDay = new Map<string, number>();
    for (const p of posts) perDay.set(`${p.accountId}|${p.localDay}`, (perDay.get(`${p.accountId}|${p.localDay}`) ?? 0) + 1);
    expect(Math.max(...perDay.values())).toBeLessThanOrEqual(2);
    // 20 h activée et gardée sur la commande.
    expect((await db().brandAccountOrder.findUnique({ where: { id: order.id } }))?.eveningWindow).toBe(true);

    // La base refuse elle-même un doublon.
    const p = posts[0];
    await expect(
      db().brandPost.create({ data: { accountId: p.accountId, contentId: p.contentId, dedupeKey: p.dedupeKey, status: "QUEUED" } }),
    ).rejects.toThrow();
  });

  it("calendrier, déplacement refusé sur une place prise, annulation", async () => {
    const { brand, order } = await setup(["Lomé", "Lomé"]);
    await approvedContent(brand.token, order.id, brand.user.id, "A");
    await approvedContent(brand.token, order.id, brand.user.id, "B");
    const day = tomorrow();
    await call("POST", `/me/brand-orders/${order.id}/schedule`, brand.token, { fromDay: day, days: 1, perDay: 1 });
    const cal = await call("GET", `/me/brand-orders/${order.id}/calendar?from=${day}&to=${day}`, brand.token);
    expect(cal.status).toBe(200);
    expect(cal.body).toHaveLength(2);
    expect(cal.body[0]).toMatchObject({ status: "QUEUED", account: { network: "TIKTOK" }, content: { title: expect.any(String) } });

    // Mettre le contenu du premier compte sur le second compte, même jour : impossible par la file,
    // mais déplacer le premier au lendemain l'est.
    const [first] = cal.body;
    const later = new Date(Date.now() + 48 * H).toISOString().slice(0, 10);
    const moved = await call("PATCH", `/me/brand-orders/${order.id}/posts/${first.id}`, brand.token, { localDay: later, slotHour: 11 });
    expect(moved.status).toBe(200);
    expect((await call("PATCH", `/me/brand-orders/${order.id}/posts/${first.id}`, brand.token, { localDay: later, slotHour: 10 })).status).toBe(400);
    expect((await call("POST", `/me/brand-orders/${order.id}/posts/${first.id}/cancel`, brand.token)).status).toBe(200);
    const cancelled = await db().brandPost.findUnique({ where: { id: first.id } });
    expect(cancelled).toMatchObject({ status: "CANCELLED", dedupeKey: null });
  });

  it("la variante de la langue du compte passe en premier", async () => {
    const { brand, order } = await setup(["Lomé"]);
    const id = await approvedContent(brand.token, order.id, brand.user.id, "A");
    const en = await call("POST", `/me/brand-orders/${order.id}/contents/${id}/variants`, brand.token, { label: "Anglais", language: "en", hook: "Hey!" });
    const fr = await call("POST", `/me/brand-orders/${order.id}/contents/${id}/variants`, brand.token, { label: "Accroche FR", language: "fr", hook: "Salut !" });
    await call("POST", `/me/brand-orders/${order.id}/contents/${id}/approve`, brand.token, { variantIds: [en.body.id, fr.body.id] });
    await call("POST", `/me/brand-orders/${order.id}/schedule`, brand.token, { fromDay: tomorrow(), days: 1, perDay: 1 });
    const [post] = await db().brandPost.findMany({ where: { account: { orderId: order.id } } });
    expect(post.variantId).toBe(fr.body.id);
  });
});

describe("Actions groupées (étape 67)", () => {
  it("pause et reprise par la marque, compte par compte ; une pause de l’équipe reste à l’équipe", async () => {
    const { brand, order, accounts } = await setup(["Lomé", "Kara", "Sokodé"]);
    await approvedContent(brand.token, order.id, brand.user.id, "A");
    await call("POST", `/me/brand-orders/${order.id}/schedule`, brand.token, { fromDay: tomorrow(), days: 1, perDay: 1 });
    await db().brandAccount.update({ where: { id: accounts[2].account.id }, data: { status: "PAUSED", pauseReason: "Vues faibles" } });
    const ids = accounts.map((a) => a.account.id);
    const pause = await call("POST", `/me/brand-orders/${order.id}/accounts/bulk`, brand.token, { accountIds: ids.slice(0, 2), action: "PAUSE" });
    expect(pause.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true]);
    expect(await db().brandPost.count({ where: { accountId: { in: ids.slice(0, 2) }, status: "QUEUED" } })).toBe(0);
    const resume = await call("POST", `/me/brand-orders/${order.id}/accounts/bulk`, brand.token, { accountIds: ids, action: "RESUME" });
    expect(resume.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true, false]);
    expect(resume.body.results[2].message).toMatch(/équipe/);
    const list = await call("GET", `/me/brand-orders/${order.id}/accounts`, brand.token);
    expect(list.body.map((a: { status: string }) => a.status).sort()).toEqual(["ACTIVE", "ACTIVE", "PAUSED"]);
    expect(list.body.find((a: { id: string }) => a.id === ids[2])).toMatchObject({ pausedByBrand: false, hasCreator: true });
  });
});

describe("Libération, publication guidée, réponses (étapes 64, 68, 70)", () => {
  it("de la file à la preuve", async () => {
    const { brand, order, accounts } = await setup(["Lomé"]);
    await approvedContent(brand.token, order.id, brand.user.id, "A", { aiGenerated: true });
    await call("POST", `/me/brand-orders/${order.id}/schedule`, brand.token, { fromDay: tomorrow(), days: 1, perDay: 1 });
    const [queued] = await db().brandPost.findMany({ where: { account: { orderId: order.id } } });
    // La fenêtre s'ouvre.
    await db().brandPost.update({ where: { id: queued.id }, data: { windowStart: new Date(Date.now() - 60_000), windowEnd: new Date(Date.now() + 2 * H) } });
    const run = await brandQueueJobs(env);
    expect(run.released).toBeGreaterThanOrEqual(1);
    const { token, creator, account } = accounts[0];
    const today = await call("GET", "/me/brand-posts", token);
    const mine = today.body.find((p: { id: string }) => p.id === queued.id);
    expect(mine).toMatchObject({ status: "RELEASED", canPublish: true, content: { aiGenerated: true, caption: expect.stringContaining("Kiosque") } });
    expect(mine.content.files).toHaveLength(1);
    expect((await db().notification.count({ where: { userId: creator.user.id, type: "NEW_TASK" } }))).toBeGreaterThan(0);

    const good = { url: `https://www.tiktok.com/@${account.handle}/video/7312345678901234567`, brandedContent: "true", aiLabel: "true" };
    expect((await publish(token, queued.id, { ...good, url: "https://www.tiktok.com/@moi/video/1" })).body.message).toMatch(/@moi/);
    expect((await publish(token, queued.id, { ...good, aiLabel: "false" })).body.message).toMatch(/étiquette IA/);
    expect((await publish(token, queued.id, good, false)).body.message).toMatch(/capture/);
    const ok = await publish(token, queued.id, good);
    expect(ok.status).toBe(201);
    expect(ok.body.late).toBe(false);
    const done = await db().brandPost.findUnique({ where: { id: queued.id }, include: { proofs: true } });
    expect(done).toMatchObject({ status: "PUBLISHED", brandedFlag: true, aiLabelFlag: true, lateAt: null });
    expect(done?.proofs.map((p) => p.kind).sort()).toEqual(["LINK", "SCREENSHOT"]);
    expect(done!.repliesUntil!.getTime() - done!.publishedAt!.getTime()).toBe(48 * H);
    expect((await publish(token, queued.id, good)).status).toBe(409);

    // Un autre créateur ne voit pas la publication.
    const stranger = await makeUser();
    expect((await publish(await tokenFor(stranger.email), queued.id, good)).status).toBe(404);

    // Réponses aux commentaires, sans clé IA : réponses types de la marque.
    await db().brandAccountOrder.update({ where: { id: order.id }, data: { brandVoice: JSON.stringify({ tone: "chaleureux", avoid: ["gratuit"], replies: ["Merci ! Écris-nous sur WhatsApp."] }) } });
    const sug = await call("POST", `/me/brand-posts/${queued.id}/replies/suggest`, token, { comment: "C’est combien ?" });
    expect(sug.body).toEqual({ replies: ["Merci ! Écris-nous sur WhatsApp."], by: "MODELES" });
    expect((await call("POST", `/me/brand-posts/${queued.id}/replies/done`, token, { count: 2 })).body.replies).toBe(2);
  });
});

describe("Retards (étape 69)", () => {
  it("en retard, rappel à 24 h, retrait à 72 h, l’équipe confie le compte et la publication revient en file", async () => {
    const { brand, order, accounts } = await setup(["Lomé"]);
    await approvedContent(brand.token, order.id, brand.user.id, "A");
    await call("POST", `/me/brand-orders/${order.id}/schedule`, brand.token, { fromDay: tomorrow(), days: 1, perDay: 1 });
    const [post] = await db().brandPost.findMany({ where: { account: { orderId: order.id } } });
    const start = new Date(Date.now() - 4 * H);
    await db().brandPost.update({ where: { id: post.id }, data: { windowStart: start, windowEnd: new Date(start.getTime() + 3 * H) } });
    const end = new Date(start.getTime() + 3 * H);
    const { creator, account } = accounts[0];

    await brandQueueJobs(env, new Date(start.getTime() + 60_000));
    expect((await db().brandPost.findUnique({ where: { id: post.id } }))?.status).toBe("RELEASED");
    await brandQueueJobs(env, new Date(end.getTime() + 60_000));
    expect((await db().brandPost.findUnique({ where: { id: post.id } }))?.status).toBe("LATE");
    // Deux passages : un seul rappel.
    await brandQueueJobs(env, new Date(end.getTime() + 25 * H));
    await brandQueueJobs(env, new Date(end.getTime() + 25 * H));
    const reminded = await db().brandPost.findUnique({ where: { id: post.id } });
    expect(reminded?.remindedWaAt).not.toBeNull();
    expect(await db().notification.count({ where: { userId: creator.user.id, title: { startsWith: "Dernier rappel" } } })).toBe(1);

    const r = await brandQueueJobs(env, new Date(end.getTime() + 73 * H));
    expect(r.reassigned).toBe(1);
    expect(await db().brandPost.findUnique({ where: { id: post.id } })).toMatchObject({ status: "REASSIGNED", dedupeKey: null });
    expect((await db().brandAccount.findUnique({ where: { id: account.id } }))?.creatorId).toBeNull();
    expect(await db().brandAccountOperator.findFirst({ where: { accountId: account.id, creatorId: creator.user.id } })).toMatchObject({ endReason: "LATE" });

    const { user: mod, email } = await makeUser({ staffRole: "MODERATOR" });
    const modToken = await tokenFor(email);
    const queue = await call("GET", "/staff/brand-accounts/queue", modToken);
    expect(queue.body.toReassign.find((a: { id: string }) => a.id === account.id)).toMatchObject({ postsToRedo: 1 });

    const support = await makeUser({ staffRole: "SUPPORT" });
    const next = await makeUser({ level: 2 });
    expect((await call("POST", `/staff/brand-accounts/queue/accounts/${account.id}/assign`, await tokenFor(support.email), { creatorId: next.user.id, reason: "x" })).status).toBe(403);
    expect((await call("POST", `/staff/brand-accounts/queue/accounts/${account.id}/assign`, modToken, { creatorId: next.user.id, reason: "" })).status).toBe(400);
    const assigned = await call("POST", `/staff/brand-accounts/queue/accounts/${account.id}/assign`, modToken, { creatorId: next.user.id, reason: "Créatrice fiable de Lomé" });
    expect(assigned.status).toBe(200);
    expect(assigned.body.requeued).toBe(1);
    expect((await db().brandAccount.findUnique({ where: { id: account.id } }))?.creatorId).toBe(next.user.id);
    const redo = await db().brandPost.findFirst({ where: { accountId: account.id, status: "QUEUED" } });
    expect(redo?.contentId).toBe(post.contentId);
    expect((await db().brandPost.findUnique({ where: { id: post.id } }))?.replacedById).toBe(redo?.id);
    expect(await db().auditLog.count({ where: { entityId: account.id, action: "brandaccount.reassigned", actorId: mod.id } })).toBe(1);
    expect((await call("POST", `/staff/brand-accounts/queue/accounts/${account.id}/assign`, modToken, { creatorId: next.user.id, reason: "encore" })).status).toBe(409);
  });

  it("retrait à 72 h : les autres publications du créateur retiré et la file attendent le nouveau créateur (revue)", async () => {
    const { brand, order, accounts } = await setup(["Lomé"]);
    for (const t of ["A", "B", "C"]) await approvedContent(brand.token, order.id, brand.user.id, t);
    await call("POST", `/me/brand-orders/${order.id}/schedule`, brand.token, { fromDay: tomorrow(), days: 1, perDay: 3 });
    const posts = await db().brandPost.findMany({ where: { account: { orderId: order.id } }, orderBy: { windowStart: "asc" } });
    expect(posts).toHaveLength(3);
    const [first, second, queued] = posts;
    const t0 = new Date(Date.now() - 100 * H);
    await db().brandPost.update({ where: { id: first.id }, data: { windowStart: t0, windowEnd: new Date(t0.getTime() + 3 * H) } });
    await db().brandPost.update({ where: { id: second.id }, data: { windowStart: new Date(t0.getTime() + 3 * H), windowEnd: new Date(t0.getTime() + 6 * H) } });
    const at = (h: number) => new Date(t0.getTime() + h * H + 60_000);
    await brandQueueJobs(env, at(0));
    await brandQueueJobs(env, at(3));
    await brandQueueJobs(env, at(6));
    expect((await db().brandPost.findUnique({ where: { id: second.id } }))?.status).toBe("LATE");

    const r = await brandQueueJobs(env, at(75.5));
    expect(r.reassigned).toBe(1);
    const { account, token } = accounts[0];
    expect((await db().brandAccount.findUnique({ where: { id: account.id } }))?.creatorId).toBeNull();
    // Ni la deuxième publication en retard ni celle en file ne sont perdues, et l'ancien créateur ne peut plus publier.
    expect(await db().brandPost.findUnique({ where: { id: second.id } })).toMatchObject({ status: "CANCELLED", dedupeKey: null });
    expect((await db().brandPost.findUnique({ where: { id: queued.id } }))?.status).toBe("CANCELLED");
    expect((await publish(token, second.id, { url: `https://www.tiktok.com/@${account.handle}/video/1`, brandedContent: "true", aiLabel: "false" })).status).not.toBe(201);

    const { email } = await makeUser({ staffRole: "MODERATOR" });
    const modToken = await tokenFor(email);
    const queue = await call("GET", "/staff/brand-accounts/queue", modToken);
    expect(queue.body.toReassign.find((a: { id: string }) => a.id === account.id)).toMatchObject({ postsToRedo: 3 });
    const next = await makeUser({ level: 2 });
    const assigned = await call("POST", `/staff/brand-accounts/queue/accounts/${account.id}/assign`, modToken, { creatorId: next.user.id, reason: "Relève" });
    expect(assigned.body.requeued).toBe(3);
    // Un passage plus tard, rien n'est retiré au nouveau créateur.
    await brandQueueJobs(env);
    expect(await db().brandPost.count({ where: { accountId: account.id, status: "QUEUED" } })).toBe(3);
    expect((await db().brandAccount.findUnique({ where: { id: account.id } }))?.creatorId).toBe(next.user.id);
  });

  it("fenêtre passée pendant un arrêt : personne n'est sanctionné, la publication revient en file, sauf contenu archivé (revue)", async () => {
    const { brand, order, accounts } = await setup(["Lomé"]);
    const keep = await approvedContent(brand.token, order.id, brand.user.id, "A");
    const gone = await approvedContent(brand.token, order.id, brand.user.id, "B");
    await call("POST", `/me/brand-orders/${order.id}/schedule`, brand.token, { fromDay: tomorrow(), days: 1, perDay: 2 });
    const posts = await db().brandPost.findMany({ where: { account: { orderId: order.id } } });
    const past = new Date(Date.now() - 100 * H);
    for (const [i, p] of posts.entries()) {
      const start = new Date(past.getTime() + i * 3 * H);
      await db().brandPost.update({ where: { id: p.id }, data: { windowStart: start, windowEnd: new Date(start.getTime() + 3 * H) } });
    }
    await call("POST", `/me/brand-orders/${order.id}/contents/${gone}/archive`, brand.token, {});
    // Archivé : ses publications quittent la file et ne reviennent jamais.
    const r = await brandQueueJobs(env);
    expect(r.late + r.reassigned).toBe(0);
    const { account } = accounts[0];
    expect((await db().brandAccount.findUnique({ where: { id: account.id } }))?.creatorId).toBe(accounts[0].creator.user.id);
    const missed = await db().brandPost.findMany({ where: { accountId: account.id, statusReason: { contains: "replacée" } } });
    expect(missed.map((p) => p.contentId)).toEqual([keep]);
    await brandQueueJobs(env);
    const queued = await db().brandPost.findMany({ where: { accountId: account.id, status: "QUEUED" } });
    expect(queued.map((p) => p.contentId)).toEqual([keep]);
    expect(queued[0].windowStart!.getTime()).toBeGreaterThan(Date.now());
  });

  it("publiée en retard : marquée en retard", async () => {
    const { brand, order, accounts } = await setup(["Lomé"]);
    await approvedContent(brand.token, order.id, brand.user.id, "A");
    await call("POST", `/me/brand-orders/${order.id}/schedule`, brand.token, { fromDay: tomorrow(), days: 1, perDay: 1 });
    const [post] = await db().brandPost.findMany({ where: { account: { orderId: order.id } } });
    const start = new Date(Date.now() - 5 * H);
    await db().brandPost.update({ where: { id: post.id }, data: { windowStart: start, windowEnd: new Date(start.getTime() + 3 * H) } });
    await brandQueueJobs(env, new Date(start.getTime() + 60_000));
    await brandQueueJobs(env);
    const { token, account } = accounts[0];
    const res = await publish(token, post.id, { url: `https://www.tiktok.com/@${account.handle}/video/1`, brandedContent: "true", aiLabel: "false" });
    expect(res.status).toBe(201);
    expect(res.body.late).toBe(true);
    const done = await db().brandPost.findUnique({ where: { id: post.id } });
    expect(done?.lateAt).not.toBeNull();
    expect(done?.lateMinutes).toBeGreaterThanOrEqual(119);
  });
});
