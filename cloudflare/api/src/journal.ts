import { fillContacts } from "./accounts";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { count, fcfa } from "./french";
import type { AuditLog, Prisma, SocialNetwork } from "./generated/prisma/client";
import { isModuleKey, PLATFORM_MODULES } from "./modules";
import { accountDbOf, allAccountD1s } from "./shards";
import { MACHINES, type Machine } from "./brand-states";

// The audit trail in words: what was done, on what, by whom. The rows keep
// their codes; only what people read is written here.

export const JOURNAL_GROUPS = ["MONEY", "POSTS", "CAMPAIGNS", "PEOPLE", "MARKET", "SETTINGS"] as const;
export type JournalGroup = (typeof JOURNAL_GROUPS)[number];
type Tone = "good" | "bad" | "wait" | "neutral";

export const NETWORK_NAMES: Record<SocialNetwork, string> = {
  WHATSAPP_STATUS: "WhatsApp Statut",
  INSTAGRAM: "Instagram",
  FACEBOOK: "Facebook",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
  LINKEDIN: "LinkedIn",
  X: "X",
  SNAPCHAT: "Snapchat",
  THREADS: "Threads",
  TELEGRAM: "Telegram",
};

const OWN_ACTIONS: Record<string, [JournalGroup, string, Tone]> = {
  WITHDRAWAL_FIRST_APPROVAL: ["MONEY", "Retrait préparé, à confirmer", "wait"],
  WITHDRAWAL_APPROVE: ["MONEY", "Retrait envoyé", "good"],
  WITHDRAWAL_REJECT: ["MONEY", "Retrait refusé", "bad"],
  WITHDRAWAL_HOLD: ["MONEY", "Retrait mis en attente", "wait"],
  WITHDRAWAL_RELEASE: ["MONEY", "Retrait remis dans la file", "neutral"],
  WITHDRAWAL_RESOLVE: ["MONEY", "Retrait clos à la main", "neutral"],
  WITHDRAWAL_PROVIDER_RESULT: ["MONEY", "Réponse de l’opérateur sur un retrait", "neutral"],
  PAYIN_PROVIDER_RESULT: ["MONEY", "Paiement reçu", "good"],
  "market.delivery.remitted": ["MONEY", "Argent d’une livraison reçu", "good"],
  "market.delivery.unremitted": ["MONEY", "Argent d’une livraison remis à recevoir", "wait"],
  POST_VIEWS: ["POSTS", "Vues validées", "good"],
  POST_VALIDATE: ["POSTS", "Publication validée", "good"],
  POST_NEEDS_FIX: ["POSTS", "Publication à corriger", "wait"],
  POST_REJECT: ["POSTS", "Publication refusée", "bad"],
  POST_SUSPEND_ACCOUNT: ["POSTS", "Compte réseau suspendu", "bad"],
  POST_STILL_ONLINE: ["POSTS", "Publication toujours en ligne à 30 jours", "good"],
  POST_REMOVED: ["POSTS", "Publication supprimée avant 30 jours", "bad"],
  "dispute.open": ["POSTS", "Litige ouvert", "wait"],
  "dispute.decide": ["POSTS", "Litige tranché", "neutral"],
  CAMPAIGN_APPROVE: ["CAMPAIGNS", "Campagne validée", "good"],
  CAMPAIGN_REJECT: ["CAMPAIGNS", "Campagne refusée", "bad"],
  CAMPAIGN_CORRECT: ["CAMPAIGNS", "Correction demandée sur une campagne", "wait"],
  CAMPAIGN_TOP_UP: ["CAMPAIGNS", "Budget ajouté à une campagne", "good"],
  "campaign.pause": ["CAMPAIGNS", "Campagne mise en pause", "wait"],
  "campaign.resume": ["CAMPAIGNS", "Campagne reprise", "good"],
  "campaign.complete": ["CAMPAIGNS", "Campagne terminée", "neutral"],
  ACCOUNT_REVIEW: ["PEOPLE", "Compte réseau vérifié", "neutral"],
  ACCOUNT_AUTO_REJECTED: ["PEOPLE", "Compte réseau refusé automatiquement", "bad"],
  "identity.approve": ["PEOPLE", "Identité validée", "good"],
  "identity.approved": ["PEOPLE", "Identité validée automatiquement", "good"],
  "identity.decline": ["PEOPLE", "Identité refusée", "bad"],
  "identity.declined": ["PEOPLE", "Identité refusée automatiquement", "bad"],
  "identity.in_review": ["PEOPLE", "Identité envoyée à l’équipe", "wait"],
  "identity.retry": ["PEOPLE", "Nouveau selfie demandé", "wait"],
  "user.note": ["PEOPLE", "Note ajoutée", "neutral"],
  "user.message": ["PEOPLE", "Message envoyé", "neutral"],
  "user.suspend": ["PEOPLE", "Personne suspendue", "bad"],
  "user.restore": ["PEOPLE", "Suspension levée", "good"],
  ACCOUNT_DELETE: ["PEOPLE", "Compte supprimé par la personne", "neutral"],
  "live.approve": ["MARKET", "Live validé", "good"],
  "live.reject": ["MARKET", "Live refusé", "bad"],
  "live.cancel": ["MARKET", "Live annulé", "bad"],
  "live.complete": ["MARKET", "Live terminé", "neutral"],
  "live.payout": ["MARKET", "Live payé au créateur", "good"],
  "live.payout.refuse": ["MARKET", "Paiement d’un live refusé", "bad"],
  "market.shop.suspend": ["MARKET", "Boutique suspendue", "bad"],
  "market.shop.restore": ["MARKET", "Boutique rouverte", "good"],
  "market.product.hide": ["MARKET", "Produit retiré", "bad"],
  "market.product.show": ["MARKET", "Produit remis en ligne", "good"],
  "market.live.hide": ["MARKET", "Live retiré du programme", "bad"],
  "market.live.show": ["MARKET", "Live remis au programme", "good"],
  "market.report.resolve": ["MARKET", "Signalement classé", "neutral"],
  "market.report.ask": ["MARKET", "Question posée au vendeur", "wait"],
  "market.category.create": ["SETTINGS", "Catégorie ajoutée", "neutral"],
  "market.category.update": ["SETTINGS", "Catégorie modifiée", "neutral"],
  "live.rate": ["SETTINGS", "Tarif des lives modifié", "neutral"],
  "module.enable": ["SETTINGS", "Module activé", "good"],
  "module.disable": ["SETTINGS", "Module désactivé", "bad"],
  "country.add": ["SETTINGS", "Pays ouvert", "good"],
  "country.enable": ["SETTINGS", "Pays rouvert", "good"],
  "country.disable": ["SETTINGS", "Pays fermé", "bad"],
  STAFF_ADD: ["SETTINGS", "Membre ajouté à l’équipe", "neutral"],
  STAFF_UPDATE: ["SETTINGS", "Rôle modifié", "neutral"],
  STAFF_REMOVE: ["SETTINGS", "Membre retiré de l’équipe", "neutral"],
  "brand.settings": ["SETTINGS", "Réglages des comptes marque modifiés", "neutral"],
};

// Built on first use: brand-states.ts and this file import each other through audit.ts.
let allActions: Record<string, [JournalGroup, string, Tone]> | null = null;
const actions = () => (allActions ??= { ...OWN_ACTIONS, ...brandActions() });

/** Every move of the Comptes Marque lifecycles, e.g. "brandpost.late" → « Publication marque : En retard ». */
function brandActions() {
  const where: Record<Machine, [JournalGroup, string]> = {
    BrandAccountOrder: ["CAMPAIGNS", "Commande de comptes"],
    BrandAccount: ["PEOPLE", "Compte marque"],
    WarmupSession: ["PEOPLE", "Échauffement"],
    ProfileChange: ["PEOPLE", "Changement de profil"],
    BrandContent: ["POSTS", "Contenu de marque"],
    BrandPost: ["POSTS", "Publication marque"],
    Guarantee: ["MONEY", "Garantie"],
  };
  const good = ["ACTIVE", "APPROVED", "VALIDATED", "VERIFIED", "PAID", "DONE", "ACCEPTED", "COMPLETED", "PUBLISHED"];
  const bad = ["REJECTED", "REFUSED", "CANCELLED", "CLOSED", "REPLACED", "FRAGILE", "LATE"];
  const out: Record<string, [JournalGroup, string, Tone]> = {};
  for (const m of Object.keys(MACHINES) as Machine[]) {
    for (const [state, text] of Object.entries(MACHINES[m].labels as Record<string, string>)) {
      const tone: Tone = good.includes(state) ? "good" : bad.includes(state) ? "bad" : "wait";
      out[`${m.toLowerCase()}.${state.toLowerCase()}`] = [where[m][0], `${where[m][1]} : ${text}`, tone];
    }
  }
  return out;
}

export const actionsOf = (group: JournalGroup) =>
  Object.entries(actions())
    .filter(([, [g]]) => g === group)
    .map(([action]) => action);

const PERSON = { id: true, firstName: true, phone: true, email: true } as const;
export type Person = { firstName: string | null; phone: string | null; email: string | null };
/** How the team reads a person: first name, else how they sign in. */
export const personName = (u: Person | null | undefined) => u?.firstName ?? u?.phone ?? u?.email ?? "Compte supprimé";

/** Names of people by id, 90 at a time. */
export async function peopleNames(env: Env, ids: (string | null | undefined)[]) {
  const db = prismaFor(env);
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  for (let i = 0; i < unique.length; i += 90) {
    const rows = await db.user.findMany({ where: { id: { in: unique.slice(i, i + 90) } }, select: PERSON });
    // Phone and e-mail, for those without a first name, from their own base (src/accounts.ts).
    await fillContacts(env, rows.filter((u) => !u.firstName));
    for (const u of rows) names.set(u.id, personName(u));
  }
  return names;
}

const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** What each entry was about, one query per kind of record. */
async function subjects(env: Env, rows: AuditLog[]) {
  const db = prismaFor(env);
  const ids = (entity: string) => [...new Set(rows.filter((r) => r.entity === entity).map((r) => r.entityId))];
  const out = new Map<string, string>();
  const put = (entity: string, id: string, text: string) => out.set(`${entity}:${id}`, text);
  const load = async <T extends { id: string }>(
    entity: string,
    find: (where: { id: { in: string[] } }) => Promise<T[]>,
    text: (row: T) => string,
    // The people a text names: their phone or e-mail stand in for a missing first name.
    people: (row: T) => (Person & { id: string }) | null | undefined = () => null,
  ) => {
    const all = ids(entity);
    for (let i = 0; i < all.length; i += 90) {
      const found = await find({ id: { in: all.slice(i, i + 90) } });
      await fillContacts(env, found.map(people).filter((p) => p && !p.firstName));
      for (const row of found) put(entity, row.id, text(row));
    }
  };
  const creator = { select: PERSON };
  const title = { select: { title: true } };
  await Promise.all([
    load("User", (where) => db.user.findMany({ where, select: PERSON }), (x) => personName(x), (x) => x),
    load("Campaign", (where) => db.campaign.findMany({ where, select: { id: true, title: true } }), (x) => x.title),
    load(
      "TaskAssignment",
      (where) =>
        db.taskAssignment.findMany({ where, select: { id: true, creator, task: { select: { campaign: title } } } }),
      (x) => `${personName(x.creator)} · ${x.task.campaign.title}`,
      (x) => x.creator,
    ),
    load(
      "Payment",
      (where) => db.payment.findMany({ where, select: { id: true, amount: true, user: creator } }),
      (x) => `${personName(x.user)} · ${fcfa(x.amount)}`,
      (x) => x.user,
    ),
    load(
      "SocialAccount",
      (where) => db.socialAccount.findMany({ where, select: { id: true, network: true, handle: true } }),
      (x) => `${NETWORK_NAMES[x.network] ?? x.network}${x.network === "WHATSAPP_STATUS" ? "" : ` · ${x.handle}`}`,
    ),
    // Checks are in the base of each account (src/shards.ts).
    load(
      "IdentityCheck",
      async (where) =>
        (await Promise.all(allAccountD1s(env).map((d1) => accountDbOf(d1).identityCheck.findMany({ where, select: { id: true, user: creator } })))).flat(),
      (x) => personName(x.user),
    ),
    load(
      "Dispute",
      (where) =>
        db.dispute.findMany({
          where,
          select: { id: true, assignment: { select: { creator, task: { select: { campaign: title } } } } },
        }),
      (x) => `${personName(x.assignment.creator)} · ${x.assignment.task.campaign.title}`,
      (x) => x.assignment.creator,
    ),
    load("LiveSale", (where) => db.liveSale.findMany({ where, select: { id: true, title: true } }), (x) => x.title),
    load(
      "LiveSession",
      (where) => db.liveSession.findMany({ where, select: { id: true, tiktokUsername: true, live: title } }),
      (x) => `@${x.tiktokUsername} · ${x.live.title}`,
    ),
    load("LiveProduct", (where) => db.liveProduct.findMany({ where, select: { id: true, name: true } }), (x) => x.name),
    load("Shop", (where) => db.shop.findMany({ where, select: { id: true, name: true } }), (x) => x.name),
    load("MarketCategory", (where) => db.marketCategory.findMany({ where, select: { id: true, name: true } }), (x) => x.name),
    load(
      "MarketReport",
      (where) =>
        db.marketReport.findMany({
          where,
          select: { id: true, shop: { select: { name: true } }, product: { select: { name: true } } },
        }),
      (x) => (x.product ? `${x.product.name} · ${x.shop.name}` : x.shop.name),
    ),
  ]);
  for (const key of ids("PlatformModule")) if (isModuleKey(key)) put("PlatformModule", key, PLATFORM_MODULES[key].name);
  return out;
}

/** A page a member can open to see more, when there is one. */
function linkOf(row: AuditLog) {
  if (row.entity === "TaskAssignment") return `/staff/publications/${row.entityId}`;
  if (row.entity === "User" && !row.action.startsWith("STAFF_") && row.action !== "ACCOUNT_DELETE") {
    return `/staff/createurs/${row.entityId}`;
  }
  return null;
}

const ACCOUNT_RESULT: Record<string, [string, Tone]> = {
  ELIGIBLE: ["Compte réseau validé", "good"],
  NEEDS_FIX: ["Compte réseau à corriger", "wait"],
  NOT_ELIGIBLE: ["Compte réseau refusé", "bad"],
  SUSPENDED: ["Compte réseau suspendu", "bad"],
};

/** The rows as people read them, in the same order. */
export async function describe(env: Env, rows: AuditLog[]) {
  const [about, actors] = await Promise.all([subjects(env, rows), peopleNames(env, rows.map((r) => r.actorId))]);
  return rows.map((r) => {
    const after = obj(r.after);
    let [group, title, tone] = actions()[r.action] ?? (["SETTINGS", r.action, "neutral"] as const);
    if (r.action === "ACCOUNT_REVIEW") [title, tone] = ACCOUNT_RESULT[String(after.status)] ?? [title, tone];
    if (r.action === "PAYIN_PROVIDER_RESULT" && after.status !== "SUCCEEDED") [title, tone] = ["Paiement échoué", "bad"];
    const subject = [
      about.get(`${r.entity}:${r.entityId}`) ?? (r.entity === "AllowedCountry" || r.entity === "LiveRate" ? r.entityId : ""),
      r.action === "POST_VIEWS" && typeof after.validViews === "number" ? `${count(after.validViews)} vues` : "",
    ];
    return {
      id: r.id,
      at: r.createdAt,
      // Null: done by Viewzo itself (a provider's answer, a nightly job).
      by: r.actorId ? (actors.get(r.actorId) ?? "Compte supprimé") : null,
      byTeam: !!r.actorRole,
      group,
      title,
      tone,
      subject: subject.filter(Boolean).join(" · "),
      reason: r.reason,
      link: linkOf(r),
    };
  });
}

/** What the team decided last; a member who may not read the journal sees their own. */
export async function lastDecisions(env: Env, actor: { userId: string; role: string }, take = 5) {
  const db = prismaFor(env);
  const where: Prisma.AuditLogWhereInput = {
    actorRole: { not: null },
    ...(actor.role === "SUPER_ADMIN" ? {} : { actorId: actor.userId }),
  };
  return describe(env, await db.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, take }));
}
