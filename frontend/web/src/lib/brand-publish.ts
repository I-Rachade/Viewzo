import { ApiError, CampaignFile, http, SocialNetwork } from "./api";

// Comptes Marque, phase 7: contents, queue and publishing (module COMPTES_MARQUE).
// API: cloudflare/api/src/brand-publish.ts.

export type ContentStatus = "DRAFT" | "TO_VALIDATE" | "APPROVED" | "REJECTED" | "ARCHIVED";
export type PostStatus =
  | "DRAFT"
  | "TO_VALIDATE"
  | "QUEUED"
  | "RELEASED"
  | "LATE"
  | "PUBLISHED"
  | "VERIFIED"
  | "FROZEN"
  | "PAID"
  | "REASSIGNED"
  | "REJECTED"
  | "CANCELLED";
export type AccountStatus =
  | "REQUESTED"
  | "ASSIGNED"
  | "CREATING"
  | "PROFILE_REVIEW"
  | "WARMUP"
  | "ACTIVE"
  | "PAUSED"
  | "FRAGILE"
  | "REPLACED"
  | "CLOSED"
  | "RETURNED";

export const CONTENT_LABELS: Record<ContentStatus, string> = {
  DRAFT: "Brouillon",
  TO_VALIDATE: "À valider",
  APPROVED: "Validé",
  REJECTED: "Refusé",
  ARCHIVED: "Archivé",
};

export const POST_LABELS: Record<PostStatus, string> = {
  DRAFT: "Brouillon",
  TO_VALIDATE: "À valider",
  QUEUED: "En file",
  RELEASED: "Libérée",
  LATE: "En retard",
  PUBLISHED: "Publiée",
  VERIFIED: "Vérifiée",
  FROZEN: "Figée",
  PAID: "Payée",
  REASSIGNED: "Réattribuée",
  REJECTED: "Rejetée",
  CANCELLED: "Annulée",
};

/** The colour of a state: pill classes of ui.css. */
export const POST_TONE: Record<PostStatus, "neutral" | "pending" | "paid" | "refused" | "accent"> = {
  DRAFT: "neutral",
  TO_VALIDATE: "neutral",
  QUEUED: "neutral",
  RELEASED: "accent",
  LATE: "pending",
  PUBLISHED: "paid",
  VERIFIED: "paid",
  FROZEN: "paid",
  PAID: "paid",
  REASSIGNED: "refused",
  REJECTED: "refused",
  CANCELLED: "refused",
};

export const ACCOUNT_LABELS: Record<AccountStatus, string> = {
  REQUESTED: "Demandé",
  ASSIGNED: "Attribué",
  CREATING: "En création",
  PROFILE_REVIEW: "Profil à vérifier",
  WARMUP: "Échauffement",
  ACTIVE: "Actif",
  PAUSED: "En pause",
  FRAGILE: "Fragile",
  REPLACED: "Remplacé",
  CLOSED: "Clôturé",
  RETURNED: "Rendu à la marque",
};

export const LANGUAGES: Record<string, string> = {
  fr: "Français",
  en: "Anglais",
  ee: "Éwé",
  yo: "Yoruba",
  ha: "Haoussa",
  wo: "Wolof",
  ln: "Lingala",
  sw: "Swahili",
  ar: "Arabe",
  pt: "Portugais",
};

/** 0 for Sunday, as the API. */
export const WEEKDAYS = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];

export interface Variant {
  id: string;
  label: string;
  language: string | null;
  hook: string | null;
  subtitles: string | null;
  caption: string | null;
  status: ContentStatus;
  files: CampaignFile[];
}

export interface Content {
  id: string;
  title: string;
  caption: string | null;
  sound: string | null;
  aiGenerated: boolean;
  status: ContentStatus;
  statusReason: string | null;
  approvedAt: string | null;
  files: CampaignFile[];
  variants: Variant[];
  posts: Partial<Record<PostStatus, number>>;
}

export interface ContentInput {
  title: string;
  fileIds: string[];
  caption?: string;
  sound?: string;
  aiGenerated?: boolean;
}

export interface VariantInput {
  label: string;
  language?: string;
  hook?: string;
  subtitles?: string;
  caption?: string;
  fileIds?: string[];
}

export interface ScheduleInput {
  fromDay: string;
  days: number;
  perDay?: number;
  weekdays?: number[];
  evening?: boolean;
  accountIds?: string[];
  contentIds?: string[];
  preview?: boolean;
}

export interface Shortage {
  accountId: string;
  localDay: string;
  missing: number;
}

export interface ScheduleResult {
  created?: number;
  posts?: { accountId: string; contentId: string; localDay: string; slotHour: number }[];
  shortages: Shortage[];
  saved: boolean;
}

export interface CalendarPost {
  id: string;
  status: PostStatus;
  statusReason: string | null;
  localDay: string | null;
  windowStart: string | null;
  windowEnd: string | null;
  publishedAt: string | null;
  late: boolean;
  /** The account's zone and the window's hour there. */
  timeZone: string;
  slotHour: number | null;
  url: string | null;
  views: number;
  replies: number;
  account: { id: string; handle: string | null; network: SocialNetwork; city: string | null; country: string; status: AccountStatus };
  content: { id: string; title: string } | null;
  variant: { id: string; label: string; language: string | null } | null;
  hasScreenshot: boolean;
}

export interface OrderAccount {
  id: string;
  handle: string | null;
  network: SocialNetwork;
  city: string | null;
  country: string;
  status: AccountStatus;
  health: number | null;
  pauseReason: string | null;
  pausedByBrand: boolean;
  hasCreator: boolean;
  upcoming: number;
}

export type BulkAction = "PAUSE" | "RESUME" | "CANCEL_UPCOMING";

export interface CreatorPost {
  id: string;
  status: PostStatus;
  windowStart: string | null;
  windowEnd: string | null;
  late: boolean;
  canPublish: boolean;
  reassignAt: string | null;
  publishedAt: string | null;
  repliesUntil: string | null;
  replies: number;
  account: { id: string; handle: string | null; network: SocialNetwork; city: string | null; brand: string };
  content: {
    title: string;
    caption: string | null;
    hook: string | null;
    sound: string | null;
    aiGenerated: boolean;
    files: CampaignFile[];
  } | null;
}

export interface StaffQueue {
  late: {
    id: string;
    windowEnd: string;
    lateAt: string | null;
    remindedWaAt: string | null;
    account: { id: string; handle: string | null; network: SocialNetwork; city: string | null; country: string; order: { brandName: string } };
    creator: { id: string; firstName: string | null } | null;
  }[];
  toReassign: {
    id: string;
    handle: string | null;
    network: SocialNetwork;
    city: string | null;
    country: string;
    brand: string;
    status: AccountStatus;
    previousCreator: { id: string; firstName: string | null } | null;
    removedAt: string | null;
    postsToRedo: number;
  }[];
}

const post = (body?: unknown): RequestInit => ({ method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
const patch = (body: unknown): RequestInit => ({ method: "PATCH", body: JSON.stringify(body) });
const order = (id: string) => `/me/brand-orders/${id}`;

export const brandContentApi = {
  list: (orderId: string) => http.call<Content[]>(`${order(orderId)}/contents`),
  create: (orderId: string, input: ContentInput) => http.call<{ id: string }>(`${order(orderId)}/contents`, post(input)),
  update: (orderId: string, id: string, input: Partial<ContentInput>) => http.call<void>(`${order(orderId)}/contents/${id}`, patch(input)),
  copy: (orderId: string, id: string) => http.call<{ id: string }>(`${order(orderId)}/contents/${id}/copy`, post()),
  approve: (orderId: string, id: string, variantIds?: string[]) =>
    http.call<void>(`${order(orderId)}/contents/${id}/approve`, post(variantIds ? { variantIds } : {})),
  archive: (orderId: string, id: string) => http.call<{ cancelled: number }>(`${order(orderId)}/contents/${id}/archive`, post()),
  addVariant: (orderId: string, id: string, input: VariantInput) =>
    http.call<{ id: string }>(`${order(orderId)}/contents/${id}/variants`, post(input)),
};

export const brandQueueApi = {
  schedule: (orderId: string, input: ScheduleInput) => http.call<ScheduleResult>(`${order(orderId)}/schedule`, post(input)),
  calendar: (orderId: string, from: string, to: string) =>
    http.call<CalendarPost[]>(`${order(orderId)}/calendar?from=${from}&to=${to}`),
  move: (orderId: string, id: string, localDay: string, slotHour: number) =>
    http.call<void>(`${order(orderId)}/posts/${id}`, patch({ localDay, slotHour })),
  cancel: (orderId: string, id: string) => http.call<void>(`${order(orderId)}/posts/${id}/cancel`, post()),
  accounts: (orderId: string) => http.call<OrderAccount[]>(`${order(orderId)}/accounts`),
  bulk: (orderId: string, accountIds: string[], action: BulkAction) =>
    http.call<{ results: { accountId: string; ok: boolean; message: string }[] }>(
      `${order(orderId)}/accounts/bulk`,
      post({ accountIds, action }),
    ),
};

export const brandPostsApi = {
  list: () => http.call<CreatorPost[]>("/me/brand-posts"),
  publish: (id: string, input: { url: string; brandedContent: boolean; aiLabel: boolean; file: File }) => {
    const form = new FormData();
    form.set("url", input.url);
    form.set("brandedContent", String(input.brandedContent));
    form.set("aiLabel", String(input.aiLabel));
    form.set("file", input.file);
    if (input.file.lastModified) form.set("capturedAt", new Date(input.file.lastModified).toISOString());
    return http.upload<{ ok: true; late: boolean; repliesUntil: string }>(`/me/brand-posts/${id}/publish`, form);
  },
  suggest: (id: string, comment: string) =>
    http.call<{ replies: string[]; by: "IA" | "MODELES" }>(`/me/brand-posts/${id}/replies/suggest`, post({ comment })),
  replied: (id: string, count = 1) => http.call<{ replies: number }>(`/me/brand-posts/${id}/replies/done`, post({ count })),
};

export const staffBrandQueueApi = {
  queue: () => http.call<StaffQueue>("/staff/brand-accounts/queue"),
  assign: (accountId: string, creatorId: string, reason: string) =>
    http.call<{ requeued: number }>(`/staff/brand-accounts/queue/accounts/${accountId}/assign`, post({ creatorId, reason })),
};

/** The module is off: the pages say so instead of an error. */
export const isModuleOff = (e: unknown) => e instanceof ApiError && e.code === "MODULE_OFF";

/** "2027-01-04" in local time of the browser. */
export function isoDay(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function shiftDay(day: string, days: number) {
  const [y, m, d] = day.split("-").map(Number);
  return isoDay(new Date(y, m - 1, d + days));
}

/** Monday of the week of a day. */
export function weekStart(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return shiftDay(day, -((date.getDay() + 6) % 7));
}

export const weekdayOf = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).getDay();
};

/** "14 h – 17 h", in the given time zone (the account's), else the browser's. */
export function windowLabel(start: string | null, end: string | null, timeZone?: string) {
  if (!start || !end) return "";
  const h = (s: string) => {
    const parts = new Intl.DateTimeFormat("fr-FR", { timeZone, hour: "numeric", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(s));
    const hour = Number(parts.find((x) => x.type === "hour")?.value ?? 0);
    const minute = parts.find((x) => x.type === "minute")?.value ?? "00";
    return `${hour} h${minute !== "00" ? minute : ""}`;
  };
  return `${h(start)} – ${h(end)}`;
}
