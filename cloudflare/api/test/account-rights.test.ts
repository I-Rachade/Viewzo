import { createExecutionContext, createScheduledController, env, SELF, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { eraseFiles } from "../src/account-deletion";
import { PART_BYTES, purgeStaleUploads } from "../src/campaign-uploads";
import { prismaFor } from "../src/db";
import { deviceOf } from "../src/devices";
import { isMinor } from "../src/identity";
import worker from "../src/index";
import { eraseOldCaptures, KEEP_CAPTURES_DAYS } from "../src/retention";
import { signJwt } from "../src/sessions";
import { TERMS_VERSION } from "../src/terms";
import { login, makeUser, tokenFor } from "./helpers";

const DAY = 24 * 3600 * 1000;
const PASSWORD = "secret-password";

async function call(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: {
      ...(body instanceof Uint8Array ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

/** A paid campaign of [advertiserId] that ended, with one post of [creatorId]. */
async function endedPost(advertiserId: string, creatorId: string, opts: { endedDaysAgo?: number; review?: string; status?: string } = {}) {
  const db = prismaFor(env);
  const ended = new Date(Date.now() - (opts.endedDaysAgo ?? 100) * DAY);
  const campaign = await db.campaign.create({
    data: {
      code: `VZ${crypto.randomUUID().slice(0, 8)}`,
      advertiserId,
      title: "Lancement",
      objective: "AWARENESS",
      package: "BASIC",
      contentCase: "READY",
      budget: 40_000,
      language: "fr",
      status: (opts.status as never) ?? "COMPLETED",
      fundedAt: new Date(ended.getTime() - 7 * DAY),
      startsAt: new Date(ended.getTime() - 7 * DAY),
      endsAt: ended,
      productPickup: "Chez Ama, Tokoin",
      tasks: { create: { network: "TIKTOK", contentType: "PROVIDED_ASSETS", budget: 40_000, position: 0, creatorRatePer1000: 450 } },
    },
    include: { tasks: true },
  });
  const key = `proofs/${crypto.randomUUID()}.png`;
  await env.FILES.put(key, "capture");
  const assignment = await db.taskAssignment.create({
    data: {
      taskId: campaign.tasks[0].id,
      creatorId,
      status: "SUBMITTED",
      submittedAt: ended,
      postUrl: "https://www.tiktok.com/@ama/video/1",
      reviewStatus: (opts.review as never) ?? "VALIDATED",
      validViews: 1000,
      earned: 450,
      proofs: {
        create: { kind: "SCREENSHOT", fileKey: key, sha256: crypto.randomUUID(), ip: "10.0.0.1", deviceId: "d1", uploadedAt: ended },
      },
    },
    include: { proofs: true },
  });
  return { campaign, assignment, key, proof: assignment.proofs[0] };
}

describe("terms and age", () => {
  beforeEach(async () => {
    await prismaFor(env).allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
  });

  const signUp = async (extra: object) => {
    const value = `new-${crypto.randomUUID().slice(0, 8)}@viewzo.test`;
    const ticket = await signJwt(env, { purpose: "register", kind: "email", value }, 600);
    return call(
      "POST",
      "/auth/register/complete",
      undefined,
      { ticket, password: "motdepasse1", role: "CREATOR", country: "TG", ...extra },
      { "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36" },
    );
  };

  it("records the agreement of a new account with its date and version", async () => {
    const res = await signUp({ acceptTerms: true });
    expect(res.status).toBe(201);
    expect(res.body.user.termsAccepted).toBe(true);
    const saved = await prismaFor(env).termsAcceptance.findMany({ where: { userId: res.body.user.id } });
    expect(saved).toEqual([expect.objectContaining({ version: TERMS_VERSION, userAgent: expect.stringContaining("Windows") })]);
    expect(Math.abs(Date.now() - saved[0].acceptedAt.getTime())).toBeLessThan(60_000);

    const refused = await signUp({ acceptTerms: false });
    expect(refused).toMatchObject({ status: 400, body: { message: expect.stringContaining("18 ans") } });
  });

  it("lets older apps sign up, and asks these accounts once", async () => {
    const res = await signUp({});
    expect(res.body.user.termsAccepted).toBe(false);
    const token = res.body.accessToken;
    const [first, second] = [await call("POST", "/me/terms", token), await call("POST", "/me/terms", token)];
    expect(first.body.termsAccepted).toBe(true);
    expect(second.body.termsAcceptedAt).toBe(first.body.termsAcceptedAt);
    expect(await prismaFor(env).termsAcceptance.count({ where: { userId: res.body.user.id } })).toBe(1);
  });

  it("knows who is under 18 on an ID", () => {
    const now = new Date("2026-12-28T10:00:00Z");
    expect(isMinor("2008-12-28", now)).toBe(false);
    expect(isMinor("2008-12-29", now)).toBe(true);
    expect(isMinor("1990-01-01", now)).toBe(false);
    expect(isMinor(null, now)).toBe(false);
    // Born a 29 February: 18 on 1 March 2026.
    expect(isMinor("2008-02-29", new Date("2026-02-28T23:00:00Z"))).toBe(true);
    expect(isMinor("2008-02-29", new Date("2026-03-01T01:00:00Z"))).toBe(false);
  });

  it("never approves a minor's ID, by the team either", async () => {
    const { user } = await makeUser();
    const check = await prismaFor(env).identityCheck.create({
      data: { userId: user.id, provider: "local", status: "IN_REVIEW", dateOfBirth: "2015-05-05" },
    });
    const staff = await tokenFor((await makeUser({ staffRole: "MODERATOR" })).email);
    const res = await call("POST", `/staff/identity/${check.id}/review`, staff, { decision: "APPROVE" });
    expect(res).toMatchObject({ status: 400, body: { message: expect.stringContaining("18 ans") } });
  });
});

describe("password and devices", () => {
  it("changes the password with the current one, and ends the other sessions", async () => {
    const { email } = await makeUser();
    const [here, elsewhere] = [await tokenFor(email), await tokenFor(email)];
    const wrong = await call("POST", "/auth/password/change", here, { current: "faux", password: "nouveau-pass1" });
    expect(wrong).toMatchObject({ status: 403, body: { message: "Mot de passe incorrect" } });
    const weak = await call("POST", "/auth/password/change", here, { current: PASSWORD, password: "court" });
    expect(weak.status).toBe(400);

    const ok = await call("POST", "/auth/password/change", here, { current: PASSWORD, password: "nouveau-pass1" });
    expect(ok.status).toBe(200);
    expect((await call("GET", "/me", ok.body.accessToken)).status).toBe(200);
    expect((await call("GET", "/me", elsewhere)).status).toBe(401);
    expect((await login(email, PASSWORD)).res.status).toBe(401);
    expect((await login(email, "nouveau-pass1")).res.status).toBe(200);
  });

  it("locks the account after five wrong current passwords", async () => {
    const { email } = await makeUser();
    const token = await tokenFor(email);
    for (let i = 0; i < 5; i++) await call("POST", "/me/deletion", token, { password: "faux" });
    expect((await call("POST", "/me/deletion", token, { password: PASSWORD })).status).toBe(429);
  });

  it("lists the signed-in devices and ends one, or all the others", async () => {
    const { email } = await makeUser();
    const other = await makeUser();
    const [a, b, d] = [await tokenFor(email), await tokenFor(email), await tokenFor(email)];
    const foreign = await tokenFor(other.email);
    const list = (await call("GET", "/me/sessions", a)).body as { id: string; current: boolean }[];
    expect(list).toHaveLength(3);
    expect(list.filter((s) => s.current)).toHaveLength(1);

    const ofB = ((await call("GET", "/me/sessions", b)).body as typeof list).find((s) => s.current)!;
    await call("DELETE", `/me/sessions/${ofB.id}`, foreign);
    expect((await call("GET", "/me", b)).status).toBe(200);
    expect((await call("DELETE", `/me/sessions/${ofB.id}`, a)).status).toBe(204);
    expect((await call("GET", "/me", b)).status).toBe(401);

    expect((await call("POST", "/me/sessions/end-others", a)).status).toBe(204);
    expect((await call("GET", "/me", d)).status).toBe(401);
    expect((await call("GET", "/me", a)).status).toBe(200);
  });

  it("names a device from its User-Agent", () => {
    const chrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
    expect(deviceOf(chrome)).toEqual({ kind: "COMPUTER", label: "Chrome · Windows" });
    expect(deviceOf(chrome + " Edg/140.0")).toEqual({ kind: "COMPUTER", label: "Edge · Windows" });
    expect(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1")).toEqual({
      kind: "PHONE",
      label: "Safari · iPhone",
    });
    expect(deviceOf("Dart/3.13 (dart:io)")).toEqual({ kind: "APP", label: "Application Viewzo" });
    expect(deviceOf(null)).toEqual({ kind: "COMPUTER", label: "Appareil inconnu" });
  });
});

describe("export and deletion of an account", () => {
  it("exports what the account holds, without its secrets", async () => {
    const { user, email } = await makeUser({ balance: 5_000 });
    const advertiser = await makeUser();
    await endedPost(advertiser.user.id, user.id);
    await prismaFor(env).socialConnection.create({ data: { userId: user.id, network: "TIKTOK", accessToken: "tok-secret" } });
    const res = await call("GET", "/me/export", await tokenFor(email));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="viewzo-mes-donnees-\d{4}-\d\d-\d\d\.json"/);
    expect(res.body.account).toMatchObject({ id: user.id, email, phone: user.phone });
    expect(res.body.publications[0]).toMatchObject({ validViews: 1000, proofs: [{ fileUrl: expect.stringContaining("/files/proofs/") }] });
    expect(res.body.wallet.transactions).toHaveLength(1);
    const text = JSON.stringify(res.body);
    for (const secret of ["tok-secret", "scrypt$", "tokenHash", advertiser.email]) expect(text).not.toContain(secret);
  });

  it("says what to finish first, and refuses until then", async () => {
    const { user, email } = await makeUser({ balance: 5_000 });
    const other = await makeUser();
    await endedPost(user.id, other.user.id, { endedDaysAgo: -5, status: "ACTIVE" });
    const token = await tokenFor(email);
    const state = await call("GET", "/me/deletion", token);
    expect(state.body.blockers.map((b: { link: string }) => b.link)).toEqual(["/wallet", "/campaigns"]);
    expect(state.body.forfeited).toBe(0);

    const refused = await call("POST", "/me/deletion", token, { password: PASSWORD });
    expect(refused).toMatchObject({ status: 409, body: { code: "DELETION_BLOCKED" } });
    expect((await call("GET", "/me", token)).status).toBe(200);

    const staff = await makeUser({ staffRole: "MODERATOR" });
    expect((await call("POST", "/me/deletion", await tokenFor(staff.email), { password: PASSWORD })).status).toBe(409);
  });

  it("creates, exports and deletes an account: nothing that names the person is left", async () => {
    const db = prismaFor(env);
    const { user, email } = await makeUser({ balance: 100 });
    const other = await makeUser();
    await db.user.update({ where: { id: user.id }, data: { firstName: "Séna-Akouvi" } });
    await db.userProfile.create({ data: { userId: user.id, type: "ADVERTISER" } });
    // As a creator, as an advertiser and as a shop.
    const post = await endedPost(other.user.id, user.id);
    const own = await endedPost(user.id, other.user.id);
    await env.FILES.put("campaigns/logo-x.png", "logo");
    await env.FILES.put("shop/x.png", "photo");
    await db.campaignFile.create({
      data: { ownerId: user.id, campaignId: own.campaign.id, purpose: "ASSET", kind: "IMAGE", name: "logo", key: "campaigns/logo-x.png", mimeType: "image/png", sizeBytes: 4, sha256: "x" },
    });
    await db.shopImage.create({ data: { ownerId: user.id, key: "shop/x.png", mimeType: "image/png", size: 5 } });
    const shop = await db.shop.create({
      data: { ownerId: user.id, slug: "chez-sena", name: "Chez Séna-Akouvi", country: "TG", whatsapp: user.phone!, address: "Bè" },
    });
    const order = await db.marketInquiry.create({
      data: {
        shopId: shop.id, code: "VZDEL01", name: "Robe", unitPrice: 5000, buyerName: "Kofi", buyerPhone: "+22890111111",
        deliveries: { create: { ref: "VZDEL01-1", status: "DELIVERED", codAmount: 5000, creditedAt: new Date(), deliveredAt: new Date() } },
      },
    });
    await db.liveProduct.create({ data: { sellerId: user.id, name: "Robe", price: 5000 } });
    await db.identityCheck.create({
      data: { userId: user.id, provider: "local", status: "APPROVED", fullName: "Séna-Akouvi MENSAH", dateOfBirth: "1999-01-01", documentNumberHash: "h-sena" },
    });
    await db.otpChallenge.create({ data: { target: user.phone!, codeHash: "x", expiresAt: new Date() } });
    await db.payment.create({
      data: { userId: user.id, kind: "PAYOUT", provider: "local", reference: `R-${user.id}`, amount: 1000, phone: "+22890222222", status: "SUCCEEDED" },
    });

    const token = await tokenFor(email);
    expect((await call("GET", "/me/export", token)).status).toBe(200);
    expect((await call("GET", "/me/deletion", token)).body).toEqual({ blockers: [], forfeited: 100 });
    expect((await call("POST", "/me/deletion", token, { password: "faux" })).status).toBe(403);
    const gone = await call("POST", "/me/deletion", token, { password: PASSWORD });
    expect(gone.status).toBe(204);

    // Out everywhere, and the e-mail is free again.
    expect((await call("GET", "/me", token)).status).toBe(401);
    expect((await login(email)).res.status).toBe(401);
    await db.user.update({ where: { id: other.user.id }, data: { email } });

    const after = await db.user.findUniqueOrThrow({ where: { id: user.id }, include: { profiles: true, sessions: true } });
    expect(after).toMatchObject({ firstName: null, phone: null, email: null, passwordHash: null, profiles: [], sessions: [] });
    expect(after.deletedAt).not.toBeNull();

    // No table still holds a word that names the person or their buyer
    // (payments aside: their number and name stay for the accounts).
    const { results: tables } = await env.DB.prepare(
      `SELECT "name" FROM sqlite_master WHERE "type" = 'table' AND "name" NOT GLOB 'sqlite_*' AND "name" NOT GLOB '_cf_*' AND "name" <> 'd1_migrations'`,
    ).all<{ name: string }>();
    for (const { name } of tables) {
      const { results } = await env.DB.prepare(`SELECT * FROM "${name}"`).all();
      const text = JSON.stringify(results);
      for (const word of ["Akouvi", user.phone!, "Kofi", "+22890111111", "h-sena"]) {
        expect(text.includes(word), `${name} still says ${word}`).toBe(false);
      }
    }

    // What others and the accounts need is still there.
    expect(await db.transaction.count({ where: { userId: user.id } })).toBe(1);
    expect(await db.payment.count({ where: { userId: user.id } })).toBe(1);
    expect(await db.taskAssignment.findUniqueOrThrow({ where: { id: post.assignment.id }, include: { proofs: true } })).toMatchObject({
      validViews: 1000, earned: 450, postUrl: null, proofs: [],
    });
    expect(await db.taskAssignment.findUnique({ where: { id: own.assignment.id } })).not.toBeNull();
    expect((await db.campaign.findUniqueOrThrow({ where: { id: own.campaign.id } })).productPickup).toBeNull();
    expect(await db.marketDelivery.count({ where: { inquiryId: order.id, codAmount: 5000 } })).toBe(1);
    expect((await call("GET", "/market/shops/chez-sena")).status).toBe(404);
    expect(await db.auditLog.count({ where: { entityId: user.id, action: "ACCOUNT_DELETE" } })).toBe(1);

    // The files too, by the Worker itself or by the jobs.
    await eraseFiles(env);
    for (const key of [post.key, "campaigns/logo-x.png", "shop/x.png"]) expect(await env.FILES.head(key)).toBeNull();
    expect(await env.FILES.head(own.key)).not.toBeNull();
    expect(await db.fileToErase.count()).toBe(0);
  });

  it("keeps a fingerprint, and nothing readable, of somebody the team shut out", async () => {
    const db = prismaFor(env);
    const { user, email } = await makeUser();
    await db.socialAccount.create({
      data: { userId: user.id, network: "TIKTOK", handle: "@triche", handleKey: "triche", verificationCode: crypto.randomUUID(), status: "SUSPENDED" },
    });
    await db.identityCheck.create({
      data: { userId: user.id, provider: "local", status: "APPROVED", fullName: "T R", dateOfBirth: "1990-01-01", documentNumberHash: "h-triche" },
    });
    expect((await call("POST", "/me/deletion", await tokenFor(email), { password: PASSWORD })).status).toBe(204);
    expect(await db.identityCheck.findFirstOrThrow({ where: { userId: user.id } })).toMatchObject({
      fullName: null, dateOfBirth: null, documentNumberHash: "h-triche",
    });
    expect(await db.socialAccount.count({ where: { network: "TIKTOK", handleKey: "triche" } })).toBe(1);
  });
});

describe("erasing old captures", () => {
  it("erases them after the keeping time, never while they are needed", async () => {
    const db = prismaFor(env);
    const [a, b] = [await makeUser(), await makeUser()];
    const old = await endedPost(a.user.id, b.user.id, { endedDaysAgo: KEEP_CAPTURES_DAYS + 1 });
    const recent = await endedPost(a.user.id, b.user.id, { endedDaysAgo: KEEP_CAPTURES_DAYS - 1 });
    const waiting = await endedPost(a.user.id, b.user.id, { endedDaysAgo: 200, review: "TO_REVIEW" });
    const disputed = await endedPost(a.user.id, b.user.id, { endedDaysAgo: 200 });
    await db.dispute.create({ data: { assignmentId: disputed.assignment.id, openedById: b.user.id, side: "CREATOR", reason: "Vues" } });

    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "*/10 * * * *", scheduledTime: Date.now() }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await env.FILES.head(old.key)).toBeNull();
    for (const x of [recent, waiting, disputed]) expect(await env.FILES.head(x.key)).not.toBeNull();
    expect(await eraseOldCaptures(env)).toBe(0);

    const proof = await db.postProof.findUniqueOrThrow({ where: { id: old.proof.id } });
    expect(proof).toMatchObject({ fileKey: null, sha256: old.proof.sha256 });
    expect(proof.fileErasedAt).not.toBeNull();
    const staff = await tokenFor((await makeUser({ staffRole: "MODERATOR" })).email);
    const page = await call("GET", `/staff/posts/${old.assignment.id}`, staff);
    expect(page.body.proofs[0]).toMatchObject({ fileUrl: null, fileErasedAt: expect.any(String) });
  });
});

describe("big campaign files in parts", () => {
  const mp4 = (size: number) => {
    const bytes = new Uint8Array(size);
    bytes.set([0, 0, 0, 24, ...new TextEncoder().encode("ftypisom")]);
    for (let i = PART_BYTES; i < size; i += PART_BYTES) bytes[i] = i / PART_BYTES;
    return bytes;
  };
  const part = (bytes: Uint8Array, n: number) => bytes.slice((n - 1) * PART_BYTES, n * PART_BYTES);
  async function advertiser() {
    const { user, email } = await makeUser();
    await prismaFor(env).userProfile.create({ data: { userId: user.id, type: "ADVERTISER" } });
    return { user, token: await tokenFor(email) };
  }

  it("takes a video of 100 MB with cuts on the way", { timeout: 60_000 }, async () => {
    const { token } = await advertiser();
    const video = mp4(100 * 1024 * 1024);
    const start = await call("POST", "/me/campaign-uploads", token, { name: "pub été.mp4", sizeBytes: video.length });
    expect(start.status).toBe(201);
    expect(start.body).toMatchObject({ partBytes: PART_BYTES, parts: 20, received: [] });
    const path = `/me/campaign-uploads/${start.body.id}`;
    for (let n = 1; n <= 12; n++) expect((await call("PUT", `${path}/parts/${n}`, token, part(video, n))).status).toBe(200);
    // The line drops in part 13: only half of it arrives.
    const cut = await call("PUT", `${path}/parts/13`, token, part(video, 13).slice(0, 1000));
    expect(cut).toMatchObject({ status: 400, body: { message: "Morceau incomplet" } });
    const early = await call("POST", `${path}/complete`, token);
    expect(early).toMatchObject({ status: 409, body: { code: "UPLOAD_INCOMPLETE" } });

    // Back online: the browser asks what is there and sends the rest.
    const received = (await call("GET", path, token)).body.received as number[];
    expect(received).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    for (let n = 13; n <= 20; n++) await call("PUT", `${path}/parts/${n}`, token, part(video, n));
    const done = await call("POST", `${path}/complete`, token);
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({ kind: "VIDEO", name: "pub été.mp4", mimeType: "video/mp4", sizeBytes: video.length });
    // The answer got lost: asking again gives the same file.
    expect((await call("POST", `${path}/complete`, token)).body.id).toBe(done.body.id);

    const link = new URL(done.body.url);
    const opened = await SELF.fetch(`https://api.test${link.pathname}${link.search}`);
    const digest = async (b: BufferSource) => new Uint8Array(await crypto.subtle.digest("SHA-256", b)).toString();
    expect(await digest(await opened.arrayBuffer())).toBe(await digest(video));
    expect(await prismaFor(env).campaignUpload.count({ where: { id: start.body.id } })).toBe(0);
  });

  it("refuses what a campaign does not take, and other people's uploads", async () => {
    const { token } = await advertiser();
    const post = (body: object, t = token) => call("POST", "/me/campaign-uploads", t, body);
    expect((await post({ name: "x.mp4", sizeBytes: 100 * 1024 * 1024 + 1 })).body.message).toContain("100 Mo");
    expect((await post({ name: "x.mp4", sizeBytes: 100 }, await tokenFor((await makeUser()).email))).status).toBe(403);

    const text = (await post({ name: "x.mp4", sizeBytes: 100 })).body;
    const bad = await call("PUT", `/me/campaign-uploads/${text.id}/parts/1`, token, new Uint8Array(100).fill(65));
    expect(bad.body.message).toContain("Format non pris en charge");
    // An image may not be as big as a video.
    const big = (await post({ name: "x.jpg", sizeBytes: 12 * 1024 * 1024 })).body;
    const jpg = new Uint8Array(PART_BYTES);
    jpg.set([0xff, 0xd8, 0xff]);
    expect((await call("PUT", `/me/campaign-uploads/${big.id}/parts/1`, token, jpg)).body.message).toContain("trop lourd");
    expect((await call("PUT", `/me/campaign-uploads/${big.id}/parts/4`, token, jpg)).body.message).toBe("Morceau inconnu");

    const other = await advertiser();
    expect((await call("GET", `/me/campaign-uploads/${big.id}`, other.token)).status).toBe(404);
    expect((await call("DELETE", `/me/campaign-uploads/${big.id}`, token)).status).toBe(204);
    expect((await call("GET", `/me/campaign-uploads/${big.id}`, token)).status).toBe(404);
  });

  it("drops uploads left alone for a day", async () => {
    const { token } = await advertiser();
    const { id } = (await call("POST", "/me/campaign-uploads", token, { name: "a.mp4", sizeBytes: 100 })).body;
    expect(await purgeStaleUploads(env)).toBe(0);
    expect(await purgeStaleUploads(env, new Date(Date.now() + 2 * DAY))).toBeGreaterThanOrEqual(1);
    expect((await call("GET", `/me/campaign-uploads/${id}`, token)).status).toBe(404);
  });
});
