import { Hono } from "hono";
import { publicCache } from "./public-cache";
import { isSupportedCountry } from "libphonenumber-js";
import { auditStatement } from "./audit";
import { requireAuth } from "./auth";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import { requireStaff, type StaffVars } from "./staff";
import { body, isBoolean, isString, matches } from "./validate";
import { dbDate } from "./db";

// Same routes and rules as backend/src/countries.
const ROW_SELECT = { code: true, enabled: true } as const;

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

// Every team member reads the list; only super admins change it.
export const staffCountries = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffCountries.use("*", requireAuth);

staffCountries.get("/", requireStaff(), async (c) =>
  c.json(await prismaFor(c.env).allowedCountry.findMany({ select: ROW_SELECT, orderBy: { createdAt: "asc" } })),
);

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
      `INSERT INTO "AllowedCountry" ("code","enabled","createdAt","updatedAt") VALUES (?,1,?,?)
       ON CONFLICT("code") DO UPDATE SET "enabled" = 1, "updatedAt" = excluded."updatedAt"`,
    ).bind(code, now, now),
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
    c.env.DB.prepare(`UPDATE "AllowedCountry" SET "enabled" = ?, "updatedAt" = ? WHERE "code" = ?`).bind(
      dto.enabled ? 1 : 0,
      dbDate(new Date()),
      code,
    ),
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
