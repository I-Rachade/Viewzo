import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaFor } from "../src/db";
import { notificationMail, sendNotificationMails } from "../src/notification-mails";
import { channelsFor, DEFAULT_SETTINGS, readSettings } from "../src/notification-settings";
import { notify, notifyMany } from "../src/notifications";
import { codeHash } from "../src/otp";
import { makeUser, tokenFor } from "./helpers";

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const CODE = "123456";

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** The code sent last to [target] becomes [CODE]. */
async function knowCode(target: string) {
  const db = prismaFor(env);
  const last = await db.otpChallenge.findFirstOrThrow({ where: { target }, orderBy: { createdAt: "desc" } });
  await db.otpChallenge.update({ where: { id: last.id }, data: { codeHash: codeHash(env, target, CODE) } });
}

describe("login with a code", () => {
  it("opens an account that has a password, by phone or by e-mail", async () => {
    const { user, email } = await makeUser();
    for (const identifier of [user.phone!, email]) {
      const start = await call("POST", "/auth/code/start", undefined, { identifier });
      expect(start).toEqual({ status: 200, body: { sentTo: identifier } });
      await knowCode(identifier);
      const res = await call("POST", "/auth/code/login", undefined, { identifier, code: CODE });
      expect(res.status).toBe(200);
      expect(res.body.user.id).toBe(user.id);
      // One code, one login.
      expect((await call("POST", "/auth/code/login", undefined, { identifier, code: CODE })).status).toBe(401);
    }
  });

  it("does not say whether a number has an account, and sends nothing to a stranger", async () => {
    const identifier = "+22899887766";
    expect(await call("POST", "/auth/code/start", undefined, { identifier })).toEqual({
      status: 200,
      body: { sentTo: identifier },
    });
    expect(await prismaFor(env).otpChallenge.count({ where: { target: identifier } })).toBe(0);
    const res = await call("POST", "/auth/code/login", undefined, { identifier, code: CODE });
    expect(res.status).toBe(401);
    expect(await prismaFor(env).user.count({ where: { phone: identifier } })).toBe(0);
  });

  it("keeps the password for the team, and refuses unknown channels", async () => {
    const { user } = await makeUser({ staffRole: "FINANCE" });
    await call("POST", "/auth/code/start", undefined, { identifier: user.phone });
    await knowCode(user.phone!);
    const res = await call("POST", "/auth/code/login", undefined, { identifier: user.phone, code: CODE });
    expect(res).toMatchObject({ status: 403, body: { code: "PASSWORD_LOGIN_REQUIRED" } });
    const bad = await call("POST", "/auth/code/start", undefined, { identifier: user.phone, channel: "voice" });
    expect(bad.status).toBe(400);
  });

  it("asks for WhatsApp first, and for SMS when chosen", async () => {
    const { user } = await makeUser();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await call("POST", "/auth/code/start", undefined, { identifier: user.phone });
    await prismaFor(env).otpChallenge.deleteMany({ where: { target: user.phone! } });
    await call("POST", "/auth/code/start", undefined, { identifier: user.phone, channel: "sms" });
    const lines = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    expect(lines.filter((l) => l.startsWith("[whatsapp]"))).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith("[sms]"))).toHaveLength(1);
  });
});

describe("notification settings", () => {
  beforeEach(async () => {
    await prismaFor(env).notification.updateMany({ data: { emailDue: false } });
  });

  it("starts with everything in the app and money by e-mail", () => {
    expect(readSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(readSettings("not json")).toEqual(DEFAULT_SETTINGS);
    expect(readSettings('{"LIVES":{"app":false}}').LIVES).toEqual({ app: false, email: false });
    expect(channelsFor("WITHDRAWAL_UPDATED", null)).toEqual({ app: true, email: true });
    // Alerts of the platform cannot be silenced.
    expect(channelsFor("OPS_ALERT", '{"ACTIONS":{"app":false}}')).toEqual({ app: true, email: false });
  });

  it("changes one switch at a time and keeps the others", async () => {
    const token = await tokenFor((await makeUser()).email);
    expect((await call("GET", "/me/notifications/settings", token)).body).toEqual({ settings: DEFAULT_SETTINGS, emailReady: true });
    await call("PATCH", "/me/notifications/settings", token, { group: "TASKS", app: false });
    const { body } = await call("PATCH", "/me/notifications/settings", token, { group: "MONEY", email: false });
    expect(body.settings).toEqual({
      ...DEFAULT_SETTINGS,
      TASKS: { app: false, email: false },
      MONEY: { app: true, email: false },
    });
    expect((await call("PATCH", "/me/notifications/settings", token, { group: "ALL", app: false })).status).toBe(400);
  });

  it("sends each e-mail once, only to a confirmed address", async () => {
    const db = prismaFor(env);
    const [on, off, unproven] = [(await makeUser()).user, (await makeUser()).user, (await makeUser()).user];
    await db.user.update({ where: { id: off.id }, data: { notificationSettings: '{"MONEY":{"app":false,"email":false}}' } });
    await db.user.update({ where: { id: unproven.id }, data: { emailVerifiedAt: null } });
    await notifyMany(env, [on.id, off.id, unproven.id], {
      type: "WITHDRAWAL_UPDATED",
      title: "Retrait envoyé",
      body: "Ton argent arrive.",
      link: "/portefeuille",
    });
    await notify(env, on.id, { type: "NEW_TASK", title: "Nouvelle tâche", body: "…" });
    expect(await db.notification.count({ where: { userId: off.id } })).toBe(0);
    expect(await db.notification.count({ where: { userId: unproven.id, emailDue: false } })).toBe(1);

    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const runs = await Promise.all([sendNotificationMails(env), sendNotificationMails(env)]);
    const mails = log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith("[mail]"));
    log.mockRestore();
    expect(runs[0] + runs[1]).toBe(1);
    expect(mails).toEqual([`[mail] to ${on.email}: Retrait envoyé`]);
  });

  it("keeps an e-mail for the next run when the provider is down, and drops an old one", async () => {
    const db = prismaFor(env);
    const { user } = await makeUser();
    await notify(env, user.id, { type: "WITHDRAWAL_UPDATED", title: "Retrait envoyé", body: "…" });
    const down = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("down"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(sendNotificationMails({ ...env, MAIL_PROVIDER: "cloudflare" } as never)).rejects.toThrow();
    down.mockRestore();
    quiet.mockRestore();
    expect(await db.notification.count({ where: { userId: user.id, emailDue: true } })).toBe(1);
    expect(await sendNotificationMails(env, new Date(Date.now() + DAY))).toBe(0);
    expect(await db.notification.count({ where: { userId: user.id, emailDue: true } })).toBe(0);
  });

  it("escapes what people typed", () => {
    const mail = notificationMail("https://viewzo.app", { title: "<b>Titre</b>", body: "a & b", link: "//ailleurs" });
    expect(mail.html).toContain("&lt;b&gt;Titre&lt;/b&gt;");
    expect(mail.html).toContain("a &amp; b");
    expect(mail.text).toContain("https://viewzo.app//ailleurs");
  });
});

describe("what is left to do", () => {
  async function campaign(advertiserId: string, data: object = {}) {
    return prismaFor(env).campaign.create({
      data: {
        code: `VZ${crypto.randomUUID().slice(0, 8)}`,
        advertiserId,
        title: "Lancement",
        objective: "AWARENESS",
        package: "BASIC",
        contentCase: "READY",
        budget: 40_000,
        language: "fr",
        status: "ACTIVE",
        startsAt: new Date(Date.now() - DAY),
        endsAt: new Date(Date.now() + 5 * DAY),
        tasks: { create: { network: "TIKTOK", contentType: "PROVIDED_ASSETS", budget: 40_000, position: 0, creatorRatePer1000: 450 } },
        ...data,
      } as never,
      include: { tasks: true },
    });
  }

  it("lists a creator's posts to fix, captures and links to send, urgent first", async () => {
    const db = prismaFor(env);
    const shop = (await makeUser()).user;
    const { user, email } = await makeUser({ balance: 20_000 });
    const add = async (data: object, c: object = {}) => {
      const camp = await campaign(shop.id, c);
      return db.taskAssignment.create({ data: { taskId: camp.tasks[0].id, creatorId: user.id, ...data } as never });
    };
    const send = await add({ status: "ACCEPTED" });
    const fix = await add({ status: "SUBMITTED", submittedAt: new Date(), reviewStatus: "NEEDS_FIX", reviewReason: "Le son est coupé" });
    const capture = await add({ status: "SUBMITTED", submittedAt: new Date(Date.now() - 2 * HOUR), postUrl: "https://x.test/1" });
    // Nothing to do: just posted, refused, or a campaign that is over.
    await add({ status: "SUBMITTED", submittedAt: new Date(), postUrl: "https://x.test/2" });
    await add({ status: "SUBMITTED", submittedAt: new Date(Date.now() - 2 * HOUR), reviewStatus: "REJECTED" });
    await add({ status: "ACCEPTED" }, { endsAt: new Date(Date.now() - HOUR) });
    await db.socialAccount.create({
      data: { userId: user.id, network: "TIKTOK", handle: "@ama", handleKey: `ama${user.id}`, verificationCode: user.id, status: "NEEDS_FIX", statusReason: "Bio vide" } as never,
    });

    const { body } = await call("GET", "/me/notifications/todo", await tokenFor(email));
    expect(body.map((t: any) => t.id).sort()).toEqual(
      [`capture:${capture.id}`, `fix:${fix.id}`, "identity", `send:${send.id}`, expect.stringMatching(/^account:/)].sort(),
    );
    expect(body.filter((t: any) => t.urgent).map((t: any) => t.kind).sort()).toEqual(["CAPTURE", "FIX_POST"]);
    expect(body[0].urgent && body[1].urgent).toBe(true);
    expect(body.find((t: any) => t.kind === "FIX_POST").detail).toBe("Lancement : Le son est coupé");
    expect(body.find((t: any) => t.kind === "CAPTURE").title).toBe("Envoyer ta capture (1 heure)");
    expect(body.find((t: any) => t.kind === "IDENTITY").detail).toMatch(/20\s000\sFCFA/);
  });

  it("lists an advertiser's campaigns to pay, fix or finish", async () => {
    const { user, email } = await makeUser();
    await prismaFor(env).userProfile.create({ data: { userId: user.id, type: "ADVERTISER" } });
    const pay = await campaign(user.id, { status: "PENDING_PAYMENT" });
    const fix = await campaign(user.id, { status: "REJECTED", statusReason: "Logo absent" });
    const finish = await campaign(user.id, { status: "DRAFT" });
    await campaign(user.id);
    const token = await tokenFor(email);
    const { body } = await call("GET", "/me/notifications/todo", token);
    expect(body.map((t: any) => t.id)).toEqual([`pay:${pay.id}`, expect.any(String), expect.any(String)]);
    expect(body.slice(1).map((t: any) => t.id).sort()).toEqual([`finish:${finish.id}`, `fix-campaign:${fix.id}`].sort());
    expect((await call("GET", "/me/notifications/todo", await tokenFor((await makeUser()).email))).body).toEqual([]);
  });
});
