import type {
  AgeRange,
  BrandAccountFormula,
  BrandLoginChoice,
  BrandOrderInput,
  BrandPlan,
  BrandOrderStatus,
  BrandOrderView,
  BrandPaymentMode,
  CreatorGender,
  SocialNetwork,
} from "./api";

// Comptes Marque: the brand orders accounts that Viewzo creators open and run
// for it. Shown only while the COMPTES_MARQUE module is on.

export const ORDER_STEPS = [
  "Comptes",
  "Profils",
  "Créateurs",
  "Formule",
  "Contrat",
  "Paiement",
];

// Networks a brand account can be opened on.
export const BRAND_NETWORKS: SocialNetwork[] = [
  "TIKTOK",
  "INSTAGRAM",
  "FACEBOOK",
  "YOUTUBE",
  "WHATSAPP_STATUS",
];

export const PLANS: Record<BrandPlan, { title: string; hint: string }> = {
  TRIAL: {
    title: "Essai",
    hint: "Jusqu’à 5 comptes, tu paies les publications et les vues.",
  },
  GROWTH: {
    title: "Croissance",
    hint: "Jusqu’à 10 comptes, 300 publications par mois, rapport chaque semaine.",
  },
  SME_PACK: {
    title: "Pack PME",
    hint: "2 comptes, un prix fixe et un objectif de ventes suivi par ton code VZ.",
  },
};

/** Who opens the account; the brand owns it from the start in every case. */
export const ACCOUNT_FORMULAS: Record<
  BrandAccountFormula,
  { title: string; hint: string }
> = {
  PARTNER: {
    title: "Compte partenaire",
    hint: "Le créateur ouvre le compte à ton nom, avec « Partenaire de » dans la bio.",
  },
  BRAND_OWNED: {
    title: "Compte de ma marque",
    hint: "Tu crées le compte (TikTok Business Center, Meta Business) et tu invites le créateur.",
  },
  WHATSAPP_RELAY: {
    title: "Relais WhatsApp",
    hint: "Le créateur anime une chaîne WhatsApp de ta marque dans sa ville.",
  },
};

export const MODES: Record<BrandPaymentMode, { title: string; hint: string }> = {
  PER_POST: {
    title: "À la publication",
    hint: "Chaque publication validée est payée au créateur.",
  },
  PER_VIEWS: {
    title: "Aux vues",
    hint: "Seules les vues vérifiées sont payées.",
  },
  MONTHLY: {
    title: "Au mois",
    hint: "Un montant fixe par mois, publications comprises.",
  },
  SHARED_POOL: {
    title: "Cagnotte partagée",
    hint: "Un budget commun, partagé entre les comptes selon leurs vues.",
  },
};

export const STATUS_LABELS: Record<BrandOrderStatus, string> = {
  DRAFT: "Brouillon",
  PENDING_PAYMENT: "À payer",
  PENDING_REVIEW: "Vérification par l’équipe",
  ACTIVE: "En cours",
  REJECTED: "Refusée",
  CANCELLED: "Annulée",
  COMPLETED: "Terminée",
};

export const GENDER_LABELS: Record<CreatorGender, string> = {
  FEMALE: "Femmes",
  MALE: "Hommes",
};

export const AGE_LABELS: Record<AgeRange, string> = {
  "18-24": "18 à 24 ans",
  "25-34": "25 à 34 ans",
  "35-44": "35 à 44 ans",
  "45+": "45 ans et plus",
};

export const USUAL_THEMES = [
  "Mode",
  "Beauté",
  "Cuisine",
  "Tech",
  "Finance",
  "Sport",
  "Humour",
  "Musique",
  "Éducation",
  "Famille",
];

export const USUAL_LANGUAGES = ["Français", "Anglais", "Éwé", "Fon", "Mina", "Yoruba"];

/** Text fields are kept as typed; lists are split when sent. */
export interface OrderForm {
  brandName: string;
  network: SocialNetwork;
  formula: BrandAccountFormula;
  country: string;
  cities: string;
  quantity: number;
  niche: string;
  keywords: string;
  language: string;
  profiles: { name: string; bio: string; loginEmail?: string; loginPhone?: string }[];
  targetCities: string;
  languages: string[];
  themes: string[];
  genders: CreatorGender[];
  ageRanges: AgeRange[];
  plan: BrandPlan;
  payMode: BrandPaymentMode;
  months: number;
  monthlyBudget: number;
  salesGoal: number;
  sector: string;
  licenseNumber: string;
  loginChoice: BrandLoginChoice;
}

/** Who holds the accounts' e-mail and phone (contract, article 2). */
export const LOGIN_CHOICES: Record<BrandLoginChoice, { title: string; hint: string }> = {
  BRAND: {
    title: "Les e-mails et numéros de ma marque",
    hint: "Chaque compte s’ouvre avec un e-mail et un numéro de ta marque, un par compte. Tu gardes la main dessus.",
  },
  VIEWZO: {
    title: "Un e-mail créé par Viewzo",
    hint: "Viewzo crée une adresse par compte et te la remet. Tu reçois les codes de connexion.",
  },
};

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const PHONE_RE = /^\+[1-9]\d{7,14}$/;
export const cleanPhone = (s: string) => s.replace(/[\s.-]/g, "");

export const emptyForm = (country: string): OrderForm => ({
  brandName: "",
  network: "TIKTOK",
  formula: "PARTNER",
  country,
  cities: "",
  quantity: 1,
  niche: "",
  keywords: "",
  language: "Français",
  profiles: [{ name: "", bio: "" }],
  targetCities: "",
  languages: [],
  themes: [],
  genders: [],
  ageRanges: [],
  plan: "TRIAL",
  payMode: "PER_POST",
  months: 1,
  monthlyBudget: 50_000,
  salesGoal: 20,
  sector: "",
  licenseNumber: "",
  loginChoice: "BRAND",
});

export const split = (text: string) =>
  text
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

/** One profile per account: grows or shrinks with the number of accounts. */
export function fitProfiles(form: OrderForm, quantity: number) {
  const kept = form.profiles.slice(0, quantity);
  while (kept.length < quantity) kept.push({ name: "", bio: "", loginEmail: "", loginPhone: "" });
  return kept;
}

export function toInput(f: OrderForm): BrandOrderInput {
  return {
    brandName: f.brandName.trim(),
    network: f.network,
    formula: f.network === "WHATSAPP_STATUS" ? "WHATSAPP_RELAY" : f.formula === "WHATSAPP_RELAY" ? "PARTNER" : f.formula,
    country: f.country,
    cities: split(f.cities),
    quantity: f.quantity,
    niche: f.niche.trim(),
    keywords: split(f.keywords),
    language: f.language.trim(),
    profiles: f.profiles.map((p) => ({
      name: p.name.trim(),
      bio: p.bio.trim(),
      ...(f.loginChoice === "BRAND"
        ? { loginEmail: (p.loginEmail ?? "").trim(), loginPhone: cleanPhone(p.loginPhone ?? "") }
        : {}),
    })),
    targeting: {
      cities: split(f.targetCities),
      languages: f.languages,
      themes: f.themes,
      genders: f.genders,
      ageRanges: f.ageRanges,
    },
    plan: f.plan,
    payMode: f.payMode,
    months: f.months,
    ...(f.plan === "TRIAL" ? { monthlyBudget: f.monthlyBudget } : {}),
    ...(f.plan === "SME_PACK" ? { salesGoal: f.salesGoal } : {}),
    sector: f.sector,
    ...(f.sector === "FINANCE" ? { licenseNumber: f.licenseNumber.trim() } : {}),
    loginChoice: f.loginChoice,
  };
}

export function fromInput(o: BrandOrderView): OrderForm {
  return {
    brandName: o.brandName,
    network: o.network,
    formula: o.formula,
    country: o.country,
    cities: o.cities.join(", "),
    quantity: o.quantity,
    niche: o.niche,
    keywords: o.keywords.join(", "),
    language: o.language,
    profiles: o.profiles.map((p) => ({ name: p.name, bio: p.bio, loginEmail: p.loginEmail ?? "", loginPhone: p.loginPhone ?? "" })),
    targetCities: o.targeting.cities.join(", "),
    languages: o.targeting.languages,
    themes: o.targeting.themes,
    genders: o.targeting.genders,
    ageRanges: o.targeting.ageRanges,
    plan: o.plan,
    payMode: o.payMode,
    months: o.months,
    monthlyBudget: o.monthlyBudget ?? 50_000,
    salesGoal: o.salesGoal ?? 20,
    sector: o.sector ?? "",
    licenseNumber: o.licenseNumber ?? "",
    loginChoice: o.loginChoice ?? "BRAND",
  };
}

/** What is missing in a step, or null. */
export function problemOf(step: number, f: OrderForm): string | null {
  if (step === 1) {
    if (f.brandName.trim().length < 2) return "Indique le nom de ta marque";
    if (!f.country) return "Choisis le pays des comptes";
    if (!split(f.cities).length) return "Indique au moins une ville";
    if (f.niche.trim().length < 2) return "Indique la niche des comptes";
    if (!f.language.trim()) return "Indique la langue des publications";
    if (!f.sector) return "Choisis le secteur de ta marque";
    if (f.sector === "FINANCE" && f.licenseNumber.trim().length < 3) {
      return "Indique le numéro d’agrément de ta banque ou de ta microfinance";
    }
  }
  if (step === 2) {
    const i = f.profiles.findIndex((p) => !p.name.trim() || !p.bio.trim());
    if (i >= 0) return `Compte ${i + 1} : il manque le nom ou la bio`;
    if (f.loginChoice === "BRAND") {
      for (const [k, p] of f.profiles.entries()) {
        if (!EMAIL_RE.test((p.loginEmail ?? "").trim())) return `Compte ${k + 1} : indique un e-mail de ta marque`;
        if (!PHONE_RE.test(cleanPhone(p.loginPhone ?? ""))) {
          return `Compte ${k + 1} : indique un numéro avec l’indicatif, par exemple +228 90 00 00 00`;
        }
      }
      const emails = f.profiles.map((p) => (p.loginEmail ?? "").trim().toLowerCase());
      const phones = f.profiles.map((p) => cleanPhone(p.loginPhone ?? ""));
      if (new Set(emails).size < emails.length) return "Un e-mail différent pour chaque compte : un réseau n’en accepte qu’un par compte";
      if (new Set(phones).size < phones.length) return "Un numéro différent pour chaque compte : un réseau n’en accepte qu’un par compte";
    }
  }
  if (step === 4 && f.plan === "SME_PACK" && !(f.salesGoal >= 1)) {
    return "Indique ton objectif de ventes par mois";
  }
  return null;
}
