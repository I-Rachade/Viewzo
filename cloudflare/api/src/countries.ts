import { Hono } from "hono";
import { publicCache } from "./public-cache";
import { isSupportedCountry } from "libphonenumber-js";
import { auditStatement } from "./audit";
import { requireAuth } from "./auth";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import { requireStaff, type StaffVars } from "./staff";
import { body, isBoolean, isString, matches, maxLength } from "./validate";
import { dbDate } from "./db";
import { limit } from "./ratelimit";
import { parseIdentifier } from "./users";
import { sendMail } from "./mail";
import { randomUUID } from "node:crypto";

// Same routes and rules as backend/src/countries.
const ROW_SELECT = { code: true, enabled: true } as const;
const FULL_SELECT = { code: true, enabled: true, openedAt: true } as const;

/** Told people stay on the waiting list 30 days, for the counts, then go. */
const NOTIFIED_KEEP_MS = 30 * 24 * 3600_000;

// Public: sign-up needs the list before anyone is logged in.
export const countries = new Hono<{ Bindings: Env }>();

// Asked by every sign-up screen; changed a few times a year. Kept 60 s in
// memory per Worker instance, forgotten at once by the one that changes it.
let listMs = 60_000;
let list: { until: number; codes: Promise<string[]> } | null = null;

/** Tests change the countries straight in D1. */
export function setCountriesCacheMs(ms: number) {
  listMs = ms;
  list = null;
}

countries.get("/", publicCache(60), async (c) => {
  const now = Date.now();
  if (!list || list.until <= now) {
    const codes = prismaFor(c.env)
      .allowedCountry.findMany({ where: { enabled: true }, select: { code: true }, orderBy: { createdAt: "asc" } })
      .then((rows) => rows.map((r) => r.code));
    codes.catch(() => {
      if (list?.codes === codes) list = null;
    });
    list = listMs > 0 ? { until: now + listMs, codes } : null;
    return c.json(await codes);
  }
  return c.json(await list.codes);
});

// Countries the team has listed but not opened yet: the sign-up screen still
// lets people pick them, to join the waiting list.
countries.get("/coming", async (c) => {
  const rows = await prismaFor(c.env).allowedCountry.findMany({
    where: { enabled: false },
    select: { code: true },
    orderBy: { createdAt: "asc" },
  });
  return c.json(rows.map((r) => r.code));
});

// Country of the visit, as Cloudflare sees it, so the home page can show the
// visitor's own country first. Nothing is stored, nothing is cached.
countries.get("/here", (c) => {
  const cf = (c.req.raw as { cf?: { country?: unknown } }).cf;
  const raw = typeof cf?.country === "string" ? cf.country : c.req.header("cf-ipcountry");
  const code = raw?.toUpperCase();
  c.header("Cache-Control", "private, no-store");
  // XX: unknown, T1: Tor.
  return c.json({ country: code && /^[A-Z]{2}$/.test(code) && code !== "XX" && code !== "T1" ? code : null });
});

// Someone from a country that is not open leaves a number (or an e-mail and
// the country) to be told when it opens. Sending it twice changes nothing.
countries.post("/waitlist", limit("CHECK_LIMIT"), async (c) => {
  const dto = await body<{ identifier: string; country?: string }>(c, {
    identifier: { rules: [isString, maxLength(254)] },
    country: { optional: true, rules: [isString, matches(/^[A-Za-z]{2}$/)] },
  });
  const id = parseIdentifier(dto.identifier, c.env.DEFAULT_REGION);
  const country = (id.kind === "phone" ? id.country : dto.country)?.toUpperCase();
  if (!country) fail(400, "Choisis ton pays");
  if (!isSupportedCountry(country)) fail(400, "Code pays inconnu");
  const open = await prismaFor(c.env).allowedCountry.findFirst({ where: { code: country, enabled: true }, select: { code: true } });
  if (open) fail(409, "Viewzo est déjà ouvert dans ce pays : tu peux t’inscrire", { code: "COUNTRY_OPEN" });
  await c.env.DB.prepare(
    `INSERT INTO "CountryWaitlist" ("id","country","contact","kind","createdAt") VALUES (?,?,?,?,?)
     ON CONFLICT("country","contact") DO NOTHING`,
  )
    .bind(randomUUID(), country, id.value, id.kind, dbDate(new Date()))
    .run();
  return c.json({ country }, 201);
});

// Every team member reads the list; only super admins change it.
export const staffCountries = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffCountries.use("*", requireAuth);

type Count = { country: string; n: number };
const byCountry = (rows: Count[]) => new Map(rows.map((r) => [r.country, r.n]));

// With, for each country, what helps decide when to open the next one.
staffCountries.get("/", requireStaff(), async (c) => {
  const db = c.env.DB;
  // People told more than 30 days ago leave the list.
  await db
    .prepare(`DELETE FROM "CountryWaitlist" WHERE "notifiedAt" IS NOT NULL AND "notifiedAt" < ?`)
    .bind(dbDate(new Date(Date.now() - NOTIFIED_KEEP_MS)))
    .run();
  const [rows, users, campaigns, waiting] = await Promise.all([
    prismaFor(c.env).allowedCountry.findMany({ select: FULL_SELECT, orderBy: { createdAt: "asc" } }),
    db
      .prepare(
        `SELECT "country", COUNT(*) AS n FROM "User" WHERE "deletedAt" IS NULL AND "role" <> 'STAFF' GROUP BY "country"`,
      )
      .all<Count>(),
    db
      .prepare(
        `SELECT j.value AS country, COUNT(DISTINCT c."id") AS n FROM "Campaign" c, json_each(c."countries") j
         WHERE c."status" = 'ACTIVE' GROUP BY j.value`,
      )
      .all<Count>(),
    db
      .prepare(`SELECT "country", COUNT(*) AS n FROM "CountryWaitlist" WHERE "notifiedAt" IS NULL GROUP BY "country"`)
      .all<Count>(),
  ]);
  const u = byCountry(users.results);
  const a = byCountry(campaigns.results);
  const w = byCountry(waiting.results);
  return c.json(
    rows.map((r) => ({
      ...r,
      users: u.get(r.code) ?? 0,
      activeCampaigns: a.get(r.code) ?? 0,
      waiting: w.get(r.code) ?? 0,
    })),
  );
});

// People waiting in countries the team has not listed yet: demand to watch.
staffCountries.get("/elsewhere", requireStaff(), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT w."country" AS code, COUNT(*) AS waiting FROM "CountryWaitlist" w
     WHERE w."notifiedAt" IS NULL AND NOT EXISTS (SELECT 1 FROM "AllowedCountry" a WHERE a."code" = w."country")
     GROUP BY w."country" ORDER BY waiting DESC`,
  ).all<{ code: string; waiting: number }>();
  return c.json(results);
});

// Who waits in one country. Numbers and e-mails: super admins only.
staffCountries.get("/:code/waitlist", requireStaff(["SUPER_ADMIN"]), async (c) => {
  const code = c.req.param("code").toUpperCase();
  const rows = await prismaFor(c.env).countryWaitlist.findMany({
    where: { country: code },
    select: { id: true, contact: true, kind: true, createdAt: true, notifiedAt: true },
    orderBy: { createdAt: "asc" },
  });
  return c.json(rows);
});

const openText = (name?: string) =>
  `Bonne nouvelle : Viewzo est maintenant ouvert dans ton pays${name ? ` (${name})` : ""}. Inscris-toi sur https://viewzo.app/inscription et commence à gagner de l’argent avec tes vues.`;

// Tells everyone waiting by e-mail that the country is open. Phone numbers
// are told by hand from the back-office (WhatsApp), then marked one by one.
staffCountries.post("/:code/waitlist/notify", requireStaff(["SUPER_ADMIN"]), async (c) => {
  const code = c.req.param("code").toUpperCase();
  const dto = await body<{ name?: string }>(c, { name: { optional: true, rules: [isString, maxLength(80)] } });
  const db = prismaFor(c.env);
  const country = await db.allowedCountry.findUnique({ where: { code }, select: ROW_SELECT });
  if (!country?.enabled) fail(409, "Ouvre d’abord le pays");
  const waiting = await db.countryWaitlist.findMany({
    where: { country: code, kind: "email", notifiedAt: null },
    select: { id: true, contact: true },
  });
  const text = openText(dto.name);
  let sent = 0;
  for (const w of waiting) {
    try {
      await sendMail(c.env, { to: w.contact, subject: "Viewzo est ouvert dans ton pays", text });
    } catch {
      continue;
    }
    await c.env.DB.prepare(`UPDATE "CountryWaitlist" SET "notifiedAt" = ? WHERE "id" = ?`)
      .bind(dbDate(new Date()), w.id)
      .run();
    sent++;
  }
  await auditStatement(c.env, {
    actor: c.var.staff,
    action: "country.waitlist.notify",
    entity: "AllowedCountry",
    entityId: code,
    after: { sent, failed: waiting.length - sent },
  }).run();
  return c.json({ sent, failed: waiting.length - sent });
});

// A number told by hand (WhatsApp from the back-office).
staffCountries.post("/:code/waitlist/:id/notified", requireStaff(["SUPER_ADMIN"]), async (c) => {
  const code = c.req.param("code").toUpperCase();
  const { meta } = await c.env.DB.prepare(
    `UPDATE "CountryWaitlist" SET "notifiedAt" = ? WHERE "id" = ? AND "country" = ? AND "notifiedAt" IS NULL`,
  )
    .bind(dbDate(new Date()), c.req.param("id"), code)
    .run();
  return c.json({ marked: meta.changes === 1 });
});

// Adds a country, or switches a switched-off one back on.
staffCountries.post("/", requireStaff(["SUPER_ADMIN"]), async (c) => {
  list = null;
  const dto = await body<{ code: string }>(c, { code: { rules: [isString, matches(/^[A-Za-z]{2}$/)] } });
  const code = dto.code.toUpperCase();
  if (!isSupportedCountry(code)) fail(400, "Code pays inconnu");
  const db = prismaFor(c.env);
  const before = await db.allowedCountry.findUnique({ where: { code }, select: ROW_SELECT });
  const after = { code, enabled: true };
  const now = dbDate(new Date());
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO "AllowedCountry" ("code","enabled","openedAt","createdAt","updatedAt") VALUES (?,1,?,?,?)
       ON CONFLICT("code") DO UPDATE SET "enabled" = 1, "updatedAt" = excluded."updatedAt",
         "openedAt" = CASE WHEN "AllowedCountry"."enabled" = 1 THEN "AllowedCountry"."openedAt" ELSE excluded."openedAt" END`,
    ).bind(code, now, now, now),
    auditStatement(c.env, {
      actor: c.var.staff,
      action: "country.add",
      entity: "AllowedCountry",
      entityId: code,
      before,
      after,
    }),
  ]);
  return c.json(after, 201);
});

staffCountries.patch("/:code", requireStaff(["SUPER_ADMIN"]), async (c) => {
  list = null;
  const dto = await body<{ enabled: boolean }>(c, { enabled: { rules: [isBoolean] } });
  const code = c.req.param("code").toUpperCase();
  const db = prismaFor(c.env);
  const before = await db.allowedCountry.findUnique({ where: { code }, select: ROW_SELECT });
  if (!before) fail(404, "Pays introuvable");
  const after = { code, enabled: dto.enabled };
  await c.env.DB.batch([
    // Switching on an open country keeps its opening date.
    c.env.DB.prepare(
      `UPDATE "AllowedCountry" SET "enabled" = ?1, "updatedAt" = ?2,
         "openedAt" = CASE WHEN ?1 = 1 AND "enabled" = 0 THEN ?2 ELSE "openedAt" END
       WHERE "code" = ?3`,
    ).bind(dto.enabled ? 1 : 0, dbDate(new Date()), code),
    auditStatement(c.env, {
      actor: c.var.staff,
      action: dto.enabled ? "country.enable" : "country.disable",
      entity: "AllowedCountry",
      entityId: code,
      before,
      after,
    }),
  ]);
  return c.json(after);
});
