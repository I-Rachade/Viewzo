import type { Db } from "./db";

// Rules and pay of the Comptes Marque module, per country (plan, parts 6 and
// 8). These are the defaults; the team changes them per country in the
// back-office, and only the values that differ are stored
// (BrandAccountSettings.values). Amounts in FCFA, hours in the local time of
// the account's country.

interface Spec {
  label: string;
  group: "WINDOWS" | "WARMUP" | "CREATOR_PAY" | "BRAND_PRICES" | "ELIGIBILITY" | "LATE" | "HEALTH" | "PROFILE";
  min: number;
  max: number;
  // Lists of whole numbers (hours, days) instead of one number.
  list?: true;
  unit?: "FCFA" | "%" | "h" | "min" | "s" | "j" | "";
}

export const BRAND_SETTING_SPECS = {
  // Publication windows: 8 h, 11 h, 14 h, 17 h, 3 hours each, plus 20 h if the brand wants it.
  windowStarts: { label: "Débuts des fenêtres", group: "WINDOWS", min: 0, max: 23, list: true, unit: "h" },
  windowHours: { label: "Durée d’une fenêtre", group: "WINDOWS", min: 1, max: 12, unit: "h" },
  eveningWindowStart: { label: "Fenêtre du soir (au choix de la marque)", group: "WINDOWS", min: 0, max: 23, unit: "h" },
  maxPostsPerDay: { label: "Publications par compte et par jour, au plus", group: "WINDOWS", min: 1, max: 10, unit: "" },

  warmupDays: { label: "Jours d’échauffement", group: "WARMUP", min: 1, max: 30, unit: "j" },
  warmupSessionsPerDay: { label: "Sessions par jour", group: "WARMUP", min: 1, max: 6, unit: "" },
  warmupSessionMinutes: { label: "Durée d’une session", group: "WARMUP", min: 5, max: 60, unit: "min" },
  warmupVideoMaxSeconds: { label: "Vidéo d’écran de preuve, au plus", group: "WARMUP", min: 5, max: 300, unit: "s" },
  warmupProofDays: { label: "Jours avec capture du fil", group: "WARMUP", min: 1, max: 30, list: true, unit: "j" },

  creationPay: { label: "Création et profil, par compte validé", group: "CREATOR_PAY", min: 0, max: 100_000, unit: "FCFA" },
  warmupDayPay: { label: "Échauffement, par jour validé", group: "CREATOR_PAY", min: 0, max: 50_000, unit: "FCFA" },
  postPayGrowth: { label: "Publication à l’heure, formule Croissance", group: "CREATOR_PAY", min: 0, max: 50_000, unit: "FCFA" },
  postPayTrial: { label: "Publication à l’heure, formule Essai", group: "CREATOR_PAY", min: 0, max: 50_000, unit: "FCFA" },
  latePayPct: { label: "Paie d’une publication en retard", group: "CREATOR_PAY", min: 0, max: 100, unit: "%" },
  viewBonusPer1000: { label: "Bonus pour 1 000 vues vérifiées", group: "CREATOR_PAY", min: 0, max: 10_000, unit: "FCFA" },
  viewBonusCapPerPost: { label: "Plafond du bonus vues par publication", group: "CREATOR_PAY", min: 0, max: 1_000_000, unit: "FCFA" },
  regularityBonusPct: { label: "Bonus du mois si tout est à l’heure", group: "CREATOR_PAY", min: 0, max: 100, unit: "%" },
  repliesHours: { label: "Réponses aux commentaires comprises pendant", group: "CREATOR_PAY", min: 0, max: 168, unit: "h" },

  trialMinMonthly: { label: "Essai : minimum par mois", group: "BRAND_PRICES", min: 0, max: 100_000_000, unit: "FCFA" },
  trialPerPost: { label: "Essai : prix par publication", group: "BRAND_PRICES", min: 0, max: 1_000_000, unit: "FCFA" },
  trialPer1000Views: { label: "Essai : prix pour 1 000 vues vérifiées", group: "BRAND_PRICES", min: 0, max: 1_000_000, unit: "FCFA" },
  trialViewCapPerPost: { label: "Essai : plafond des vues par publication", group: "BRAND_PRICES", min: 0, max: 100_000_000, unit: "FCFA" },
  trialMaxAccounts: { label: "Essai : comptes au plus", group: "BRAND_PRICES", min: 1, max: 1000, unit: "" },
  trialCreationFee: { label: "Essai : création et échauffement par compte", group: "BRAND_PRICES", min: 0, max: 1_000_000, unit: "FCFA" },
  growthMonthly: { label: "Croissance : prix par mois", group: "BRAND_PRICES", min: 0, max: 100_000_000, unit: "FCFA" },
  growthPosts: { label: "Croissance : publications comprises", group: "BRAND_PRICES", min: 1, max: 100_000, unit: "" },
  growthViewsPerPost: { label: "Croissance : vues comprises par publication", group: "BRAND_PRICES", min: 0, max: 100_000_000, unit: "" },
  growthPer1000ViewsBeyond: { label: "Croissance : prix pour 1 000 vues au-delà", group: "BRAND_PRICES", min: 0, max: 1_000_000, unit: "FCFA" },
  smeMonthly: { label: "Pack PME : prix par mois", group: "BRAND_PRICES", min: 0, max: 100_000_000, unit: "FCFA" },
  smeMaxAccounts: { label: "Pack PME : comptes au plus", group: "BRAND_PRICES", min: 1, max: 1000, unit: "" },
  maxMonths: { label: "Durée d’une commande, au plus", group: "BRAND_PRICES", min: 1, max: 36, unit: "" },
  vatPct: { label: "TVA ajoutée aux prix (hors taxes)", group: "BRAND_PRICES", min: 0, max: 50, unit: "%" },
  growthMaxAccounts: { label: "Croissance : comptes au plus", group: "BRAND_PRICES", min: 1, max: 1000, unit: "" },

  minLevel: { label: "Niveau du créateur, au moins", group: "ELIGIBILITY", min: 1, max: 3, unit: "" },
  minValidationPct: { label: "Publications validées sur Viewzo, au moins", group: "ELIGIBILITY", min: 0, max: 100, unit: "%" },
  maxAccountsPerNetwork: { label: "Comptes marque par créateur et par réseau, au plus", group: "ELIGIBILITY", min: 1, max: 20, unit: "" },
  brandAccountsPerCity: { label: "Comptes d’une marque par réseau et par ville, au plus", group: "ELIGIBILITY", min: 1, max: 100, unit: "" },
  minJudgedPosts: { label: "Publications jugées, au moins (en plus du %)", group: "ELIGIBILITY", min: 0, max: 1000, unit: "" },
  minWhatsAppContacts: { label: "Contacts WhatsApp pour les missions Statut, au moins", group: "ELIGIBILITY", min: 0, max: 100_000, unit: "" },

  whatsappReminderHours: { label: "Rappel WhatsApp après la fenêtre", group: "LATE", min: 1, max: 168, unit: "h" },
  reassignHours: { label: "Réattribution après la fenêtre", group: "LATE", min: 1, max: 336, unit: "h" },

  pauseAfterLowPosts: { label: "Pause après … publications de suite", group: "HEALTH", min: 1, max: 20, unit: "" },
  pauseBelowViews: { label: "… sous ce nombre de vues", group: "HEALTH", min: 0, max: 1_000_000, unit: "" },
  pauseReviewHours: { label: "Contrôle de l’équipe après une pause, sous", group: "HEALTH", min: 1, max: 168, unit: "h" },
  guaranteeAfterLowPosts: { label: "Garantie après … publications de suite", group: "HEALTH", min: 1, max: 20, unit: "" },
  guaranteeBelowViews: { label: "… sous ce nombre de vues", group: "HEALTH", min: 0, max: 1_000_000, unit: "" },
  healthTargetViews: { label: "Vues attendues d’un compte sain (score de santé)", group: "HEALTH", min: 1, max: 10_000_000, unit: "" },
  earningDays: { label: "Une publication rapporte des vues pendant", group: "HEALTH", min: 1, max: 365, unit: "j" },

  profileChangesPer30Days: { label: "Changements de profil par 30 jours", group: "PROFILE", min: 0, max: 10, unit: "" },
  profileChangeFrom: { label: "Changements de profil à partir de", group: "PROFILE", min: 0, max: 23, unit: "h" },
  profileChangeTo: { label: "Changements de profil jusqu’à", group: "PROFILE", min: 1, max: 24, unit: "h" },
} as const satisfies Record<string, Spec>;

export type BrandSettingKey = keyof typeof BRAND_SETTING_SPECS;
export type BrandSettings = { [K in BrandSettingKey]: (typeof BRAND_SETTING_SPECS)[K] extends { list: true } ? number[] : number };

/** The plan's proposals; to be checked after the pilot. */
export const BRAND_SETTING_DEFAULTS: BrandSettings = {
  windowStarts: [8, 11, 14, 17],
  windowHours: 3,
  eveningWindowStart: 20,
  maxPostsPerDay: 3,
  warmupDays: 7,
  warmupSessionsPerDay: 2,
  warmupSessionMinutes: 15,
  warmupVideoMaxSeconds: 30,
  warmupProofDays: [3, 7],
  creationPay: 1500,
  warmupDayPay: 300,
  postPayGrowth: 400,
  // Phase 1, step 9: the same pay in both plans.
  postPayTrial: 400,
  latePayPct: 50,
  viewBonusPer1000: 150,
  // Same share of the brand's cap (60 000 F at 400 F per 1 000 views).
  viewBonusCapPerPost: 22_500,
  // Not in the phase 1 document: off until the team sets it (Rachade, 01/01/2027).
  regularityBonusPct: 0,
  repliesHours: 48,
  trialMinMonthly: 50_000,
  // Phase 1 review (to be confirmed): 800 F per post, before taxes.
  trialPerPost: 800,
  trialPer1000Views: 400,
  trialViewCapPerPost: 60_000,
  trialMaxAccounts: 5,
  // Not in the phase 1 document: off until the team sets it (Rachade, 01/01/2027).
  trialCreationFee: 0,
  growthMonthly: 400_000,
  growthPosts: 300,
  // Phase 1 review: the package covers 3 000 views per post, the brand pays the views beyond.
  growthViewsPerPost: 3000,
  growthPer1000ViewsBeyond: 400,
  growthMaxAccounts: 10,
  smeMonthly: 75_000,
  smeMaxAccounts: 2,
  maxMonths: 12,
  // UEMOA's usual rate; the lawyer confirms it per country.
  vatPct: 18,
  minLevel: 2,
  minValidationPct: 90,
  maxAccountsPerNetwork: 3,
  // Contract, article 1 (5 since Rachade's review of 01/01/2027, was 3).
  brandAccountsPerCity: 5,
  minJudgedPosts: 5,
  minWhatsAppContacts: 250,
  whatsappReminderHours: 24,
  reassignHours: 72,
  pauseAfterLowPosts: 2,
  pauseBelowViews: 50,
  pauseReviewHours: 24,
  guaranteeAfterLowPosts: 3,
  guaranteeBelowViews: 100,
  healthTargetViews: 1500,
  earningDays: 30,
  profileChangesPer30Days: 2,
  profileChangeFrom: 8,
  profileChangeTo: 20,
};

// Time zone of the windows: the creator's local hour is the country's.
const TIME_ZONES: Record<string, string> = {
  TG: "Africa/Lome",
  BJ: "Africa/Porto-Novo",
  CI: "Africa/Abidjan",
  SN: "Africa/Dakar",
  BF: "Africa/Ouagadougou",
  ML: "Africa/Bamako",
  NE: "Africa/Niamey",
  GN: "Africa/Conakry",
  CM: "Africa/Douala",
  GA: "Africa/Libreville",
  CD: "Africa/Kinshasa",
  CG: "Africa/Brazzaville",
  NG: "Africa/Lagos",
  GH: "Africa/Accra",
  KE: "Africa/Nairobi",
  FR: "Europe/Paris",
  BE: "Europe/Brussels",
  CA: "America/Toronto",
  US: "America/New_York",
};
export const timeZoneOf = (country: string) => TIME_ZONES[country.toUpperCase()] ?? "UTC";

export const isSettingKey = (k: string): k is BrandSettingKey =>
  Object.prototype.hasOwnProperty.call(BRAND_SETTING_SPECS, k);

/** Values out of their bounds, each on its own. */
function valueProblems(values: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(values)) {
    if (!isSettingKey(k)) {
      out.push(`Réglage inconnu : ${k}`);
      continue;
    }
    const spec: Spec = BRAND_SETTING_SPECS[k];
    const nums = spec.list ? (Array.isArray(v) ? v : [NaN]) : [v];
    if (spec.list && (nums.length === 0 || nums.length > 12)) out.push(`${spec.label} : de 1 à 12 valeurs`);
    for (const n of nums) {
      if (typeof n !== "number" || !Number.isInteger(n) || n < spec.min || n > spec.max) {
        out.push(`${spec.label} : un nombre entier de ${spec.min} à ${spec.max}`);
        break;
      }
    }
  }
  return out;
}

/** Problems with the values a country would have, in words for the team. Empty: all good. */
export function settingProblems(values: Record<string, unknown>, country = ""): string[] {
  const out = valueProblems(values);
  if (out.length) return out;
  const merged = { ...countryDefaults(country), ...values } as BrandSettings;
  if (merged.profileChangeFrom >= merged.profileChangeTo) out.push("Changements de profil : l’heure de début doit précéder l’heure de fin");
  if (merged.guaranteeBelowViews < merged.pauseBelowViews) out.push("Le seuil de garantie ne peut pas être sous le seuil de pause");
  if (merged.reassignHours <= merged.whatsappReminderHours) out.push("La réattribution doit venir après le rappel WhatsApp");
  if (merged.warmupProofDays.some((d) => d > merged.warmupDays)) out.push("Les jours de capture doivent tomber pendant l’échauffement");
  return out;
}

const parse = (text: string | null | undefined): Partial<BrandSettings> => {
  try {
    const v = JSON.parse(text ?? "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    // A value that no longer passes (bounds changed in code) falls back to the default.
    return Object.fromEntries(
      Object.entries(v).filter(([k, x]) => isSettingKey(k) && valueProblems({ [k]: x }).length === 0),
    ) as Partial<BrandSettings>;
  } catch {
    return {};
  }
};

// Phase 1, step 9: 20 % more in Côte d’Ivoire and Senegal, where the minimum
// wage is higher, on the brand's prices and the creator's pay alike.
const UPLIFTED: BrandSettingKey[] = [
  "trialMinMonthly",
  "trialPerPost",
  "trialPer1000Views",
  "trialViewCapPerPost",
  "trialCreationFee",
  "growthMonthly",
  "growthPer1000ViewsBeyond",
  "smeMonthly",
  "creationPay",
  "warmupDayPay",
  "postPayGrowth",
  "postPayTrial",
  "viewBonusPer1000",
  "viewBonusCapPerPost",
];
const UPLIFT_COUNTRIES: Record<string, number> = { CI: 120, SN: 120 };

/** A country's defaults, before the values the team set for it. */
export function countryDefaults(country: string): BrandSettings {
  const pct = UPLIFT_COUNTRIES[country.toUpperCase()];
  if (!pct) return BRAND_SETTING_DEFAULTS;
  const out = { ...BRAND_SETTING_DEFAULTS } as Record<string, number | number[]>;
  for (const k of UPLIFTED) out[k] = Math.round(((BRAND_SETTING_DEFAULTS[k] as number) * pct) / 100);
  return out as BrandSettings;
}

/** The rules of one country: its own values over the country's defaults. */
export async function brandSettingsFor(db: Db, country: string): Promise<BrandSettings & { timeZone: string }> {
  const row = await db.brandAccountSettings.findUnique({ where: { country: country.toUpperCase() } });
  return { ...countryDefaults(country), ...parse(row?.values), timeZone: timeZoneOf(country) };
}

/** What a country changed from the defaults. */
export const overridesOf = (values: string | null | undefined) => parse(values);
