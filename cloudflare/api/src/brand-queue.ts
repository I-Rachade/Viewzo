import type { SocialNetwork } from "./generated/prisma/client";
import { linkMatchesNetwork } from "./risk";

// Comptes Marque, phase 7: the rules of the publishing queue, kept pure so
// each one is tested on its own (test/brand-queue.test.ts). The routes and
// the jobs (module COMPTES_MARQUE) only read the database, call these and
// write the result.
//
//   windows      8 h, 11 h, 14 h, 17 h (and 20 h if the brand wants it),
//                3 hours each, at the local time of the account's country
//   rhythm       3 posts a day at most per account
//   no double    never the same content on two accounts of one city the same
//                day, all variants counted as one video; the database holds a
//                unique (content, city, local day) as a second guard
//   variants     the account's language first, then the least used one
//   late         end of window: late; +24 h: second reminder; +72 h: the
//                team reassigns the account (back-office)

export const DEFAULT_SLOTS = [8, 11, 14, 17] as const;
export const EVENING_SLOT = 20;
export const FIRST_SLOT = 6;
export const WINDOW_HOURS = 3;
export const MAX_POSTS_PER_DAY = 3;
export const REPLIES_HOURS = 48;
export const MAX_CAPTION = 2200;

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const LOCAL_DAY = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Time zones

/** Offset of a time zone at an instant, in ms (UTC+1 gives 3 600 000). */
export function zoneOffsetMs(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** "2027-01-04" at 14 h in a time zone, as an instant. */
export function localToUtc(localDay: string, hour: number, timeZone: string) {
  if (!LOCAL_DAY.test(localDay)) throw new Error(`Jour local invalide : ${localDay}`);
  const [y, m, d] = localDay.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour);
  // Twice, so a change of offset between the guess and the answer is caught.
  let utc = guess - zoneOffsetMs(new Date(guess), timeZone);
  utc = guess - zoneOffsetMs(new Date(utc), timeZone);
  return new Date(utc);
}

/** The local calendar day of an instant: "2027-01-04". */
export function localDayOf(instant: Date, timeZone: string) {
  return new Date(instant.getTime() + zoneOffsetMs(instant, timeZone)).toISOString().slice(0, 10);
}

export function addDays(localDay: string, days: number) {
  return new Date(Date.parse(`${localDay}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 0 for Sunday, as Date.getUTCDay. */
export const weekdayOf = (localDay: string) => new Date(`${localDay}T00:00:00Z`).getUTCDay();

export function windowFor(localDay: string, slotHour: number, timeZone: string, hours = WINDOW_HOURS) {
  const start = localToUtc(localDay, slotHour, timeZone);
  return { start, end: new Date(start.getTime() + hours * HOUR_MS) };
}

/**
 * The slots an account may use: the country's (8 h, 11 h, 14 h, 17 h by
 * default), plus the evening one if the brand turned it on. From 6 h, and
 * ending by midnight: never a window across two days or in a summer-time gap.
 */
export function slotsFor(
  evening: boolean,
  allowed: readonly number[] = DEFAULT_SLOTS,
  eveningStart: number = EVENING_SLOT,
  hours = WINDOW_HOURS,
) {
  const fits = (h: number) => Number.isInteger(h) && h >= FIRST_SLOT && h + hours <= 24;
  const slots = new Set(allowed.filter(fits));
  if (evening && fits(eveningStart)) slots.add(eveningStart);
  return [...slots].sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// What may enter the queue

/** BrandContentStatus: only APPROVED leaves. */
export type DraftStatus = "DRAFT" | "TO_VALIDATE" | "APPROVED" | "REJECTED" | "ARCHIVED";

export interface QueueVariant {
  id: string;
  /** Null: fits every language. */
  language: string | null;
  status: DraftStatus;
}

export interface QueueContent {
  id: string;
  status: DraftStatus;
  variants: QueueVariant[];
}

/** Only a validated content, through one of its validated variants: nothing leaves without the brand's yes. */
export function schedulableVariants(content: QueueContent) {
  return content.status === "APPROVED" ? content.variants.filter((v) => v.status === "APPROVED") : [];
}

// ---------------------------------------------------------------------------
// Spreading contents over accounts

export interface QueueAccount {
  id: string;
  /** Lowercased city key: two accounts of one city never post one content the same day. */
  city: string;
  language: string;
  timeZone: string;
  /** Posts a day the brand asked for; capped by maxPerDay. */
  perDay: number;
  slots: number[];
  windowHours?: number;
  /** Weekdays to post on, 0 for Sunday; all when left out. */
  weekdays?: number[];
}

export interface QueuedPost {
  accountId: string;
  contentId: string;
  variantId: string;
  city: string;
  localDay: string;
  slotHour: number;
  windowStart: Date;
  windowEnd: Date;
}

/** A post already in the queue (not cancelled): it counts for every rule. */
export type ExistingPost = Pick<QueuedPost, "accountId" | "contentId" | "variantId" | "city" | "localDay" | "slotHour"> & {
  /** Set for a post already saved: a post being moved is not compared with its old place. */
  id?: string;
};

export interface PlanInput {
  accounts: QueueAccount[];
  contents: QueueContent[];
  /** First local day to plan, in each account's own time zone. */
  fromDay: string;
  days: number;
  existing?: ExistingPost[];
  maxPerDay?: number;
  /** Windows that have started by then are skipped. */
  now: Date;
}

export interface Shortage {
  accountId: string;
  localDay: string;
  missing: number;
}

/** "Lomé " and "lomé" are one city. */
export const cityKey = (city: string) => city.trim().toLowerCase();
const cityDayKey = (contentId: string, city: string, day: string) => `${contentId}|${cityKey(city)}|${day}`;
const whole = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);
const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);

/**
 * Plans the posts of the given days. Deterministic: same input, same plan.
 * Never two posts of one content in one city on one day, never one content
 * twice on one account, never more than maxPerDay a day on an account. When
 * contents run out, the gap is reported instead of filled with a double.
 */
export function planQueue(input: PlanInput) {
  const maxPerDay = Math.min(whole(input.maxPerDay ?? MAX_POSTS_PER_DAY), MAX_POSTS_PER_DAY);
  const contents = input.contents
    .map((c) => ({ id: c.id, variants: schedulableVariants(c) }))
    .filter((c) => c.variants.length)
    .sort((a, b) => a.id.localeCompare(b.id));
  const accounts = [...input.accounts].sort((a, b) => a.id.localeCompare(b.id));

  const takenCityDay = new Set<string>();
  const onAccount = new Set<string>();
  const perAccountDay = new Map<string, number>();
  const slotTaken = new Set<string>();
  const contentUse = new Map<string, number>();
  const variantUse = new Map<string, number>();
  const record = (p: ExistingPost) => {
    takenCityDay.add(cityDayKey(p.contentId, p.city, p.localDay));
    onAccount.add(`${p.accountId}|${p.contentId}`);
    bump(perAccountDay, `${p.accountId}|${p.localDay}`);
    slotTaken.add(`${p.accountId}|${p.localDay}|${p.slotHour}`);
    bump(contentUse, p.contentId);
    bump(variantUse, p.variantId);
  };
  for (const p of input.existing ?? []) record(p);

  const posts: QueuedPost[] = [];
  const shortages: Shortage[] = [];

  for (let d = 0; d < input.days; d++) {
    const day = addDays(input.fromDay, d);
    for (const account of accounts) {
      if (account.weekdays && !account.weekdays.includes(weekdayOf(day))) continue;
      const hours = account.windowHours ?? WINDOW_HOURS;
      const slots = slotsFor(false, account.slots, EVENING_SLOT, hours)
        .filter((h) => !slotTaken.has(`${account.id}|${day}|${h}`))
        .filter((h) => windowFor(day, h, account.timeZone, hours).start.getTime() > input.now.getTime())
        .sort((a, b) => a - b);
      const want = Math.min(whole(account.perDay), maxPerDay) - (perAccountDay.get(`${account.id}|${day}`) ?? 0);
      let missing = 0;
      for (let n = 0; n < want; n++) {
        const slotHour = slots.shift();
        if (slotHour === undefined) break; // the day is over or full: not a lack of content
        const content = contents
          .filter((c) => !takenCityDay.has(cityDayKey(c.id, account.city, day)))
          .filter((c) => !onAccount.has(`${account.id}|${c.id}`))
          // A variant in another language never goes to this account.
          .filter((c) => c.variants.some((v) => !v.language || v.language === account.language))
          .sort((a, b) => (contentUse.get(a.id) ?? 0) - (contentUse.get(b.id) ?? 0))[0];
        if (!content) {
          // The window just taken counts, the ones already past do not.
          missing = Math.min(want - n, slots.length + 1);
          break;
        }
        const own = content.variants.filter((v) => v.language === account.language);
        // A variant without a language fits all; the account's own comes first.
        const variant = (own.length ? own : content.variants.filter((v) => !v.language))
          .slice()
          .sort((a, b) => (variantUse.get(a.id) ?? 0) - (variantUse.get(b.id) ?? 0) || a.id.localeCompare(b.id))[0];
        const { start, end } = windowFor(day, slotHour, account.timeZone, hours);
        const post: QueuedPost = {
          accountId: account.id,
          contentId: content.id,
          variantId: variant.id,
          city: cityKey(account.city),
          localDay: day,
          slotHour,
          windowStart: start,
          windowEnd: end,
        };
        record(post);
        posts.push(post);
      }
      if (missing) shortages.push({ accountId: account.id, localDay: day, missing });
    }
  }
  return { posts, shortages };
}

/** Second guard, for a post added by hand: the same rules as planQueue. */
export function placementProblem(post: ExistingPost, existing: ExistingPost[], maxPerDay = MAX_POSTS_PER_DAY) {
  const others = existing.filter((p) => !(post.id && p.id === post.id));
  const max = Math.min(whole(maxPerDay), MAX_POSTS_PER_DAY);
  if (
    others.some(
      (p) =>
        p.accountId !== post.accountId &&
        p.contentId === post.contentId &&
        cityKey(p.city) === cityKey(post.city) &&
        p.localDay === post.localDay,
    )
  ) {
    return "Ce contenu part déjà le même jour sur un autre compte de cette ville";
  }
  if (others.some((p) => p.accountId === post.accountId && p.contentId === post.contentId)) {
    return "Ce contenu est déjà prévu sur ce compte";
  }
  if (others.some((p) => p.accountId === post.accountId && p.localDay === post.localDay && p.slotHour === post.slotHour)) {
    return "Ce compte a déjà une publication dans cette fenêtre";
  }
  if (others.filter((p) => p.accountId === post.accountId && p.localDay === post.localDay).length >= max) {
    return `${max} publications par jour au plus sur un compte`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Release and lateness

/** The BrandPostStatus values the queue deals with. */
export type PostState = "DRAFT" | "TO_VALIDATE" | "QUEUED" | "RELEASED" | "LATE" | "PUBLISHED" | "REASSIGNED" | "CANCELLED" | string;

/** Hours after the end of the window, from the country's settings. */
export interface LateRules {
  remindAfterHours: number;
  reassignAfterHours: number;
}
export const DEFAULT_LATE_RULES: LateRules = { remindAfterHours: 24, reassignAfterHours: 72 };

/** A queued post goes to the creator at the start of its window. */
export const isDueForRelease = (p: { status: PostState; windowStart: Date }, now: Date) =>
  p.status === "QUEUED" && p.windowStart.getTime() <= now.getTime();

export interface LateInput {
  status: PostState;
  windowEnd: Date;
  /** Second reminder sent (BrandPost.remindedWaAt). */
  remindedWaAt?: Date | null;
}

export type LateAction = "MARK_LATE" | "REMIND_24H" | "FLAG_REASSIGN";

/**
 * What the every-minute job must do for one post. Each action carries its own
 * "already done" mark, so a run that repeats or overlaps does nothing twice.
 */
export function lateActions(p: LateInput, now: Date, rules: LateRules = DEFAULT_LATE_RULES): LateAction[] {
  if (p.status !== "RELEASED" && p.status !== "LATE") return [];
  const over = now.getTime() - p.windowEnd.getTime();
  if (over < 0) return [];
  const actions: LateAction[] = [];
  // Late, then reassigned: each is a change of state, done once by its compare-and-set.
  if (p.status === "RELEASED") actions.push("MARK_LATE");
  const reassign = over >= rules.reassignAfterHours * HOUR_MS;
  if (over >= rules.remindAfterHours * HOUR_MS && !p.remindedWaAt && !reassign) actions.push("REMIND_24H");
  if (reassign) actions.push("FLAG_REASSIGN");
  return actions;
}

/** A late post can still be published (paid half in phase 8) until the account is reassigned. */
export function canPublish(
  p: { status: PostState; windowStart: Date; windowEnd: Date },
  now: Date,
  rules: LateRules = DEFAULT_LATE_RULES,
) {
  if (p.status !== "RELEASED" && p.status !== "LATE") return false;
  if (now.getTime() < p.windowStart.getTime()) return false;
  return now.getTime() - p.windowEnd.getTime() < rules.reassignAfterHours * HOUR_MS;
}

export const publishedOnTime = (windowEnd: Date, publishedAt: Date) => publishedAt.getTime() <= windowEnd.getTime();

// ---------------------------------------------------------------------------
// Guided publishing: the proof

export interface ProofInput {
  network: SocialNetwork;
  handle: string;
  url: string;
  brandedContent: boolean;
  aiLabel: boolean;
  aiVideo: boolean;
}

/** Why a proof is refused, or null. Step 3 of the guided publishing is not optional. */
export function proofProblem(p: ProofInput) {
  const url = p.url.trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "Ce lien n’est pas valide : copie-le depuis le bouton Partager";
  }
  if (parsed.protocol !== "https:") return "Le lien doit commencer par https://";
  if (!linkMatchesNetwork(p.network, parsed.href)) return "Ce lien n’est pas une publication de ce réseau";
  let path = parsed.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep it encoded: the check below then only refuses a clear mismatch.
  }
  const named = /\/@([\p{L}\p{N}._-]+)/u.exec(path)?.[1];
  const handle = p.handle.trim().replace(/^@/, "");
  if (named && named.toLowerCase() !== handle.toLowerCase()) {
    return `Ce lien vient de @${named}, pas du compte @${handle}`;
  }
  if (!p.brandedContent) return "Active « contenu de marque » sur la publication, puis coche la case";
  if (p.aiVideo && !p.aiLabel) return "Cette vidéo est générée par IA : active l’étiquette IA, puis coche la case";
  return null;
}

// ---------------------------------------------------------------------------
// Replies to comments

export interface BrandVoice {
  brand: string;
  tone?: string;
  avoid?: string[];
  stockReplies?: string[];
}

/** Until BrandPost.repliesUntil, set at publication from the country's repliesHours. */
export const canReply = (publishedAt: Date | null, repliesUntil: Date | null, now: Date) =>
  !!publishedAt && !!repliesUntil && now.getTime() >= publishedAt.getTime() && now.getTime() < repliesUntil.getTime();

export const repliesUntilFor = (publishedAt: Date, hours = REPLIES_HOURS) => new Date(publishedAt.getTime() + hours * HOUR_MS);

/** The question put to the AI: three short replies, in the brand's voice, never sent by Viewzo itself. */
export function replyPrompt(voice: BrandVoice, comment: string) {
  const lines = [
    `Tu aides un créateur qui tient un compte partenaire de la marque « ${voice.brand} ».`,
    "Propose exactement 3 réponses courtes (une phrase ou deux) au commentaire ci-dessous, dans la langue du commentaire.",
    "Chaque réponse sur une ligne, sans numéro ni guillemets.",
    "Reste honnête : n’invente ni prix, ni promotion, ni promesse, et ne demande jamais de j’aime ou d’abonnement.",
  ];
  if (voice.tone) lines.push(`Ton de la marque : ${voice.tone}.`);
  if (voice.avoid?.length) lines.push(`Mots à éviter : ${voice.avoid.join(", ")}.`);
  lines.push("", "Commentaire :", comment.slice(0, 1000));
  return lines.join("\n");
}

/** The AI's answer as three replies; the stock replies fill what is missing, or stand in without a key. */
export function pickReplies(voice: BrandVoice, aiText: string | null) {
  const avoid = (voice.avoid ?? []).map((w) => w.trim().toLowerCase()).filter(Boolean);
  // Whole words only: avoiding "art" keeps "partenaire".
  const allowed = (line: string) =>
    !avoid.some((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "iu").test(line));
  const fromAi = (aiText ?? "")
    .split("\n")
    .map((l) =>
      l
        .replace(/[*_]/g, "")
        .replace(/^\s*(?:[-•]|\d+[.)])\s*/, "")
        .replace(/^["«“]\s*|\s*["»”]$/g, "")
        .trim(),
    )
    // "Voici 3 réponses :" is the AI talking, not a reply.
    .filter((l) => l.length > 0 && l.length <= 500 && !/:$/.test(l));
  const fallback = `Merci pour ton message ! L’équipe ${voice.brand} te répond vite.`;
  let stock = (voice.stockReplies ?? []).map((l) => l.trim()).filter((l) => l && allowed(l));
  if (!stock.length) stock = [fallback];
  return [...new Set([...fromAi.filter(allowed), ...stock])].slice(0, 3);
}
