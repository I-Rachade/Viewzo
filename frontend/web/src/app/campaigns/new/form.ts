import {
  CampaignFile,
  CampaignInput,
  CampaignObjective,
  CampaignView,
  CONTENT_TYPE_LABELS,
  ContentCase,
  ContentType,
  NETWORK_LABELS,
  NoAssetsChoice,
  SocialNetwork,
} from "@/lib/api";
import { MODELS, packageFor } from "@/lib/campaigns";
import { day } from "@/lib/format";

/** What the five steps ask, as it is typed. */
export interface Form {
  title: string;
  objective: CampaignObjective;
  countries: string[];
  cities: string;
  // yyyy-mm-dd, in the person's time zone.
  startsAt: string;
  endsAt: string;
  contentCase: ContentCase;
  noAssetsChoice: NoAssetsChoice;
  files: CampaignFile[];
  assetUrls: string;
  // In the order they were chosen.
  networks: SocialNetwork[];
  contentTypes: Partial<Record<SocialNetwork, ContentType>>;
  budget: number;
  keyMessage: string;
  callToAction: string;
  mandatory: string[];
  forbidden: string[];
  caption: string;
  sound: string;
  productDetails: string;
  shipsProduct: boolean;
  productPickup: string;
  faceRequired: boolean;
  language: string;
  tone: string;
  minDuration: string;
  maxDuration: string;
  examples: string;
  briefFiles: CampaignFile[];
}

export type SetForm = (
  change: Partial<Form> | ((form: Form) => Partial<Form>),
) => void;

const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
const isoDay = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function blankForm(country: string, model: string | null): Form {
  const m = model && model in MODELS ? MODELS[model as keyof typeof MODELS] : null;
  return {
    title: "",
    objective: m?.objective ?? "AWARENESS",
    countries: [country],
    cities: "",
    startsAt: isoDay(new Date(Date.now() + DAY)),
    endsAt: isoDay(new Date(Date.now() + 15 * DAY)),
    contentCase: m?.contentCase ?? "READY",
    noAssetsChoice: "CREATOR_VIDEOS",
    files: [],
    assetUrls: "",
    networks: m ? [m.network] : [],
    contentTypes: m ? { [m.network]: m.contentType } : {},
    budget: m?.budget ?? 25_000,
    keyMessage: "",
    callToAction: "",
    mandatory: [],
    forbidden: [],
    caption: "",
    sound: "",
    productDetails: "",
    shipsProduct: false,
    productPickup: "",
    faceRequired: false,
    language: "Français",
    tone: "",
    minDuration: "",
    maxDuration: "",
    examples: "",
    briefFiles: [],
  };
}

export function formOf(c: CampaignView): Form {
  return {
    title: c.title,
    objective: c.objective,
    countries: c.countries,
    cities: c.cities.join(", "),
    startsAt: isoDay(new Date(c.startsAt)),
    endsAt: isoDay(new Date(c.endsAt)),
    contentCase: c.contentCase,
    noAssetsChoice: c.noAssetsChoice ?? "CREATOR_VIDEOS",
    files: c.files.filter((f) => f.purpose === "ASSET"),
    assetUrls: c.assetUrls.join("\n"),
    networks: c.platforms.map((p) => p.network),
    contentTypes: Object.fromEntries(
      c.platforms.map((p) => [p.network, p.contentType]),
    ),
    budget: c.budget,
    keyMessage: c.keyMessage ?? "",
    callToAction: c.callToAction ?? "",
    mandatory: c.mandatoryElements,
    forbidden: c.forbiddenElements,
    caption: c.caption ?? "",
    sound: c.sound ?? "",
    productDetails: c.productDetails ?? "",
    shipsProduct: c.shipsProduct,
    productPickup: c.productPickup ?? "",
    faceRequired: c.faceRequired,
    language: c.language,
    tone: c.tone ?? "",
    minDuration: c.minDurationSec ? String(c.minDurationSec) : "",
    maxDuration: c.maxDurationSec ? String(c.maxDurationSec) : "",
    examples: c.examples.join("\n"),
    briefFiles: c.files.filter((f) => f.purpose === "BRIEF"),
  };
}

export const lines = (value: string) =>
  value
    .split(/[\n,]/)
    .map((v) => v.trim())
    .filter(Boolean);

/** What creators can be asked to do on a network with this content. */
export function contentOptions(f: Form, network: SocialNetwork) {
  const studio = f.contentCase === "NONE" && f.noAssetsChoice === "STUDIO";
  // Statuts show what they are given: ready content, or the studio's.
  if (network === "WHATSAPP_STATUS" && f.contentCase !== "READY" && !studio) {
    return [];
  }
  return (Object.keys(CONTENT_TYPE_LABELS) as ContentType[]).filter((type) => {
    if (type === "PROVIDED_ASSETS") return f.contentCase === "READY";
    if (type === "VIDEO_WITH_POSTERS") return f.contentCase !== "NONE";
    return true;
  });
}

export function contentTypeOf(f: Form, network: SocialNetwork) {
  const options = contentOptions(f, network);
  const chosen = f.contentTypes[network];
  return chosen && options.includes(chosen) ? chosen : options[0];
}

/** The networks with what creators do there, without the impossible ones. */
export const platformsOf = (f: Form) =>
  f.networks.flatMap((network) => {
    const contentType = contentTypeOf(f, network);
    return contentType ? [{ network, contentType }] : [];
  });

/** Whole days between the two dates, both included in the campaign. */
export const daysOf = (f: Form) =>
  Math.round((Date.parse(f.endsAt) - Date.parse(f.startsAt)) / DAY);

const startOf = (f: Form) => new Date(`${f.startsAt}T00:00:00`);
const endOf = (f: Form) => new Date(`${f.endsAt}T23:59:59`);

/** A date as it was typed, whatever the time zone. */
export const typedDay = (iso: string) => day(`${iso}T00:00:00`);

/** The API keeps an unfinished campaign, but not without these. */
export const canKeep = (f: Form) =>
  !!f.startsAt &&
  !!f.endsAt &&
  endOf(f) > startOf(f) &&
  f.countries.length > 0 &&
  f.budget > 0;

export function draftInput(f: Form): CampaignInput {
  const text = (v: string) => v.trim() || undefined;
  return {
    draft: true,
    title: f.title.trim(),
    objective: f.objective,
    countries: f.countries,
    cities: lines(f.cities),
    startsAt: startOf(f).toISOString(),
    endsAt: endOf(f).toISOString(),
    package: packageFor(f.networks.length),
    budget: f.budget,
    platforms: platformsOf(f),
    contentCase: f.contentCase,
    ...(f.contentCase === "NONE"
      ? { noAssetsChoice: f.noAssetsChoice }
      : {
          fileIds: f.files.map((x) => x.id),
          assetUrls: lines(f.assetUrls),
        }),
    briefFileIds: f.briefFiles.map((x) => x.id),
    keyMessage: f.keyMessage.trim(),
    callToAction: text(f.callToAction),
    caption: text(f.caption),
    sound: text(f.sound),
    productDetails: text(f.productDetails),
    shipsProduct: f.shipsProduct,
    ...(f.shipsProduct ? { productPickup: text(f.productPickup) } : {}),
    faceRequired: f.faceRequired,
    language: f.language.trim().length > 1 ? f.language.trim() : "Français",
    ...(Number(f.minDuration) > 0
      ? { minDurationSec: Number(f.minDuration) }
      : {}),
    ...(Number(f.maxDuration) > 0
      ? { maxDurationSec: Number(f.maxDuration) }
      : {}),
    tone: text(f.tone),
    mandatoryElements: f.mandatory,
    forbiddenElements: f.forbidden,
    examples: lines(f.examples),
  };
}

const isLink = (v: string) => {
  try {
    return /^https?:$/.test(new URL(v).protocol);
  } catch {
    return false;
  }
};

/** What a step still needs before the next one; null when it is complete. */
export function problemOf(step: number, f: Form): string | null {
  if (step === 1) {
    if (f.title.trim().length < 3) return "Donne un nom à ta campagne";
    if (!f.countries.length) return "Choisis au moins un pays";
    if (!f.startsAt || !f.endsAt) return "Choisis le début et la fin";
    if (endOf(f) <= startOf(f)) return "La fin doit venir après le début";
    if (endOf(f) <= new Date()) return "La date de fin est passée";
    return null;
  }
  if (step === 2) {
    if (f.contentCase === "NONE") return null;
    const links = lines(f.assetUrls);
    const wrong = links.find((l) => !isLink(l));
    if (wrong) return `« ${wrong} » n’est pas un lien : il commence par https://`;
    if (f.files.length || links.length) return null;
    return f.contentCase === "READY"
      ? "Ajoute au moins un fichier à publier, ou un lien"
      : "Ajoute ce que tu as : logo, photos, rushes, ou un lien";
  }
  if (step === 3) {
    if (!f.networks.length) return "Choisis au moins un réseau";
    const without = f.networks.find((n) => !contentTypeOf(f, n));
    if (without) {
      return `${NETWORK_LABELS[without]} demande un contenu prêt : retire ce réseau, ou ajoute ton contenu à l’étape 2`;
    }
    return f.budget > 0 ? null : "Écris ton budget";
  }
  if (step === 4) {
    if (f.keyMessage.trim().length < 3) return "Écris le message de ta campagne";
    const wrong = lines(f.examples).find((l) => !isLink(l));
    if (wrong) return `« ${wrong} » n’est pas un lien : il commence par https://`;
    if (
      Number(f.minDuration) > 0 &&
      Number(f.maxDuration) > 0 &&
      Number(f.minDuration) > Number(f.maxDuration)
    ) {
      return "La durée minimum dépasse la durée maximum";
    }
    return null;
  }
  return null;
}
