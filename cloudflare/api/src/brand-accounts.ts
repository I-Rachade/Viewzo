import { Hono } from "hono";
import { auditStatement } from "./audit";
import { requireAuth } from "./auth";
import { BRAND_SETTING_DEFAULTS, BRAND_SETTING_SPECS, countryDefaults, overridesOf, settingProblems, timeZoneOf } from "./brand-settings";
import { MACHINES, type Machine } from "./brand-states";
import { dbDate, prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { StaffRole } from "./generated/prisma/client";
import { requireModule } from "./modules";
import { assertCountry, countryScope, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { check, isString, maxLength } from "./validate";

// Comptes Marque (module COMPTES_MARQUE): the base the other parts build on.
// Lifecycles: brand-states.ts. Rules and pay per country: brand-settings.ts.

// --- Who in the team may do what (step 37) --------------------------------

const ALL: StaffRole[] = ["SUPER_ADMIN", "COUNTRY_MANAGER", "MODERATOR", "FINANCE", "SUPPORT"];

export const BRAND_PERMISSIONS = {
  // Read orders, accounts, posts, journals.
  read: ALL,
  // Accept or refuse a brand's order (sector, content, partner mention).
  reviewOrder: ["SUPER_ADMIN", "COUNTRY_MANAGER", "MODERATOR"],
  // Check a created profile (handle, bio with partner mention, VZ code).
  verifyProfile: ["SUPER_ADMIN", "COUNTRY_MANAGER", "MODERATOR"],
  // Validate a warm-up session and its proof.
  validateWarmup: ["SUPER_ADMIN", "COUNTRY_MANAGER", "MODERATOR"],
  // Check a post before it is paid.
  verifyPost: ["SUPER_ADMIN", "COUNTRY_MANAGER", "MODERATOR"],
  // Pause an account or take it out of pause.
  pause: ["SUPER_ADMIN", "COUNTRY_MANAGER", "MODERATOR"],
  // Give an account to another creator.
  reassign: ["SUPER_ADMIN", "COUNTRY_MANAGER", "MODERATOR"],
  // Grant or refuse a guarantee: replacement and credits given back.
  decideGuarantee: ["SUPER_ADMIN", "COUNTRY_MANAGER"],
  // Take an account back through its Viewzo sign-in address, hand it to the brand.
  takeBack: ["SUPER_ADMIN", "COUNTRY_MANAGER"],
  // Money of the module outside the automatic rules (manual refund, correction).
  money: ["SUPER_ADMIN", "FINANCE"],
  // Rules and pay per country.
  settings: ["SUPER_ADMIN", "COUNTRY_MANAGER"],
} as const satisfies Record<string, StaffRole[]>;

export type BrandPermission = keyof typeof BRAND_PERMISSIONS;

export const brandCan = (role: StaffRole, permission: BrandPermission) =>
  (BRAND_PERMISSIONS[permission] as readonly StaffRole[]).includes(role);

/** requireStaff with the roles of a Comptes Marque permission. */
export const requireBrandPermission = (permission: BrandPermission) =>
  requireStaff([...BRAND_PERMISSIONS[permission]]);

// --- Viewzo sign-in addresses (step 36) ------------------------------------

const DEFAULT_MAIL_DOMAIN = "comptes.viewzo.app";
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

const slug = (text: string | null | undefined, max: number) =>
  (text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, max);

/**
 * The address a brand account signs in with, e.g. kiosque.lome.k3x9t@comptes.viewzo.app.
 * Viewzo owns it, so an account a creator leaves can be taken back; never the
 * creator's own address. Mail to the domain goes to the team (Cloudflare
 * Email Routing, catch-all on BRAND_MAIL_DOMAIN).
 */
export function loginEmailFor(env: Pick<Env, "BRAND_MAIL_DOMAIN">, brandName: string, city?: string | null) {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const tail = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  const local = [slug(brandName, 20) || "marque", slug(city, 16), tail].filter(Boolean).join(".");
  return `${local}@${env.BRAND_MAIL_DOMAIN || DEFAULT_MAIL_DOMAIN}`;
}

/**
 * Code for the bio, VZ-M123456: the M keeps brand accounts apart from the
 * creators' own accounts (VZ-123456), so the two can never share a code.
 */
export async function brandVerificationCode(db: Db) {
  for (let i = 0; i < 8; i++) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
    const code = `VZ-M${String(n).padStart(6, "0")}`;
    const taken = await db.brandAccount.findUnique({ where: { verificationCode: code }, select: { id: true } });
    if (!taken) return code;
  }
  throw new Error("No free VZ code");
}

// --- Back-office activity (module page) -----------------------------------

/** What the module holds today, shown before switching it off. */
export async function brandActivity(db: Db) {
  const [orders, accounts, posts, held] = await Promise.all([
    db.brandAccountOrder.count({ where: { status: { in: ["PENDING_REVIEW", "ACTIVE"] } } }),
    db.brandAccount.count({ where: { status: { notIn: ["REPLACED", "CLOSED", "RETURNED"] } } }),
    db.brandPost.count({ where: { status: { in: ["QUEUED", "RELEASED", "LATE"] } } }),
    db.brandAccountOrder.aggregate({
      where: { fundedAt: { not: null }, OR: [{ status: { in: ["PENDING_REVIEW", "ACTIVE"] } }, { status: "COMPLETED", settledAt: null }] },
      _sum: { budget: true, spent: true, refunded: true },
    }),
  ]);
  return {
    orders,
    accounts,
    posts,
    held: (held._sum.budget ?? 0) - (held._sum.spent ?? 0) - (held._sum.refunded ?? 0),
  };
}

// --- Back-office routes ----------------------------------------------------

export const staffBrand = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffBrand.use("*", requireAuth);

/** What the member's role may do in the module: the back-office shows only those buttons. */
staffBrand.get("/permissions", requireStaff(), (c) => {
  const role = c.var.staff.role;
  return c.json(
    Object.fromEntries((Object.keys(BRAND_PERMISSIONS) as BrandPermission[]).map((p) => [p, brandCan(role, p)])),
  );
});

// Settings stay open while the module is off: the team prepares the
// countries before opening it. Nobody outside the team reaches them.
staffBrand.get("/settings", requireBrandPermission("read"), async (c) => {
  const db = prismaFor(c.env);
  const scope = countryScope(c.var.staff);
  const [countries, rows] = await Promise.all([
    db.allowedCountry.findMany({ select: { code: true, enabled: true }, orderBy: { createdAt: "asc" } }),
    db.brandAccountSettings.findMany(),
  ]);
  return c.json({
    specs: BRAND_SETTING_SPECS,
    defaults: BRAND_SETTING_DEFAULTS,
    countries: countries
      .filter((x) => !scope || scope.includes(x.code))
      .map(({ code, enabled }) => {
        const row = rows.find((r) => r.country === code);
        const overrides = overridesOf(row?.values);
        return {
          country: code,
          enabled,
          timeZone: timeZoneOf(code),
          overrides,
          // The country's own defaults (20 % more in CI and SN), before its values.
          defaults: countryDefaults(code),
          values: { ...countryDefaults(code), ...overrides },
          updatedAt: row?.updatedAt ?? null,
        };
      }),
  });
});

/** Replaces a country's own values. Sending {} goes back to the defaults. */
staffBrand.put("/settings/:country", requireBrandPermission("settings"), async (c) => {
  const country = c.req.param("country").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) fail(400, "Code pays invalide");
  assertCountry(c.var.staff, country);
  const db = prismaFor(c.env);
  if (!(await db.allowedCountry.findUnique({ where: { code: country }, select: { code: true } }))) {
    fail(404, "Pays inconnu : ouvre-le d’abord dans « Pays »");
  }
  const sent = (await c.req.json().catch(() => null)) as { values?: unknown; reason?: unknown } | null;
  const values = sent?.values;
  if (!values || typeof values !== "object" || Array.isArray(values)) fail(400, "values doit être un objet");
  const problems = settingProblems(values as Record<string, unknown>, country);
  if (problems.length) fail(400, problems);
  const { reason } = check<{ reason?: string }>({ reason: sent?.reason }, { reason: { optional: true, rules: [isString, maxLength(500)] } });
  // Only what differs from the defaults is kept.
  const own = Object.fromEntries(
    Object.entries(values as Record<string, unknown>).filter(
      ([k, v]) => JSON.stringify(v) !== JSON.stringify(countryDefaults(country)[k as keyof typeof BRAND_SETTING_DEFAULTS]),
    ),
  );
  const before = await db.brandAccountSettings.findUnique({ where: { country } });
  const now = dbDate(new Date());
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO "BrandAccountSettings" ("country","values","updatedAt") VALUES (?,?,?)
       ON CONFLICT("country") DO UPDATE SET "values" = excluded."values", "updatedAt" = excluded."updatedAt"`,
    ).bind(country, JSON.stringify(own), now),
    auditStatement(c.env, {
      actor: c.var.staff,
      action: "brand.settings",
      entity: "BrandAccountSettings",
      entityId: country,
      before: overridesOf(before?.values),
      after: own,
      reason: reason?.trim() || null,
    }),
  ]);
  return c.json({ country, overrides: own, values: { ...countryDefaults(country), ...own } });
});

// Everything below needs the module on.
const ENTITIES = Object.keys(MACHINES) as Machine[];

/** Country of a module row, to keep members to their countries. */
async function countryOf(db: Db, entity: Machine, id: string): Promise<string | null> {
  const account = (accountId: string) =>
    db.brandAccount.findUnique({ where: { id: accountId }, select: { country: true } }).then((a) => a?.country ?? null);
  switch (entity) {
    case "BrandAccountOrder":
      return (await db.brandAccountOrder.findUnique({ where: { id }, select: { country: true } }))?.country ?? null;
    case "BrandAccount":
      return account(id);
    case "BrandContent": {
      const r = await db.brandContent.findUnique({ where: { id }, select: { order: { select: { country: true } } } });
      return r?.order.country ?? null;
    }
    case "BrandPost":
    case "WarmupSession":
    case "ProfileChange":
    case "Guarantee": {
      const find = {
        BrandPost: () => db.brandPost.findUnique({ where: { id }, select: { accountId: true } }),
        WarmupSession: () => db.warmupSession.findUnique({ where: { id }, select: { accountId: true } }),
        ProfileChange: () => db.profileChange.findUnique({ where: { id }, select: { accountId: true } }),
        Guarantee: () => db.guarantee.findUnique({ where: { id }, select: { accountId: true } }),
      }[entity];
      const r = await find();
      return r ? account(r.accountId) : null;
    }
  }
}

/** Every decision on one row of the module, with its reason (step 38). */
staffBrand.get("/journal/:entity/:id", requireBrandPermission("read"), requireModule("COMPTES_MARQUE"), async (c) => {
  const entity = c.req.param("entity") as Machine;
  const id = c.req.param("id");
  if (!ENTITIES.includes(entity)) fail(404, "Élément inconnu");
  const db = prismaFor(c.env);
  const country = await countryOf(db, entity, id);
  if (!country) fail(404, "Élément introuvable");
  assertCountry(c.var.staff as StaffActor, country);
  const rows = await db.auditLog.findMany({
    where: { entity, entityId: id },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  return c.json(
    rows.map((r) => ({
      at: r.createdAt,
      action: r.action,
      by: r.actorId ? { id: r.actorId, role: r.actorRole } : null,
      before: r.before,
      after: r.after,
      reason: r.reason,
    })),
  );
});
