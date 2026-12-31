import { CAPTURE_STEPS, capturePlan } from "./captures";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { isModuleEnabled } from "./modules";
import { proofPlan } from "./proof-views";
import { accountDb } from "./shards";
import { balance, currentMinWithdrawal } from "./wallet";
import { fcfa } from "./french";

// "À faire maintenant": what waits for this person, read from the state of
// their posts, accounts and campaigns. Unlike a notification it goes away by
// itself once done. Shown on the home pages and at the top of the
// notifications, on the web and in the app.

export type TodoKind =
  | "FIX_POST"
  | "CAPTURE"
  | "SEND_POST"
  | "FIX_ACCOUNT"
  | "LIVE_INVITE"
  | "IDENTITY"
  | "PAY_CAMPAIGN"
  | "FIX_CAMPAIGN"
  | "FINISH_CAMPAIGN"
  | "PAY_LIVE"
  | "OUT_OF_STOCK";

export interface Todo {
  // Stable, for lists on the screens.
  id: string;
  kind: TodoKind;
  side: "CREATOR" | "ADVERTISER";
  title: string;
  detail: string;
  // What the button says, and where it leads.
  action: string;
  link: string;
  // Money or a post is at stake if it waits.
  urgent: boolean;
  dueAt: Date | null;
}

const DAY = 24 * 3600 * 1000;
const NETWORKS: Record<string, string> = {
  TIKTOK: "TikTok",
  INSTAGRAM: "Instagram",
  FACEBOOK: "Facebook",
  YOUTUBE: "YouTube",
  SNAPCHAT: "Snapchat",
  X: "X",
  LINKEDIN: "LinkedIn",
  THREADS: "Threads",
  TELEGRAM: "Telegram",
  WHATSAPP_STATUS: "Statut WhatsApp",
};
const WHEN: Record<string, string> = { "H+1": "1 heure", "J+1": "1 jour", "J+7": "7 jours", "J+30": "30 jours" };

export async function todoFor(env: Env, userId: string, now = new Date()): Promise<Todo[]> {
  const db = prismaFor(env);
  const profiles = await db.userProfile.findMany({ where: { userId }, select: { type: true, level: true } });
  const creator = profiles.find((p) => p.type === "CREATOR");
  const advertiser = profiles.some((p) => p.type === "ADVERTISER");
  const [lives, market] = await Promise.all([isModuleEnabled(db, "LIVE_SALES"), isModuleEnabled(db, "MARKETPLACE")]);
  const lists = await Promise.all([
    creator ? creatorTodo(env, userId, creator.level, lives, now) : [],
    advertiser ? advertiserTodo(env, userId, lives, now) : [],
    market ? shopTodo(env, userId) : [],
  ]);
  const at = (t: Todo) => t.dueAt?.getTime() ?? Infinity;
  return lists.flat().sort((a, b) => Number(b.urgent) - Number(a.urgent) || (at(a) === at(b) ? 0 : at(a) - at(b)));
}

async function creatorTodo(env: Env, creatorId: string, level: number, livesOn: boolean, now: Date): Promise<Todo[]> {
  const db = prismaFor(env);
  const [posts, accounts, invites, available] = await Promise.all([
    db.taskAssignment.findMany({
      where: {
        creatorId,
        OR: [
          { status: "ACCEPTED", task: { campaign: { status: { in: ["ACTIVE", "PAUSED"] }, endsAt: { gt: now } } } },
          { status: "SUBMITTED", reviewStatus: "NEEDS_FIX", task: { campaign: { status: { in: ["ACTIVE", "PAUSED"] } } } },
          // The last dated screenshot closes 32 days after the post.
          { status: "SUBMITTED", reviewStatus: { not: "REJECTED" }, submittedAt: { gt: new Date(now.getTime() - 33 * DAY) } },
        ],
      },
      include: {
        proofs: { where: { kind: "SCREENSHOT" }, select: { uploadedAt: true } },
        task: { select: { network: true, campaign: { select: { title: true, endsAt: true, status: true } } } },
      },
    }),
    db.socialAccount.findMany({ where: { userId: creatorId, status: "NEEDS_FIX" } }),
    livesOn
      ? db.liveSession.findMany({
          where: { creatorId, status: "INVITED", live: { status: "ACTIVE" } },
          include: { live: { select: { title: true, respondBy: true, endsAt: true } } },
        })
      : [],
    level < 2 ? balance(db, creatorId, now) : 0,
  ]);
  const out: Todo[] = [];
  const add = (t: Omit<Todo, "side">) => out.push({ side: "CREATOR", ...t });

  for (const a of posts) {
    const { title, endsAt, status } = a.task.campaign;
    const network = NETWORKS[a.task.network];
    if (a.status === "ACCEPTED") {
      add({
        id: `send:${a.id}`,
        kind: "SEND_POST",
        title: "Publier, puis envoyer ton lien",
        detail: `${title} · ${network}`,
        action: "Envoyer",
        link: "/resultats",
        urgent: endsAt.getTime() - now.getTime() < 2 * DAY,
        dueAt: endsAt,
      });
      continue;
    }
    if (a.reviewStatus === "NEEDS_FIX" && status !== "COMPLETED") {
      add({
        id: `fix:${a.id}`,
        kind: "FIX_POST",
        title: "Corriger ta publication",
        detail: a.reviewReason ? `${title} : ${a.reviewReason}` : title,
        action: "Corriger",
        link: "/resultats",
        urgent: true,
        dueAt: null,
      });
      continue;
    }
    const isStatus = a.task.network === "WHATSAPP_STATUS";
    const plan = isStatus ? proofPlan(a.proofs, now) : capturePlan(a.submittedAt, a.proofs, now);
    // A statut nobody can read any more has nothing left to capture.
    if (isStatus && now.getTime() - (a.submittedAt?.getTime() ?? 0) > 26 * 3600 * 1000) continue;
    if (!plan?.nextDueAt || plan.nextDueAt > now) continue;
    const step = plan.steps.findIndex((s) => s.dueAt?.getTime() === plan.nextDueAt!.getTime());
    const closes = isStatus || step < 0 || !a.submittedAt ? null : a.submittedAt.getTime() + CAPTURE_STEPS[step].until;
    const label = step < 0 ? "" : (WHEN[plan.steps[step].label] ?? plan.steps[step].label.toLowerCase());
    add({
      id: `capture:${a.id}`,
      kind: "CAPTURE",
      title: label ? `Envoyer ta capture (${label})` : "Envoyer ta capture",
      detail: `${title} · ${network}`,
      action: "Envoyer",
      link: "/resultats",
      urgent: isStatus || (closes !== null && closes - now.getTime() < DAY),
      dueAt: closes === null ? null : new Date(closes),
    });
  }

  for (const a of accounts) {
    add({
      id: `account:${a.id}`,
      kind: "FIX_ACCOUNT",
      title: `Corriger ton compte ${NETWORKS[a.network]}`,
      detail: a.statusReason ? `${a.handle} : ${a.statusReason}` : a.handle,
      action: "Corriger",
      link: "/comptes",
      urgent: false,
      dueAt: null,
    });
  }

  for (const s of invites) {
    const dueAt = s.live.respondBy ?? s.live.endsAt;
    if (dueAt && dueAt <= now) continue;
    add({
      id: `live:${s.id}`,
      kind: "LIVE_INVITE",
      title: "Répondre à une invitation de live",
      detail: s.live.title,
      action: "Répondre",
      link: "/lives",
      urgent: !!s.live.respondBy,
      dueAt,
    });
  }

  if (level < 2 && available >= (await currentMinWithdrawal(env))) {
    const waiting = await accountDb(env, creatorId).identityCheck.count({ where: { userId: creatorId, status: "IN_REVIEW" } });
    if (!waiting) {
      add({
        id: "identity",
        kind: "IDENTITY",
        title: "Vérifier ton identité",
        detail: `Nécessaire pour retirer tes ${fcfa(available)}`,
        action: "Vérifier",
        link: "/identite",
        urgent: false,
        dueAt: null,
      });
    }
  }
  return out;
}

async function advertiserTodo(env: Env, advertiserId: string, livesOn: boolean, now: Date): Promise<Todo[]> {
  const db = prismaFor(env);
  const [campaigns, copies, lives] = await Promise.all([
    db.campaign.findMany({
      where: {
        advertiserId,
        OR: [
          { status: { in: ["PENDING_PAYMENT", "DRAFT"] }, endsAt: { gt: now } },
          { status: "REJECTED", updatedAt: { gt: new Date(now.getTime() - 30 * DAY) } },
        ],
      },
      select: { id: true, title: true, status: true, statusReason: true, budget: true, endsAt: true },
      orderBy: { updatedAt: "desc" },
      take: 20,
    }),
    // Refused campaigns already corrected in a new one.
    db.campaign.findMany({
      where: { advertiserId, copiedFromId: { not: null } },
      select: { copiedFromId: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
    livesOn
      ? db.liveSale.findMany({
          where: { sellerId: advertiserId, status: "PENDING_PAYMENT", OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
          select: { id: true, title: true, budget: true },
        })
      : [],
  ]);
  const corrected = new Set(copies.map((c) => c.copiedFromId));
  const base = { side: "ADVERTISER", urgent: false, dueAt: null } as const;
  return [
    ...campaigns.filter((c) => !corrected.has(c.id)).map((c): Todo => {
      if (c.status === "PENDING_PAYMENT") {
        return {
          ...base,
          id: `pay:${c.id}`,
          kind: "PAY_CAMPAIGN",
          title: "Payer ta campagne",
          detail: `${c.title} · ${fcfa(c.budget)}`,
          action: "Payer",
          link: `/campaigns/new?id=${c.id}&etape=5`,
          urgent: true,
          dueAt: c.endsAt,
        };
      }
      if (c.status === "REJECTED") {
        return {
          ...base,
          id: `fix-campaign:${c.id}`,
          kind: "FIX_CAMPAIGN",
          title: "Corriger ta campagne",
          detail: c.statusReason ? `${c.title} : ${c.statusReason}` : c.title,
          action: "Corriger",
          link: `/campaigns/new?corriger=${c.id}`,
        };
      }
      return {
        ...base,
        id: `finish:${c.id}`,
        kind: "FINISH_CAMPAIGN",
        title: "Finir ta campagne",
        detail: c.title || "Brouillon sans nom",
        action: "Continuer",
        link: `/campaigns/new?id=${c.id}`,
      };
    }),
    ...lives.map(
      (l): Todo => ({
        ...base,
        id: `pay-live:${l.id}`,
        kind: "PAY_LIVE",
        title: "Payer ton offre de live",
        detail: l.budget ? `${l.title} · ${fcfa(l.budget)}` : l.title,
        action: "Payer",
        link: `/live/${l.id}`,
        urgent: true,
      }),
    ),
  ];
}

async function shopTodo(env: Env, sellerId: string): Promise<Todo[]> {
  const empty = await prismaFor(env).liveProduct.findMany({
    where: { sellerId, active: true, published: true, hiddenAt: null, stock: 0 },
    select: { id: true, name: true },
    take: 20,
  });
  return empty.map((p) => ({
    id: `stock:${p.id}`,
    kind: "OUT_OF_STOCK",
    side: "ADVERTISER",
    title: "Produit épuisé",
    detail: `${p.name} est encore en ligne`,
    action: "Mettre à jour",
    link: "/boutique",
    urgent: false,
    dueAt: null,
  }));
}
