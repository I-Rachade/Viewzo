import { Hono } from "hono";
import { randomInt, randomUUID } from "node:crypto";
import { fillContacts } from "./accounts";
import { auditStatement } from "./audit";
import { requireAuth, requirePhone, type AuthVars } from "./auth";
import { attachStatements, copyFileStatements, filesForCampaigns, type FileView } from "./campaign-files";
import { ONLINE_CHECK_AFTER } from "./captures";
import { dbDate, insertStatement, prismaFor, sqlValue, type Db } from "./db";
import { MIN_PAID_VIEWS } from "./earnings";
import type { Env } from "./env";
import { fail } from "./errors";
import type {
  Campaign,
  CampaignPackage,
  CampaignStatus,
  CampaignTask,
  ContentType,
  Dispute,
  PostProof,
  SocialNetwork,
} from "./generated/prisma/client";
import { notify, notifyMany } from "./notifications";
import {
  CONTENT_TYPES,
  creatorRatePer1000,
  estimatedViews,
  MIN_BUDGET,
  platformOptions,
  proposeAllocation,
} from "./pricing";
import { creatorProofView, disputeView } from "./proof-views";
import { assertCountry, assertNotSelf, countryScope, MODERATION, requireStaff, type StaffActor, type StaffVars } from "./staff";
import { assertCountriesAllowed, isUniqueViolation, jsonList } from "./users";
import {
  arrayMaxSize,
  arrayMinSize,
  body,
  check,
  problems,
  each,
  isArray,
  isBoolean,
  isDateString,
  isEnum,
  isInt,
  isString,
  isUrl,
  isUuid,
  matches,
  max,
  maxLength,
  min,
  minLength,
  uuidParam,
  withMessage,
  type Rule,
  type Spec,
} from "./validate";

// Campaigns of backend/src/campaigns. The PostgreSQL locks become guarded
// statements in one D1 batch: the monthly cap of unverified advertisers is
// checked by the INSERT or UPDATE itself, and every write that depends on it
// only runs when that statement went through.

const NETWORKS: SocialNetwork[] = [
  "TIKTOK",
  "INSTAGRAM",
  "FACEBOOK",
  "YOUTUBE",
  "SNAPCHAT",
  "X",
  "LINKEDIN",
  "THREADS",
  "TELEGRAM",
  "WHATSAPP_STATUS",
];
const PACKAGES: CampaignPackage[] = ["BASIC", "PRO", "PREMIUM", "ELITE"];
const OBJECTIVES = ["AWARENESS", "SALES", "DOWNLOADS", "TRAFFIC"];
const CONTENT_CASES = ["READY", "PARTIAL", "NONE"];
const CONTENT_TYPE_LIST = Object.keys(CONTENT_TYPES) as ContentType[];
const NO_ASSETS = ["CREATOR_VIDEOS", "STUDIO"];
const CAMPAIGN_STATUSES: CampaignStatus[] = [
  "DRAFT",
  "PENDING_PAYMENT",
  "PENDING_REVIEW",
  "ACTIVE",
  "PAUSED",
  "REJECTED",
  "COMPLETED",
];

// Level 1 advertisers: Basique only, at most this much per calendar month.
const UNVERIFIED_MONTHLY_BUDGET = 100_000;
const DAY_MS = 24 * 3600 * 1000;
export const MONTHLY_CAP_MESSAGE = "Budget maximum de 100 000 FCFA par mois avant vérification";
// The advertiser may still change or delete a campaign until it is paid.
const EDITABLE: CampaignStatus[] = ["DRAFT", "PENDING_PAYMENT"];
const EDITABLE_SQL = `"fundedAt" IS NULL AND "status" IN ('DRAFT','PENDING_PAYMENT')`;
const LIST_FIELDS = ["countries", "cities", "assetUrls", "mandatoryElements", "forbiddenElements", "examples"] as const;

type CampaignWithTasks = Campaign & { tasks: CampaignTask[] };
type Lists = { [K in (typeof LIST_FIELDS)[number]]: string[] };

/** The campaign with its JSON-text lists as lists. */
const lists = (c: Campaign): Lists =>
  Object.fromEntries(LIST_FIELDS.map((k) => [k, jsonList(c[k])])) as Lists;

/** A JSON list contains one of these values: Prisma "hasSome" on D1. */
const hasSome = (values: string[]) => ({ OR: values.map((v) => ({ countries: { contains: JSON.stringify(v) } })) });

const monthStart = () => {
  const start = new Date();
  start.setUTCDate(1);
  start.setUTCHours(0, 0, 0, 0);
  return start;
};

/**
 * SQL condition: the advertiser's campaigns this month (sent ones, not the
 * one being changed) plus this budget stay within the cap.
 */
export function underMonthlyCap(advertiserId: string, budget: number, except: string) {
  return {
    sql: `(SELECT COALESCE(SUM("budget"), 0) FROM "Campaign" WHERE "advertiserId" = ? AND "createdAt" >= ?
             AND "status" NOT IN ('REJECTED','DRAFT') AND "id" <> ?) + ? <= ${UNVERIFIED_MONTHLY_BUDGET}`,
    params: [advertiserId, dbDate(monthStart()), except, budget],
  };
}

export async function monthlyBudgetLeft(db: Db, advertiserId: string, budget: number, except?: string) {
  const spent = await db.campaign.aggregate({
    where: {
      advertiserId,
      createdAt: { gte: monthStart() },
      status: { notIn: ["REJECTED", "DRAFT"] },
      ...(except ? { id: { not: except } } : {}),
    },
    _sum: { budget: true },
  });
  return (spent._sum.budget ?? 0) + budget <= UNVERIFIED_MONTHLY_BUDGET;
}

// ---- Form -------------------------------------------------------------------

interface PlatformDto {
  network: SocialNetwork;
  contentType: ContentType;
  budget?: number;
}

interface CampaignDto {
  title: string;
  objective: string;
  countries: string[];
  cities?: string[];
  startsAt: string;
  endsAt: string;
  package: CampaignPackage;
  budget: number;
  platforms: PlatformDto[];
  draft?: boolean;
  contentCase: string;
  fileIds?: string[];
  briefFileIds?: string[];
  assetUrls?: string[];
  noAssetsChoice?: string;
  keyMessage: string;
  callToAction?: string;
  caption?: string;
  sound?: string;
  productDetails?: string;
  shipsProduct?: boolean;
  productPickup?: string;
  faceRequired?: boolean;
  language: string;
  minDurationSec?: number;
  maxDurationSec?: number;
  tone?: string;
  mandatoryElements?: string[];
  forbiddenElements?: string[];
  examples?: string[];
}

const text = (maxLen: number) => ({ optional: true, rules: [isString, maxLength(maxLen)] });
const textList = (size: number, len: number) => ({
  optional: true,
  rules: [isArray, arrayMaxSize(size), each(isString), each(maxLength(len))],
});

const PLATFORM_SPEC: Spec = {
  network: { rules: [isEnum(NETWORKS)] },
  contentType: { rules: [isEnum(CONTENT_TYPE_LIST)] },
  // Advertiser's own split; the automatic proposal is used when left out.
  budget: { optional: true, rules: [isInt, min(1)] },
};

const CAMPAIGN_SPEC: Spec = {
  title: { rules: [isString, minLength(3), maxLength(80)] },
  objective: { rules: [isEnum(OBJECTIVES)] },
  countries: {
    rules: [isArray, arrayMinSize(1), arrayMaxSize(30), withMessage(each(matches(/^[A-Z]{2}$/)), "Code pays invalide")],
  },
  cities: textList(50, 80),
  startsAt: { rules: [isDateString] },
  endsAt: { rules: [isDateString] },
  package: { rules: [isEnum(PACKAGES)] },
  budget: { rules: [isInt, min(1), max(1_000_000_000)] },
  // In the order the advertiser added them.
  platforms: { rules: [isArray, arrayMinSize(1)] },
  // Saved without sending: the advertiser comes back to it later.
  draft: { optional: true, rules: [isBoolean] },
  // « Qu'apportes-tu pour le contenu ? »
  contentCase: { rules: [isEnum(CONTENT_CASES)] },
  // Files sent beforehand with POST /me/campaign-files.
  fileIds: { optional: true, rules: [isArray, arrayMaxSize(20), each(isUuid)] },
  // Voice or video brief, sent the same way.
  briefFileIds: { optional: true, rules: [isArray, arrayMaxSize(2), each(isUuid)] },
  // Extra links, a shared folder for instance.
  assetUrls: { optional: true, rules: [isArray, arrayMaxSize(20), each(isUrl)] },
  noAssetsChoice: { optional: true, rules: [isEnum(NO_ASSETS)] },
  // The one thing people must remember.
  keyMessage: { rules: [isString, minLength(3), maxLength(300)] },
  callToAction: text(120),
  // Text to put under the post.
  caption: text(500),
  // Sound or music to use, by name or link.
  sound: text(200),
  productDetails: text(500),
  shipsProduct: { optional: true, rules: [isBoolean] },
  productPickup: text(300),
  faceRequired: { optional: true, rules: [isBoolean] },
  language: { rules: [isString, minLength(2), maxLength(40)] },
  minDurationSec: { optional: true, rules: [isInt, min(1), max(3600)] },
  maxDurationSec: { optional: true, rules: [isInt, min(1), max(3600)] },
  tone: text(100),
  mandatoryElements: textList(20, 200),
  forbiddenElements: textList(20, 200),
  examples: { optional: true, rules: [isArray, arrayMaxSize(10), each(isUrl)] },
};

// A draft is saved while it is being written: what is missing is only asked
// for when it is sent.
const DRAFT_SPEC: Spec = {
  ...CAMPAIGN_SPEC,
  title: { rules: [isString, maxLength(80)] },
  platforms: { rules: [isArray, arrayMaxSize(NETWORKS.length)] },
  keyMessage: { rules: [isString, maxLength(300)] },
  // A link half typed must not stop the rest from being saved.
  assetUrls: textList(20, 500),
  examples: textList(10, 500),
};

/** The campaign form, with the nested platforms checked one by one (ValidateNested). */
function checkCampaign(input: unknown): CampaignDto {
  const draft = (input as { draft?: unknown } | null)?.draft === true;
  const messages = problems(input, draft ? DRAFT_SPEC : CAMPAIGN_SPEC);
  const platforms = (input as { platforms?: unknown } | null)?.platforms;
  if (Array.isArray(platforms)) {
    platforms.forEach((item, i) => {
      const nested =
        item && typeof item === "object" && !Array.isArray(item)
          ? problems(item, PLATFORM_SPEC)
          : ["nested property platforms must be either object or array"];
      messages.push(...nested.map((m) => `platforms.${i}.${m}`));
    });
  }
  if (messages.length) fail(400, messages);
  return input as CampaignDto;
}

function assertContent(dto: CampaignDto) {
  const files = dto.fileIds?.length ?? 0;
  const links = dto.assetUrls?.length ?? 0;
  // Big videos may stay behind a link (a shared folder) until resumable
  // uploads exist.
  switch (dto.contentCase) {
    case "READY":
      if (!files && !links) fail(400, "Ajoute les fichiers à publier");
      break;
    case "PARTIAL":
      if (!files && !links) fail(400, "Ajoute la matière que tu fournis : logo, photos, rushes");
      break;
    case "NONE":
      if (!dto.noAssetsChoice) fail(400, "Choisis des vidéos des créateurs ou le Studio Viewzo");
      if (files) fail(400, "Sans contenu fourni, ne joins pas de fichier");
      break;
  }
  for (const p of dto.platforms) {
    if (p.contentType === "PROVIDED_ASSETS" && dto.contentCase !== "READY") {
      fail(400, "Publication des éléments fournis : il faut un contenu prêt");
    }
    if (p.contentType === "VIDEO_WITH_POSTERS" && dto.contentCase === "NONE") {
      fail(400, "Ajoute les affiches à intégrer");
    }
    // WhatsApp Statut needs something ready to post.
    if (p.network === "WHATSAPP_STATUS" && dto.contentCase !== "READY" && dto.noAssetsChoice !== "STUDIO") {
      fail(400, "WhatsApp Statut exige un contenu prêt ou le Studio Viewzo");
    }
  }
}

/** The form of a saved draft, as if it had just been sent. */
function savedForm(c: CampaignWithTasks, files: FileView[]): CampaignDto {
  const l = lists(c);
  const ids = (purpose: string) => files.filter((f) => f.purpose === purpose).map((f) => f.id);
  const none = c.contentCase === "NONE";
  return {
    title: c.title,
    objective: c.objective,
    countries: l.countries,
    cities: l.cities,
    startsAt: c.startsAt.toISOString(),
    endsAt: c.endsAt.toISOString(),
    package: c.package,
    budget: c.budget,
    platforms: c.tasks.map((t) => ({ network: t.network, contentType: t.contentType, budget: t.budget })),
    contentCase: c.contentCase,
    ...(none ? { noAssetsChoice: c.noAssetsChoice ?? undefined } : { fileIds: ids("ASSET"), assetUrls: l.assetUrls }),
    keyMessage: c.keyMessage ?? "",
    language: c.language,
    examples: l.examples,
    minDurationSec: c.minDurationSec ?? undefined,
    maxDurationSec: c.maxDurationSec ?? undefined,
  };
}

/** What the draft still lacks, said the way the form asks for it. */
function assertComplete(dto: CampaignDto) {
  if (dto.title.trim().length < 3) fail(400, "Donne un nom à ta campagne");
  if (!dto.countries.length) fail(400, "Choisis au moins un pays");
  if (!dto.platforms.length) fail(400, "Choisis au moins un réseau");
  if (dto.keyMessage.trim().length < 3) fail(400, "Écris le message de ta campagne");
  if (problems({ assetUrls: dto.assetUrls ?? [] }, { assetUrls: CAMPAIGN_SPEC.assetUrls }).length) {
    fail(400, "Un lien vers tes fichiers n’est pas une adresse valable");
  }
  if (problems({ examples: dto.examples ?? [] }, { examples: CAMPAIGN_SPEC.examples }).length) {
    fail(400, "Un lien d’exemple n’est pas une adresse valable");
  }
}

function allocate(dto: CampaignDto) {
  const custom = dto.platforms.map((p) => p.budget);
  if (custom.every((b) => b === undefined)) {
    return proposeAllocation(
      dto.budget,
      dto.platforms.map((p) => p.network),
    ).map((a) => a.budget);
  }
  if (custom.some((b) => b === undefined)) fail(400, "Répartis le budget sur toutes les plateformes");
  const sum = custom.reduce((a, b) => a! + b!, 0)!;
  if (sum !== dto.budget) fail(400, "La répartition doit égaler le budget");
  for (const p of dto.platforms) {
    if (p.budget! < MIN_BUDGET[p.network]) fail(400, `Budget minimum pour ${p.network} : ${MIN_BUDGET[p.network]} FCFA`);
  }
  return custom as number[];
}

/** A draft's split: the chosen one if it adds up, else the automatic one. */
function draftAllocation(dto: CampaignDto) {
  if (!dto.platforms.length) return [];
  const chosen = dto.platforms.flatMap((p) => p.budget ?? []);
  if (chosen.length === dto.platforms.length && chosen.reduce((a, b) => a + b, 0) === dto.budget) return chosen;
  return proposeAllocation(
    dto.budget,
    dto.platforms.map((p) => p.network),
  ).map((a) => a.budget);
}

/** Checks the form and returns the campaign's fields and tasks. */
async function validated(db: Db, level: number, dto: CampaignDto) {
  const draft = dto.draft === true;
  const allocation = draft ? draftAllocation(dto) : await checked(db, level, dto);
  if (draft) {
    if (new Set(dto.platforms.map((p) => p.network)).size !== dto.platforms.length) {
      fail(400, "Chaque plateforme une seule fois");
    }
    await assertCountriesAllowed(db, dto.countries);
  }
  return columnsOf(dto, allocation);
}

/** The rules a campaign must meet to be sent, and its budget per network. */
async function checked(db: Db, level: number, dto: CampaignDto) {
  const startsAt = new Date(dto.startsAt);
  const endsAt = new Date(dto.endsAt);
  if (endsAt <= startsAt) fail(400, "La fin doit être après le début");
  if (dto.minDurationSec && dto.maxDurationSec && dto.minDurationSec > dto.maxDurationSec) {
    fail(400, "Durée minimale supérieure à la maximale");
  }
  await assertCountriesAllowed(db, dto.countries);
  const networks = dto.platforms.map((p) => p.network);
  if (new Set(networks).size !== networks.length) fail(400, "Chaque plateforme une seule fois");
  if (level < 2 && dto.package !== "BASIC") fail(403, "Vérifie ton compte pour accéder aux autres packages");
  const { overLimit } = platformOptions(dto.package, dto.budget, networks);
  if (overLimit.length) fail(400, `Budget ou package insuffisant pour : ${overLimit.join(", ")}`);
  assertContent(dto);
  return allocate(dto);
}

function columnsOf(dto: CampaignDto, allocation: number[]) {
  const startsAt = new Date(dto.startsAt);
  const endsAt = new Date(dto.endsAt);
  const none = dto.contentCase === "NONE";
  const txt = (v?: string) => v?.trim() || null;
  return {
    fields: {
      title: dto.title.trim(),
      objective: dto.objective,
      countries: [...new Set(dto.countries)],
      cities: dto.cities ?? [],
      startsAt,
      endsAt,
      package: dto.package,
      budget: dto.budget,
      contentCase: dto.contentCase,
      assetUrls: none ? [] : (dto.assetUrls ?? []),
      noAssetsChoice: none ? (dto.noAssetsChoice ?? null) : null,
      keyMessage: dto.keyMessage.trim(),
      callToAction: txt(dto.callToAction),
      caption: txt(dto.caption),
      sound: txt(dto.sound),
      productDetails: txt(dto.productDetails),
      shipsProduct: dto.shipsProduct ?? false,
      productPickup: dto.shipsProduct ? (dto.productPickup ?? null) : null,
      faceRequired: dto.faceRequired ?? false,
      language: dto.language.trim(),
      minDurationSec: dto.minDurationSec ?? null,
      maxDurationSec: dto.maxDurationSec ?? null,
      tone: dto.tone ?? null,
      mandatoryElements: dto.mandatoryElements ?? [],
      forbiddenElements: dto.forbiddenElements ?? [],
      examples: dto.examples ?? [],
    },
    tasks: dto.platforms.map((p, position) => ({
      network: p.network,
      contentType: p.contentType,
      budget: allocation[position],
      position,
      creatorRatePer1000: creatorRatePer1000(p.contentType),
    })),
  };
}

async function advertiserProfile(db: Db, advertiserId: string) {
  const profile = await db.userProfile.findUnique({
    where: { userId_type: { userId: advertiserId, type: "ADVERTISER" } },
  });
  if (!profile) fail(403, "Active d'abord le profil Annonceur");
  return profile;
}

/** Why a guarded write on an unpaid campaign changed nothing. */
async function explainNotEditable(db: Db, advertiserId: string, id: string, level: number, budget?: number) {
  const campaign = await db.campaign.findUnique({ where: { id } });
  if (!campaign || campaign.advertiserId !== advertiserId) fail(404, "Not Found");
  if (campaign.fundedAt || !EDITABLE.includes(campaign.status)) {
    fail(409, "Campagne déjà payée : elle ne peut plus être modifiée");
  }
  if (level < 2 && !(await monthlyBudgetLeft(db, advertiserId, budget ?? campaign.budget, id))) {
    fail(403, MONTHLY_CAP_MESSAGE);
  }
  return campaign;
}

function taskStatements(env: Env, campaignId: string, tasks: Awaited<ReturnType<typeof validated>>["tasks"], guard: string, guardParams: unknown[]) {
  return tasks.map((t) => insertStatement(env, "CampaignTask", { id: randomUUID(), campaignId, ...t }, guard, guardParams));
}

// ---- Views ------------------------------------------------------------------

// The brief, as the advertiser wrote it and as creators read it.
function brief(c: Campaign, files: FileView[]) {
  const l = lists(c);
  return {
    contentCase: c.contentCase,
    noAssetsChoice: c.noAssetsChoice,
    keyMessage: c.keyMessage,
    callToAction: c.callToAction,
    caption: c.caption,
    sound: c.sound,
    productDetails: c.productDetails,
    assetUrls: l.assetUrls,
    files,
    faceRequired: c.faceRequired,
    language: c.language,
    minDurationSec: c.minDurationSec,
    maxDurationSec: c.maxDurationSec,
    tone: c.tone,
    mandatoryElements: l.mandatoryElements,
    forbiddenElements: l.forbiddenElements,
    examples: l.examples,
  };
}

interface Extras {
  counts?: Map<string, number>;
  // Views paid so far.
  views?: number;
  // The refused campaign this one corrects, and why it was refused.
  corrects?: { id: string; reason: string | null } | null;
  // The campaign made from this one.
  copyId?: string | null;
}

function toAdvertiserView(c: CampaignWithTasks, files: FileView[] = [], { counts, views, corrects, copyId }: Extras = {}) {
  const l = lists(c);
  return {
    id: c.id,
    code: c.code,
    title: c.title,
    objective: c.objective,
    countries: l.countries,
    cities: l.cities,
    startsAt: c.startsAt,
    endsAt: c.endsAt,
    package: c.package,
    budget: c.budget,
    status: c.status,
    statusReason: c.statusReason,
    // Null until the budget is in escrow.
    fundedAt: c.fundedAt,
    spent: c.spent,
    completedAt: c.completedAt,
    refunded: c.refunded,
    verifiedViews: views ?? 0,
    corrects: corrects ?? null,
    copyId: copyId ?? null,
    ...brief(c, files),
    shipsProduct: c.shipsProduct,
    productPickup: c.productPickup,
    platforms: c.tasks.map((t) => ({
      network: t.network,
      contentType: t.contentType,
      budget: t.budget,
      estimatedViews: estimatedViews(t.budget, t.contentType),
      creators: counts?.get(t.id) ?? 0,
    })),
    estimatedViews: c.tasks.reduce((sum, t) => sum + estimatedViews(t.budget, t.contentType), 0),
    createdAt: c.createdAt,
  };
}

// What a creator sees: the brief and their rate, never the advertiser's budget.
function toTaskView(t: CampaignTask, c: Campaign, files: FileView[] = []) {
  return {
    id: t.id,
    // True when the creator has no eligible account on the network yet.
    locked: false,
    network: t.network,
    contentType: t.contentType,
    creatorRatePer1000: t.creatorRatePer1000,
    campaign: { title: c.title, hashtag: `#${c.code}`, endsAt: c.endsAt, ...brief(c, files) },
  };
}

export function toAssignmentView(
  env: Env,
  a: {
    id: string;
    status: string;
    postUrl: string | null;
    acceptedAt: Date;
    submittedAt: Date | null;
    reviewStatus: string;
    reviewReason: string | null;
    validViews: number;
    earned: number;
    onlineCheckedAt: Date | null;
  },
  t: CampaignTask,
  c: Campaign,
  proofs: PostProof[] = [],
  snapshots: { views: number; takenAt: Date }[] = [],
  files: FileView[] = [],
  dispute?: Dispute,
) {
  return {
    id: a.id,
    status: a.status,
    postUrl: a.postUrl,
    acceptedAt: a.acceptedAt,
    submittedAt: a.submittedAt,
    // The team's decision, with the reason shown to the creator.
    reviewStatus: a.reviewStatus,
    reviewReason: a.reviewReason,
    validViews: a.validViews,
    earned: a.earned,
    // Paid from this many validated views.
    minPaidViews: MIN_PAID_VIEWS,
    dispute: disputeView(dispute),
    // The team looks once more, 30 days on, that a paid post is still there.
    onlineCheck:
      a.reviewStatus === "VALIDATED" && a.submittedAt && t.network !== "WHATSAPP_STATUS"
        ? { dueAt: new Date(a.submittedAt.getTime() + ONLINE_CHECK_AFTER), doneAt: a.onlineCheckedAt }
        : null,
    ...creatorProofView(env, t.network, proofs, snapshots, a.submittedAt),
    task: toTaskView(t, c, files),
  };
}

async function assignmentCounts(db: Db, campaignIds: string[]) {
  const rows = await db.taskAssignment.groupBy({
    by: ["taskId"],
    where: { task: { campaignId: { in: campaignIds } } },
    _count: true,
  });
  const tasks = await db.campaignTask.findMany({
    where: { id: { in: rows.map((r) => r.taskId) } },
    select: { id: true, campaignId: true },
  });
  const byTask = new Map(rows.map((r) => [r.taskId, r._count]));
  const counts = new Map<string, Map<string, number>>();
  for (const t of tasks) {
    const m = counts.get(t.campaignId) ?? new Map<string, number>();
    m.set(t.id, byTask.get(t.id) ?? 0);
    counts.set(t.campaignId, m);
  }
  return counts;
}

async function getOwn(env: Env, advertiserId: string, id: string) {
  const db = prismaFor(env);
  const campaign = await db.campaign.findUnique({
    where: { id },
    include: { tasks: { orderBy: { position: "asc" } } },
  });
  if (!campaign || campaign.advertiserId !== advertiserId) fail(404, "Not Found");
  const [files, extras] = await Promise.all([filesForCampaigns(env, db, [id]), extrasFor(db, [campaign])]);
  return toAdvertiserView(campaign, files.get(id), extras(campaign));
}

/** Creators, verified views and links to other campaigns, for these ones. */
async function extrasFor(db: Db, rows: Campaign[]) {
  const ids = rows.map((r) => r.id);
  const sources = rows.flatMap((r) => r.copiedFromId ?? []);
  const [counts, posts, refused, copies] = await Promise.all([
    assignmentCounts(db, ids),
    db.taskAssignment.findMany({
      where: { task: { campaignId: { in: ids } }, validViews: { gte: MIN_PAID_VIEWS } },
      select: { validViews: true, task: { select: { campaignId: true } } },
    }),
    sources.length
      ? db.campaign.findMany({
          where: { id: { in: sources }, status: "REJECTED" },
          select: { id: true, statusReason: true },
        })
      : [],
    db.campaign.findMany({
      where: { copiedFromId: { in: ids } },
      select: { id: true, copiedFromId: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const views = new Map<string, number>();
  for (const p of posts) views.set(p.task.campaignId, (views.get(p.task.campaignId) ?? 0) + p.validViews);
  const reasons = new Map(refused.map((r) => [r.id, { id: r.id, reason: r.statusReason }]));
  const copyOf = new Map(copies.map((r) => [r.copiedFromId, r.id]));
  return (c: Campaign): Extras => ({
    counts: counts.get(c.id),
    views: views.get(c.id),
    corrects: reasons.get(c.copiedFromId ?? ""),
    copyId: copyOf.get(c.id),
  });
}

// ---- Creators ---------------------------------------------------------------

interface CreatorContext {
  country: string;
  level: number;
  showsFace: boolean;
  taskTypes: string[];
  specialties: string[];
  networks: SocialNetwork[];
}

async function creatorContext(db: Db, creatorId: string): Promise<CreatorContext | null> {
  const user = await db.user.findUnique({
    where: { id: creatorId },
    include: { profiles: true, skills: true, accounts: { where: { status: "ELIGIBLE" } } },
  });
  const creator = user?.profiles.find((p) => p.type === "CREATOR");
  if (!user || !creator) return null;
  return {
    country: user.country,
    level: creator.level,
    // Nothing said yet: posting what the brand provides suits everyone.
    showsFace: user.skills?.showsFace ?? false,
    taskTypes: user.skills ? jsonList(user.skills.taskTypes) : ["POST_PROVIDED_VISUAL", "POST_PROVIDED_VIDEO"],
    specialties: jsonList(user.skills?.specialties ?? "[]"),
    networks: user.accounts.map((a) => a.network),
  };
}

/** What a creator lacks for a task, besides an account on its network. */
type Need =
  // Identity checked (level 2).
  | "IDENTITY"
  // The skills page: posting provided files, making videos, one of the
  // specialties, showing their face.
  | "PROVIDED"
  | "ORIGINAL"
  | "SPECIALTY"
  | "FACE";

function needs(ctx: CreatorContext, campaign: Campaign, task: CampaignTask): Need[] {
  const { specialties } = CONTENT_TYPES[task.contentType];
  const out: Need[] = [];
  // Unverified creators only post provided posters and videos.
  if (ctx.level < 2 && (specialties !== null || campaign.package !== "BASIC")) out.push("IDENTITY");
  if (specialties === null) {
    if (!ctx.taskTypes.includes("POST_PROVIDED_VISUAL") && !ctx.taskTypes.includes("POST_PROVIDED_VIDEO")) out.push("PROVIDED");
  } else {
    if (!ctx.taskTypes.includes("CREATE_ORIGINAL_VIDEO")) out.push("ORIGINAL");
    if (specialties.length && !specialties.some((s) => ctx.specialties.includes(s))) out.push("SPECIALTY");
  }
  if ((campaign.faceRequired || task.contentType === "FACECAM") && !ctx.showsFace) out.push("FACE");
  return out;
}

const canTake = (ctx: CreatorContext, campaign: Campaign, task: CampaignTask) => !needs(ctx, campaign, task).length;

/** Tasks open in the creator's country that they have not taken. */
function openTasks(db: Db, creatorId: string, country: string) {
  const now = new Date();
  return db.campaignTask.findMany({
    where: {
      assignments: { none: { creatorId } },
      campaign: {
        status: "ACTIVE",
        fundedAt: { not: null },
        startsAt: { lte: now },
        endsAt: { gt: now },
        countries: { contains: JSON.stringify(country) },
        advertiserId: { not: creatorId },
      },
    },
    include: { campaign: true },
    orderBy: { creatorRatePer1000: "desc" },
    take: 200,
  });
}

/** Tells creators who can take a task of a campaign that just opened. */
async function notifyNewTasks(env: Env, campaign: CampaignWithTasks) {
  const db = prismaFor(env);
  const candidates = await db.user.findMany({
    where: {
      id: { not: campaign.advertiserId },
      country: { in: lists(campaign).countries },
      accounts: { some: { status: "ELIGIBLE", network: { in: campaign.tasks.map((t) => t.network) } } },
    },
    select: { id: true },
    take: 2000,
  });
  const ids: string[] = [];
  for (const { id } of candidates) {
    const ctx = await creatorContext(db, id);
    if (ctx && campaign.tasks.some((t) => ctx.networks.includes(t.network) && canTake(ctx, campaign, t))) ids.push(id);
  }
  await notifyMany(env, ids, {
    type: "NEW_TASK",
    title: `Nouvelle campagne : ${campaign.title}`,
    body: "Une tâche correspond à ton profil. Accepte-la avant les autres.",
    link: "/taches",
  });
}

// ---- Routes: advertisers and creators (mounted on /) -----------------------

export const campaigns = new Hono<{ Bindings: Env; Variables: AuthVars }>();

// Live platform picker: what is greyed out and why, minimum budget, views.
campaigns.get("/campaigns/quote", requireAuth, (c) => {
  const q = c.req.query();
  const query = {
    ...q,
    budget: q.budget === undefined ? undefined : Number(q.budget),
    platforms: q.platforms === undefined ? undefined : q.platforms.split(",").filter(Boolean),
    contentTypes: q.contentTypes === undefined ? undefined : q.contentTypes.split(",").filter(Boolean),
  };
  const dto = check<{
    package: CampaignPackage;
    budget: number;
    platforms?: SocialNetwork[];
    contentTypes?: ContentType[];
  }>(query, {
    package: { rules: [isEnum(PACKAGES)] },
    budget: { rules: [isInt, min(0)] },
    platforms: { optional: true, rules: [isArray, each(isEnum(NETWORKS))] },
    // What creators do on each platform, in the same order.
    contentTypes: { optional: true, rules: [isArray, each(isEnum(CONTENT_TYPE_LIST))] },
  });
  const platforms = dto.platforms ?? [];
  const result = platformOptions(dto.package, dto.budget, platforms);
  const usable = platforms.filter((n) => !result.overLimit.includes(n));
  const open = usable.length && dto.budget >= result.minBudget;
  const kind = (n: SocialNetwork) => dto.contentTypes?.[platforms.indexOf(n)] ?? "PROVIDED_ASSETS";
  const allocation = (open ? proposeAllocation(dto.budget, usable) : []).map((a) => ({
    ...a,
    estimatedViews: estimatedViews(a.budget, kind(a.network)),
    creatorRatePer1000: creatorRatePer1000(kind(a.network)),
  }));
  return c.json({
    ...result,
    allocation,
    estimatedViews: allocation.reduce((sum, a) => sum + a.estimatedViews, 0),
  });
});

campaigns.post("/campaigns", requireAuth, async (c) => {
  const dto = checkCampaign(await c.req.json().catch(() => ({})));
  const env = c.env;
  const db = prismaFor(env);
  const advertiserId = c.var.userId;
  const profile = await advertiserProfile(db, advertiserId);
  const { fields, tasks } = await validated(db, profile.level, dto);
  const draft = dto.draft === true;
  const id = randomUUID();
  const exists = { sql: `EXISTS (SELECT 1 FROM "Campaign" WHERE "id" = ?)`, params: [id] };
  const files = await attachStatements(env, db, advertiserId, id, dto.fileIds ?? [], dto.briefFileIds ?? [], exists);
  // The monthly cap is checked by the INSERT itself, so parallel requests
  // can't both fit under it. Drafts count once they are sent.
  const cap = profile.level < 2 && !draft ? underMonthlyCap(advertiserId, dto.budget, id) : null;
  const now = new Date();
  for (let attempt = 0; ; attempt++) {
    try {
      const [inserted] = await env.DB.batch([
        insertStatement(
          env,
          "Campaign",
          {
            id,
            advertiserId,
            code: `VZ${randomInt(1000, 1_000_000)}`,
            ...fields,
            status: draft ? "DRAFT" : "PENDING_PAYMENT",
            spent: 0,
            refunded: 0,
            createdAt: now,
            updatedAt: now,
          },
          cap?.sql,
          cap?.params,
        ),
        ...taskStatements(env, id, tasks, exists.sql, exists.params),
        // File links only change if the campaign was saved.
        ...files,
      ]);
      if (inserted.meta.changes !== 1) fail(403, MONTHLY_CAP_MESSAGE);
      break;
    } catch (e) {
      // Another campaign drew the same code: draw again.
      if (isUniqueViolation(e) || /UNIQUE constraint failed: Campaign\.code/.test(String(e))) {
        if (attempt < 5) continue;
      }
      throw e;
    }
  }
  return c.json(await getOwn(env, advertiserId, id), 201);
});

/** Replaces a campaign that is not paid yet, files and platforms included. */
campaigns.put("/campaigns/:id", requireAuth, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = checkCampaign(await c.req.json().catch(() => ({})));
  const env = c.env;
  const db = prismaFor(env);
  const advertiserId = c.var.userId;
  const profile = await advertiserProfile(db, advertiserId);
  const { fields, tasks } = await validated(db, profile.level, dto);
  const current = await explainNotEditable(db, advertiserId, id, 2);
  const now = new Date();
  const stamp = dbDate(now);
  const mine = { sql: `EXISTS (SELECT 1 FROM "Campaign" WHERE "id" = ? AND "updatedAt" = ?)`, params: [id, stamp] };
  const files = await attachStatements(env, db, advertiserId, id, dto.fileIds ?? [], dto.briefFileIds ?? [], mine);
  // The update is a compare-and-set on "still editable" (and the monthly cap
  // when the campaign was sent); the rest only follows if it went through,
  // recognised by the updatedAt it wrote.
  // Saved as a draft again: it no longer waits for the payment.
  const cap =
    profile.level < 2 && current.status !== "DRAFT" && !dto.draft
      ? underMonthlyCap(advertiserId, dto.budget, id)
      : { sql: "1 = 1", params: [] as unknown[] };
  const setCols = { ...fields, ...(dto.draft ? { status: "DRAFT" } : {}), updatedAt: now };
  const cols = Object.keys(setCols);
  const [updated] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE "Campaign" SET ${cols.map((k) => `"${k}" = ?`).join(", ")}
       WHERE "id" = ? AND "advertiserId" = ? AND ${EDITABLE_SQL} AND ${cap.sql}`,
    ).bind(...cols.map((k) => sqlValue(setCols[k as keyof typeof setCols])), id, advertiserId, ...cap.params),
    env.DB.prepare(`DELETE FROM "CampaignTask" WHERE "campaignId" = ? AND ${mine.sql}`).bind(id, ...mine.params),
    ...taskStatements(env, id, tasks, mine.sql, mine.params),
    ...files,
  ]);
  if (updated.meta.changes !== 1) await explainNotEditable(db, advertiserId, id, profile.level, dto.budget);
  return c.json(await getOwn(env, advertiserId, id));
});

/** Deletes a campaign that is not paid yet; its files are cleaned later. */
campaigns.delete("/campaigns/:id", requireAuth, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const db = prismaFor(c.env);
  const r = await c.env.DB.prepare(`DELETE FROM "Campaign" WHERE "id" = ? AND "advertiserId" = ? AND ${EDITABLE_SQL}`)
    .bind(id, c.var.userId)
    .run();
  // D1 counts the cascaded rows (tasks) in changes too.
  if (r.meta.changes === 0) await explainNotEditable(db, c.var.userId, id, 2);
  return c.body(null, 204);
});

/** Sends a draft: it then waits for the payment. */
campaigns.post("/campaigns/:id/send", requireAuth, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const env = c.env;
  const db = prismaFor(env);
  const advertiserId = c.var.userId;
  const profile = await advertiserProfile(db, advertiserId);
  const campaign = await explainNotEditable(db, advertiserId, id, 2);
  if (campaign.status !== "DRAFT") fail(409, "Campagne déjà envoyée");
  if (campaign.endsAt <= new Date()) fail(400, "La date de fin est passée");
  // Saved piece by piece: everything is checked now.
  const tasks = await db.campaignTask.findMany({ where: { campaignId: id }, orderBy: { position: "asc" } });
  const form = savedForm({ ...campaign, tasks }, (await filesForCampaigns(env, db, [id])).get(id) ?? []);
  assertComplete(form);
  await checked(db, profile.level, form);
  const cap = profile.level < 2 ? underMonthlyCap(advertiserId, campaign.budget, id) : { sql: "1 = 1", params: [] };
  const r = await env.DB.prepare(
    `UPDATE "Campaign" SET "status" = 'PENDING_PAYMENT', "updatedAt" = ?
     WHERE "id" = ? AND "status" = 'DRAFT' AND "fundedAt" IS NULL AND "updatedAt" = ? AND ${cap.sql}`,
  )
    .bind(dbDate(new Date()), id, dbDate(campaign.updatedAt), ...cap.params)
    .run();
  if (r.meta.changes !== 1) {
    const now = await explainNotEditable(db, advertiserId, id, profile.level);
    if (now.status !== "DRAFT") fail(409, "Campagne déjà envoyée");
    fail(409, "La campagne vient de changer : réessaie");
  }
  return c.json(await getOwn(env, advertiserId, id));
});

/**
 * Makes a refused or finished campaign again, as a draft with the same brief
 * and files. Asked twice, the draft already made is given back.
 */
campaigns.post("/campaigns/:id/copy", requireAuth, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const env = c.env;
  const db = prismaFor(env);
  const advertiserId = c.var.userId;
  await advertiserProfile(db, advertiserId);
  const source = await db.campaign.findUnique({ where: { id }, include: { tasks: { orderBy: { position: "asc" } } } });
  if (!source || source.advertiserId !== advertiserId) fail(404, "Not Found");
  if (source.status !== "REJECTED" && source.status !== "COMPLETED") {
    fail(409, "Seule une campagne refusée ou terminée peut être refaite");
  }
  const started = await db.campaign.findFirst({
    where: { copiedFromId: id, status: { in: ["DRAFT", "PENDING_PAYMENT"] } },
    select: { id: true },
  });
  if (started) return c.json(await getOwn(env, advertiserId, started.id));

  const now = new Date();
  // As long as the first one, from tomorrow on if its dates are over.
  const length = Math.max(DAY_MS, source.endsAt.getTime() - source.startsAt.getTime());
  const keepDates = source.startsAt > now;
  const startsAt = keepDates ? source.startsAt : new Date(now.getTime() + DAY_MS);
  const copyId = randomUUID();
  const { tasks, ...fields } = source;
  const files = await copyFileStatements(env, db, id, copyId);
  for (let attempt = 0; ; attempt++) {
    try {
      await env.DB.batch([
        insertStatement(env, "Campaign", {
          ...fields,
          id: copyId,
          code: `VZ${randomInt(1000, 1_000_000)}`,
          startsAt,
          endsAt: new Date(startsAt.getTime() + length),
          status: "DRAFT",
          statusReason: null,
          fundedAt: null,
          completedAt: null,
          spent: 0,
          refunded: 0,
          copiedFromId: id,
          createdAt: now,
          updatedAt: now,
        }),
        ...tasks.map((t) => insertStatement(env, "CampaignTask", { ...t, id: randomUUID(), campaignId: copyId })),
        ...files,
      ]);
      break;
    } catch (e) {
      if (attempt < 5 && /UNIQUE constraint failed: Campaign\.code/.test(String(e))) continue;
      throw e;
    }
  }
  return c.json(await getOwn(env, advertiserId, copyId), 201);
});

/** Stops new creators from taking the tasks, or opens them again. */
for (const [path, paused] of [
  ["pause", true],
  ["resume", false],
] as const) {
  campaigns.post(`/campaigns/:id/${path}`, requireAuth, async (c) => {
    const id = uuidParam(c.req.param("id"));
    const env = c.env;
    const advertiserId = c.var.userId;
    const [from, to] = paused ? ["ACTIVE", "PAUSED"] : ["PAUSED", "ACTIVE"];
    const campaign = await prismaFor(env).campaign.findUnique({ where: { id } });
    if (!campaign || campaign.advertiserId !== advertiserId) fail(404, "Not Found");
    const refuse = () =>
      fail(409, paused ? "Seule une campagne en cours peut être mise en pause" : "Cette campagne n'est pas en pause");
    if (campaign.status !== from) refuse();
    if (!paused && campaign.endsAt <= new Date()) fail(400, "La date de fin est passée");
    const now = dbDate(new Date());
    const [claimed] = await env.DB.batch([
      env.DB.prepare(`UPDATE "Campaign" SET "status" = ?, "updatedAt" = ? WHERE "id" = ? AND "status" = ?`).bind(
        to,
        now,
        id,
        from,
      ),
      auditStatement(
        env,
        {
          actor: null,
          action: paused ? "campaign.pause" : "campaign.resume",
          entity: "Campaign",
          entityId: id,
          before: { status: from },
          after: { status: to, by: advertiserId },
        },
        { onlyIfChanged: true },
      ),
    ]);
    if (claimed.meta.changes !== 1) refuse();
    return c.json(await getOwn(env, advertiserId, id));
  });
}

campaigns.get("/me/campaigns", requireAuth, async (c) => {
  const env = c.env;
  const db = prismaFor(env);
  const rows = await db.campaign.findMany({
    where: { advertiserId: c.var.userId },
    orderBy: { createdAt: "desc" },
    include: { tasks: { orderBy: { position: "asc" } } },
  });
  const [files, extras] = await Promise.all([
    filesForCampaigns(
      env,
      db,
      rows.map((r) => r.id),
    ),
    extrasFor(db, rows),
  ]);
  return c.json(rows.map((r) => toAdvertiserView(r, files.get(r.id), extras(r))));
});

campaigns.get("/me/campaigns/:id", requireAuth, async (c) =>
  c.json(await getOwn(c.env, c.var.userId, uuidParam(c.req.param("id")))),
);

// Tasks for the right country, skills and level, never the creator's own
// campaigns. The creator can take them with an eligible account on the
// network; the others come last, locked, to show which account to add.
campaigns.get("/me/tasks", requireAuth, async (c) => {
  const env = c.env;
  const db = prismaFor(env);
  const creatorId = c.var.userId;
  const ctx = await creatorContext(db, creatorId);
  if (!ctx) return c.json([]);
  const tasks = await openTasks(db, creatorId, ctx.country);
  const open = tasks.filter((t) => canTake(ctx, t.campaign, t));
  const files = await filesForCampaigns(env, db, [...new Set(open.map((t) => t.campaignId))]);
  const view = (t: (typeof open)[number]) => toTaskView(t, t.campaign, files.get(t.campaignId));
  const unlocked = (t: CampaignTask) => ctx.networks.includes(t.network);
  return c.json([
    ...open.filter(unlocked).map(view),
    ...open.filter((t) => !unlocked(t)).map((t) => ({ ...view(t), locked: true })),
  ]);
});

// Tasks the creator cannot take yet, with what is missing: the first steps
// and the skills page show what a choice would open.
campaigns.get("/me/tasks/closed", requireAuth, async (c) => {
  const db = prismaFor(c.env);
  const ctx = await creatorContext(db, c.var.userId);
  if (!ctx) return c.json([]);
  const tasks = await openTasks(db, c.var.userId, ctx.country);
  return c.json(
    tasks.flatMap((t) => {
      const missing = needs(ctx, t.campaign, t);
      if (!missing.length) return [];
      return [
        {
          id: t.id,
          network: t.network,
          contentType: t.contentType,
          creatorRatePer1000: t.creatorRatePer1000,
          campaign: { title: t.campaign.title, endsAt: t.campaign.endsAt },
          needs: missing,
          faceRequired: t.campaign.faceRequired || t.contentType === "FACECAM",
          // One of these is enough; empty when any will do.
          specialties: CONTENT_TYPES[t.contentType].specialties ?? [],
          // False: an account on the network is missing too.
          hasAccount: ctx.networks.includes(t.network),
        },
      ];
    }),
  );
});

campaigns.post("/tasks/:id/accept", requireAuth, requirePhone, async (c) => {
  const taskId = uuidParam(c.req.param("id"));
  const env = c.env;
  const db = prismaFor(env);
  const creatorId = c.var.userId;
  const task = await db.campaignTask.findUnique({ where: { id: taskId }, include: { campaign: true } });
  if (!task) fail(404, "Not Found");
  const ctx = await creatorContext(db, creatorId);
  const now = new Date();
  if (task.campaign.advertiserId === creatorId) {
    fail(403, "Tu ne peux pas accepter les tâches de tes propres campagnes");
  }
  if (
    !ctx ||
    task.campaign.status !== "ACTIVE" ||
    !task.campaign.fundedAt ||
    task.campaign.startsAt > now ||
    task.campaign.endsAt <= now ||
    !ctx.networks.includes(task.network) ||
    !lists(task.campaign).countries.includes(ctx.country) ||
    !canTake(ctx, task.campaign, task)
  ) {
    fail(403, "Cette tâche n'est pas disponible pour toi");
  }
  try {
    const assignment = await db.taskAssignment.create({ data: { taskId, creatorId } });
    const files = await filesForCampaigns(env, db, [task.campaignId]);
    return c.json(toAssignmentView(env, assignment, task, task.campaign, [], [], files.get(task.campaignId)), 201);
  } catch (e) {
    if (isUniqueViolation(e)) fail(409, "Tâche déjà acceptée");
    throw e;
  }
});

campaigns.get("/me/assignments", requireAuth, async (c) => {
  const env = c.env;
  const db = prismaFor(env);
  const assignments = await db.taskAssignment.findMany({
    where: { creatorId: c.var.userId },
    orderBy: { acceptedAt: "desc" },
    include: {
      task: { include: { campaign: true } },
      proofs: { orderBy: { uploadedAt: "asc" } },
      snapshots: { select: { views: true, takenAt: true } },
      disputes: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  const files = await filesForCampaigns(env, db, [...new Set(assignments.map((a) => a.task.campaignId))]);
  return c.json(
    assignments.map((a) =>
      toAssignmentView(env, a, a.task, a.task.campaign, a.proofs, a.snapshots, files.get(a.task.campaignId), a.disputes[0]),
    ),
  );
});

// ---- Back-office (mounted on /staff/campaigns) -------------------------------

// Moderation: checks the brief and the provided assets before anything is posted.
export const staffCampaigns = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffCampaigns.use("*", requireAuth);

staffCampaigns.get("/", requireStaff(), async (c) => {
  const raw = c.req.query("status");
  if (raw !== undefined && !CAMPAIGN_STATUSES.includes(raw as CampaignStatus)) {
    fail(400, "Validation failed (enum string is expected)");
  }
  const status = (raw as CampaignStatus | undefined) ?? "PENDING_REVIEW";
  const env = c.env;
  const db = prismaFor(env);
  const scope = countryScope(c.var.staff);
  const rows = await db.campaign.findMany({
    where: { status, ...(scope ? hasSome(scope) : {}) },
    orderBy: { createdAt: "asc" },
    include: {
      tasks: { orderBy: { position: "asc" } },
      advertiser: {
        select: {
          id: true,
          firstName: true,
          phone: true,
          email: true,
          country: true,
          profiles: { where: { type: "ADVERTISER" }, select: { level: true } },
          // Campaigns the team already accepted: a first one deserves a closer look.
          _count: { select: { campaigns: { where: { status: { in: ["ACTIVE", "PAUSED", "COMPLETED"] } } } } },
        },
      },
    },
    take: 100,
  });
  await fillContacts(env, rows.map((r) => r.advertiser));
  const files = await filesForCampaigns(env, db, rows.map((r) => r.id));
  return c.json(
    rows.map((r) => ({
      // The moderator checks the files and the brief before anything is posted.
      ...toAdvertiserView(r, files.get(r.id)),
      advertiserId: r.advertiserId,
      advertiser: {
        firstName: r.advertiser.firstName,
        phone: r.advertiser.phone,
        email: r.advertiser.email,
        country: r.advertiser.country,
        level: r.advertiser.profiles[0]?.level ?? 1,
        accepted: r.advertiser._count.campaigns,
      },
    })),
  );
});

staffCampaigns.post("/:id/review", requireStaff(MODERATION), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const raw = (await c.req.raw.clone().json().catch(() => ({}))) as { status?: string };
  const rejecting = raw.status === "REJECTED";
  const dto = await body<{ status: "ACTIVE" | "REJECTED"; reason?: string; correction?: boolean }>(c, {
    status: { rules: [isEnum(["ACTIVE", "REJECTED"])] },
    // The advertiser is asked to correct a copy and send it again.
    correction: { optional: true, rules: [isBoolean] },
    // Shown to the advertiser when the campaign is rejected.
    reason: { optional: !rejecting, rules: rejecting ? [isString, maxLength(500)] : [] },
  });
  return c.json(await reviewCampaign(c.env, c.var.staff, id, dto.status, dto.reason, dto.correction));
});

async function reviewCampaign(
  env: Env,
  actor: StaffActor,
  id: string,
  status: "ACTIVE" | "REJECTED",
  reasonInput?: string,
  correction = false,
) {
  const db = prismaFor(env);
  const campaign = await db.campaign.findUnique({ where: { id } });
  if (!campaign) fail(404, "Not Found");
  assertCountry(actor, lists(campaign).countries);
  assertNotSelf(actor, campaign.advertiserId);
  if (campaign.status !== "PENDING_REVIEW") fail(409, "Campagne déjà traitée");
  const reason = typeof reasonInput === "string" ? reasonInput.trim() || null : null;
  const now = dbDate(new Date());
  // Only one decision wins, even on a double click or two moderators. The
  // writes after it run only if this batch made the decision (its updatedAt).
  const mine = { sql: `EXISTS (SELECT 1 FROM "Campaign" WHERE "id" = ? AND "status" = ? AND "updatedAt" = ?)`, params: [id, status, now] };
  // A refused campaign gives its escrow back to the advertiser.
  const refunded = status === "REJECTED" && campaign.fundedAt ? Math.max(0, campaign.budget - campaign.spent) : 0;
  const statements = [
    env.DB.prepare(
      `UPDATE "Campaign" SET "status" = ?, "statusReason" = ?, "updatedAt" = ? WHERE "id" = ? AND "status" = 'PENDING_REVIEW'`,
    ).bind(status, reason, now, id),
    insertStatement(
      env,
      "CampaignReview",
      { id: randomUUID(), campaignId: id, reviewerId: actor.userId, status, reason, createdAt: now },
      // Right after the decision: written only if this batch made it. Two
      // decisions in the same millisecond share `now`, so `mine` alone is not enough.
      "changes() = 1",
      [],
    ),
    // Right after the review row, which exists only if this batch made the decision.
    auditStatement(
      env,
      {
        actor,
        action: status === "ACTIVE" ? "CAMPAIGN_APPROVE" : correction ? "CAMPAIGN_CORRECT" : "CAMPAIGN_REJECT",
        entity: "Campaign",
        entityId: id,
        before: { status: campaign.status },
        after: { status, refunded },
        reason,
      },
      { onlyIfChanged: true },
    ),
  ];
  if (status === "REJECTED") {
    // What is left in escrow goes back: the refund row first (it reads the
    // amount), then the campaign marked spent.
    statements.push(
      env.DB.prepare(
        `INSERT INTO "Transaction" ("id","userId","type","amount","currency","status","availableAt","frozen","campaignId","note","createdAt","updatedAt")
         SELECT ?, "advertiserId", 'REFUND', "budget" - "spent", 'XOF', 'COMPLETED', ?, 0, "id", ?, ?, ?
         FROM "Campaign" WHERE "id" = ? AND "fundedAt" IS NOT NULL AND "budget" - "spent" > 0 AND ${mine.sql}`,
      ).bind(randomUUID(), now, `Remboursement #${campaign.code}`, now, now, id, ...mine.params),
      env.DB.prepare(
        `UPDATE "Campaign" SET "spent" = "budget" WHERE "id" = ? AND "fundedAt" IS NOT NULL AND ${mine.sql}`,
      ).bind(id, ...mine.params),
    );
  }
  const [claimed] = await env.DB.batch(statements);
  if (claimed.meta.changes !== 1) fail(409, "Campagne déjà traitée");
  const updated = await db.campaign.findUniqueOrThrow({ where: { id }, include: { tasks: { orderBy: { position: "asc" } } } });
  await notify(env, campaign.advertiserId, {
    type: "CAMPAIGN_REVIEWED",
    title: `Campagne ${status === "ACTIVE" ? "validée" : correction ? "à corriger" : "refusée"} · #${campaign.code}`,
    body:
      status === "ACTIVE"
        ? updated.fundedAt
          ? "Les créateurs voient maintenant tes tâches."
          : "Paie la campagne pour que les créateurs la voient."
        : correction
          ? `${reason} Corrige-la et renvoie-la : ton budget est revenu sur ton solde.`
          : (reason ?? "Le budget en séquestre revient sur ton solde."),
    link: `/campaigns/${campaign.id}`,
  });
  if (status === "ACTIVE" && updated.fundedAt) await notifyNewTasks(env, updated);
  return toAdvertiserView(updated);
}
