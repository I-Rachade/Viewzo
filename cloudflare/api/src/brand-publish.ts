import Anthropic from "@anthropic-ai/sdk";
import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { aiAllowed, recordAiUsage } from "./ai-budget";
import { auditStatement } from "./audit";
import { requireAuth, requirePhone, type AuthVars } from "./auth";
import { requireBrandPermission } from "./brand-accounts";
import {
  addDays,
  canPublish,
  canReply,
  cityKey,
  EVENING_SLOT,
  lateActions,
  localDayOf,
  MAX_CAPTION,
  pickReplies,
  placementProblem,
  planQueue,
  proofProblem,
  repliesUntilFor,
  replyPrompt,
  slotsFor,
  windowFor,
  type BrandVoice,
  type ExistingPost,
  type QueueAccount,
  type QueueContent,
} from "./brand-queue";
import { checkBrandPost } from "./brand-measure";
import { brandSettingsFor } from "./brand-settings";
import { moveStatements, move } from "./brand-states";
import { fileView } from "./campaign-files";
import { dbDate, insertStatement, prismaFor, updateStatement, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { BrandAccount, BrandAccountOrder, BrandPost } from "./generated/prisma/client";
import { isModuleEnabled, requireModule } from "./modules";
import { notifier } from "./notify-queue";
import { notify, notifyMany } from "./notifications";
import { MAX_PROOF_BYTES, sniffImage } from "./proofs";
import { clientIp } from "./ratelimit";
import { assertCountry, countryScope, type StaffActor, type StaffVars } from "./staff";
import {
  arrayMaxSize,
  body,
  check,
  each,
  isArray,
  isBoolean,
  isDateString,
  isEnum,
  isInt,
  isString,
  isUuid,
  matches,
  max,
  maxLength,
  min,
  uuidParam,
} from "./validate";

// Comptes Marque, phase 7 (steps 61 to 70): contents, queue and publishing.
// The rules are pure, in brand-queue.ts; this file reads, calls them and
// writes. States only change through brand-states.ts (move, moveStatements).
//
// Brand (web):    /me/brand-orders/:orderId/contents, variants, schedule,
//                 calendar, posts, accounts/bulk
// Creator:        /me/brand-posts (today, publish with proof, replies)
// Team:           /staff/brand-accounts/queue (late posts, accounts to reassign)
// Jobs:           brandQueueJobs() every minute: release, late, reassign

const MODULE = "COMPTES_MARQUE" as const;
const HOUR = 3600 * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Posts that hold their place: everything but the ended-without-publishing ones. */
const OPEN_OR_DONE = { notIn: ["CANCELLED", "REASSIGNED", "REJECTED"] as BrandPost["status"][] };
const MAX_SCHEDULE_DAYS = 56;
const MAX_FILES = 10;

const parseList = (text: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(text ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

export function voiceOf(order: Pick<BrandAccountOrder, "brandName" | "brandVoice">): BrandVoice {
  let raw: { tone?: unknown; avoid?: unknown; replies?: unknown } = {};
  try {
    raw = JSON.parse(order.brandVoice ?? "{}") ?? {};
  } catch {
    // An unreadable voice is no voice.
  }
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return {
    brand: order.brandName,
    tone: typeof raw.tone === "string" ? raw.tone : undefined,
    avoid: strings(raw.avoid),
    stockReplies: strings(raw.replies),
  };
}

/** The city that counts for "never twice the same day": the account's, or its country. */
const placeOf = (a: Pick<BrandAccount, "city" | "country">) => cityKey(a.city || a.country);
const dedupeKeyOf = (contentId: string, city: string, day: string) => `${contentId}:${cityKey(city)}:${day}`;

// ---------------------------------------------------------------------------
// After publishing: the automatic check of phase 8 (brand-measure.ts).

export async function afterBrandPostPublished(env: Env, postId: string) {
  try {
    await checkBrandPost(env, postId);
  } catch (e) {
    // The post is published either way; the team checks it by hand.
    console.error(`checkBrandPost ${postId}`, e);
  }
}

// ---------------------------------------------------------------------------
// Brand: contents and variants (steps 61, 62, 66)

export const brandContent = new Hono<{ Bindings: Env; Variables: AuthVars }>();
brandContent.use("*", requireAuth, requireModule(MODULE));

async function ownOrder(db: Db, advertiserId: string, orderId: string) {
  const order = await db.brandAccountOrder.findFirst({ where: { id: orderId, advertiserId } });
  if (!order) fail(404, "Commande introuvable");
  return order;
}

/** The files the brand sent with the upload in parts, checked as its own. */
async function ownFiles(db: Db, ownerId: string, ids: string[]) {
  const unique = [...new Set(ids)];
  if (unique.length > MAX_FILES) fail(400, `${MAX_FILES} fichiers au plus`);
  const files = unique.length
    ? await db.campaignFile.findMany({ where: { id: { in: unique }, ownerId, campaignId: null } })
    : [];
  if (files.length !== unique.length) fail(400, "Fichier introuvable : envoie-le à nouveau");
  if (files.some((f) => f.kind !== "VIDEO" && f.kind !== "IMAGE")) fail(400, "Envoie des vidéos ou des images");
  return unique;
}

async function contentView(env: Env, db: Db, orderId: string) {
  const contents = await db.brandContent.findMany({
    where: { orderId, status: { not: "ARCHIVED" } },
    include: { variants: { orderBy: { createdAt: "asc" } } },
    orderBy: { createdAt: "desc" },
  });
  const ids = [...new Set(contents.flatMap((c) => [...parseList(c.fileKeys), ...c.variants.flatMap((v) => parseList(v.fileKeys))]))];
  const files = ids.length ? await db.campaignFile.findMany({ where: { id: { in: ids } } }) : [];
  const byId = new Map(files.map((f) => [f.id, fileView(env, f)]));
  const filesOf = (text: string) => parseList(text).flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const counts = await db.brandPost.groupBy({
    by: ["contentId", "status"],
    where: { contentId: { in: contents.map((c) => c.id) } },
    _count: { _all: true },
  });
  return contents.map((c) => ({
    id: c.id,
    title: c.title,
    caption: c.caption,
    sound: c.sound,
    aiGenerated: c.aiGenerated,
    status: c.status,
    statusReason: c.statusReason,
    approvedAt: c.approvedAt,
    files: filesOf(c.fileKeys),
    variants: c.variants.map((v) => ({
      id: v.id,
      label: v.label,
      language: v.language,
      hook: v.hook,
      subtitles: v.subtitles,
      caption: v.caption,
      status: v.status,
      files: filesOf(v.fileKeys),
    })),
    posts: Object.fromEntries(counts.filter((k) => k.contentId === c.id).map((k) => [k.status, k._count._all])),
  }));
}

brandContent.get("/:orderId/contents", async (c) => {
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, uuidParam(c.req.param("orderId")));
  return c.json(await contentView(c.env, db, order.id));
});

const CONTENT_SPEC = {
  title: { rules: [isString, maxLength(120)] },
  fileIds: { rules: [isArray, arrayMaxSize(MAX_FILES), each(isUuid)] },
  caption: { optional: true, rules: [isString, maxLength(MAX_CAPTION)] },
  sound: { optional: true, rules: [isString, maxLength(300)] },
  aiGenerated: { optional: true, rules: [isBoolean] },
};
interface ContentInput {
  title: string;
  fileIds: string[];
  caption?: string;
  sound?: string;
  aiGenerated?: boolean;
}

/** Step 61: a video (or images) with its caption, its sound and the AI box. Born a draft. */
brandContent.post("/:orderId/contents", async (c) => {
  const dto = await body<ContentInput>(c, CONTENT_SPEC);
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, uuidParam(c.req.param("orderId")));
  if (!["PENDING_REVIEW", "ACTIVE"].includes(order.status)) fail(400, "La commande n’est pas en cours");
  if (!dto.title.trim()) fail(400, "Donne un titre au contenu");
  const fileIds = await ownFiles(db, c.var.userId, dto.fileIds);
  if (!fileIds.length) fail(400, "Ajoute au moins une vidéo ou une image");
  const content = await db.brandContent.create({
    data: {
      orderId: order.id,
      title: dto.title.trim(),
      fileKeys: JSON.stringify(fileIds),
      caption: dto.caption?.trim() || null,
      sound: dto.sound?.trim() || null,
      aiGenerated: dto.aiGenerated ?? false,
    },
  });
  return c.json({ id: content.id, status: content.status }, 201);
});

async function ownContent(db: Db, userId: string, orderId: string, contentId: string) {
  const content = await db.brandContent.findFirst({
    where: { id: contentId, orderId, order: { advertiserId: userId } },
    include: { variants: true, order: true },
  });
  if (!content) fail(404, "Contenu introuvable");
  return content;
}

/** A draft or a refused content changes; a validated one is copied instead (step 62). */
brandContent.patch("/:orderId/contents/:id", async (c) => {
  const spec = Object.fromEntries(Object.entries(CONTENT_SPEC).map(([k, v]) => [k, { ...v, optional: true }]));
  const dto = await body<Partial<ContentInput>>(c, spec);
  const db = prismaFor(c.env);
  const content = await ownContent(db, c.var.userId, uuidParam(c.req.param("orderId")), uuidParam(c.req.param("id")));
  if (content.status !== "DRAFT" && content.status !== "REJECTED") {
    fail(409, "Ce contenu est déjà validé : fais-en une copie pour le changer", { code: "CONTENT_LOCKED" });
  }
  const fileIds = dto.fileIds ? await ownFiles(db, c.var.userId, dto.fileIds) : undefined;
  if (fileIds && !fileIds.length) fail(400, "Ajoute au moins une vidéo ou une image");
  const { count } = await db.brandContent.updateMany({
    where: { id: content.id, status: content.status },
    data: {
      ...(dto.title !== undefined ? { title: dto.title.trim() || content.title } : {}),
      ...(fileIds ? { fileKeys: JSON.stringify(fileIds) } : {}),
      ...(dto.caption !== undefined ? { caption: dto.caption.trim() || null } : {}),
      ...(dto.sound !== undefined ? { sound: dto.sound.trim() || null } : {}),
      ...(dto.aiGenerated !== undefined ? { aiGenerated: dto.aiGenerated } : {}),
    },
  });
  if (!count) fail(409, "Le contenu a changé entre-temps, recharge la page");
  if (content.status === "REJECTED") {
    await move(c.env, { machine: "BrandContent", id: content.id, from: "REJECTED", to: "DRAFT", actor: { userId: c.var.userId } });
  }
  return c.json({ ok: true });
});

/** "Modifier" on a validated content: a draft copy, the old one keeps its posts until archived. */
brandContent.post("/:orderId/contents/:id/copy", async (c) => {
  const db = prismaFor(c.env);
  const content = await ownContent(db, c.var.userId, uuidParam(c.req.param("orderId")), uuidParam(c.req.param("id")));
  const copy = await db.brandContent.create({
    data: {
      orderId: content.orderId,
      title: content.title,
      fileKeys: content.fileKeys,
      caption: content.caption,
      sound: content.sound,
      aiGenerated: content.aiGenerated,
      variants: {
        create: content.variants.map((v) => ({
          label: v.label,
          language: v.language,
          hook: v.hook,
          subtitles: v.subtitles,
          caption: v.caption,
          fileKeys: v.fileKeys,
        })),
      },
    },
  });
  return c.json({ id: copy.id }, 201);
});

const VARIANT_SPEC = {
  label: { rules: [isString, maxLength(60)] },
  language: { optional: true, rules: [isString, matches(/^[a-z]{2,3}$/, "Langue : code à 2 lettres, par exemple fr")] },
  hook: { optional: true, rules: [isString, maxLength(300)] },
  subtitles: { optional: true, rules: [isString, maxLength(20)] },
  caption: { optional: true, rules: [isString, maxLength(MAX_CAPTION)] },
  fileIds: { optional: true, rules: [isArray, arrayMaxSize(MAX_FILES), each(isUuid)] },
};
interface VariantInput {
  label: string;
  language?: string;
  hook?: string;
  subtitles?: string;
  caption?: string;
  fileIds?: string[];
}

/** Step 66: another hook, language or subtitles; its own file and caption, or the content's. */
brandContent.post("/:orderId/contents/:id/variants", async (c) => {
  const dto = await body<VariantInput>(c, VARIANT_SPEC);
  const db = prismaFor(c.env);
  const content = await ownContent(db, c.var.userId, uuidParam(c.req.param("orderId")), uuidParam(c.req.param("id")));
  if (content.status === "ARCHIVED") fail(409, "Ce contenu est archivé");
  if (content.variants.length >= 20) fail(400, "20 variantes au plus par contenu");
  const fileIds = dto.fileIds ? await ownFiles(db, c.var.userId, dto.fileIds) : [];
  const variant = await db.contentVariant.create({
    data: {
      contentId: content.id,
      label: dto.label.trim() || `Variante ${content.variants.length + 1}`,
      language: dto.language ?? null,
      hook: dto.hook?.trim() || null,
      subtitles: dto.subtitles?.trim() || null,
      caption: dto.caption?.trim() || null,
      fileKeys: JSON.stringify(fileIds),
    },
  });
  return c.json({ id: variant.id, status: variant.status }, 201);
});

brandContent.patch("/:orderId/contents/:id/variants/:variantId", async (c) => {
  const spec = Object.fromEntries(Object.entries(VARIANT_SPEC).map(([k, v]) => [k, { ...v, optional: true }]));
  const dto = await body<Partial<VariantInput>>(c, spec);
  const db = prismaFor(c.env);
  const content = await ownContent(db, c.var.userId, uuidParam(c.req.param("orderId")), uuidParam(c.req.param("id")));
  const variant = content.variants.find((v) => v.id === c.req.param("variantId"));
  if (!variant) fail(404, "Variante introuvable");
  if (variant.status === "APPROVED" || variant.status === "ARCHIVED") {
    fail(409, "Cette variante est déjà validée : ajoute une nouvelle variante", { code: "CONTENT_LOCKED" });
  }
  const fileIds = dto.fileIds ? await ownFiles(db, c.var.userId, dto.fileIds) : undefined;
  await db.contentVariant.updateMany({
    where: { id: variant.id, status: variant.status },
    data: {
      ...(dto.label !== undefined ? { label: dto.label.trim() || variant.label } : {}),
      ...(dto.language !== undefined ? { language: dto.language || null } : {}),
      ...(dto.hook !== undefined ? { hook: dto.hook.trim() || null } : {}),
      ...(dto.subtitles !== undefined ? { subtitles: dto.subtitles.trim() || null } : {}),
      ...(dto.caption !== undefined ? { caption: dto.caption.trim() || null } : {}),
      ...(fileIds ? { fileKeys: JSON.stringify(fileIds) } : {}),
      status: "DRAFT",
    },
  });
  return c.json({ ok: true });
});

/**
 * Step 62: the brand's yes, after the final preview. The content and the
 * variants it names (all its drafts by default) become validated in one
 * batch; a content without variants gets "Original", so the queue always
 * works on variants.
 */
brandContent.post("/:orderId/contents/:id/approve", async (c) => {
  const dto = await body<{ variantIds?: string[] }>(c, {
    variantIds: { optional: true, rules: [isArray, arrayMaxSize(20), each(isUuid)] },
  });
  const db = prismaFor(c.env);
  const content = await ownContent(db, c.var.userId, uuidParam(c.req.param("orderId")), uuidParam(c.req.param("id")));
  const actor = { userId: c.var.userId, ip: clientIp(c.req.raw) };
  const now = new Date();
  const pending = content.variants.filter((v) => v.status === "DRAFT" || v.status === "TO_VALIDATE" || v.status === "REJECTED");
  const chosen = dto.variantIds ? pending.filter((v) => dto.variantIds!.includes(v.id)) : pending;
  if (dto.variantIds && chosen.length !== dto.variantIds.length) fail(400, "Variante introuvable ou déjà validée");

  const statements: D1PreparedStatement[] = [];
  if (content.status === "DRAFT" || content.status === "REJECTED") {
    if (content.status === "REJECTED") {
      statements.push(...moveStatements(c.env, { machine: "BrandContent", id: content.id, from: "REJECTED", to: "DRAFT", actor }, now));
    }
    statements.push(
      ...moveStatements(c.env, { machine: "BrandContent", id: content.id, from: "DRAFT", to: "TO_VALIDATE", actor }, now),
      ...moveStatements(
        c.env,
        { machine: "BrandContent", id: content.id, from: "TO_VALIDATE", to: "APPROVED", actor, set: { approvedAt: now }, action: "brandcontent.approved" },
        now,
      ),
    );
  } else if (content.status === "TO_VALIDATE") {
    statements.push(
      ...moveStatements(c.env, { machine: "BrandContent", id: content.id, from: "TO_VALIDATE", to: "APPROVED", actor, set: { approvedAt: now } }, now),
    );
  } else if (content.status !== "APPROVED") {
    fail(409, "Ce contenu est archivé");
  } else if (!chosen.length) {
    fail(409, "Ce contenu est déjà validé");
  }
  for (const v of chosen) {
    statements.push(
      // Only once the content itself is validated, in the same transaction.
      updateStatement(c.env, "ContentVariant", { status: "APPROVED" }, `"id" = ? AND "status" = ? AND ${CONTENT_APPROVED}`, [v.id, v.status, content.id]),
      auditStatement(
        c.env,
        { actor, action: "contentvariant.approved", entity: "ContentVariant", entityId: v.id, before: { status: v.status }, after: { status: "APPROVED" } },
        { onlyIfChanged: true },
        now,
      ),
    );
  }
  if (!content.variants.length) {
    statements.push(
      insertStatement(c.env, "ContentVariant", {
        id: randomUUID(),
        contentId: content.id,
        label: "Original",
        language: null,
        fileKeys: "[]",
        status: "APPROVED",
        createdAt: now,
      }, CONTENT_APPROVED, [content.id]),
    );
  }
  const results = await c.env.DB.batch(statements);
  if (results[0]?.meta.changes !== 1 && content.status !== "APPROVED") fail(409, "Le contenu a changé entre-temps, recharge la page");
  return c.json({ ok: true });
});

const CONTENT_APPROVED = `EXISTS (SELECT 1 FROM "BrandContent" WHERE "id" = ? AND "status" = 'APPROVED')`;

/** Archived: no new posts; its posts not yet released leave the queue. */
brandContent.post("/:orderId/contents/:id/archive", async (c) => {
  const db = prismaFor(c.env);
  const content = await ownContent(db, c.var.userId, uuidParam(c.req.param("orderId")), uuidParam(c.req.param("id")));
  if (content.status === "ARCHIVED") return c.json({ ok: true, cancelled: 0 });
  const from = content.status === "TO_VALIDATE" ? "DRAFT" : content.status;
  const actor = { userId: c.var.userId, ip: clientIp(c.req.raw) };
  if (content.status === "TO_VALIDATE" && !(await move(c.env, { machine: "BrandContent", id: content.id, from: "TO_VALIDATE", to: "DRAFT", actor }))) {
    fail(409, "Le contenu a changé entre-temps, recharge la page");
  }
  if (!(await move(c.env, { machine: "BrandContent", id: content.id, from, to: "ARCHIVED", actor, reason: "Archivé par la marque" }))) {
    fail(409, "Le contenu a changé entre-temps, recharge la page");
  }
  const cancelled = await cancelQueued(c.env, { contentId: content.id }, actor, "Contenu archivé par la marque");
  return c.json({ ok: true, cancelled });
});

/** Cancels queued posts (not yet with a creator) and frees their place. */
async function cancelQueued(
  env: Env,
  where: { contentId?: string; accountId?: string; ids?: string[] },
  actor: { userId: string; ip?: string } | null,
  reason: string,
) {
  const db = prismaFor(env);
  const posts = await db.brandPost.findMany({
    where: {
      status: "QUEUED",
      ...(where.contentId ? { contentId: where.contentId } : {}),
      ...(where.accountId ? { accountId: where.accountId } : {}),
      ...(where.ids ? { id: { in: where.ids } } : {}),
    },
    select: { id: true },
  });
  let done = 0;
  for (let i = 0; i < posts.length; i += 40) {
    const results = await env.DB.batch(
      posts.slice(i, i + 40).flatMap((p) =>
        moveStatements(env, {
          machine: "BrandPost",
          id: p.id,
          from: "QUEUED",
          to: "CANCELLED",
          actor,
          reason,
          set: { dedupeKey: null, statusReason: reason },
        }),
      ),
    );
    done += results.filter((r, k) => k % 2 === 0 && r.meta.changes === 1).length;
  }
  return done;
}

// ---------------------------------------------------------------------------
// Brand: schedule, calendar, moves and bulk actions (steps 63, 64, 65, 67)

async function queueInputs(db: Db, order: BrandAccountOrder, accountIds?: string[]) {
  const accounts = await db.brandAccount.findMany({
    where: { orderId: order.id, status: "ACTIVE", ...(accountIds ? { id: { in: accountIds } } : {}) },
  });
  const contents = await db.brandContent.findMany({
    where: { orderId: order.id, status: "APPROVED" },
    include: { variants: { select: { id: true, language: true, status: true } } },
  });
  const existing = await db.brandPost.findMany({
    where: { account: { orderId: order.id }, status: OPEN_OR_DONE, contentId: { not: null } },
    select: { id: true, accountId: true, contentId: true, variantId: true, city: true, localDay: true, windowStart: true, account: { select: { country: true } } },
  });
  return { accounts, contents, existing };
}

const existingOf = (rows: Awaited<ReturnType<typeof queueInputs>>["existing"], tz: Map<string, string>): ExistingPost[] =>
  rows.map((p) => ({
    id: p.id,
    accountId: p.accountId,
    contentId: p.contentId!,
    variantId: p.variantId ?? "",
    city: p.city ?? "",
    localDay: p.localDay ?? "",
    slotHour: p.windowStart ? Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz.get(p.accountId) ?? "UTC", hour: "numeric", hourCycle: "h23" }).format(p.windowStart)) : -1,
  }));

const BRAND_PAUSE = "Mis en pause par la marque";

export const brandQueue = new Hono<{ Bindings: Env; Variables: AuthVars }>();
brandQueue.use("*", requireAuth, requireModule(MODULE));

/**
 * Steps 64 and 65: spreads the validated contents over the active accounts,
 * in the windows of each account's country, 3 a day at most, never one
 * content twice in a city on one day. preview: true shows the plan without
 * saving it. The unique dedupeKey is the database's own guard.
 */
brandQueue.post("/:orderId/schedule", async (c) => {
  const dto = await body<{
    fromDay: string;
    days: number;
    perDay?: number;
    weekdays?: number[];
    evening?: boolean;
    accountIds?: string[];
    contentIds?: string[];
    preview?: boolean;
  }>(c, {
    fromDay: { rules: [isString, matches(DAY_RE, "Jour au format AAAA-MM-JJ")] },
    days: { rules: [isInt, min(1), max(MAX_SCHEDULE_DAYS)] },
    perDay: { optional: true, rules: [isInt, min(1), max(10)] },
    weekdays: { optional: true, rules: [isArray, arrayMaxSize(7), each(isInt)] },
    evening: { optional: true, rules: [isBoolean] },
    accountIds: { optional: true, rules: [isArray, arrayMaxSize(500), each(isUuid)] },
    contentIds: { optional: true, rules: [isArray, arrayMaxSize(500), each(isUuid)] },
    preview: { optional: true, rules: [isBoolean] },
  });
  if (dto.weekdays?.some((d) => d < 0 || d > 6)) fail(400, "Jours de la semaine : de 0 (dimanche) à 6");
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, uuidParam(c.req.param("orderId")));
  if (order.status !== "ACTIVE") fail(400, "La commande doit être en cours pour planifier");
  const evening = dto.evening ?? order.eveningWindow;
  const perDay = dto.perDay ?? order.postsPerDay ?? 1;
  const { accounts, contents, existing } = await queueInputs(db, order, dto.accountIds);
  if (!accounts.length) fail(400, "Aucun compte actif à planifier");

  const settings = new Map<string, Awaited<ReturnType<typeof brandSettingsFor>>>();
  for (const country of new Set(accounts.map((a) => a.country))) settings.set(country, await brandSettingsFor(db, country));
  const queueAccounts: QueueAccount[] = accounts.map((a) => {
    const s = settings.get(a.country)!;
    return {
      id: a.id,
      city: placeOf(a),
      language: order.language,
      timeZone: s.timeZone,
      perDay: Math.min(perDay, s.maxPostsPerDay),
      slots: slotsFor(evening, s.windowStarts, s.eveningWindowStart, s.windowHours),
      windowHours: s.windowHours,
      weekdays: dto.weekdays,
    };
  });
  const maxPerDay = Math.min(...[...settings.values()].map((s) => s.maxPostsPerDay));
  const tz = new Map(accounts.map((a) => [a.id, settings.get(a.country)!.timeZone]));
  const queueContents: QueueContent[] = contents
    .filter((k) => !dto.contentIds || dto.contentIds.includes(k.id))
    .map((k) => ({ id: k.id, status: k.status, variants: k.variants }));
  const plan = planQueue({
    accounts: queueAccounts,
    contents: queueContents,
    fromDay: dto.fromDay,
    days: dto.days,
    existing: existingOf(existing, tz),
    maxPerDay,
    now: new Date(),
  });
  if (dto.preview) return c.json({ posts: plan.posts, shortages: plan.shortages, saved: false });

  const now = new Date();
  const statements: D1PreparedStatement[] = [];
  for (const p of plan.posts) {
    const id = randomUUID();
    statements.push(
      insertStatement(c.env, "BrandPost", {
        id,
        accountId: p.accountId,
        contentId: p.contentId,
        variantId: p.variantId,
        dedupeKey: dedupeKeyOf(p.contentId, p.city, p.localDay),
        city: p.city,
        localDay: p.localDay,
        status: "QUEUED",
        windowStart: p.windowStart,
        windowEnd: p.windowEnd,
        replies: 0,
        views: 0,
        earned: 0,
        cost: 0,
        brandedFlag: false,
        aiLabelFlag: false,
        createdAt: now,
        updatedAt: now,
      }),
    );
  }
  try {
    // One batch is one transaction: the plan is saved whole or not at all.
    if (statements.length) await c.env.DB.batch(statements);
  } catch (e) {
    if (String(e).includes("UNIQUE")) {
      fail(409, "Une autre planification est passée en même temps : recharge le calendrier et recommence", { code: "QUEUE_CONFLICT" });
    }
    throw e;
  }
  await db.brandAccountOrder.update({ where: { id: order.id }, data: { eveningWindow: evening, postsPerDay: perDay } });
  await c.env.DB.batch([
    auditStatement(c.env, {
      actor: { userId: c.var.userId, ip: clientIp(c.req.raw) },
      action: "brandorder.scheduled",
      entity: "BrandAccountOrder",
      entityId: order.id,
      after: { fromDay: dto.fromDay, days: dto.days, perDay, evening, posts: plan.posts.length, shortages: plan.shortages.length },
    }),
  ]);
  return c.json({ created: plan.posts.length, shortages: plan.shortages, saved: true }, 201);
});

/** Step 63: the posts between two local days, for the week and month views. */
brandQueue.get("/:orderId/calendar", async (c) => {
  const from = c.req.query("from") ?? "";
  const to = c.req.query("to") ?? "";
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || to < from || to > addDays(from, 42)) {
    fail(400, "Période : from et to au format AAAA-MM-JJ, 6 semaines au plus");
  }
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, uuidParam(c.req.param("orderId")));
  const posts = await db.brandPost.findMany({
    where: { account: { orderId: order.id }, localDay: { gte: from, lte: to } },
    include: {
      account: { select: { id: true, handle: true, network: true, city: true, country: true, status: true } },
      variant: { select: { id: true, label: true, language: true, content: { select: { id: true, title: true } } } },
      proofs: { where: { kind: "SCREENSHOT" }, select: { id: true }, orderBy: { uploadedAt: "desc" }, take: 1 },
    },
    orderBy: [{ windowStart: "asc" }],
  });
  const zones = new Map<string, string>();
  for (const country of new Set(posts.map((p) => p.account.country))) zones.set(country, (await brandSettingsFor(db, country)).timeZone);
  return c.json(
    posts.map((p) => ({
      id: p.id,
      status: p.status,
      // The window's hour where the account publishes, and that zone, for display and moves.
      timeZone: zones.get(p.account.country) ?? "UTC",
      slotHour: p.windowStart ? localHourOf(p.windowStart, zones.get(p.account.country) ?? "UTC") : null,
      statusReason: p.statusReason,
      localDay: p.localDay,
      windowStart: p.windowStart,
      windowEnd: p.windowEnd,
      publishedAt: p.publishedAt,
      late: !!p.lateAt,
      url: p.url,
      views: p.views,
      replies: p.replies,
      account: p.account,
      content: p.variant?.content ?? null,
      variant: p.variant ? { id: p.variant.id, label: p.variant.label, language: p.variant.language } : null,
      hasScreenshot: p.proofs.length > 0,
    })),
  );
});

/** Moves a queued post to another day or window, with the same rules as the plan. */
brandQueue.patch("/:orderId/posts/:id", async (c) => {
  const dto = await body<{ localDay: string; slotHour: number }>(c, {
    localDay: { rules: [isString, matches(DAY_RE, "Jour au format AAAA-MM-JJ")] },
    slotHour: { rules: [isInt, min(0), max(23)] },
  });
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, uuidParam(c.req.param("orderId")));
  const post = await db.brandPost.findFirst({
    where: { id: uuidParam(c.req.param("id")), account: { orderId: order.id } },
    include: { account: true },
  });
  if (!post) fail(404, "Publication introuvable");
  if (post.status !== "QUEUED" || !post.contentId) fail(409, "Seule une publication en file peut être déplacée");
  const s = await brandSettingsFor(db, post.account.country);
  if (!slotsFor(order.eveningWindow, s.windowStarts, s.eveningWindowStart, s.windowHours).includes(dto.slotHour)) {
    fail(400, "Cette heure n’est pas une fenêtre de publication");
  }
  const window = windowFor(dto.localDay, dto.slotHour, s.timeZone, s.windowHours);
  if (window.start.getTime() <= Date.now()) fail(400, "Cette fenêtre est déjà commencée");
  const { existing } = await queueInputs(db, order);
  const tz = new Map(existing.map((p) => [p.accountId, s.timeZone]));
  const city = placeOf(post.account);
  const problem = placementProblem(
    { id: post.id, accountId: post.accountId, contentId: post.contentId, variantId: post.variantId ?? "", city, localDay: dto.localDay, slotHour: dto.slotHour },
    existingOf(existing, tz),
    s.maxPostsPerDay,
  );
  if (problem) fail(409, problem, { code: "PLACEMENT" });
  try {
    const { count } = await db.brandPost.updateMany({
      where: { id: post.id, status: "QUEUED" },
      data: {
        localDay: dto.localDay,
        windowStart: window.start,
        windowEnd: window.end,
        city,
        dedupeKey: dedupeKeyOf(post.contentId, city, dto.localDay),
      },
    });
    if (!count) fail(409, "La publication a changé entre-temps, recharge le calendrier");
  } catch (e) {
    if (String(e).includes("Unique") || String(e).includes("UNIQUE")) fail(409, "Ce contenu part déjà le même jour sur un autre compte de cette ville");
    throw e;
  }
  return c.json({ ok: true, windowStart: window.start, windowEnd: window.end });
});

brandQueue.post("/:orderId/posts/:id/cancel", async (c) => {
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, uuidParam(c.req.param("orderId")));
  const post = await db.brandPost.findFirst({ where: { id: uuidParam(c.req.param("id")), account: { orderId: order.id } } });
  if (!post) fail(404, "Publication introuvable");
  if (post.status !== "QUEUED") fail(409, "Seule une publication en file peut être annulée");
  const done = await cancelQueued(c.env, { ids: [post.id] }, { userId: c.var.userId, ip: clientIp(c.req.raw) }, "Annulée par la marque");
  if (!done) fail(409, "La publication a changé entre-temps, recharge le calendrier");
  return c.json({ ok: true });
});

/** The accounts of the order, for the bulk actions: state, creator present, posts to come. */
brandQueue.get("/:orderId/accounts", async (c) => {
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, uuidParam(c.req.param("orderId")));
  const accounts = await db.brandAccount.findMany({ where: { orderId: order.id }, orderBy: [{ city: "asc" }, { createdAt: "asc" }] });
  const upcoming = await db.brandPost.groupBy({
    by: ["accountId"],
    where: { accountId: { in: accounts.map((a) => a.id) }, status: { in: ["QUEUED", "RELEASED", "LATE"] } },
    _count: { _all: true },
  });
  return c.json(
    accounts.map((a) => ({
      id: a.id,
      handle: a.handle,
      network: a.network,
      city: a.city,
      country: a.country,
      status: a.status,
      health: a.health,
      pauseReason: a.pauseReason,
      pausedByBrand: a.pauseReason === BRAND_PAUSE,
      hasCreator: !!a.creatorId,
      upcoming: upcoming.find((u) => u.accountId === a.id)?._count._all ?? 0,
    })),
  );
});



/**
 * Step 67: one action on many accounts. Each account answers on its own: one
 * that cannot (paused by the team, not active) does not stop the others.
 * Planning several accounts at once goes through /schedule with accountIds.
 */
brandQueue.post("/:orderId/accounts/bulk", async (c) => {
  const dto = await body<{ accountIds: string[]; action: "PAUSE" | "RESUME" | "CANCEL_UPCOMING" }>(c, {
    accountIds: { rules: [isArray, arrayMaxSize(500), each(isUuid)] },
    action: { rules: [isEnum(["PAUSE", "RESUME", "CANCEL_UPCOMING"])] },
  });
  const db = prismaFor(c.env);
  const order = await ownOrder(db, c.var.userId, uuidParam(c.req.param("orderId")));
  const accounts = await db.brandAccount.findMany({ where: { orderId: order.id, id: { in: dto.accountIds } } });
  const actor = { userId: c.var.userId, ip: clientIp(c.req.raw) };
  const results: { accountId: string; ok: boolean; message: string }[] = [];
  for (const id of dto.accountIds) {
    const a = accounts.find((x) => x.id === id);
    if (!a) {
      results.push({ accountId: id, ok: false, message: "Compte introuvable" });
      continue;
    }
    try {
      if (dto.action === "PAUSE") {
        if (a.status !== "ACTIVE") throw new Error("Seul un compte actif peut être mis en pause");
        const moved = await move(c.env, {
          machine: "BrandAccount",
          id: a.id,
          from: "ACTIVE",
          to: "PAUSED",
          actor,
          reason: BRAND_PAUSE,
          set: { pausedAt: new Date(), pauseReason: BRAND_PAUSE },
        });
        if (!moved) throw new Error("Le compte a changé entre-temps");
        const cancelled = await cancelQueued(c.env, { accountId: a.id }, actor, BRAND_PAUSE);
        results.push({ accountId: id, ok: true, message: cancelled ? `En pause, ${cancelled} publication(s) retirée(s) de la file` : "En pause" });
      } else if (dto.action === "RESUME") {
        if (a.status !== "PAUSED") throw new Error("Ce compte n’est pas en pause");
        if (a.pauseReason !== BRAND_PAUSE) throw new Error("Mis en pause par l’équipe Viewzo : elle seule peut le reprendre");
        const moved = await move(c.env, {
          machine: "BrandAccount",
          id: a.id,
          from: "PAUSED",
          to: "ACTIVE",
          actor,
          reason: "Repris par la marque",
          set: { pausedAt: null, pauseReason: null },
        });
        if (!moved) throw new Error("Le compte a changé entre-temps");
        results.push({ accountId: id, ok: true, message: "Repris : planifie ses prochaines publications" });
      } else {
        const cancelled = await cancelQueued(c.env, { accountId: a.id }, actor, "Annulée par la marque");
        results.push({ accountId: id, ok: true, message: `${cancelled} publication(s) retirée(s) de la file` });
      }
    } catch (e) {
      results.push({ accountId: id, ok: false, message: e instanceof Error ? e.message : "Erreur" });
    }
  }
  return c.json({ results });
});

// ---------------------------------------------------------------------------
// Creator: the posts of the day, guided publishing, replies (steps 68, 70)

export const creatorBrandPosts = new Hono<{ Bindings: Env; Variables: AuthVars }>();
creatorBrandPosts.use("*", requireAuth, requireModule(MODULE));

async function postFiles(env: Env, db: Db, keys: string[]) {
  const files = keys.length ? await db.campaignFile.findMany({ where: { id: { in: keys } } }) : [];
  return keys.flatMap((k) => {
    const f = files.find((x) => x.id === k);
    return f ? [fileView(env, f)] : [];
  });
}

/** Released and late posts first, then the next ones and those still open for replies. */
creatorBrandPosts.get("/", async (c) => {
  const db = prismaFor(c.env);
  const now = new Date();
  const creatorId = c.var.userId;
  const accounts = await db.brandAccount.findMany({ where: { creatorId }, select: { id: true } });
  const posts = await db.brandPost.findMany({
    where: {
      OR: [
        { creatorId, status: { in: ["RELEASED", "LATE"] } },
        { accountId: { in: accounts.map((a) => a.id) }, status: "QUEUED", windowStart: { lte: new Date(now.getTime() + 36 * HOUR) } },
        { creatorId, status: { in: ["PUBLISHED", "VERIFIED"] }, repliesUntil: { gt: now } },
      ],
    },
    include: {
      account: { select: { id: true, handle: true, network: true, city: true, country: true, order: { select: { brandName: true } } } },
      variant: { include: { content: true } },
    },
    orderBy: { windowStart: "asc" },
    take: 100,
  });
  const out = [];
  for (const p of posts) {
    const content = p.variant?.content;
    const own = parseList(p.variant?.fileKeys);
    const s = await brandSettingsFor(db, p.account.country);
    const rules = { remindAfterHours: s.whatsappReminderHours, reassignAfterHours: s.reassignHours };
    out.push({
      id: p.id,
      status: p.status,
      windowStart: p.windowStart,
      windowEnd: p.windowEnd,
      late: p.status === "LATE",
      canPublish: !!p.windowStart && !!p.windowEnd && canPublish({ status: p.status, windowStart: p.windowStart, windowEnd: p.windowEnd }, now, rules),
      reassignAt: p.windowEnd ? new Date(p.windowEnd.getTime() + s.reassignHours * HOUR) : null,
      publishedAt: p.publishedAt,
      repliesUntil: p.repliesUntil,
      replies: p.replies,
      account: { id: p.account.id, handle: p.account.handle, network: p.account.network, city: p.account.city, brand: p.account.order.brandName },
      content: content
        ? {
            title: content.title,
            caption: p.variant?.caption ?? content.caption,
            hook: p.variant?.hook ?? null,
            sound: content.sound,
            aiGenerated: content.aiGenerated,
            // The variant's own file, or the content's. Only once released.
            files: p.status === "QUEUED" ? [] : await postFiles(c.env, db, own.length ? own : parseList(content.fileKeys)),
          }
        : null,
    });
  }
  return c.json(out);
});

async function creatorPost(db: Db, creatorId: string, id: string) {
  const post = await db.brandPost.findFirst({
    where: { id, creatorId },
    include: { account: { include: { order: true } }, variant: { include: { content: true } } },
  });
  if (!post) fail(404, "Publication introuvable");
  return post;
}

/**
 * Step 68, the end of the guided publishing: link, screenshot of the published
 * post, and the boxes "contenu de marque" (and "étiquette IA" when the brand
 * marked the video as AI). Multipart: url, brandedContent, aiLabel, file,
 * capturedAt. The post becomes Publiée; the checks and the pay are phase 8.
 */
creatorBrandPosts.post("/:id/publish", requirePhone, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > MAX_PROOF_BYTES + 64 * 1024) fail(413, "Capture trop lourde : 8 Mo maximum");
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const { file, ...raw } = form as Record<string, unknown>;
  const input = check<{ url: string; brandedContent: boolean; aiLabel: boolean; capturedAt?: string }>(
    { ...raw, brandedContent: raw.brandedContent === "true", aiLabel: raw.aiLabel === "true" },
    {
      url: { rules: [isString, maxLength(500)] },
      brandedContent: { rules: [isBoolean] },
      aiLabel: { rules: [isBoolean] },
      capturedAt: { optional: true, rules: [isDateString] },
    },
  );
  const env = c.env;
  const db = prismaFor(env);
  const creatorId = c.var.userId;
  const post = await creatorPost(db, creatorId, id);
  const now = new Date();
  const s = await brandSettingsFor(db, post.account.country);
  if (!post.windowStart || !post.windowEnd) fail(409, "Publication sans fenêtre");
  if (!canPublish({ status: post.status, windowStart: post.windowStart, windowEnd: post.windowEnd }, now, {
    remindAfterHours: s.whatsappReminderHours,
    reassignAfterHours: s.reassignHours,
  })) {
    fail(409, post.status === "PUBLISHED" ? "Cette publication est déjà envoyée" : "Cette publication n’est plus ouverte", { code: "NOT_OPEN" });
  }
  const problem = proofProblem({
    network: post.account.network,
    handle: post.account.handle ?? "",
    url: input.url,
    brandedContent: input.brandedContent,
    aiLabel: input.aiLabel,
    aiVideo: post.variant?.content.aiGenerated ?? false,
  });
  if (problem) fail(400, problem, { code: "PROOF" });
  if (!(file instanceof File) || file.size === 0) fail(400, "Ajoute la capture de l’écran publié");
  if (file.size > MAX_PROOF_BYTES) fail(413, "Capture trop lourde : 8 Mo maximum");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImage(bytes);
  if (!type) fail(400, "Envoie une image JPEG, PNG ou WebP");
  const capturedAt = input.capturedAt ? new Date(input.capturedAt) : null;
  if (capturedAt && capturedAt.getTime() > now.getTime() + 5 * 60 * 1000) fail(400, "Date de capture dans le futur");
  if (capturedAt && capturedAt.getTime() < post.windowStart.getTime() - 5 * 60 * 1000) {
    fail(400, "Cette capture date d’avant la fenêtre de publication");
  }

  const key = `proofs/brand/${randomUUID()}.${type.ext}`;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await env.FILES.put(key, bytes, { httpMetadata: { contentType: type.mime } });
  const late = now.getTime() > post.windowEnd.getTime();
  const proofId = randomUUID();
  const deviceId = c.req.header("x-device-id")?.trim().slice(0, 100) || null;
  const ip = clientIp(c.req.raw) ?? null;
  const statements = [
    ...moveStatements(
      env,
      {
        machine: "BrandPost",
        id: post.id,
        from: post.status as "RELEASED" | "LATE",
        to: "PUBLISHED",
        actor: { userId: creatorId, ip: ip ?? undefined },
        set: {
          publishedAt: now,
          url: input.url.trim(),
          brandedFlag: input.brandedContent,
          aiLabelFlag: input.aiLabel,
          lateAt: late ? post.lateAt ?? post.windowEnd : null,
          lateMinutes: late ? Math.round((now.getTime() - post.windowEnd.getTime()) / 60000) : null,
          repliesUntil: repliesUntilFor(now, s.repliesHours),
        },
      },
      now,
    ),
  ];
  // The proofs only go in if the move did (same batch, after it).
  const ifPublished = [`EXISTS (SELECT 1 FROM "BrandPost" WHERE "id" = ? AND "status" = 'PUBLISHED' AND "publishedAt" = ?)`, [post.id, dbDate(now)]] as const;
  statements.push(
    insertStatement(
      env,
      "PostProof",
      { id: proofId, brandPostId: post.id, kind: "SCREENSHOT", fileKey: key, mimeType: type.mime, sizeBytes: bytes.length, sha256, capturedAt, deviceId, ip, uploadedAt: now },
      ifPublished[0],
      [...ifPublished[1]],
    ),
    insertStatement(
      env,
      "PostProof",
      { id: randomUUID(), brandPostId: post.id, kind: "LINK", url: input.url.trim(), deviceId, ip, uploadedAt: now },
      ifPublished[0],
      [...ifPublished[1]],
    ),
  );
  const [moved] = await env.DB.batch(statements);
  if (moved.meta.changes !== 1) {
    await env.FILES.delete(key);
    fail(409, "La publication a changé entre-temps, recharge la page");
  }
  await afterBrandPostPublished(env, post.id);
  return c.json({ ok: true, late, repliesUntil: repliesUntilFor(now, s.repliesHours) }, 201);
});

/** Step 70: three replies in the brand's voice to copy; Viewzo never answers by itself. */
creatorBrandPosts.post("/:id/replies/suggest", async (c) => {
  const dto = await body<{ comment: string }>(c, { comment: { rules: [isString, maxLength(1000)] } });
  if (!dto.comment.trim()) fail(400, "Colle le commentaire auquel tu veux répondre");
  const db = prismaFor(c.env);
  const post = await creatorPost(db, c.var.userId, uuidParam(c.req.param("id")));
  if (!canReply(post.publishedAt, post.repliesUntil, new Date())) fail(409, "La période de réponses de cette publication est finie");
  const voice = voiceOf(post.account.order);
  let aiText: string | null = null;
  // Each AI call costs money: 10 a minute per creator, then the stock replies.
  const limiter = c.env.CHECK_LIMIT;
  const allowed = !limiter || c.env.RATE_LIMITS === "off" || (await limiter.limit({ key: `brand-replies:${c.var.userId}` })).success;
  if (c.env.ANTHROPIC_API_KEY && allowed && (await aiAllowed(c.env, "brand-replies"))) {
    try {
      const client = new Anthropic({ apiKey: c.env.ANTHROPIC_API_KEY });
      // Short replies of 400 tokens at most: Haiku writes them for a fortieth of Opus's price.
      const model = c.env.BRAND_AI_MODEL ?? "claude-haiku-5-5";
      const message = await client.messages.create({
        model,
        max_tokens: 400,
        messages: [{ role: "user", content: replyPrompt(voice, dto.comment.trim()) }],
      });
      await recordAiUsage(c.env, "brand-replies", model, message.usage);
      const block = message.content.find((b) => b.type === "text");
      if (block && block.type === "text") aiText = block.text;
    } catch {
      // The stock replies stand in.
    }
  }
  // Where the replies come from stays on our side: the creator only sees suggestions.
  return c.json({ replies: pickReplies(voice, aiText) });
});

const MAX_REPLIES = 300;

/** The creator says they answered: counted for the brand's report. */
creatorBrandPosts.post("/:id/replies/done", async (c) => {
  const dto = await body<{ count?: number }>(c, { count: { optional: true, rules: [isInt, min(1), max(50)] } });
  const db = prismaFor(c.env);
  const post = await creatorPost(db, c.var.userId, uuidParam(c.req.param("id")));
  if (!canReply(post.publishedAt, post.repliesUntil, new Date())) fail(409, "La période de réponses de cette publication est finie");
  const add = Math.min(dto.count ?? 1, Math.max(0, MAX_REPLIES - post.replies));
  if (!add) return c.json({ replies: post.replies });
  // Capped, so the brand's report cannot be inflated without end.
  await db.brandPost.updateMany({ where: { id: post.id, replies: { lte: MAX_REPLIES - add } }, data: { replies: { increment: add } } });
  const updated = await db.brandPost.findUnique({ where: { id: post.id }, select: { replies: true } });
  return c.json({ replies: updated?.replies ?? post.replies });
});

// ---------------------------------------------------------------------------
// Team: late posts and accounts to give to another creator (step 69)

export const staffBrandQueue = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffBrandQueue.use("*", requireAuth);

staffBrandQueue.get("/", requireBrandPermission("read"), requireModule(MODULE), async (c) => {
  const db = prismaFor(c.env);
  const scope = countryScope(c.var.staff as StaffActor);
  const inScope = scope ? { country: { in: scope } } : {};
  const [late, orphans] = await Promise.all([
    db.brandPost.findMany({
      where: { status: "LATE", account: inScope },
      include: { account: { select: { id: true, handle: true, network: true, city: true, country: true, order: { select: { brandName: true } } } } },
      orderBy: { windowEnd: "asc" },
      take: 200,
    }),
    db.brandAccount.findMany({
      where: { creatorId: null, status: { in: ASSIGNABLE }, ...inScope },
      include: {
        order: { select: { brandName: true } },
        operators: { where: { endReason: "LATE" }, orderBy: { endedAt: "desc" }, take: 1, include: { creator: { select: { id: true, firstName: true } } } },
        posts: { where: TO_REQUEUE, select: { id: true } },
      },
      take: 200,
    }),
  ]);
  const creators = await db.user.findMany({
    where: { id: { in: late.map((p) => p.creatorId).filter((x): x is string => !!x) } },
    select: { id: true, firstName: true },
  });
  return c.json({
    late: late.map((p) => ({
      id: p.id,
      windowEnd: p.windowEnd,
      lateAt: p.lateAt,
      remindedWaAt: p.remindedWaAt,
      account: p.account,
      creator: creators.find((u) => u.id === p.creatorId) ?? null,
    })),
    toReassign: orphans.map((a) => ({
      id: a.id,
      handle: a.handle,
      network: a.network,
      city: a.city,
      country: a.country,
      brand: a.order.brandName,
      status: a.status,
      previousCreator: a.operators[0]?.creator ?? null,
      removedAt: a.operators[0]?.endedAt ?? null,
      postsToRedo: a.posts.length,
    })),
  });
});

/**
 * The team confirms the new creator of an account whose creator was removed
 * after 72 h late (my default; see the plan). The posts that were reassigned
 * go back in the queue in the next free windows.
 */
staffBrandQueue.post("/accounts/:id/assign", requireBrandPermission("reassign"), requireModule(MODULE), async (c) => {
  const dto = await body<{ creatorId: string; reason: string }>(c, {
    creatorId: { rules: [isUuid] },
    reason: { rules: [isString, maxLength(500)] },
  });
  if (!dto.reason.trim()) fail(400, "Écris la raison de ta décision", { code: "REASON_REQUIRED" });
  const db = prismaFor(c.env);
  const account = await db.brandAccount.findUnique({ where: { id: uuidParam(c.req.param("id")) }, include: { order: true } });
  if (!account) fail(404, "Compte introuvable");
  assertCountry(c.var.staff as StaffActor, account.country);
  if (!ASSIGNABLE.includes(account.status)) fail(409, "Ce compte n’est plus en service");
  if (account.creatorId) fail(409, "Ce compte a déjà un créateur");
  const creator = await db.user.findFirst({
    where: { id: dto.creatorId, deletedAt: null, profiles: { some: { type: "CREATOR" } } },
    select: { id: true },
  });
  if (!creator) fail(400, "Ce créateur n’existe pas ou n’a pas de profil créateur");
  const s = await brandSettingsFor(db, account.country);
  const held = await db.brandAccount.count({ where: { creatorId: creator.id, network: account.network, status: { notIn: ["REPLACED", "CLOSED", "RETURNED"] } } });
  if (held >= s.maxAccountsPerNetwork) fail(409, `Ce créateur tient déjà ${held} comptes marque sur ce réseau`);
  const brandAccounts = await db.brandAccount.count({ where: { creatorId: creator.id, orderId: account.orderId } });
  if (brandAccounts) fail(409, "Ce créateur tient déjà un compte de cette marque");
  const now = new Date();
  const actor = c.var.staff as never;
  const postPay = account.order.plan === "GROWTH" ? s.postPayGrowth : s.postPayTrial;
  const [taken] = await c.env.DB.batch([
    updateStatement(c.env, "BrandAccount", { creatorId: creator.id, updatedAt: now }, `"id" = ? AND "creatorId" IS NULL`, [account.id]),
    insertStatement(
      c.env,
      "BrandAccountOperator",
      { id: randomUUID(), accountId: account.id, creatorId: creator.id, creationPay: 0, warmupDayPay: 0, postPay, startedAt: now },
      `changes() = 1`,
    ),
    auditStatement(
      c.env,
      { actor, action: "brandaccount.reassigned", entity: "BrandAccount", entityId: account.id, before: { creatorId: null }, after: { creatorId: creator.id }, reason: dto.reason.trim() },
      { when: { sql: `EXISTS (SELECT 1 FROM "BrandAccount" WHERE "id" = ? AND "creatorId" = ?)`, params: [account.id, creator.id] } },
      now,
    ),
  ]);
  if (taken.meta.changes !== 1) fail(409, "Ce compte a déjà un créateur");
  const requeued = await requeueReassigned(c.env, account.id, now);
  await notify(c.env, creator.id, {
    type: "NEW_TASK",
    title: "Un compte marque t’est confié",
    body: `L’équipe Viewzo te confie @${account.handle ?? "compte"} (${account.order.brandName}). Tes publications apparaissent dans Comptes marque.`,
    link: "/publications-marque",
  });
  return c.json({ ok: true, requeued });
});

// Accounts the team can give to a new creator.
const ASSIGNABLE: BrandAccount["status"][] = ["ACTIVE", "PAUSED", "FRAGILE"];
// Taken from a removed creator, or missed while the service was down.
const WAITING_REASON = "Compte en attente d’un nouveau créateur";
const MISSED_REASON = "Fenêtre passée avant l’envoi, replacée dans la file";
/** Posts that go back in the queue once the account has a creator again. */
const TO_REQUEUE = {
  replacedById: null,
  OR: [{ status: "REASSIGNED" as const }, { status: "CANCELLED" as const, statusReason: { in: [WAITING_REASON, MISSED_REASON] } }],
};

/** Puts each reassigned post of the account back in the queue, in the next free window. */
export async function requeueReassigned(env: Env, accountId: string, now = new Date()) {
  const db = prismaFor(env);
  const account = await db.brandAccount.findUnique({ where: { id: accountId }, include: { order: true } });
  if (!account || account.status !== "ACTIVE" || !account.creatorId || account.order.status !== "ACTIVE") return 0;
  // Never a content the brand archived meanwhile.
  const todo = await db.brandPost.findMany({
    where: { accountId, ...TO_REQUEUE, variant: { content: { status: "APPROVED" } } },
    orderBy: { windowStart: "asc" },
  });
  if (!todo.length) return 0;
  const s = await brandSettingsFor(db, account.country);
  const slots = slotsFor(account.order.eveningWindow, s.windowStarts, s.eveningWindowStart, s.windowHours);
  const city = placeOf(account);
  const { existing } = await queueInputs(db, account.order);
  const tz = new Map(existing.map((p) => [p.accountId, s.timeZone]));
  const taken = existingOf(existing, tz);
  let done = 0;
  for (const old of todo) {
    if (!old.contentId) continue;
    const today = localDayOf(now, s.timeZone);
    let placed: { day: string; slot: number } | null = null;
    for (let d = 0; d < 14 && !placed; d++) {
      const day = addDays(today, d);
      for (const slot of slots) {
        if (windowFor(day, slot, s.timeZone, s.windowHours).start.getTime() <= now.getTime() + HOUR) continue;
        const candidate = { accountId, contentId: old.contentId, variantId: old.variantId ?? "", city, localDay: day, slotHour: slot };
        // The old post no longer holds a place (it was reassigned).
        if (!placementProblem(candidate, taken.filter((p) => p.id !== old.id), s.maxPostsPerDay)) {
          placed = { day, slot };
          break;
        }
      }
    }
    if (!placed) continue;
    const w = windowFor(placed.day, placed.slot, s.timeZone, s.windowHours);
    const id = randomUUID();
    try {
    await env.DB.batch([
      insertStatement(env, "BrandPost", {
        id,
        accountId,
        contentId: old.contentId,
        variantId: old.variantId,
        dedupeKey: dedupeKeyOf(old.contentId, city, placed.day),
        city,
        localDay: placed.day,
        status: "QUEUED",
        windowStart: w.start,
        windowEnd: w.end,
        replies: 0,
        views: 0,
        earned: 0,
        cost: 0,
        brandedFlag: false,
        aiLabelFlag: false,
        createdAt: now,
        updatedAt: now,
      }),
      updateStatement(env, "BrandPost", { replacedById: id }, `"id" = ? AND "replacedById" IS NULL`, [old.id]),
    ]);
    } catch (e) {
      // A plan took this place meanwhile: the job tries again next minute.
      if (String(e).includes("UNIQUE")) continue;
      throw e;
    }
    taken.push({ id, accountId, contentId: old.contentId, variantId: old.variantId ?? "", city, localDay: placed.day, slotHour: placed.slot });
    done++;
  }
  return done;
}

// ---------------------------------------------------------------------------
// Jobs, every minute (steps 64 and 69)

/**
 * Releases the posts whose window opened, then handles the late ones.
 * Safe to repeat or overlap: every change is a compare-and-set on the state
 * or on the reminder's own date.
 */
export async function brandQueueJobs(env: Env, now = new Date()) {
  const out = { released: 0, cancelled: 0, missed: 0, requeued: 0, late: 0, reminded: 0, reassigned: 0, failed: 0 };
  if (!(await isModuleEnabled(prismaFor(env), MODULE))) return out;
  const db = prismaFor(env);
  const note = notifier(env);
  const settings = new Map<string, Awaited<ReturnType<typeof brandSettingsFor>>>();
  const settingsOf = async (country: string) => {
    let s = settings.get(country);
    if (!s) settings.set(country, (s = await brandSettingsFor(db, country)));
    return s;
  };
  // One post that fails never holds up the others.
  const each = async <T extends { id: string }>(rows: T[], work: (row: T) => Promise<void>) => {
    for (const row of rows) {
      try {
        await work(row);
      } catch (e) {
        out.failed++;
        console.error(`brandQueueJobs: post ${row.id}`, e);
      }
    }
  };

  // Release: the account's creator of the moment gets it.
  const accountSelect = { id: true, country: true, creatorId: true, status: true, handle: true, order: { select: { brandName: true } } } as const;
  const due = await db.brandPost.findMany({
    where: { status: "QUEUED", windowStart: { lte: now } },
    include: { account: { select: accountSelect } },
    orderBy: { windowStart: "asc" },
    take: 300,
  });
  await each(due, async (p) => {
    // The whole window passed before the job saw it (service or module off):
    // nobody is blamed, it goes back in the queue.
    if (p.windowEnd && p.windowEnd.getTime() <= now.getTime()) {
      if (await move(env, { machine: "BrandPost", id: p.id, from: "QUEUED", to: "CANCELLED", actor: null, reason: MISSED_REASON, set: { dedupeKey: null, statusReason: MISSED_REASON } }, now)) out.missed++;
      return;
    }
    const open = p.account.status === "ACTIVE" && p.account.creatorId;
    if (!open) {
      const reason = p.account.creatorId ? "Compte pas actif à l’heure de la fenêtre" : "Compte sans créateur à l’heure de la fenêtre";
      if (await move(env, { machine: "BrandPost", id: p.id, from: "QUEUED", to: "CANCELLED", actor: null, reason, set: { dedupeKey: null, statusReason: reason } }, now)) out.cancelled++;
      return;
    }
    const moved = await move(env, { machine: "BrandPost", id: p.id, from: "QUEUED", to: "RELEASED", actor: null, set: { creatorId: p.account.creatorId, releasedAt: now } }, now);
    if (moved) {
      out.released++;
      const s = await settingsOf(p.account.country);
      await note.add(p.account.creatorId!, {
        type: "NEW_TASK",
        title: "Publication à faire maintenant",
        body: `@${p.account.handle ?? "compte"} (${p.account.order.brandName}) : la fenêtre est ouverte jusqu’à ${p.windowEnd ? fmtHour(p.windowEnd, s.timeZone) : "la fin de la fenêtre"}.`,
        link: `/publications-marque/${p.id}`,
      });
    }
  });

  // Back in the queue: posts of accounts that have a creator again, or missed windows.
  const waiting = await db.brandPost.findMany({
    where: { ...TO_REQUEUE, variant: { content: { status: "APPROVED" } }, account: { status: "ACTIVE", creatorId: { not: null }, order: { status: "ACTIVE" } } },
    select: { accountId: true },
    distinct: ["accountId"],
    take: 50,
  });
  await each(waiting.map((w) => ({ id: w.accountId })), async (a) => {
    out.requeued += await requeueReassigned(env, a.id, now);
  });

  // Late: end of window, second reminder, removal at 72 h. Three lists, oldest
  // first, so the posts already reminded never crowd out the newly ended ones.
  const lateInclude = { account: { select: accountSelect } } as const;
  const lists = await Promise.all([
    db.brandPost.findMany({ where: { status: "RELEASED", windowEnd: { lte: now } }, include: lateInclude, orderBy: { windowEnd: "asc" }, take: 200 }),
    db.brandPost.findMany({ where: { status: "LATE", remindedWaAt: null, windowEnd: { lte: new Date(now.getTime() - HOUR) } }, include: lateInclude, orderBy: { windowEnd: "asc" }, take: 200 }),
    db.brandPost.findMany({ where: { status: "LATE", remindedWaAt: { not: null }, windowEnd: { lte: new Date(now.getTime() - HOUR) } }, include: lateInclude, orderBy: { windowEnd: "asc" }, take: 200 }),
  ]);
  await each(lists.flat(), async (p) => {
    if (!p.windowEnd) return;
    const s = await settingsOf(p.account.country);
    const rules = { remindAfterHours: s.whatsappReminderHours, reassignAfterHours: s.reassignHours };
    const handle = `@${p.account.handle ?? "compte"}`;
    for (const action of lateActions({ status: p.status, windowEnd: p.windowEnd, remindedWaAt: p.remindedWaAt }, now, rules)) {
      if (action === "MARK_LATE") {
        if (await move(env, { machine: "BrandPost", id: p.id, from: "RELEASED", to: "LATE", actor: null, reason: "Fenêtre passée sans preuve", set: { lateAt: now, remindedAt: now } }, now)) {
          out.late++;
          if (p.creatorId) {
            await note.add(p.creatorId, {
              type: "PROOF_REMINDER",
              title: "Publication en retard",
              body: `${handle} : la fenêtre est passée. Publie dès que possible, elle sera payée à moitié prix.`,
              link: `/publications-marque/${p.id}`,
            });
          }
        }
      } else if (action === "REMIND_24H") {
        // WhatsApp later: today the app and e-mail (my default; see the plan).
        const { count } = await db.brandPost.updateMany({ where: { id: p.id, status: "LATE", remindedWaAt: null }, data: { remindedWaAt: now } });
        if (count && p.creatorId) {
          out.reminded++;
          await note.add(p.creatorId, {
            type: "PROOF_REMINDER",
            title: "Dernier rappel avant de perdre le compte",
            body: `${handle} attend sa publication depuis ${s.whatsappReminderHours} h. Sans publication ${s.reassignHours} h après la fenêtre, le compte est confié à un autre créateur.`,
            link: `/publications-marque/${p.id}`,
          });
        }
      } else if (action === "FLAG_REASSIGN") {
        await flagReassign(env, p, s, handle, now, out);
      }
    }
  });
  await note.flush();
  return out;
}

/**
 * 72 h late: the post goes back in the queue. When its creator still holds the
 * account, they lose it, and their other open posts there wait for the new
 * creator. When the account already has a new creator, only this post moves.
 */
async function flagReassign(
  env: Env,
  p: BrandPost & { account: { id: string; creatorId: string | null; handle: string | null; order: { brandName: string } } },
  s: Awaited<ReturnType<typeof brandSettingsFor>>,
  handle: string,
  now: Date,
  out: { reassigned: number },
) {
  const db = prismaFor(env);
  const reason = `Pas publiée ${s.reassignHours} h après la fenêtre`;
  const statements = [...moveStatements(env, { machine: "BrandPost", id: p.id, from: "LATE", to: "REASSIGNED", actor: null, reason, set: { dedupeKey: null, statusReason: reason } }, now)];
  const removing = !!p.creatorId && p.account.creatorId === p.creatorId;
  if (removing) {
    const wasReassigned = `EXISTS (SELECT 1 FROM "BrandPost" WHERE "id" = ? AND "status" = 'REASSIGNED')`;
    statements.push(
      updateStatement(env, "BrandAccountOperator", { endedAt: now, endReason: "LATE", endNote: reason }, `"accountId" = ? AND "creatorId" = ? AND "endedAt" IS NULL AND ${wasReassigned}`, [p.account.id, p.creatorId, p.id]),
      updateStatement(env, "BrandAccount", { creatorId: null, updatedAt: now }, `"id" = ? AND "creatorId" = ? AND ${wasReassigned}`, [p.account.id, p.creatorId, p.id]),
    );
  }
  const results = await env.DB.batch(statements);
  if (results[0].meta.changes !== 1) return;
  out.reassigned++;
  const removed = removing && results[results.length - 1].meta.changes === 1;
  if (!removed) return; // the job re-queues it for the account's current creator
  // Queued posts and the removed creator's other open posts wait for the new creator.
  await cancelQueued(env, { accountId: p.account.id }, null, WAITING_REASON);
  const others = await db.brandPost.findMany({ where: { accountId: p.account.id, creatorId: p.creatorId, status: { in: ["RELEASED", "LATE"] } }, select: { id: true, status: true } });
  for (const o of others) {
    await move(env, { machine: "BrandPost", id: o.id, from: o.status, to: "CANCELLED", actor: null, reason: WAITING_REASON, set: { dedupeKey: null, statusReason: WAITING_REASON } }, now);
  }
  await notify(env, p.creatorId!, {
    type: "ACCOUNT_REVIEWED",
    title: "Compte marque retiré",
    body: `${handle} t’a été retiré : la publication n’a pas été faite ${s.reassignHours} h après sa fenêtre.`,
    link: "/publications-marque",
  });
  const team = await db.user.findMany({
    where: { role: "STAFF", staffRole: { in: ["SUPER_ADMIN", "COUNTRY_MANAGER", "MODERATOR"] }, deletedAt: null },
    select: { id: true },
  });
  await notifyMany(env, team.map((u) => u.id), {
    type: "TEAM_MESSAGE",
    title: "Compte marque à réattribuer",
    body: `${handle} (${p.account.order.brandName}) n’a plus de créateur après ${s.reassignHours} h de retard.`,
    link: "/staff/comptes-marque/retards",
  });
}

/** The hour (0-23) of a moment in a time zone. */
function localHourOf(d: Date, timeZone: string) {
  const h = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(d);
  return Number(h) % 24;
}

/** "14 h 00", in the account's time zone. */
const fmtHour = (d: Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (type: string) => parts.find((x) => x.type === type)?.value ?? "00";
  return `${get("hour")} h ${get("minute")}`;
};

export { EVENING_SLOT };
