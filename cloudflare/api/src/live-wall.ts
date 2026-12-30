import { Hono } from "hono";
import { requireAuth, type AuthVars } from "./auth";
import { dbDate, prismaFor } from "./db";
import type { Env } from "./env";
import { proofSignedUrl } from "./proof-views";
import { countryScope, requireStaff, type StaffVars } from "./staff";

// "Mur en direct": a wall of phone frames showing what real creators are doing
// right now, read from what Viewzo already receives (published posts and their
// measured views, warm-up sessions and their screen videos). Nothing is
// filmed or controlled on the creators' phones.
//
// Two versions:
// - team (GET /staff/live-wall): everything, with names, captures, links and
//   the warm-up screen videos, limited to the member's countries;
// - showcase (GET /live-wall, any signed-in account): only posts already
//   public and their views, an initial instead of the name, no brand or
//   campaign name, no file and no link.

const HOUR = 3600_000;
const POSTS_SINCE = 48 * HOUR;
// A warm-up session lasts 15 minutes; past 40 the timer was left open.
const RUNNING_FOR = 40 * 60_000;
const VIDEOS_SINCE = 24 * HOUR;
const MAX_TILES = 32;

export type WallKind = "PUBLISHED" | "WARMUP" | "PROOF";

export interface WallTile {
  id: string;
  kind: WallKind;
  at: string;
  country: string;
  network: string;
  who: string;
  views: number | null;
  viewsLastHour: number | null;
  // Team only.
  label?: string | null;
  postUrl?: string | null;
  shotUrl?: string | null;
  videoUrl?: string | null;
  day?: number;
}

export interface WallTotals {
  activeCreators: number;
  viewsToday: number;
  countries: number;
  warmupsRunning: number;
}

/** "Ama" -> "A." for the showcase, the first name for the team. */
export function displayName(firstName: string | null | undefined, team: boolean) {
  const name = (firstName ?? "").trim();
  if (!name) return "Créateur";
  return team ? name : `${name[0]!.toUpperCase()}.`;
}

/**
 * Views won over the last hour, from the snapshots (newest first): the gap
 * with the last one taken at least an hour ago. A post younger than an hour
 * counts from zero; without an older snapshot, unknown.
 */
export function gainedLastHour(
  current: number,
  snapshots: { views: number; takenAt: Date }[],
  postedAt: Date | null,
  now: Date,
) {
  const hourAgo = now.getTime() - HOUR;
  const before = snapshots.find((s) => s.takenAt.getTime() <= hourAgo);
  if (before) return Math.max(0, current - before.views);
  if (postedAt && postedAt.getTime() > hourAgo) return current;
  return null;
}

const SHOT = {
  where: { kind: "SCREENSHOT" as const, fileKey: { not: null }, fileErasedAt: null },
  select: { id: true },
  orderBy: { uploadedAt: "desc" as const },
  take: 1,
};

export async function buildWall(
  env: Env,
  opts: { team: boolean; countries: string[] | null; now?: Date },
): Promise<{ tiles: WallTile[]; totals: WallTotals; updatedAt: string }> {
  const db = prismaFor(env);
  const now = opts.now ?? new Date();
  const team = opts.team;
  const countries = opts.countries;
  const postsSince = new Date(now.getTime() - POSTS_SINCE);
  const daySince = new Date(now.getTime() - 24 * HOUR);
  const inCountries = countries ? { in: countries } : undefined;

  const [assignments, brandPosts, running, videos] = await Promise.all([
    db.taskAssignment.findMany({
      where: {
        status: "SUBMITTED",
        submittedAt: { gte: postsSince },
        reviewStatus: { not: "REJECTED" },
        ...(inCountries ? { creator: { country: inCountries } } : {}),
      },
      select: {
        id: true,
        postUrl: true,
        submittedAt: true,
        validViews: true,
        task: { select: { network: true, campaign: { select: { title: true } } } },
        creator: { select: { firstName: true, country: true } },
        proofs: SHOT,
        snapshots: {
          where: { takenAt: { gte: new Date(now.getTime() - 25 * HOUR) } },
          select: { views: true, takenAt: true },
          orderBy: { takenAt: "desc" },
          take: 30,
        },
      },
      orderBy: { submittedAt: "desc" },
      take: MAX_TILES,
    }),
    db.brandPost.findMany({
      where: {
        status: { in: ["PUBLISHED", "VERIFIED", "FROZEN", "PAID"] },
        publishedAt: { gte: postsSince },
        ...(inCountries ? { account: { country: inCountries } } : {}),
      },
      select: {
        id: true,
        url: true,
        publishedAt: true,
        views: true,
        creatorId: true,
        account: { select: { network: true, country: true, order: { select: { brandName: true } } } },
        proofs: SHOT,
        snapshots: {
          where: { takenAt: { gte: new Date(now.getTime() - 25 * HOUR) } },
          select: { views: true, takenAt: true },
          orderBy: { takenAt: "desc" },
          take: 30,
        },
      },
      orderBy: { publishedAt: "desc" },
      take: MAX_TILES,
    }),
    team
      ? db.warmupSession.findMany({
          where: {
            status: "STARTED",
            endedAt: null,
            startedAt: { gte: new Date(now.getTime() - RUNNING_FOR) },
            ...(inCountries ? { account: { country: inCountries } } : {}),
          },
          select: {
            id: true,
            day: true,
            startedAt: true,
            creatorId: true,
            account: { select: { network: true, country: true, order: { select: { brandName: true } } } },
          },
          orderBy: { startedAt: "desc" },
          take: 16,
        })
      : Promise.resolve([]),
    team
      ? db.warmupSession.findMany({
          where: {
            videoKey: { not: null },
            status: { in: ["SUBMITTED", "VALIDATED"] },
            startedAt: { gte: new Date(now.getTime() - VIDEOS_SINCE) },
            ...(inCountries ? { account: { country: inCountries } } : {}),
          },
          select: {
            id: true,
            day: true,
            startedAt: true,
            endedAt: true,
            creatorId: true,
            account: { select: { network: true, country: true, order: { select: { brandName: true } } } },
          },
          orderBy: { startedAt: "desc" },
          take: 8,
        })
      : Promise.resolve([]),
  ]);

  const creatorIds = [
    ...new Set(
      [...brandPosts.map((p) => p.creatorId), ...running.map((s) => s.creatorId), ...videos.map((s) => s.creatorId)].filter(
        (x): x is string => !!x,
      ),
    ),
  ];
  const people = creatorIds.length
    ? await db.user.findMany({ where: { id: { in: creatorIds } }, select: { id: true, firstName: true } })
    : [];
  const nameOf = (id: string | null) => displayName(people.find((p) => p.id === id)?.firstName, team);

  const tiles: WallTile[] = [];
  for (const a of assignments) {
    const views = Math.max(a.validViews, a.snapshots[0]?.views ?? 0);
    tiles.push({
      id: `a:${a.id}`,
      kind: "PUBLISHED",
      at: a.submittedAt!.toISOString(),
      country: a.creator.country,
      network: a.task.network,
      who: displayName(a.creator.firstName, team),
      views,
      viewsLastHour: gainedLastHour(views, a.snapshots, a.submittedAt, now),
      ...(team
        ? {
            label: a.task.campaign.title,
            postUrl: a.postUrl,
            shotUrl: a.proofs[0] ? proofSignedUrl(env, a.proofs[0].id, now.getTime()) : null,
          }
        : {}),
    });
  }
  for (const p of brandPosts) {
    const views = Math.max(p.views, p.snapshots[0]?.views ?? 0);
    tiles.push({
      id: `b:${p.id}`,
      kind: "PUBLISHED",
      at: p.publishedAt!.toISOString(),
      country: p.account.country,
      network: p.account.network,
      who: nameOf(p.creatorId),
      views,
      viewsLastHour: gainedLastHour(views, p.snapshots, p.publishedAt, now),
      ...(team
        ? {
            label: p.account.order.brandName,
            postUrl: p.url,
            shotUrl: p.proofs[0] ? proofSignedUrl(env, p.proofs[0].id, now.getTime()) : null,
          }
        : {}),
    });
  }
  for (const s of running) {
    tiles.push({
      id: `w:${s.id}`,
      kind: "WARMUP",
      at: s.startedAt.toISOString(),
      country: s.account.country,
      network: s.account.network,
      who: nameOf(s.creatorId),
      views: null,
      viewsLastHour: null,
      label: s.account.order.brandName,
      day: s.day,
    });
  }
  for (const s of videos) {
    tiles.push({
      id: `v:${s.id}`,
      kind: "PROOF",
      at: (s.endedAt ?? s.startedAt).toISOString(),
      country: s.account.country,
      network: s.account.network,
      who: nameOf(s.creatorId),
      views: null,
      viewsLastHour: null,
      label: s.account.order.brandName,
      videoUrl: `/staff/brand-review/warmups/${s.id}/video`,
      day: s.day,
    });
  }
  tiles.sort((x, y) => y.at.localeCompare(x.at));

  const totals = await wallTotals(env, { team, countries, now, daySince });
  return { tiles: tiles.slice(0, MAX_TILES), totals, updatedAt: now.toISOString() };
}

async function wallTotals(
  env: Env,
  opts: { team: boolean; countries: string[] | null; now: Date; daySince: Date },
): Promise<WallTotals> {
  const scope = opts.countries ? JSON.stringify(opts.countries) : null;
  const since = dbDate(opts.daySince);
  const startOfDay = new Date(opts.now);
  startOfDay.setUTCHours(0, 0, 0, 0);
  const [active, views, running] = await env.DB.batch<Record<string, number>>([
    // Creators who published or warmed up over the last 24 hours, and their countries.
    env.DB.prepare(
      `WITH acts AS (
         SELECT t."creatorId" AS who, u."country" AS country FROM "TaskAssignment" t
           JOIN "User" u ON u."id" = t."creatorId"
          WHERE t."status" = 'SUBMITTED' AND t."submittedAt" >= ?1
         UNION ALL
         SELECT bp."creatorId", ba."country" FROM "BrandPost" bp
           JOIN "BrandAccount" ba ON ba."id" = bp."accountId"
          WHERE bp."publishedAt" >= ?1 AND bp."creatorId" IS NOT NULL
         UNION ALL
         SELECT ws."creatorId", ba."country" FROM "WarmupSession" ws
           JOIN "BrandAccount" ba ON ba."id" = ws."accountId"
          WHERE ws."startedAt" >= ?1 AND ?3 = 1
       )
       SELECT COUNT(DISTINCT who) AS creators, COUNT(DISTINCT country) AS countries FROM acts
        WHERE ?2 IS NULL OR country IN (SELECT value FROM json_each(?2))`,
    ).bind(since, scope, opts.team ? 1 : 0),
    // Views measured since midnight (UTC): per post, the highest reading of
    // the day minus the highest one before it.
    env.DB.prepare(
      `WITH k AS (
         SELECT "assignmentId" AS a, "brandPostId" AS b, MAX("views") AS mx
           FROM "ViewSnapshot" WHERE "takenAt" >= ?1 GROUP BY 1, 2
       )
       SELECT COALESCE(SUM(MAX(k.mx - COALESCE(
                (SELECT MAX(p."views") FROM "ViewSnapshot" p WHERE p."assignmentId" = k.a AND p."takenAt" < ?1),
                (SELECT MAX(p."views") FROM "ViewSnapshot" p WHERE p."brandPostId" = k.b AND p."takenAt" < ?1),
                0), 0)), 0) AS gained
         FROM k
         LEFT JOIN "TaskAssignment" t ON t."id" = k.a
         LEFT JOIN "User" u ON u."id" = t."creatorId"
         LEFT JOIN "BrandPost" bp ON bp."id" = k.b
         LEFT JOIN "BrandAccount" ba ON ba."id" = bp."accountId"
        WHERE ?2 IS NULL OR COALESCE(u."country", ba."country") IN (SELECT value FROM json_each(?2))`,
    ).bind(dbDate(startOfDay), scope),
    env.DB.prepare(
      `SELECT COUNT(*) AS running FROM "WarmupSession" ws
         JOIN "BrandAccount" ba ON ba."id" = ws."accountId"
        WHERE ws."status" = 'STARTED' AND ws."endedAt" IS NULL AND ws."startedAt" >= ?1
          AND (?2 IS NULL OR ba."country" IN (SELECT value FROM json_each(?2)))`,
    ).bind(dbDate(new Date(opts.now.getTime() - RUNNING_FOR)), scope),
  ]);
  const a = active!.results[0] ?? {};
  return {
    activeCreators: Number(a.creators ?? 0),
    countries: Number(a.countries ?? 0),
    viewsToday: Number(views!.results[0]?.gained ?? 0),
    warmupsRunning: opts.team ? Number(running!.results[0]?.running ?? 0) : 0,
  };
}

/** ?country=TG: one country, kept inside the member's own countries. */
function pickCountries(wanted: string | undefined, scope: string[] | null): string[] | null {
  const code = wanted?.trim().toUpperCase();
  if (!code || !/^[A-Z]{2}$/.test(code)) return scope;
  if (scope && !scope.includes(code)) return [];
  return [code];
}

export const staffLiveWall = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffLiveWall.use("*", requireAuth, requireStaff());
staffLiveWall.get("/", async (c) => {
  const countries = pickCountries(c.req.query("country"), countryScope(c.var.staff));
  const wall = await buildWall(c.env, { team: true, countries });
  c.header("cache-control", "private, no-store");
  return c.json(wall);
});

export const liveWall = new Hono<{ Bindings: Env; Variables: AuthVars }>();
liveWall.use("*", requireAuth);
liveWall.get("/", async (c) => {
  const countries = pickCountries(c.req.query("country"), null);
  const wall = await buildWall(c.env, { team: false, countries });
  c.header("cache-control", "private, max-age=10");
  return c.json(wall);
});
