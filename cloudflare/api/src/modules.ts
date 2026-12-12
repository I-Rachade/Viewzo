import { Hono, type MiddlewareHandler } from "hono";
import { auditStatement } from "./audit";
import { requireAuth } from "./auth";
import { prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import { requireStaff, type StaffVars } from "./staff";
import { body, isBoolean } from "./validate";
import { dbDate } from "./wallet";

// Optional parts of Viewzo, switched on by a super admin in the back-office.
// Same list as backend/src/modules/modules.ts.
export const PLATFORM_MODULES = {
  LIVE_SALES: {
    name: "Vente en live TikTok",
    description:
      "Les vendeurs lisent les commentaires de leurs lives TikTok, l’IA repère les acheteurs et crée les paniers.",
  },
  MARKETPLACE: {
    name: "Viewzo Marché",
    description:
      "Boutiques publiques et Marché : les vendeurs publient leurs produits, les acheteurs commandent sur WhatsApp avec un code.",
  },
  ZEDEKA: {
    name: "Livraison Zedeka",
    description:
      "Les boutiques du Marché à Lomé font livrer leurs commandes par Zedeka, payées en espèces à la livraison. Il faut la clé ZEDEKA_API_KEY.",
  },
} as const;

export type ModuleKey = keyof typeof PLATFORM_MODULES;

export const isModuleKey = (key: string): key is ModuleKey => Object.prototype.hasOwnProperty.call(PLATFORM_MODULES, key);

export async function isModuleEnabled(db: Db, key: ModuleKey) {
  const row = await db.platformModule.findUnique({ where: { key }, select: { enabled: true } });
  return row?.enabled ?? false;
}

/** Endpoints of an optional module answer 404 while it is off (ModuleEnabledGuard). */
export function requireModule(key: ModuleKey): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    // The code lets the web and the app tell it from a missing record.
    if (!(await isModuleEnabled(prismaFor(c.env), key))) {
      fail(404, "Fonctionnalité indisponible", { code: "MODULE_OFF" });
    }
    await next();
  };
}

// Public: the web and the app hide the menus of switched-off modules.
export const modules = new Hono<{ Bindings: Env }>();

modules.get("/", async (c) => {
  const rows = await prismaFor(c.env).platformModule.findMany({ where: { enabled: true }, select: { key: true } });
  return c.json(rows.map((r) => r.key).filter(isModuleKey));
});

// Every team member reads the list; only super admins switch modules.
export const staffModules = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffModules.use("*", requireAuth);

staffModules.get("/", requireStaff(), async (c) => {
  const rows = await prismaFor(c.env).platformModule.findMany();
  return c.json(
    (Object.keys(PLATFORM_MODULES) as ModuleKey[]).map((key) => {
      const row = rows.find((r) => r.key === key);
      return { key, ...PLATFORM_MODULES[key], enabled: row?.enabled ?? false, updatedAt: row?.updatedAt ?? null };
    }),
  );
});

staffModules.patch("/:key", requireStaff(["SUPER_ADMIN"]), async (c) => {
  const key = c.req.param("key");
  const dto = await body<{ enabled: boolean }>(c, { enabled: { rules: [isBoolean] } });
  if (!isModuleKey(key)) fail(404, "Module inconnu");
  const before = await prismaFor(c.env).platformModule.findUnique({
    where: { key },
    select: { key: true, enabled: true },
  });
  const after = { key, enabled: dto.enabled };
  const now = dbDate(new Date());
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO "PlatformModule" ("key","enabled","createdAt","updatedAt") VALUES (?,?,?,?)
       ON CONFLICT("key") DO UPDATE SET "enabled" = excluded."enabled", "updatedAt" = excluded."updatedAt"`,
    ).bind(key, dto.enabled ? 1 : 0, now, now),
    auditStatement(c.env, {
      actor: c.var.staff,
      action: dto.enabled ? "module.enable" : "module.disable",
      entity: "PlatformModule",
      entityId: key,
      before: before ?? { key, enabled: false },
      after,
    }),
  ]);
  return c.json(after);
});
