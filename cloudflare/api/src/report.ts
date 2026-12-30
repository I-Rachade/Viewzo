import { Hono } from "hono";
import { verify } from "hono/jwt";
import { requireAuth, type AuthVars } from "./auth";
import { prismaFor } from "./db";
import { billableViews } from "./earnings";
import type { Env } from "./env";
import { fail } from "./errors";
import { disputeView, proofSignedUrl } from "./proof-views";
import { signJwt } from "./sessions";
import { body, isBoolean, uuidParam } from "./validate";

// The advertiser's live report (backend/src/posts/report.service.ts).

const DAY = 24 * 3600 * 1000;

/**
 * Validated views per day, cumulated: for each day, the last validated
 * count of every post at the end of that day.
 */
export function dailyValidated(
  readings: { assignmentId: string | null; views: number; takenAt: Date }[],
  from: Date,
  to: Date,
) {
  const sorted = [...readings].sort(
    (a, b) => a.takenAt.getTime() - b.takenAt.getTime(),
  );
  const start = Date.UTC(
    from.getUTCFullYear(),
    from.getUTCMonth(),
    from.getUTCDate(),
  );
  const days: { date: string; views: number }[] = [];
  const last = new Map<string, number>();
  let i = 0;
  for (let t = start; t <= to.getTime() && days.length < 120; t += DAY) {
    const end = t + DAY;
    while (i < sorted.length && sorted[i].takenAt.getTime() < end) {
      last.set(sorted[i].assignmentId ?? "", sorted[i].views);
      i++;
    }
    let total = 0;
    for (const v of last.values()) total += v;
    days.push({ date: new Date(t).toISOString().slice(0, 10), views: total });
  }
  return days;
}

export async function campaignReport(env: Env, advertiserId: string, campaignId: string) {
  const db = prismaFor(env);
  const campaign = await db.campaign.findUnique({
    where: { id: campaignId },
    include: { tasks: { orderBy: { position: 'asc' } } },
  });
  if (!campaign || campaign.advertiserId !== advertiserId) {
    fail(404, "Not Found");
  }
  const posts = await db.taskAssignment.findMany({
    where: {
      task: { campaignId },
      status: 'SUBMITTED',
    },
    include: {
      task: { select: { network: true } },
      creator: {
        select: {
          country: true,
          accounts: { select: { network: true, handle: true } },
        },
      },
      proofs: {
        where: { kind: 'SCREENSHOT' },
        orderBy: { uploadedAt: 'desc' },
        take: 1,
      },
      snapshots: { orderBy: { takenAt: 'desc' }, take: 1 },
      disputes: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });
  const readings = await db.viewSnapshot.findMany({
    where: {
      source: 'STAFF',
      assignment: { task: { campaignId } },
    },
    select: { assignmentId: true, views: true, takenAt: true },
  });

  const validated = posts.filter(
    (p) => p.reviewStatus === 'VALIDATED',
  );
  // Only views from the 500-view threshold are billed.
  const verifiedViews = posts.reduce(
    (s, p) => s + billableViews(p.validViews),
    0,
  );
  // Views creators reported that are not billed: not validated yet,
  // refused, or beyond the budget.
  const declared = posts.reduce(
    (s, p) => s + Math.max(p.snapshots[0]?.views ?? 0, p.validViews),
    0,
  );
  const group = (key: (p: (typeof posts)[number]) => string) => {
    const m = new Map<string, { views: number; posts: number }>();
    for (const p of posts) {
      const views = billableViews(p.validViews);
      if (!views) continue;
      const k = key(p);
      const cur = m.get(k) ?? { views: 0, posts: 0 };
      m.set(k, { views: cur.views + views, posts: cur.posts + 1 });
    }
    return [...m.entries()]
      .map(([k, v]) => ({ key: k, ...v }))
      .sort((a, b) => b.views - a.views);
  };
  const end = new Date(
    Math.min(Date.now(), campaign.endsAt.getTime() + 7 * DAY),
  );

  return {
    id: campaign.id,
    code: campaign.code,
    title: campaign.title,
    status: campaign.status,
    startsAt: campaign.startsAt,
    endsAt: campaign.endsAt,
    budget: campaign.budget,
    spent: campaign.spent,
    // Final report: when the campaign closed and what went back to the wallet.
    completedAt: campaign.completedAt,
    refunded: campaign.refunded,
    verifiedViews,
    unbilledViews: Math.max(0, declared - verifiedViews),
    costPer1000: verifiedViews
      ? Math.round((campaign.spent * 1000) / verifiedViews)
      : null,
    posts: {
      total: posts.length,
      validated: validated.length,
      toReview: posts.filter(
        (p) =>
          p.reviewStatus === 'TO_REVIEW' ||
          p.reviewStatus === 'NEEDS_FIX',
      ).length,
      rejected: posts.filter(
        (p) => p.reviewStatus === 'REJECTED',
      ).length,
    },
    byNetwork: group((p) => p.task.network).map(({ key, ...v }) => ({
      network: key,
      ...v,
    })),
    byCountry: group((p) => p.creator.country).map(({ key, ...v }) => ({
      country: key,
      ...v,
    })),
    daily: dailyValidated(readings, campaign.startsAt, end),
    // Only validated posts are shown, with their latest screenshot.
    gallery: validated
      .sort((a, b) => b.validViews - a.validViews)
      .map((p) => ({
        id: p.id,
        network: p.task.network,
        country: p.creator.country,
        // On WhatsApp it is the creator's phone number: theirs alone.
        handle:
          p.task.network === "WHATSAPP_STATUS"
            ? null
            : (p.creator.accounts.find((a) => a.network === p.task.network)
                ?.handle ?? null),
        postUrl: p.postUrl,
        views: p.validViews,
        imageUrl: p.proofs[0] ? proofSignedUrl(env, p.proofs[0].id) : null,
        submittedAt: p.submittedAt,
        // The advertiser may contest a validated post once.
        dispute: disputeView(p.disputes[0]),
      })),
  };
}

export const report = new Hono<{ Bindings: Env; Variables: AuthVars }>();

report.get("/me/campaigns/:id/report", requireAuth, async (c) =>
  c.json(await campaignReport(c.env, c.var.userId, uuidParam(c.req.param("id")))),
);

// How long a shared report stays open.
const SHARE_DAYS = 30;

interface Share {
  purpose?: string;
  campaign?: string;
  owner?: string;
  amounts?: boolean;
}

/** A link to the report anyone can open, with or without the money. */
report.post("/me/campaigns/:id/report/share", requireAuth, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const { amounts } = await body<{ amounts: boolean }>(c, { amounts: { rules: [isBoolean] } });
  const campaign = await prismaFor(c.env).campaign.findUnique({ where: { id }, select: { advertiserId: true } });
  if (!campaign || campaign.advertiserId !== c.var.userId) fail(404, "Not Found");
  const seconds = (SHARE_DAYS * DAY) / 1000;
  const token = await signJwt(c.env, { purpose: "report", campaign: id, owner: c.var.userId, amounts }, seconds);
  return c.json({ token, expiresAt: new Date(Date.now() + SHARE_DAYS * DAY) });
});

/** The shared report: results only, without screenshots, contests or ids. */
report.get("/reports/:token", async (c) => {
  let share: Share;
  try {
    share = (await verify(c.req.param("token"), c.env.JWT_SECRET, "HS256")) as Share;
  } catch {
    fail(404, "Ce lien n’est plus valable");
  }
  if (share.purpose !== "report" || !share.campaign || !share.owner) fail(404, "Ce lien n’est plus valable");
  const { id: _id, unbilledViews: _unbilled, budget, spent, refunded, costPer1000, posts, gallery, ...results } =
    await campaignReport(c.env, share.owner, share.campaign);
  c.header("Cache-Control", "private, no-store");
  return c.json({
    ...results,
    posts: posts.validated,
    money: share.amounts ? { budget, spent, refunded, costPer1000 } : null,
    gallery: gallery.map((p) => ({
      network: p.network,
      country: p.country,
      handle: p.handle,
      postUrl: p.postUrl,
      views: p.views,
    })),
  });
});
