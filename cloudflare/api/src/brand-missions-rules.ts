import type { BrandSettings } from "./brand-settings";

// Comptes Marque, creator side (phase 6, steps 51 to 59): who may take a
// mission, where a warm-up stands, what is owed. Pure functions; the routes
// are in brand-missions.ts.

/** The rules of one country, taken from its Comptes Marque settings. */
export interface MissionRules {
  creationPay: number;
  warmupDayPay: number;
  warmupDays: number;
  sessionsPerDay: number;
  sessionMinutes: number;
  proofDays: number[];
  minLevel: number;
  minValidationPct: number;
  /** Judged posts needed behind the rate, so 1 out of 1 is not 100 %. */
  minJudgedPosts: number;
  maxAccountsPerNetwork: number;
  minWhatsAppContacts: number;
  videoMaxSeconds: number;
  /** Missed days in a row that send the account to the team. */
  missedDaysForReview: number;
}

export function missionRules(s: BrandSettings): MissionRules {
  return {
    creationPay: s.creationPay,
    warmupDayPay: s.warmupDayPay,
    warmupDays: s.warmupDays,
    sessionsPerDay: s.warmupSessionsPerDay,
    sessionMinutes: s.warmupSessionMinutes,
    proofDays: s.warmupProofDays,
    minLevel: s.minLevel,
    minValidationPct: s.minValidationPct,
    minJudgedPosts: s.minJudgedPosts,
    maxAccountsPerNetwork: s.maxAccountsPerNetwork,
    minWhatsAppContacts: s.minWhatsAppContacts,
    videoMaxSeconds: s.warmupVideoMaxSeconds,
    missedDaysForReview: 2,
  };
}

/** What the creator earns for one account: creation plus every warm-up day. */
export const missionPay = (r: Pick<MissionRules, "creationPay" | "warmupDayPay" | "warmupDays">) => ({
  creation: r.creationPay,
  warmupDay: r.warmupDayPay,
  warmupDays: r.warmupDays,
  total: r.creationPay + r.warmupDayPay * r.warmupDays,
});

// --- Eligibility (steps 52 and 53) -------------------------------------------

/** What the server knows about a creator when the missions are listed. */
export interface CreatorFacts {
  userId: string;
  level: number;
  phoneVerified: boolean;
  validatedPosts: number;
  rejectedPosts: number;
  /** "Tenir un compte de marque" ticked in the skills form. */
  hasSkill: boolean;
  country: string;
  cities: string[];
  /** Brand accounts held or being opened, by network. */
  accountsByNetwork: Record<string, number>;
  /** Orders (brands) the creator already holds an account for. */
  orderIds: string[];
  /** Contacts of the creator's eligible WhatsApp Statut account, if any. */
  whatsappContacts: number | null;
}

export interface MissionFacts {
  orderId: string;
  /** The advertiser of the order: nobody runs their own brand. */
  advertiserId: string;
  network: string;
  country: string;
  city: string | null;
}

export type Ineligible =
  "OWN_BRAND" | "LEVEL" | "PHONE" | "SKILL" | "HISTORY" | "VALIDATION_RATE" | "WHATSAPP_CONTACTS" | "COUNTRY" | "CITY" | "NETWORK_CAP" | "SAME_BRAND";

/** The sentence under a mission the creator cannot take. */
export function ineligibleText(reason: Ineligible, r: MissionRules) {
  switch (reason) {
    case "OWN_BRAND":
      return "Tu ne peux pas tenir un compte de ta propre marque.";
    case "LEVEL":
      return `Il te faut le niveau ${r.minLevel} : vérifie ton identité.`;
    case "PHONE":
      return "Vérifie ton numéro de téléphone.";
    case "SKILL":
      return "Coche « Tenir un compte de marque » dans tes compétences.";
    case "HISTORY":
      return `Il te faut au moins ${r.minJudgedPosts} publications jugées sur Viewzo.`;
    case "VALIDATION_RATE":
      return `Il te faut au moins ${r.minValidationPct} % de publications validées.`;
    case "WHATSAPP_CONTACTS":
      return `Il te faut un compte WhatsApp Statut vérifié avec au moins ${r.minWhatsAppContacts} contacts.`;
    case "COUNTRY":
      return "Cette mission est pour un autre pays.";
    case "CITY":
      return "Cette mission est pour une autre ville.";
    case "NETWORK_CAP":
      return `Tu tiens déjà ${r.maxAccountsPerNetwork} comptes marque sur ce réseau.`;
    case "SAME_BRAND":
      return "Tu tiens déjà un compte pour cette marque.";
  }
}

const sameCity = (a: string, b: string) => a.trim().toLocaleLowerCase("fr") === b.trim().toLocaleLowerCase("fr");

/**
 * Every reason the creator cannot take the mission; empty means they can.
 * WhatsApp Statut missions open to small creators: the contact list replaces
 * the campaign history (step 52). Level and phone stay required everywhere.
 */
export function ineligibleReasons(c: CreatorFacts, m: MissionFacts, r: MissionRules): Ineligible[] {
  const out: Ineligible[] = [];
  if (c.userId === m.advertiserId) out.push("OWN_BRAND");
  if (c.level < r.minLevel) out.push("LEVEL");
  if (!c.phoneVerified) out.push("PHONE");
  if (!c.hasSkill) out.push("SKILL");
  if (m.network === "WHATSAPP_STATUS") {
    if ((c.whatsappContacts ?? 0) < r.minWhatsAppContacts) out.push("WHATSAPP_CONTACTS");
  } else {
    const judged = c.validatedPosts + c.rejectedPosts;
    if (judged < r.minJudgedPosts) out.push("HISTORY");
    else if (c.validatedPosts * 100 < r.minValidationPct * judged) out.push("VALIDATION_RATE");
  }
  if (c.country !== m.country) out.push("COUNTRY");
  else if (m.city && !c.cities.some((own) => sameCity(own, m.city!))) out.push("CITY");
  if ((c.accountsByNetwork[m.network] ?? 0) >= r.maxAccountsPerNetwork) out.push("NETWORK_CAP");
  if (c.orderIds.includes(m.orderId)) out.push("SAME_BRAND");
  return out;
}

// --- Guided creation (step 55) -------------------------------------------------

/** Longest bio each network accepts, in characters. */
export const BIO_LIMITS: Record<string, number> = {
  TIKTOK: 80,
  INSTAGRAM: 150,
  FACEBOOK: 101,
};

/**
 * The bio to paste: the brand's text, the partner mention and the VZ code.
 * The mention and the code are never cut; the brand's text is shortened.
 */
export function partnerBio(network: string, brandBio: string | null | undefined, brandName: string, code: string) {
  const tail = `Partenaire de ${brandName} · ${code}`;
  const text = (brandBio ?? "").trim().replace(/\s+/g, " ");
  if (!text) return tail;
  const full = `${text} · ${tail}`;
  const limit = BIO_LIMITS[network];
  if (!limit || [...full].length <= limit) return full;
  const room = limit - [...tail].length - 3;
  if (room < 4) return tail;
  return `${[...text]
    .slice(0, room - 1)
    .join("")
    .trimEnd()}… · ${tail}`;
}

export interface GuidedStep {
  key: "EMAIL" | "CREATE" | "BIO" | "PHOTO" | "LINK";
  title: string;
  body: string;
  copy?: string;
}

/**
 * The five steps to open the account. It belongs to the brand from the first
 * minute (accounts cannot be transferred): the creator opens and runs it on
 * the brand's behalf, signed in with the address Viewzo gives.
 */
export function guidedSteps(a: {
  brandName: string;
  username: string | null;
  displayName: string | null;
  bio: string;
  loginEmail: string;
  /** The brand's own phone, when it gave its own sign-in (contract, article 2). */
  loginPhone?: string | null;
}): GuidedStep[] {
  return [
    {
      key: "EMAIL",
      title: a.loginPhone ? `Utilise l’e-mail de ${a.brandName}` : "Utilise l’adresse Viewzo",
      body: a.loginPhone
        ? `Ouvre le compte avec cet e-mail et le téléphone ${a.loginPhone}, jamais les tiens. ${a.brandName} les contrôle : demande-lui le code de vérification. Le compte est le sien dès sa création : tu le tiens pour elle.`
        : `Ouvre le compte avec cette adresse, jamais la tienne. Le compte est celui de ${a.brandName} dès sa création : tu le tiens pour elle.`,
      copy: a.loginEmail,
    },
    {
      key: "CREATE",
      title: "Crée le compte",
      body: `Prends le nom d’utilisateur et le nom affiché choisis par ${a.brandName}. Ne le relie pas à tes comptes personnels.`,
      ...(a.username ? { copy: a.username } : {}),
    },
    {
      key: "BIO",
      title: "Colle la bio",
      body: "Elle contient la mention partenaire et le code VZ : ne les modifie pas.",
      copy: a.bio,
    },
    {
      key: "PHOTO",
      title: "Mets la photo de profil",
      body: `Télécharge la photo fournie par ${a.brandName} et mets-la en photo de profil.`,
    },
    {
      key: "LINK",
      title: "Envoie le lien du compte",
      body: "Colle le lien du profil : l’équipe vérifie le nom, la bio et le code VZ, puis l’échauffement commence.",
    },
  ];
}

// --- Warm-up (step 56) ---------------------------------------------------------

export interface SessionFact {
  /** Local date in the account's country, YYYY-MM-DD. */
  date: string;
  minutes: number | null;
  /** STARTED, SUBMITTED, VALIDATED or REJECTED. */
  status: string;
  /** Warm-up day the session was started for. */
  day: number;
  hasFeed: boolean;
  hasVideo: boolean;
}

export type DayStatus = "DONE" | "MISSED" | "IN_PROGRESS";

export interface WarmupProgress {
  days: {
    date: string;
    status: DayStatus;
    warmupDay?: number;
    sessions: number;
  }[];
  completedDays: number;
  currentDay: number | null;
  sessionsToday: number;
  proofNeededToday: boolean;
  feedSent: boolean;
  videoSent: boolean;
  consecutiveMissed: number;
  needsReview: boolean;
  finished: boolean;
}

const DAY_MS = 86_400_000;

export function datesBetween(start: string, end: string) {
  const out: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += DAY_MS) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/** The date of an instant in a time zone, YYYY-MM-DD. */
export function localDate(at: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/** Counted minutes of a session: up to an hour, so a forgotten timer is not paid. */
export function sessionMinutes(startedAt: Date, endedAt: Date) {
  return Math.max(0, Math.min(60, Math.floor((endedAt.getTime() - startedAt.getTime()) / 60_000)));
}

/**
 * Where a warm-up stands. A day counts when it has enough full sessions not
 * refused and, on a proof day, the feed screenshot and the screen video. A
 * missed day does not count and pushes the end back by one; too many missed
 * days in a row send the account to the team.
 */
export function warmupProgress(
  // resumedOn: the day the team took the warm-up back after a pause; the
  // days missed before it are already dealt with.
  input: { startDate: string; today: string; sessions: SessionFact[]; resumedOn?: string | null },
  r: Pick<MissionRules, "warmupDays" | "sessionsPerDay" | "sessionMinutes" | "proofDays" | "missedDaysForReview">,
): WarmupProgress {
  const byDate = new Map<string, SessionFact[]>();
  for (const s of input.sessions) {
    if (s.status === "REJECTED" || s.status === "STARTED") continue;
    if ((s.minutes ?? 0) < r.sessionMinutes) continue;
    byDate.set(s.date, [...(byDate.get(s.date) ?? []), s]);
  }
  const days: WarmupProgress["days"] = [];
  let completed = 0;
  let run = 0;
  let sessionsToday = 0;
  let proofNeededToday = false;
  let feedSent = false;
  let videoSent = false;
  for (const date of datesBetween(input.startDate, input.today)) {
    if (completed >= r.warmupDays) break;
    const full = byDate.get(date) ?? [];
    const counting = completed + 1;
    const proofDay = r.proofDays.includes(counting);
    const feed = full.some((s) => s.hasFeed);
    const video = full.some((s) => s.hasVideo);
    const enough = full.length >= r.sessionsPerDay && (!proofDay || (feed && video));
    if (enough) {
      completed = counting;
      run = 0;
      days.push({
        date,
        status: "DONE",
        warmupDay: counting,
        sessions: full.length,
      });
    } else if (date === input.today) {
      sessionsToday = full.length;
      proofNeededToday = proofDay;
      feedSent = feed;
      videoSent = video;
      days.push({ date, status: "IN_PROGRESS", sessions: full.length });
    } else {
      if (!input.resumedOn || date >= input.resumedOn) run += 1;
      days.push({ date, status: "MISSED", sessions: full.length });
    }
    if (date === input.today && enough) sessionsToday = full.length;
  }
  const finished = completed >= r.warmupDays;
  return {
    days,
    completedDays: completed,
    currentDay: finished ? null : completed + 1,
    sessionsToday,
    proofNeededToday,
    feedSent,
    videoSent,
    consecutiveMissed: run,
    // The days missed in a row up to now: an old gap already dealt with doesn't count.
    needsReview: !finished && run >= r.missedDaysForReview,
    finished,
  };
}

/**
 * A session the system validates on its own: full length on a day without
 * proofs. Sessions of proof days wait for the team.
 */
export const autoValidates = (day: number, minutes: number, r: Pick<MissionRules, "sessionMinutes" | "proofDays">) =>
  minutes >= r.sessionMinutes && !r.proofDays.includes(day);

// --- Pay (step 59) -----------------------------------------------------------

/** Wallet keys of the phase 4 ledger: never paid twice. */
export const creationKey = (accountId: string) => `brand:creation:${accountId}`;
export const warmupDayKey = (accountId: string, day: number) => `brand:warmup:${accountId}:${day}`;

export interface Earning {
  key: string;
  amount: number;
  note: string;
  day?: number;
}

/**
 * Credits still owed: the profile once validated, then each warm-up day whose
 * sessions the team (or the system) validated. Paid keys are skipped, and the
 * amounts are the ones frozen when the creator accepted.
 */
export function owedEarnings(
  a: {
    accountId: string;
    brandName: string;
    profileValidated: boolean;
    validatedDays: number[];
    paidKeys: Iterable<string>;
  },
  pay: { creationPay: number; warmupDayPay: number; warmupDays: number },
): Earning[] {
  if (!a.profileValidated) return [];
  const paid = new Set(a.paidKeys);
  const out: Earning[] = [
    {
      key: creationKey(a.accountId),
      amount: pay.creationPay,
      note: `Compte ${a.brandName} créé et validé`,
    },
  ];
  const days = [...new Set(a.validatedDays)].filter((d) => Number.isInteger(d) && d >= 1 && d <= pay.warmupDays).sort((x, y) => x - y);
  for (const day of days) {
    out.push({
      key: warmupDayKey(a.accountId, day),
      amount: pay.warmupDayPay,
      note: `Échauffement ${a.brandName}, jour ${day}`,
      day,
    });
  }
  return out.filter((e) => e.amount > 0 && !paid.has(e.key));
}

/** Days whose full sessions were all validated, enough of them. */
export function validatedDays(
  sessions: { day: number; status: string; minutes: number | null }[],
  r: Pick<MissionRules, "sessionsPerDay" | "sessionMinutes">,
) {
  const byDay = new Map<number, number>();
  for (const s of sessions) {
    if (s.status === "VALIDATED" && (s.minutes ?? 0) >= r.sessionMinutes) byDay.set(s.day, (byDay.get(s.day) ?? 0) + 1);
  }
  return [...byDay].filter(([, n]) => n >= r.sessionsPerDay).map(([d]) => d);
}
