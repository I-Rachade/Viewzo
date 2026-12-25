import { createExecutionContext, createScheduledController, env, SELF, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clean, forgetOldAlerts, report, routeOf, tellTeam } from "../src/alerts";
import { prismaFor } from "../src/db";
import type { Env } from "../src/env";
import worker from "../src/index";
import { makeUser } from "./helpers";

const withMail = { MAIL_PROVIDER: "cloudflare", CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_EMAIL_TOKEN: "t" };
const t0 = new Date("2026-12-25T10:00:00Z");
const after = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);

let mails: { to: string; subject: string; text: string }[];
let mailStatus = 200;

beforeEach(async () => {
  await env.DB.prepare(`DELETE FROM "OpsAlert"`).run();
  await env.DB.prepare(`UPDATE "User" SET "role" = 'USER', "staffRole" = NULL`).run();
  mails = [];
  mailStatus = 200;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    mails.push(JSON.parse(String(init?.body)));
    return new Response("{}", { status: mailStatus });
  });
});
afterEach(() => vi.restoreAllMocks());

describe("alerts for the team", () => {
  it("reaches super admins by mail and in the app, once an hour per problem", async () => {
    const { user, email } = await makeUser({ staffRole: "SUPER_ADMIN" });
    const { user: moderator } = await makeUser({ staffRole: "MODERATOR" });
    const e = { ...env, ...withMail } as Env;

    await report(e, "GET /market", new Error("D1 timeout"), t0);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: email });
    expect(mails[0].text).toContain("GET /market : Error: D1 timeout");
    const bell = await prismaFor(env).notification.findMany({ where: { type: "OPS_ALERT" } });
    expect(bell.map((n) => n.userId)).toEqual([user.id]);
    expect(bell.map((n) => n.userId)).not.toContain(moderator.id);

    // The same again, many times, and another one right after: counted, not sent.
    for (let i = 1; i <= 5; i++) await report(e, "GET /market", new Error("D1 timeout"), after(i / 10));
    await report(e, "tâche views", "arrêt", after(1));
    await report(e, "tâche deliveries", "arrêt", after(1));
    expect(mails).toHaveLength(1);

    // The next cron: the two new problems together.
    expect(await tellTeam(e, after(10))).toBe(2);
    expect(mails[1].text).toContain("tâche views : arrêt");
    expect(mails[1].text).toContain("tâche deliveries : arrêt");
    expect(mails[1].text).not.toContain("GET /market");

    // An hour later, how often the first one came back.
    expect(await tellTeam(e, after(61))).toBe(1);
    expect(mails[2].text).toContain("GET /market (6 fois)");
    expect(await tellTeam(e, after(200))).toBe(0);
  });

  it("sends one message when two runs tell at the same moment", async () => {
    await makeUser({ staffRole: "SUPER_ADMIN" });
    const e = { ...env, ...withMail } as Env;
    await env.DB.prepare(
      `INSERT INTO "OpsAlert" ("key","message","firstAt","lastAt") VALUES ('a','x','2026-12-25T09:00:00.000+00:00','2026-12-25T09:00:00.000+00:00')`,
    ).run();
    await Promise.all([tellTeam(e, t0), tellTeam(e, t0), tellTeam(e, t0)]);
    expect(mails).toHaveLength(1);
  });

  it("tries again later when the mail does not leave", async () => {
    await makeUser({ staffRole: "SUPER_ADMIN" });
    const e = { ...env, ...withMail } as Env;
    mailStatus = 500;
    await report(e, "tâche closedCampaigns", "arrêt", t0);
    mailStatus = 200;
    expect(await tellTeam(e, after(61))).toBe(1);
    expect(mails).toHaveLength(2);
    expect(await tellTeam(e, after(130))).toBe(0);
  });

  it("warns ALERT_EMAIL when the database itself does not answer", async () => {
    const DB = { prepare: () => { throw new Error("D1 down"); } } as unknown as D1Database;
    const e = { ...env, ...withMail, DB, ALERT_EMAIL: "Equipe@viewzo.test" } as Env;
    await report(e, "GET /wallet", new Error("x"));
    await report(e, "GET /wallet", new Error("x"));
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "equipe@viewzo.test" });
    expect(mails[0].text).toContain("La base de données ne répond pas");
  });

  it("counts a 500 of the API and a failed job, without personal data", async () => {
    // A table missing for one moment: the page fails, and so does the job.
    await env.DB.prepare(`ALTER TABLE "AllowedCountry" RENAME TO "AllowedCountry_away"`).run();
    try {
      const res = await SELF.fetch("https://api.test/countries");
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ statusCode: 500, message: "Internal server error" });
    } finally {
      await env.DB.prepare(`ALTER TABLE "AllowedCountry_away" RENAME TO "AllowedCountry"`).run();
    }
    await vi.waitFor(async () =>
      expect(await prismaFor(env).opsAlert.findUnique({ where: { key: "GET /countries" } })).toMatchObject({ count: 1 }),
    );
    // An answer meant for the user is not an alert.
    expect((await SELF.fetch("https://api.test/me")).status).toBe(401);
    expect(await prismaFor(env).opsAlert.count()).toBe(1);

    const broken = { ...env, BACKUPS: { head: () => Promise.reject(new Error("R2 down")) } } as unknown as Env;
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "*/10 * * * *", scheduledTime: t0.getTime() }), broken, ctx);
    await waitOnExecutionContext(ctx);
    const failed = await prismaFor(env).opsAlert.findUniqueOrThrow({ where: { key: "tâche backupDatabase" } });
    expect(failed.message).toBe("Error: R2 down");

    expect(clean("Unique ama@exemple.com\n +228 90 00 00 01 refusé")).toBe("Unique [e-mail] [numéro] refusé");
    expect(routeOf("/staff/posts/6f1c2a7e-0000-4000-8000-000000000000/decision")).toBe("/staff/posts/:id/decision");
  });

  it("forgets problems that have not come back for a month", async () => {
    await report(env, "old", "x", new Date("2026-11-01T00:00:00Z"));
    await report(env, "new", "x", t0);
    expect(await forgetOldAlerts(env, t0)).toBe(1);
  });
});
