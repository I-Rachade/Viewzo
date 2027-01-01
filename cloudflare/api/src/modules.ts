import { Hono, type MiddlewareHandler } from "hono";
import { publicCache } from "./public-cache";
import { HTTPException } from "hono/http-exception";
import { auditStatement } from "./audit";
import { requireAuth } from "./auth";
import { prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { Prisma } from "./generated/prisma/client";
import { staffCancel } from "./live-offers";
import { requireStaff, type StaffActor, type StaffVars } from "./staff";
import { body, isBoolean } from "./validate";
import { dbDate } from "./db";
import { brandActivity } from "./brand-accounts";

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
  VIDEO_STUDIO: {
    name: "Studio vidéo",
    description:
      "Un éditeur vidéo (OpenReel sur le web, pro_video_editor dans l’appli) pour couper, titrer et exporter ses vidéos. Le montage se fait sur l’appareil de chacun.",
  },
  COMPTES_MARQUE: {
    name: "Comptes Marque",
    description:
      "Les marques commandent des comptes à leur image, tenus à la main par des créateurs Viewzo qui les échauffent, publient les vidéos validées et sont payés à la publication et aux vues vérifiées.",
  },
} as const;

export type ModuleKey = keyof typeof PLATFORM_MODULES;

export const isModuleKey = (key: string): key is ModuleKey => Object.prototype.hasOwnProperty.call(PLATFORM_MODULES, key);

// Every request of an optional module asked D1 whether it is on: under load
// that was one query per call for a list that changes a few times a year. The
// list is now read whole and kept in memory for 30 s per Worker instance; the
// instance that switches a module forgets it at once, the others within 30 s.
let cacheMs = 30_000;
let cached: { until: number; on: Promise<Set<string>> } | null = null;

/** Tests switch modules straight in D1 and need the change seen at once. */
export function setModuleCacheMs(ms: number) {
  cacheMs = ms;
  cached = null;
}

export function forgetModules() {
  cached = null;
}

function enabledModules(db: Db) {
  const now = Date.now();
  if (cached && cached.until > now) return cached.on;
  const on = db.platformModule
    .findMany({ where: { enabled: true }, select: { key: true } })
    .then((rows) => new Set(rows.map((r) => r.key)));
  // A failed read is not kept: the next call asks again.
  on.catch(() => {
    if (cached?.on === on) cached = null;
  });
  cached = cacheMs > 0 ? { until: now + cacheMs, on } : null;
  return on;
}

export async function isModuleEnabled(db: Db, key: ModuleKey) {
  return (await enabledModules(db)).has(key);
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

modules.get("/", publicCache(60), async (c) => {
  return c.json([...(await enabledModules(prismaFor(c.env)))].filter(isModuleKey));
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

// Offers nobody went live for yet. One with a live running, or ended and not
// paid, goes on to its end: its creator is owed something.
const NOT_LIVE_YET: Prisma.LiveSaleWhereInput = {
  status: { in: ["PENDING_REVIEW", "ACTIVE", "PENDING_PAYMENT"] },
  sessions: { none: { OR: [{ status: "RUNNING" }, { payout: "TO_REVIEW" }] } },
};
const CANCEL_MAX = 40;

/** The offers a switched-off LIVE_SALES would leave behind: cancelled, their escrow given back. */
async function cancelLives(env: Env, actor: StaffActor) {
  const lives = await prismaFor(env).liveSale.findMany({ where: NOT_LIVE_YET, select: { id: true }, take: CANCEL_MAX });
  let cancelled = 0;
  for (const { id } of lives) {
    try {
      await staffCancel(env, actor, id, "Viewzo arrête les ventes en live pour le moment. Ton argent est revenu sur ton solde.");
      cancelled++;
    } catch (e) {
      // Closed meanwhile, or the member's own offer: a colleague sees to it.
      if (!(e instanceof HTTPException)) throw e;
    }
  }
  return cancelled;
}

/** What each module holds today, and what stops when it is switched off. */
staffModules.get("/activity", requireStaff(["SUPER_ADMIN"]), async (c) => {
  const db = prismaFor(c.env);
  const open = NOT_LIVE_YET;
  const [lives, running, sellers, creators, held, shops, products, deliveries] = await Promise.all([
    db.liveSale.count({ where: open }),
    db.liveSession.count({ where: { status: "RUNNING" } }),
    db.liveSale.findMany({ where: open, select: { sellerId: true }, distinct: ["sellerId"] }),
    db.liveSession.findMany({
      where: { live: open, status: { in: ["INVITED", "ACCEPTED"] }, creatorId: { not: null } },
      select: { creatorId: true },
      distinct: ["creatorId"],
    }),
    db.liveSale.aggregate({ where: { ...open, fundedAt: { not: null } }, _sum: { budget: true, spent: true, refunded: true } }),
    db.shop.count({ where: { suspendedAt: null } }),
    db.liveProduct.count({ where: { active: true, hiddenAt: null } }),
    db.marketDelivery.count({ where: { status: { in: ["PENDING", "ACCEPTED", "PICKED_UP"] } } }),
  ]);
  return c.json({
    LIVE_SALES: {
      lives,
      running,
      shops: sellers.length,
      creators: creators.length,
      held: (held._sum.budget ?? 0) - (held._sum.spent ?? 0) - (held._sum.refunded ?? 0),
    },
    MARKETPLACE: { shops, products },
    ZEDEKA: { deliveries },
    // Editing runs on each device: nothing is held on Viewzo's side.
    VIDEO_STUDIO: {},
    COMPTES_MARQUE: await brandActivity(db),
  });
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
  forgetModules();
  // Once nobody can open the pages any more, so nothing new comes in between.
  if (key === "LIVE_SALES" && !dto.enabled) {
    return c.json({ ...after, cancelled: await cancelLives(c.env, c.var.staff) });
  }
  return c.json(after);
});
