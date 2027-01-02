const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
// Only a marker that a session may exist; the lasting token is an httpOnly
// cookie the page can't read, and the short access token stays in memory.
const SESSION_KEY = "viewzo.session";
const LEGACY_TOKEN_KEY = "viewzo.token";
// Tells the API to put the refresh token in a cookie, not in the body.
const CLIENT_HEADER = { "X-Viewzo-Client": "web" };

export type ProfileType = "CREATOR" | "ADVERTISER" | "PROVIDER";

export interface UserView {
  id: string;
  // At least one of phone and email is set.
  phone: string | null;
  email: string | null;
  // Typed at a phone sign-up, not confirmed yet.
  pendingEmail?: string | null;
  // Null until given at sign-up, on the dashboard or by the verified ID.
  firstName: string | null;
  hasPassword: boolean;
  // A creator without a verified phone; only /telephone is open to them.
  phoneRequired: boolean;
  country: string;
  priorityRank: number;
  isFounder: boolean;
  // Team members see the back-office.
  isStaff: boolean;
  // Agreed to the current terms, being 18 or older.
  termsAccepted: boolean;
  profiles: { type: ProfileType; level: number }[];
}

export const PROFILE_LABELS: Record<ProfileType, string> = {
  CREATOR: "Créateur",
  ADVERTISER: "Annonceur",
  PROVIDER: "Prestataire créatif",
};

let accessToken: string | null = null;
let version = 0;

function storage(action: (store: Storage) => void) {
  try {
    action(localStorage);
  } catch {
    // Storage blocked: the session lasts until the tab closes.
  }
}

/** Whether this browser has signed in (the session may still have expired). */
export function hasSession() {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(SESSION_KEY) === "1";
  } catch {
    return accessToken !== null;
  }
}

/** Changes on every sign-in and sign-out, so the menu knows to reload. */
export function sessionVersion() {
  return hasSession() ? version : -1;
}

/** Keeps the access token from a sign-in, or forgets the session. */
export function setToken(token: string | null) {
  accessToken = token;
  version += 1;
  storage((s) => {
    s.removeItem(LEGACY_TOKEN_KEY);
    if (token) s.setItem(SESSION_KEY, "1");
    else s.removeItem(SESSION_KEY);
  });
}

/** Ends the session on the server too, then forgets it here. */
export async function logout() {
  // Forget it here first; the cookie is enough to end it on the server.
  setToken(null);
  try {
    await fetch(`${API_URL}/auth/logout`, {
      method: "POST",
      credentials: "include",
      headers: CLIENT_HEADER,
    });
  } catch {
    // Offline: the server session expires on its own.
  }
}

let refreshing: Promise<boolean> | null = null;

// One refresh at a time: parallel calls wait for the same new token.
function refresh() {
  refreshing ??= (async () => {
    try {
      const renew = () =>
        fetch(`${API_URL}/auth/refresh`, {
          method: "POST",
          credentials: "include",
          headers: CLIENT_HEADER,
        });
      let res = await renew();
      // Another tab renewed it a moment ago; its new cookie is being set.
      if (res.status === 409) {
        await new Promise((r) => setTimeout(r, 800));
        res = await renew();
      }
      if (res.status === 401) {
        setToken(null);
        return false;
      }
      if (!res.ok) return false;
      accessToken = ((await res.json()) as { accessToken: string }).accessToken;
      return true;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

// Sends a request with the access token, renewing it once when it expired.
export async function send(path: string, init: RequestInit): Promise<Response> {
  const auth = path.startsWith("/auth/");
  if (!accessToken && hasSession() && !auth) await refresh();
  const attempt = () =>
    fetch(`${API_URL}${path}`, {
      ...init,
      // The refresh cookie only travels to /auth.
      credentials: auth ? "include" : "same-origin",
      headers: {
        ...CLIENT_HEADER,
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init.headers,
      },
    });
  const res = await attempt();
  if (res.status !== 401 || auth || !hasSession()) return res;
  return (await refresh()) ? attempt() : res;
}

/** What a sent part answers; status 0 when the line was cut. */
export interface PutResult {
  status: number;
  message?: string;
  // What R2 answers for a part sent straight to it.
  etag?: string;
}

interface PutOptions {
  onProgress: (sent: number) => void;
  signal: AbortSignal;
  stallMs?: number;
}

/**
 * Sends bytes with progress, which fetch can't tell. Never throws: a cut or a
 * line that stands still for [stallMs] answers status 0.
 */
function xhrPut(url: string, headers: Record<string, string>, bytes: Blob, opts: PutOptions) {
  return new Promise<PutResult>((resolve) => {
    const xhr = new XMLHttpRequest();
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => xhr.abort();
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(stop, opts.stallMs ?? 45_000);
    };
    const end = (result: PutResult) => {
      clearTimeout(timer);
      opts.signal.removeEventListener("abort", stop);
      resolve(result);
    };
    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      alive();
      opts.onProgress(e.loaded);
    };
    xhr.onload = () => {
      let message: unknown;
      try {
        message = JSON.parse(xhr.responseText).message;
      } catch {
        // Not our API's answer: the status is enough.
      }
      end({
        status: xhr.status,
        message: typeof message === "string" ? message : undefined,
        etag: xhr.getResponseHeader("ETag") ?? undefined,
      });
    };
    xhr.onerror = () => end({ status: 0 });
    xhr.onabort = () => end({ status: 0 });
    opts.signal.addEventListener("abort", stop);
    if (opts.signal.aborted) return end({ status: 0 });
    alive();
    xhr.send(bytes);
  });
}

/** Bytes to our API, signed in. */
export async function putBytes(path: string, bytes: Blob, opts: PutOptions): Promise<PutResult> {
  if (!accessToken && hasSession()) await refresh().catch(() => false);
  const attempt = () =>
    xhrPut(
      `${API_URL}${path}`,
      {
        "Content-Type": "application/octet-stream",
        ...CLIENT_HEADER,
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      bytes,
      opts,
    );
  const result = await attempt();
  // The access token lives 15 minutes, a big video can take longer.
  if (result.status !== 401 || !hasSession()) return result;
  return (await refresh().catch(() => false)) ? attempt() : result;
}

/** Bytes straight to R2 with a URL the API signed: no token, R2 answers an ETag. */
export const putToStorage = (url: string, bytes: Blob, opts: PutOptions) =>
  xhrPut(url, { "Content-Type": "application/octet-stream" }, bytes, opts);

export async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Safety net: the menu already sends these creators to /telephone.
    if (body.code === "PHONE_REQUIRED" && typeof window !== "undefined") {
      if (window.location.pathname !== "/telephone") {
        window.location.replace("/telephone");
      }
    }
    const message = Array.isArray(body.message)
      ? body.message[0]
      : body.message;
    throw new ApiError(
      message ?? "Une erreur est survenue",
      body.code,
      res.status,
    );
  }
  return body as T;
}

// Carries the API's optional error code, e.g. PASSWORD_NOT_SET.
export class ApiError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  return parse<T>(
    await send(path, {
      ...init,
      headers: { "Content-Type": "application/json", ...init.headers },
    }),
  );
}

interface Session {
  accessToken: string;
  user: UserView;
}

// identifier = an email address or a phone number.
export const authApi = {
  phoneCheck: (identifier: string) =>
    call<{ phone: string; exists: boolean; hasPassword: boolean }>(
      "/auth/phone/check",
      post({ identifier }),
    ),
  registerStart: (identifier: string) =>
    call<{ sentTo: string }>("/auth/register/start", post({ identifier })),
  registerVerify: (identifier: string, code: string) =>
    call<{ ticket: string }>(
      "/auth/register/verify",
      post({ identifier, code }),
    ),
  registerComplete: (body: {
    ticket: string;
    password: string;
    role: "CREATOR" | "ADVERTISER";
    country?: string;
    firstName?: string;
    // Typed at a phone sign-up, confirmed later.
    email?: string;
    // "J'ai 18 ans ou plus et j'accepte les conditions".
    acceptTerms: boolean;
  }) => call<Session>("/auth/register/complete", post(body)),
  login: (identifier: string, password: string) =>
    call<Session>("/auth/login", post({ identifier, password })),
  // With a code, on WhatsApp unless SMS is asked for; e-mails get a mail.
  codeStart: (identifier: string, channel?: "whatsapp" | "sms") =>
    call<{ sentTo: string }>("/auth/code/start", post({ identifier, channel })),
  codeLogin: (identifier: string, code: string) =>
    call<Session>("/auth/code/login", post({ identifier, code })),
  forgotPassword: (identifier: string) =>
    call<{ sentTo: string }>("/auth/password/forgot", post({ identifier })),
  resetPassword: (identifier: string, code: string, password: string) =>
    call<Session>("/auth/password/reset", post({ identifier, code, password })),
  // The answer is a new session: every other device is signed out.
  changePassword: (current: string, password: string) =>
    call<Session>("/auth/password/change", post({ current, password })),
  contactRequest: (identifier: string) =>
    call<{ sentTo: string }>("/auth/contact/request", post({ identifier })),
  contactVerify: (identifier: string, code: string) =>
    call<UserView>("/auth/contact/verify", post({ identifier, code })),
};

export const api = {
  me: () => call<UserView>("/me"),
  setFirstName: (firstName: string) =>
    call<UserView>("/me", {
      method: "PATCH",
      body: JSON.stringify({ firstName }),
    }),
  activateProfile: (type: ProfileType) =>
    call<UserView>("/me/profiles", {
      method: "POST",
      body: JSON.stringify({ type }),
    }),
  acceptTerms: () => call<UserView>("/me/terms", { method: "POST" }),
  devices: () => call<Device[]>("/me/sessions"),
  endDevice: (id: string) =>
    call<void>(`/me/sessions/${id}`, { method: "DELETE" }),
  endOtherDevices: () =>
    call<void>("/me/sessions/end-others", { method: "POST" }),
  exportData: async () => {
    const res = await send("/me/export", {});
    if (!res.ok) await parse(res);
    return res.blob();
  },
  deletion: () => call<DeletionState>("/me/deletion"),
  deleteAccount: (password: string) =>
    call<void>("/me/deletion", post({ password })),
};

// A signed-in device, as "Appareils connectés" lists it.
export interface Device {
  id: string;
  kind: "APP" | "PHONE" | "COMPUTER";
  label: string;
  current: boolean;
  lastUsedAt: string;
}

export interface DeletionState {
  // What the person has to finish before.
  blockers: { message: string; link: string | null }[];
  // Money below the minimum withdrawal, lost with the account.
  forfeited: number;
}

export type SocialNetwork =
  | "TIKTOK"
  | "INSTAGRAM"
  | "FACEBOOK"
  | "YOUTUBE"
  | "SNAPCHAT"
  | "X"
  | "LINKEDIN"
  | "THREADS"
  | "TELEGRAM"
  | "WHATSAPP_STATUS";
export type CampaignPackage = "BASIC" | "PRO" | "PREMIUM" | "ELITE";
export type CampaignObjective = "AWARENESS" | "SALES" | "DOWNLOADS" | "TRAFFIC";
export type ContentType =
  | "PROVIDED_ASSETS"
  | "VIDEO_WITH_POSTERS"
  | "FACECAM"
  | "VLOG_DEMO_UNBOXING"
  | "FULL_EDITING"
  | "MOTION_DESIGN"
  | "FREE_BRIEF";
export type NoAssetsChoice = "CREATOR_VIDEOS" | "STUDIO";
export type ContentCase = "READY" | "PARTIAL" | "NONE";
export type CampaignStatus =
  | "DRAFT"
  | "PENDING_PAYMENT"
  | "PENDING_REVIEW"
  | "ACTIVE"
  | "PAUSED"
  | "REJECTED"
  | "COMPLETED";

export const CONTENT_CASE_LABELS: Record<
  ContentCase,
  { title: string; hint: string }
> = {
  READY: {
    title: "Contenu prêt",
    hint: "Tes visuels ou vidéos sont faits : les créateurs les publient.",
  },
  PARTIAL: {
    title: "Matière partielle",
    hint: "Logo, photos, rushes : les créateurs assemblent la vidéo.",
  },
  NONE: {
    title: "Rien pour l’instant",
    hint: "Les créateurs ou le Studio Viewzo créent tout à partir du brief.",
  },
};

export type CampaignFileKind = "IMAGE" | "VIDEO" | "AUDIO" | "PDF";
export type CampaignFilePurpose = "ASSET" | "BRIEF";

// Opened through a signed link that expires after a few hours.
export interface CampaignFile {
  id: string;
  purpose: CampaignFilePurpose;
  kind: CampaignFileKind;
  name: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
}

export const NETWORK_LABELS: Record<SocialNetwork, string> = {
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

export const PACKAGE_LABELS: Record<CampaignPackage, string> = {
  BASIC: "Basique",
  PRO: "Pro",
  PREMIUM: "Premium",
  ELITE: "Élite",
};

export const OBJECTIVE_LABELS: Record<CampaignObjective, string> = {
  AWARENESS: "Notoriété",
  SALES: "Ventes",
  DOWNLOADS: "Téléchargements",
  TRAFFIC: "Trafic",
};

export const CONTENT_TYPE_LABELS: Record<ContentType, string> = {
  PROVIDED_ASSETS: "Publier mes éléments tels quels",
  VIDEO_WITH_POSTERS: "Vidéo avec mes affiches",
  FACECAM: "Face caméra",
  VLOG_DEMO_UNBOXING: "Vlog, démo ou unboxing",
  FULL_EDITING: "Montage complet",
  MOTION_DESIGN: "Motion design",
  FREE_BRIEF: "Brief libre",
};

export const STATUS_LABELS: Record<CampaignStatus, string> = {
  DRAFT: "Brouillon",
  PENDING_PAYMENT: "À payer",
  PENDING_REVIEW: "En vérification",
  ACTIVE: "Active",
  PAUSED: "En pause",
  REJECTED: "Refusée",
  COMPLETED: "Terminée",
};

export type Unavailable =
  | { reason: "PACKAGE"; requiredPackage: CampaignPackage }
  | { reason: "BUDGET"; missingAmount: number };

export interface Quote {
  options: {
    network: SocialNetwork;
    minBudget: number;
    selected: boolean;
    unavailable: Unavailable | null;
  }[];
  minBudget: number;
  overLimit: SocialNetwork[];
  allocation: {
    network: SocialNetwork;
    budget: number;
    estimatedViews: number;
    // What a creator earns there.
    creatorRatePer1000: number;
  }[];
  estimatedViews: number;
}

export interface CampaignInput {
  title: string;
  objective: CampaignObjective;
  countries: string[];
  cities?: string[];
  startsAt: string;
  endsAt: string;
  package: CampaignPackage;
  budget: number;
  platforms: { network: SocialNetwork; contentType: ContentType }[];
  // Saved without being sent.
  draft?: boolean;
  contentCase: ContentCase;
  fileIds?: string[];
  briefFileIds?: string[];
  assetUrls?: string[];
  noAssetsChoice?: NoAssetsChoice;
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

// What creators read before posting.
export interface CampaignBrief {
  contentCase: ContentCase;
  noAssetsChoice: NoAssetsChoice | null;
  keyMessage: string | null;
  callToAction: string | null;
  caption: string | null;
  sound: string | null;
  productDetails: string | null;
  assetUrls: string[];
  files: CampaignFile[];
  faceRequired: boolean;
  language: string;
  minDurationSec: number | null;
  maxDurationSec: number | null;
  tone: string | null;
  mandatoryElements: string[];
  forbiddenElements: string[];
  examples: string[];
}

export interface CampaignView extends CampaignBrief {
  id: string;
  code: string;
  title: string;
  objective: CampaignObjective;
  countries: string[];
  cities: string[];
  shipsProduct: boolean;
  productPickup: string | null;
  startsAt: string;
  endsAt: string;
  package: CampaignPackage;
  budget: number;
  status: CampaignStatus;
  statusReason: string | null;
  // Null until the budget is in escrow.
  fundedAt: string | null;
  spent: number;
  completedAt: string | null;
  // Given back when it closed.
  refunded: number;
  // Paid so far.
  verifiedViews: number;
  // The refused campaign this one corrects, and why it was refused.
  corrects: { id: string; reason: string | null } | null;
  // The campaign made again from this one.
  copyId: string | null;
  platforms: {
    network: SocialNetwork;
    contentType: ContentType;
    budget: number;
    estimatedViews: number;
    creators: number;
  }[];
  estimatedViews: number;
  createdAt: string;
}

export const campaignsApi = {
  quote: (
    pkg: CampaignPackage,
    budget: number,
    platforms: { network: SocialNetwork; contentType: ContentType }[],
  ) =>
    call<Quote>(
      `/campaigns/quote?${new URLSearchParams({
        package: pkg,
        budget: String(budget),
        platforms: platforms.map((p) => p.network).join(","),
        contentTypes: platforms.map((p) => p.contentType).join(","),
      })}`,
    ),
  create: (input: CampaignInput) =>
    call<CampaignView>("/campaigns", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  // Only while the campaign is a draft or waits for its payment.
  update: (id: string, input: CampaignInput) =>
    call<CampaignView>(`/campaigns/${id}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  remove: (id: string) => call<void>(`/campaigns/${id}`, { method: "DELETE" }),
  send: (id: string) =>
    call<CampaignView>(`/campaigns/${id}/send`, { method: "POST" }),
  pause: (id: string) =>
    call<CampaignView>(`/campaigns/${id}/pause`, { method: "POST" }),
  resume: (id: string) =>
    call<CampaignView>(`/campaigns/${id}/resume`, { method: "POST" }),
  // A refused or finished campaign again, as a draft.
  copy: (id: string) =>
    call<CampaignView>(`/campaigns/${id}/copy`, { method: "POST" }),
  // From the wallet, while the campaign runs.
  addBudget: (id: string, amount: number) =>
    call<{ budget: number }>(`/campaigns/${id}/budget`, post({ amount })),
  get: (id: string) => call<CampaignView>(`/me/campaigns/${id}`),
  list: () => call<CampaignView[]>("/me/campaigns"),
  // In one request; bigger files go through sendCampaignFile (campaign-upload.ts).
  uploadFile: (file: File, purpose: CampaignFilePurpose = "ASSET") => {
    const form = new FormData();
    form.append("purpose", purpose);
    form.append("file", file);
    return upload<CampaignFile>("/me/campaign-files", form);
  },
};

// A file sent in parts, so that a cut only costs the part under way.
export interface CampaignUpload {
  id: string;
  sizeBytes: number;
  partBytes: number;
  parts: number;
  // Numbers of the parts that arrived, from 1.
  received: number[];
  // Parts go straight to R2 with a signed URL, not through the API.
  direct?: boolean;
}

export const campaignUploadsApi = {
  start: (file: File, purpose: CampaignFilePurpose) =>
    call<CampaignUpload>(
      "/me/campaign-uploads",
      post({ name: file.name, sizeBytes: file.size, purpose }),
    ),
  get: (id: string) => call<CampaignUpload>(`/me/campaign-uploads/${id}`),
  partUrl: (id: string, n: number) =>
    call<{ url: string; size: number }>(`/me/campaign-uploads/${id}/parts/${n}/url`, {
      method: "POST",
    }),
  partDone: (id: string, n: number, etag: string) =>
    call<{ received: number }>(`/me/campaign-uploads/${id}/parts/${n}/done`, post({ etag })),
  complete: (id: string) =>
    call<CampaignFile>(`/me/campaign-uploads/${id}/complete`, {
      method: "POST",
    }),
  cancel: (id: string) =>
    call<void>(`/me/campaign-uploads/${id}`, { method: "DELETE" }),
};

export { formatFcfa } from "./format";

export type TransactionType =
  | "DEPOSIT"
  | "ESCROW"
  | "EARNING"
  | "COMMISSION"
  | "WITHDRAWAL"
  | "REFUND";
export type PaymentStatus =
  | "REQUESTED"
  | "PROCESSING"
  | "SUCCEEDED"
  | "FAILED"
  | "REJECTED";

export const TRANSACTION_LABELS: Record<TransactionType, string> = {
  DEPOSIT: "Recharge",
  ESCROW: "Séquestre campagne",
  EARNING: "Gain",
  COMMISSION: "Commission",
  WITHDRAWAL: "Retrait",
  REFUND: "Remboursement",
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  REQUESTED: "En attente de validation",
  PROCESSING: "En cours",
  SUCCEEDED: "Réussi",
  FAILED: "Échoué",
  REJECTED: "Refusé",
};

export interface WalletSummary {
  currency: string;
  available: number;
  held: number;
  // Earnings of posts under dispute.
  frozen: number;
  pendingWithdrawals: number;
  escrow: number;
  // Where the money in escrow is.
  escrows: {
    id: string;
    title: string;
    code: string;
    status: CampaignStatus;
    budget: number;
    left: number;
    endsAt: string;
  }[];
  // Brand account orders paid and not finished (module COMPTES_MARQUE).
  brandEscrows?: {
    id: string;
    code: string;
    brandName: string;
    status: string;
    left: number;
  }[];
  minWithdrawal: number;
  // The next date money opens, and how much.
  nextRelease: { at: string; amount: number } | null;
  // The name on the checked ID.
  verifiedName: string | null;
  withdrawalsOpen: boolean;
  provider: string;
  operators: string[];
}

export interface WalletTransaction {
  id: string;
  type: TransactionType;
  amount: number;
  status: "PENDING" | "COMPLETED" | "CANCELLED";
  availableAt: string;
  frozen: boolean;
  note: string | null;
  // What the line was for, and the views it paid.
  campaign: { title: string; code: string } | null;
  campaignId: string | null;
  views: number | null;
  payment: {
    reference: string;
    status: PaymentStatus;
    provider: string;
  } | null;
  createdAt: string;
}

export interface PaymentView {
  id: string;
  kind: "PAYIN" | "PAYOUT";
  reference: string;
  amount: number;
  status: PaymentStatus;
  failureReason: string | null;
  campaignId: string | null;
  checkoutUrl: string | null;
  // Withdrawals only: where the money goes.
  phone?: string | null;
  beneficiaryName?: string | null;
  operator?: string | null;
  // The team waits before sending it, and says why.
  holdReason?: string | null;
  createdAt: string;
  completedAt: string | null;
}

/** Public check of a shared pay receipt: never the amount, only a yes or no. */
export interface ReceiptCheck {
  valid: boolean;
  paidAt?: string;
  firstName?: string | null;
  amountMatches?: boolean | null;
}

export const receiptApi = {
  minimum: () => call<{ minWithdrawal: number }>("/payments/minimum"),
  check: (reference: string, amount?: number) =>
    call<ReceiptCheck>(
      `/payments/receipts/${encodeURIComponent(reference.trim())}${amount ? `?amount=${amount}` : ""}`,
    ),
};

export const walletApi = {
  summary: () => call<WalletSummary>("/me/wallet"),
  transactions: () => call<WalletTransaction[]>("/me/wallet/transactions"),
  withdrawals: () => call<PaymentView[]>("/me/wallet/withdrawals"),
  deposit: (amount: number) =>
    call<PaymentView>("/me/wallet/deposits", {
      method: "POST",
      body: JSON.stringify({ amount }),
    }),
  withdraw: (input: {
    amount: number;
    beneficiaryName: string;
    phone?: string;
    operator?: string;
  }) =>
    call<PaymentView>("/me/wallet/withdrawals", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  payCampaign: (campaignId: string, method: "WALLET" | "MOBILE_MONEY") =>
    call<PaymentView | { funded: true }>(`/campaigns/${campaignId}/pay`, {
      method: "POST",
      body: JSON.stringify({ method }),
    }),
  payment: (reference: string) => call<PaymentView>(`/payments/${reference}`),
};

export type AccountStatus =
  | "PENDING"
  | "ELIGIBLE"
  | "NEEDS_FIX"
  | "NOT_ELIGIBLE"
  | "SUSPENDED";

export const ACCOUNT_STATUS_LABELS: Record<AccountStatus, string> = {
  PENDING: "En vérification",
  ELIGIBLE: "Éligible",
  NEEDS_FIX: "À corriger",
  NOT_ELIGIBLE: "Non éligible",
  SUSPENDED: "Suspendu",
};

export type AutoRejection = "NOT_FOUND" | "ANONYMOUS";
export type FollowersSource = "CREATOR" | "ADMIN" | "SYSTEM";

export const AUTO_REJECTION_LABELS: Record<AutoRejection, string> = {
  NOT_FOUND: "Compte introuvable",
  ANONYMOUS: "Compte anonyme",
};

export const FOLLOWERS_SOURCE_LABELS: Record<FollowersSource, string> = {
  CREATOR: "déclaré par le créateur",
  ADMIN: "saisi par l’équipe",
  SYSTEM: "lu sur le réseau",
};

// A creator's account in "Mes comptes".
export interface MyAccount {
  id: string;
  network: SocialNetwork;
  handle: string;
  status: AccountStatus;
  statusReason: string | null;
  retryAfter: string | null;
  reviewDueAt: string | null;
  followers: number | null;
  avgStatusViews: number | null;
  declaredFollowers: number | null;
  autoRejection: AutoRejection | null;
  // How to prove the account is theirs, while it is being checked.
  verification: {
    kind: "BIO_CODE" | "WHATSAPP";
    code: string;
    contactNumber?: string;
    whatsappLink?: string;
  } | null;
  createdAt: string;
}

export const accountsApi = {
  list: () => call<MyAccount[]>("/me/accounts"),
  add: (input: {
    network: SocialNetwork;
    handle: string;
    followers?: number;
    notAnonymous: boolean;
  }) =>
    call<MyAccount>("/me/accounts", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  resubmit: (id: string) =>
    call<MyAccount>(`/me/accounts/${id}/resubmit`, { method: "POST" }),
  remove: (id: string) =>
    call<void>(`/me/accounts/${id}`, { method: "DELETE" }),
};

export type IdentityStatus =
  | "STARTED"
  | "IN_REVIEW"
  | "APPROVED"
  | "DECLINED"
  | "ABANDONED";

export const IDENTITY_STATUS_LABELS: Record<IdentityStatus, string> = {
  STARTED: "Commencée",
  IN_REVIEW: "En examen par l’équipe",
  APPROVED: "Vérifiée",
  DECLINED: "Refusée",
  ABANDONED: "Interrompue",
};

export interface IdentityCheckView {
  id: string;
  status: IdentityStatus;
  fullName: string | null;
  documentType: string | null;
  reason: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export interface IdentityStatusView {
  available: boolean;
  verified: boolean;
  needsProfile: boolean;
  check: IdentityCheckView | null;
  retryAfter: string | null;
}

export const identityApi = {
  status: () => call<IdentityStatusView>("/me/identity"),
  // Front and back of the ID and a selfie, checked at once.
  submit: (photos: { front: Blob; back?: Blob; selfie: Blob }) => {
    const form = new FormData();
    form.append("front", photos.front, "front.jpg");
    if (photos.back) form.append("back", photos.back, "back.jpg");
    form.append("selfie", photos.selfie, "selfie.jpg");
    return upload<IdentityCheckView>("/me/identity", form);
  },
};

interface StaffUser {
  firstName?: string | null;
  phone: string | null;
  email?: string | null;
  country: string;
}

/** How the team calls a person: first name, else how they sign in. */
export const nameOf = (user: {
  firstName?: string | null;
  phone: string | null;
  email?: string | null;
}) => user.firstName ?? contactOf(user);

// How the team recognises an account: its number, else its email.
export function contactOf(user: {
  phone: string | null;
  email?: string | null;
}) {
  return user.phone ?? user.email ?? "—";
}

export type StaffRole =
  | "SUPER_ADMIN"
  | "COUNTRY_MANAGER"
  | "MODERATOR"
  | "FINANCE"
  | "SUPPORT";

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  SUPER_ADMIN: "Super-admin",
  COUNTRY_MANAGER: "Responsable pays",
  MODERATOR: "Modérateur",
  FINANCE: "Finance",
  SUPPORT: "Support",
};

// What each role may decide on; the API checks it again.
export const CAN_MODERATE: StaffRole[] = [
  "SUPER_ADMIN",
  "COUNTRY_MANAGER",
  "MODERATOR",
];
export const CAN_PAY: StaffRole[] = ["SUPER_ADMIN", "FINANCE"];

export interface StaffOverview {
  // The member's own role and countries (empty: all countries).
  me: { staffRole: StaffRole; countries: string[] };
  accounts: number;
  identity: number;
  campaigns: number;
  withdrawals: number;
  // Posts waiting for review, and those the fraud rules flag.
  assignments: number;
  alerts: number;
  // Open disputes, and those open for more than 72 h.
  disputes: number;
  overdueDisputes: number;
}

export interface StaffAccount {
  id: string;
  network: SocialNetwork;
  handle: string;
  profileUrl: string | null;
  verificationCode: string;
  status: AccountStatus;
  statusReason: string | null;
  followers: number | null;
  avgStatusViews: number | null;
  declaredFollowers: number | null;
  followersSource: FollowersSource | null;
  notAnonymousConfirmed: boolean;
  autoRejection: AutoRejection | null;
  autoCheckedAt: string | null;
  submittedAt: string;
  user: StaffUser & { id: string };
  otherAccounts: {
    network: SocialNetwork;
    handle: string;
    status: AccountStatus;
  }[];
}

export interface StaffCampaign extends CampaignView {
  // accepted: campaigns the team already let through.
  advertiser: StaffUser & { level: number; accepted: number };
}

export type JournalGroup =
  | "MONEY"
  | "POSTS"
  | "CAMPAIGNS"
  | "PEOPLE"
  | "MARKET"
  | "SETTINGS";

export interface JournalEntry {
  id: string;
  at: string;
  // Null: done by Viewzo on its own.
  by: string | null;
  byTeam: boolean;
  group: JournalGroup;
  title: string;
  tone: "good" | "bad" | "wait" | "neutral";
  subject: string;
  reason: string | null;
  link: string | null;
}

export type BookCheckKey =
  | "payins"
  | "payouts"
  | "campaigns"
  | "posts"
  | "lives"
  | "balances";

export interface BookCheck {
  key: BookCheckKey;
  problems: number;
  // References of the first ones, to look them up.
  examples: string[];
}

interface MoneyHeld {
  escrow: { campaigns: number; lives: number };
  wallets: { available: number; held: number };
  requested: { amount: number; count: number };
}

/** What each queue holds and how long its first entry has waited. */
export interface StaffHome {
  posts: { oldest: string | null; views: number };
  accounts: { oldest: string | null };
  identity: {
    oldest: string | null;
    liveness: number | null;
    faceMatch: number | null;
  };
  campaigns: { oldest: string | null; paid: number };
  disputes: { oldest: string | null; frozen: number };
  withdrawals: { oldest: string | null; amount: number | null };
  // Null while the module is off.
  lives: number | null;
  reports: number | null;
  // Finance only.
  money: MoneyHeld | null;
  checks: BookCheck[] | null;
  decisions: JournalEntry[];
}

export interface StaffFinances extends MoneyHeld {
  // Six months, oldest first; the last one is under way.
  months: {
    month: string;
    in: number;
    inCount: number;
    out: number;
    outCount: number;
    commission: number;
  }[];
  checks: BookCheck[];
  checkedAt: string;
}

export interface BookLine {
  at: string;
  kind: "PAYIN" | "PAYOUT" | "COMMISSION";
  reference: string;
  provider?: string | null;
  name?: string | null;
  label: string | null;
  amount: number;
}

export type PeopleKind = "ALL" | "CREATOR" | "ADVERTISER" | "SUSPENDED";

export interface StaffPerson {
  id: string;
  name: string;
  firstName: string | null;
  // Half hidden: the whole number is in the person's file.
  phone: string | null;
  email: string | null;
  country: string;
  createdAt: string;
  profiles: { type: ProfileType; level: number }[];
  shopSuspended: boolean;
  identity: IdentityStatus | null;
  balance: number;
  accountsToReview: number;
  accountsSuspended: number;
  postsToReview: number;
  postsToFix: number;
  withdrawals: number;
  campaignsToPay: number;
  campaignsToReview: number;
  campaignsActive: number;
  disputes: number;
}

export type FoundRecord =
  | {
      kind: "CAMPAIGN";
      title: string;
      code: string;
      status: CampaignStatus;
      userId: string;
    }
  | {
      kind: "ACCOUNT";
      title: string;
      code: string;
      status: AccountStatus;
      network: SocialNetwork;
    };

export interface StaffNote {
  id: string;
  body: string;
  at: string;
  by: string | null;
}

/** The queue, then what was sent or refused. */
export type WithdrawalView = "REQUESTED" | "PROCESSING" | "DONE" | "REFUSED";

export interface StaffWithdrawal extends PaymentView {
  userId: string;
  beneficiaryName: string | null;
  phone: string | null;
  operator: string | null;
  // Large withdrawals need two different finance members.
  needsSecondApproval: boolean;
  firstApprovedById: string | null;
  firstApprovedBy: string | null;
  reviewedBy: string | null;
  heldAt: string | null;
  // False: well above what this person usually takes out. Null: a first one.
  usualAmount: boolean | null;
  sentBefore: number;
  enoughBalance: boolean;
  openDisputes: string[];
  // Name on the verified ID and whether the Mobile Money holder matches it.
  verifiedName: string | null;
  nameMatches: boolean | null;
  user: StaffUser & { profiles: { type: ProfileType; level: number }[] };
}

export interface StaffIdentityCheck extends IdentityCheckView {
  userId: string;
  user: StaffUser & { profiles: { type: ProfileType; level: number }[] };
  dateOfBirth: string | null;
  documentCountry: string | null;
  documentNumberLast4: string | null;
  livenessScore: number | null;
  faceMatchScore: number | null;
  providerStatus: string | null;
  // Other accounts that showed the same document.
  sameDocumentUsers: string[];
}

export interface StaffMember {
  id: string;
  firstName: string | null;
  phone: string | null;
  email: string | null;
  country: string;
  staffRole: StaffRole;
  staffCountries: string[];
  createdAt: string;
}

export interface MemberRights {
  staffRole: StaffRole;
  countries?: string[];
}

export const post = (body: object) => ({
  method: "POST",
  body: JSON.stringify(body),
});

// One archived month of the journal: its rows, as a .jsonl.gz file.
export interface JournalArchive {
  month: string;
  rows: number;
  bytes: number;
}

export const staffApi = {
  overview: () => call<StaffOverview>("/staff/overview"),
  home: () => call<StaffHome>("/staff/home"),
  finances: () => call<StaffFinances>("/staff/finances"),
  // month: "2026-12"
  bookLines: (month: string) =>
    call<BookLine[]>(`/staff/finances/export?month=${month}`),
  journal: (group?: JournalGroup, before?: string) =>
    call<{ items: JournalEntry[]; more: boolean }>(
      `/staff/audit/journal${query({ group, before })}`,
    ),
  // Months older than six moved out of the base, newest first.
  journalArchives: () => call<JournalArchive[]>("/staff/audit/archives"),
  journalArchive: async (month: string) => {
    const res = await send(`/staff/audit/archives/${month}`, {});
    if (!res.ok) await parse(res);
    return res.blob();
  },
  people: (q?: string, kind?: PeopleKind, page = 0) =>
    call<{
      total: number;
      more: boolean;
      found: FoundRecord[];
      items: StaffPerson[];
    }>(`/staff/users${query({ q, kind, page: String(page) })}`),
  addNote: (id: string, text: string) =>
    call<StaffNote[]>(`/staff/users/${id}/notes`, post({ text })),
  writeTo: (id: string, text: string) =>
    call(`/staff/users/${id}/message`, post({ text })),
  suspend: (id: string, reason: string) =>
    call(`/staff/users/${id}/suspend`, post({ reason })),
  restore: (id: string, reason: string) =>
    call(`/staff/users/${id}/restore`, post({ reason })),
  accounts: () => call<StaffAccount[]>("/staff/accounts"),
  // Accounts the system refused on its own, so the team can catch mistakes.
  autoRejectedAccounts: () => call<StaffAccount[]>("/staff/accounts?auto=1"),
  accountByCode: (code: string) =>
    call<StaffAccount>(`/staff/accounts/by-code/${encodeURIComponent(code)}`),
  reviewAccount: (
    id: string,
    input: {
      status: Exclude<AccountStatus, "PENDING">;
      reason?: string;
      followers?: number;
      avgStatusViews?: number;
    },
  ) => call<StaffAccount>(`/staff/accounts/${id}/review`, post(input)),
  campaigns: () => call<StaffCampaign[]>("/staff/campaigns"),
  reviewCampaign: (
    id: string,
    input: {
      status: "ACTIVE" | "REJECTED";
      reason?: string;
      // Refused for now: the advertiser corrects a copy.
      correction?: boolean;
    },
  ) => call<CampaignView>(`/staff/campaigns/${id}/review`, post(input)),
  withdrawals: (status: WithdrawalView = "REQUESTED", month?: string) =>
    call<StaffWithdrawal[]>(`/staff/withdrawals${query({ status, month })}`),
  holdWithdrawal: (id: string, hold: boolean, reason?: string) =>
    call<PaymentView>(`/staff/withdrawals/${id}/hold`, post({ hold, reason })),
  // One member prepares the group, another one sends it.
  groupWithdrawals: (step: "PREPARE" | "SEND", ids: string[]) =>
    call<{ done: string[]; failed: { id: string; message: string }[] }>(
      "/staff/withdrawals/group",
      post({ step, ids }),
    ),
  reviewWithdrawal: (
    id: string,
    input: { decision: "APPROVE" | "REJECT"; reason?: string },
  ) =>
    call<PaymentView & { awaitingSecondApproval?: boolean }>(
      `/staff/withdrawals/${id}/review`,
      post(input),
    ),
  // Closes a payout whose provider result never came, after checking it there.
  resolveWithdrawal: (
    id: string,
    input: { outcome: "SUCCEEDED" | "FAILED"; reason: string },
  ) => call<PaymentView>(`/staff/withdrawals/${id}/resolve`, post(input)),
  identityChecks: () => call<StaffIdentityCheck[]>("/staff/identity"),
  reviewIdentity: (
    id: string,
    input: { decision: "APPROVE" | "DECLINE" | "RETRY"; reason?: string },
  ) => call<IdentityCheckView>(`/staff/identity/${id}/review`, post(input)),
  members: () => call<StaffMember[]>("/staff/members"),
  addMember: (phone: string, rights: MemberRights) =>
    call<StaffMember>("/staff/members", post({ phone, ...rights })),
  updateMember: (id: string, rights: MemberRights) =>
    call<StaffMember>(`/staff/members/${id}`, {
      method: "PATCH",
      body: JSON.stringify(rights),
    }),
  removeMember: (id: string) =>
    call<void>(`/staff/members/${id}`, { method: "DELETE" }),
};

export interface AllowedCountry {
  code: string;
  enabled: boolean;
}

/** A country as the back-office shows it, with what helps decide when to open it. */
export interface CountryRow extends AllowedCountry {
  openedAt: string | null;
  users: number;
  activeCampaigns: number;
  waiting: number;
}

export interface WaitingPerson {
  id: string;
  contact: string;
  kind: "phone" | "email";
  createdAt: string;
  notifiedAt: string | null;
}

// Countries Viewzo works in; the list is public, changes are super admin only.
export const countriesApi = {
  enabled: () => call<string[]>("/countries"),
  // Listed by the team but not open yet: still offered, for the waiting list.
  coming: () => call<string[]>("/countries/coming"),
  // Country of the visit, as Cloudflare sees it; null when unknown.
  here: () => call<{ country: string | null }>("/countries/here"),
  joinWaitlist: (identifier: string, country?: string) =>
    call<{ country: string }>("/countries/waitlist", post({ identifier, country })),
  all: () => call<CountryRow[]>("/staff/countries"),
  elsewhere: () =>
    call<{ code: string; waiting: number }[]>("/staff/countries/elsewhere"),
  waitlist: (code: string) =>
    call<WaitingPerson[]>(`/staff/countries/${code}/waitlist`),
  notifyByMail: (code: string, name: string) =>
    call<{ sent: number; failed: number }>(
      `/staff/countries/${code}/waitlist/notify`,
      post({ name }),
    ),
  markNotified: (code: string, id: string) =>
    call<{ marked: boolean }>(
      `/staff/countries/${code}/waitlist/${id}/notified`,
      post({}),
    ),
  add: (code: string) =>
    call<AllowedCountry>("/staff/countries", post({ code })),
  set: (code: string, enabled: boolean) =>
    call<AllowedCountry>(`/staff/countries/${code}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }),
};

// ---- Posts, proofs and reviews -------------------------------------------

export type PostReviewStatus =
  | "TO_REVIEW"
  | "VALIDATED"
  | "NEEDS_FIX"
  | "REJECTED";

export const REVIEW_STATUS_LABELS: Record<PostReviewStatus, string> = {
  TO_REVIEW: "À vérifier",
  VALIDATED: "Validé",
  NEEDS_FIX: "À corriger",
  REJECTED: "Refusé",
};

export const REVIEW_STATUS_TONES: Record<PostReviewStatus, string> = {
  TO_REVIEW: "pending",
  VALIDATED: "paid",
  NEEDS_FIX: "pending",
  REJECTED: "refused",
};

export interface ProofView {
  id: string;
  kind: "SCREENSHOT" | "LINK";
  url: string | null;
  fileUrl: string | null;
  capturedAt: string | null;
  declaredViews: number | null;
  uploadedAt: string;
  // The screenshot was erased at the end of its keeping time.
  fileErasedAt: string | null;
}

// A post is paid, and billed, from this many validated views.
export const MIN_PAID_VIEWS = 500;

export type DisputeSide = "CREATOR" | "ADVERTISER";
export type DisputeOutcome = "KEEP" | "SET_VIEWS" | "REJECT_POST";

export const DISPUTE_OUTCOME_LABELS: Record<DisputeOutcome, string> = {
  KEEP: "Décision maintenue",
  SET_VIEWS: "Vues corrigées",
  REJECT_POST: "Publication refusée",
};

export interface DisputeView {
  id: string;
  side: DisputeSide;
  reason: string;
  status: "OPEN" | "RESOLVED";
  outcome: DisputeOutcome | null;
  decisionReason: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export const disputesApi = {
  // The post's creator or the campaign's advertiser.
  open: (postId: string, reason: string) =>
    call<DisputeView>(`/me/posts/${postId}/disputes`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
};

export interface CreatorAssignment {
  id: string;
  status: "ACCEPTED" | "SUBMITTED";
  postUrl: string | null;
  acceptedAt: string;
  submittedAt: string | null;
  reviewStatus: PostReviewStatus;
  reviewReason: string | null;
  validViews: number;
  earned: number;
  minPaidViews: number;
  dispute: DisputeView | null;
  declaredViews: number | null;
  proofs: ProofView[];
  proofPlan: ProofPlan | null;
  // Dated screenshots (H+1 to J+30) on every network but statuts.
  capturePlan: ProofPlan | null;
  // The team's second look at a paid post, 30 days on.
  onlineCheck: { dueAt: string; doneAt: string | null } | null;
  task: CreatorTask;
}

// A task as a creator sees it: the brief and their rate, never the budget.
export interface CreatorTask {
  id: string;
  // No accepted account on the network yet.
  locked: boolean;
  network: SocialNetwork;
  contentType: ContentType;
  creatorRatePer1000: number;
  campaign: CampaignBrief & { title: string; hashtag: string; endsAt: string };
}

// What a creator lacks for a task, besides an account on its network.
export type TaskNeed =
  | "IDENTITY"
  | "PROVIDED"
  | "ORIGINAL"
  | "SPECIALTY"
  | "FACE";

export interface ClosedTask {
  id: string;
  network: SocialNetwork;
  contentType: ContentType;
  creatorRatePer1000: number;
  campaign: { title: string; endsAt: string };
  needs: TaskNeed[];
  faceRequired: boolean;
  specialties: CreatorSpecialty[];
  hasAccount: boolean;
}

export type CreatorTaskType =
  | "POST_PROVIDED_VISUAL"
  | "POST_PROVIDED_VIDEO"
  | "CREATE_ORIGINAL_VIDEO"
  | "LIVE_SELLING"
  // Holds a brand's account (module COMPTES_MARQUE).
  | "BRAND_ACCOUNT";

export type CreatorSpecialty =
  | "FACECAM"
  | "VLOG"
  | "PRODUCT_DEMO"
  | "UNBOXING"
  | "TUTORIAL"
  | "DANCE_CHALLENGE"
  | "HUMOR_SKETCH"
  | "STREET_INTERVIEW"
  | "FULL_EDITING"
  | "MOTION_DESIGN"
  | "VOICE_OVER"
  | "PRODUCT_PHOTO";

export const SPECIALTY_LABELS: Record<CreatorSpecialty, string> = {
  FACECAM: "Face caméra",
  VLOG: "Vlog",
  PRODUCT_DEMO: "Démo ou test produit",
  UNBOXING: "Unboxing",
  TUTORIAL: "Tutoriel",
  DANCE_CHALLENGE: "Danse ou challenge",
  HUMOR_SKETCH: "Humour ou sketch",
  STREET_INTERVIEW: "Micro-trottoir",
  FULL_EDITING: "Montage complet",
  MOTION_DESIGN: "Motion design",
  VOICE_OVER: "Voix off",
  PRODUCT_PHOTO: "Photo produit",
};

export interface CreatorSkills {
  taskTypes: CreatorTaskType[];
  specialties: CreatorSpecialty[];
  showsFace: boolean;
  phoneModel: string | null;
  microphone: string | null;
  lighting: string | null;
  editingSoftware: string | null;
  exampleLinks: string[];
  languages: string[];
  countries: string[];
  cities: string[];
  themes: string[];
  tasksPerWeek: number;
}

export interface ProofPlan {
  steps: { label: string; dueAt: string | null; doneAt: string | null }[];
  nextDueAt: string | null;
}

export interface CreatorResults {
  validViews: number;
  earned: number;
  earnedThisMonth: number;
  toReview: number;
  needsFix: number;
  validated: number;
  rejected: number;
  validationRate: number | null;
}

async function upload<T>(path: string, form: FormData): Promise<T> {
  return parse<T>(await send(path, { method: "POST", body: form }));
}

export const creatorApi = {
  tasks: () => call<CreatorTask[]>("/me/tasks"),
  closedTasks: () => call<ClosedTask[]>("/me/tasks/closed"),
  accept: (taskId: string) =>
    call<CreatorAssignment>(`/tasks/${taskId}/accept`, { method: "POST" }),
  // Null until they are filled in for the first time.
  skills: async () => {
    // An empty answer, read as {}, before that.
    const skills = await call<Partial<CreatorSkills>>("/me/skills");
    return skills.taskTypes ? (skills as CreatorSkills) : null;
  },
  saveSkills: (input: Partial<CreatorSkills>) =>
    call<CreatorSkills>("/me/skills", {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  assignments: () => call<CreatorAssignment[]>("/me/assignments"),
  results: () => call<CreatorResults>("/me/results"),
  submitLink: (id: string, postUrl: string) =>
    call<CreatorAssignment>(`/me/assignments/${id}/submit`, {
      method: "POST",
      body: JSON.stringify({ postUrl }),
    }),
  addScreenshot: (id: string, file: File, declaredViews: number) => {
    const form = new FormData();
    form.append("file", file);
    form.append("declaredViews", String(declaredViews));
    // The file's date on the device stands for when the capture was taken.
    if (file.lastModified) {
      form.append("capturedAt", new Date(file.lastModified).toISOString());
    }
    return upload<{ ok: true }>(`/me/assignments/${id}/proofs`, form);
  },
};

// ---- Platform connections ------------------------------------------------

export interface Connection {
  network: SocialNetwork;
  available: boolean;
  connected: boolean;
  handle: string | null;
  lastError: string | null;
  connectedAt: string | null;
}

export const connectionsApi = {
  list: () => call<Connection[]>("/me/connections"),
  start: (network: SocialNetwork) =>
    call<{ url: string }>(`/me/connections/${network}/start`),
  disconnect: (network: SocialNetwork) =>
    call<void>(`/me/connections/${network}`, { method: "DELETE" }),
};

// ---- Notifications -------------------------------------------------------

export interface NotificationView {
  id: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export type NotificationGroup = "ACTIONS" | "MONEY" | "TASKS" | "LIVES";

export interface NotificationSettings {
  settings: Record<NotificationGroup, { app: boolean; email: boolean }>;
  // Without a confirmed address nothing goes out by e-mail.
  emailReady: boolean;
}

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

/** Something that waits for this person; gone once done. */
export interface Todo {
  id: string;
  kind: TodoKind;
  side: "CREATOR" | "ADVERTISER";
  title: string;
  detail: string;
  action: string;
  link: string;
  urgent: boolean;
  dueAt: string | null;
}

export const notificationsApi = {
  todo: () => call<Todo[]>("/me/notifications/todo"),
  settings: () => call<NotificationSettings>("/me/notifications/settings"),
  setChannel: (body: {
    group: NotificationGroup;
    app?: boolean;
    email?: boolean;
  }) =>
    call<NotificationSettings>("/me/notifications/settings", {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  list: () =>
    call<{ unread: number; items: NotificationView[] }>("/me/notifications"),
  unread: () => call<{ unread: number }>("/me/notifications/unread"),
  // The Firebase token of this browser, or null to stop its pushes.
  setPushToken: (token: string | null) =>
    call<{ push: boolean }>("/me/notifications/push-token", {
      method: "PUT",
      body: JSON.stringify({ token }),
    }),
  read: (ids?: string[]) =>
    call<{ unread: number }>("/me/notifications/read", {
      method: "POST",
      body: JSON.stringify(ids ? { ids } : {}),
    }),
};

// ---- Advertiser report ---------------------------------------------------

export interface CampaignReport {
  id: string;
  code: string;
  title: string;
  status: CampaignStatus;
  startsAt: string;
  endsAt: string;
  budget: number;
  spent: number;
  completedAt: string | null;
  refunded: number;
  verifiedViews: number;
  unbilledViews: number;
  costPer1000: number | null;
  posts: {
    total: number;
    validated: number;
    toReview: number;
    rejected: number;
  };
  byNetwork: { network: SocialNetwork; views: number; posts: number }[];
  byCountry: { country: string; views: number; posts: number }[];
  daily: { date: string; views: number }[];
  gallery: {
    id: string;
    network: SocialNetwork;
    country: string;
    handle: string | null;
    postUrl: string | null;
    views: number;
    imageUrl: string | null;
    submittedAt: string | null;
    dispute: DisputeView | null;
  }[];
}

/** The report behind a shared link. */
export interface SharedReport
  extends Pick<
    CampaignReport,
    | "code"
    | "title"
    | "status"
    | "startsAt"
    | "endsAt"
    | "completedAt"
    | "verifiedViews"
    | "byNetwork"
    | "byCountry"
    | "daily"
  > {
  // Validated ones.
  posts: number;
  // Null when the advertiser left the amounts out.
  money: Pick<
    CampaignReport,
    "budget" | "spent" | "refunded" | "costPer1000"
  > | null;
  gallery: Pick<
    CampaignReport["gallery"][number],
    "network" | "country" | "handle" | "postUrl" | "views"
  >[];
}

export const reportApi = {
  campaign: (id: string) => call<CampaignReport>(`/me/campaigns/${id}/report`),
  share: (id: string, amounts: boolean) =>
    call<{ token: string; expiresAt: string }>(
      `/me/campaigns/${id}/report/share`,
      post({ amounts }),
    ),
  shared: (token: string) =>
    call<SharedReport>(`/reports/${encodeURIComponent(token)}`),
};

// ---- Back-office: posts and creators --------------------------------------

export interface StaffPostRow {
  id: string;
  network: SocialNetwork;
  contentType: ContentType;
  campaign: { id: string; code: string; title: string };
  // Number half hidden.
  creator: StaffUser & { id: string };
  handle: string | null;
  postUrl: string | null;
  submittedAt: string | null;
  latestViews: number | null;
  validViews: number;
  proofs: number;
  riskScore: number;
  reviewStatus: PostReviewStatus;
}

export interface RiskSignal {
  code: string;
  level: "HIGH" | "MEDIUM";
  message: string;
}

export interface PostDossier {
  id: string;
  reviewStatus: PostReviewStatus;
  reviewReason: string | null;
  reviewedAt: string | null;
  riskScore: number;
  signals: RiskSignal[];
  network: SocialNetwork;
  contentType: ContentType;
  postUrl: string | null;
  acceptedAt: string;
  submittedAt: string | null;
  validViews: number;
  earned: number;
  onlineCheckedAt: string | null;
  stillOnline: boolean | null;
  onlineCheckDue: boolean;
  disputes: (DisputeView & { openedById: string })[];
  latestViews: number;
  expectedEarning: number;
  creatorRatePer1000: number;
  taskBudget: number;
  campaign: {
    id: string;
    code: string;
    title: string;
    keyMessage: string | null;
    callToAction: string | null;
    caption: string | null;
    endsAt: string;
    language: string;
    faceRequired: boolean;
    minDurationSec: number | null;
    maxDurationSec: number | null;
    mandatoryElements: string[];
    forbiddenElements: string[];
    assetUrls: string[];
  };
  creator: StaffUser & {
    id: string;
    createdAt: string;
    level: number;
    profileUrl: string | null;
    account: {
      id: string;
      handle: string;
      status: AccountStatus;
      followers: number | null;
      avgStatusViews: number | null;
    } | null;
    history: {
      validated: number;
      rejected: number;
      toReview: number;
      needsFix: number;
    };
    sharedDevice: (StaffUser & { id: string })[];
  };
  proofs: (ProofView & {
    sha256: string | null;
    deviceId: string | null;
    ip: string | null;
    // What the AI read on the capture; it only ever raises the fraud score.
    aiReading?: {
      views: number | null;
      handle: string | null;
      shownTime: string | null;
      isPostCapture: boolean | null;
      editSigns: boolean;
      editReason: string | null;
    } | null;
  })[];
  snapshots: {
    views: number;
    source: "CREATOR" | "STAFF" | "API";
    takenAt: string;
    by: string | null;
  }[];
  timeline: { at: string; label: string; by?: string | null }[];
}

export interface CreatorFile extends StaffUser {
  id: string;
  verifiedName: string | null;
  createdAt: string;
  priorityRank: number;
  profiles: { type: ProfileType; level: number }[];
  skills: {
    specialties: string[];
    languages: string[];
    countries: string[];
    cities: string[];
    tasksPerWeek: number;
    showsFace: boolean;
  } | null;
  accounts: {
    id: string;
    network: SocialNetwork;
    handle: string;
    status: AccountStatus;
    statusReason: string | null;
    followers: number | null;
    avgStatusViews: number | null;
  }[];
  earned: number;
  available: number;
  devices: number;
  sharedDevice: (StaffUser & { id: string })[];
  identityChecks: {
    id: string;
    status: IdentityStatus;
    reason: string | null;
    reviewedAt: string | null;
    updatedAt: string;
  }[];
  disputes: {
    id: string;
    side: DisputeSide;
    status: "OPEN" | "RESOLVED";
    outcome: DisputeOutcome | null;
    reason: string;
    createdAt: string;
    decidedAt: string | null;
    campaign: string;
  }[];
  campaigns: {
    id: string;
    code: string;
    title: string;
    status: CampaignStatus;
    budget: number;
    spent: number;
    fundedAt: string | null;
    createdAt: string;
    statusReason: string | null;
  }[];
  notes: StaffNote[];
  // Decisions on this person's posts.
  reviews: {
    id: string;
    action: PostAction;
    reason: string | null;
    assignmentId: string;
    createdAt: string;
    by: string | null;
  }[];
  posts: {
    id: string;
    network: SocialNetwork;
    campaign: { id: string; code: string; title: string };
    status: "ACCEPTED" | "SUBMITTED";
    reviewStatus: PostReviewStatus;
    reviewReason: string | null;
    riskScore: number;
    latestViews: number | null;
    validViews: number;
    earned: number;
    acceptedAt: string;
    submittedAt: string | null;
  }[];
  accountReviews: {
    id: string;
    network: SocialNetwork;
    status: AccountStatus;
    reason: string | null;
    createdAt: string;
    by: string | null;
  }[];
  payouts: {
    id: string;
    amount: number;
    status: PaymentStatus;
    operator: string | null;
    phone: string;
    failureReason: string | null;
    createdAt: string;
  }[];
}

export type PostAction = PostDecision | "VIEWS";

export type PostDecision =
  | "VALIDATE"
  | "NEEDS_FIX"
  | "REJECT"
  | "SUSPEND_ACCOUNT"
  | "STILL_ONLINE"
  | "REMOVED";

// Validated posts due for their 30-day online check.
export type PostQueue = PostReviewStatus | "ALL" | "ONLINE_CHECK";

export interface StaffDispute extends DisputeView {
  overdue: boolean;
  post: {
    id: string;
    network: SocialNetwork;
    campaign: {
      id: string;
      code: string;
      title: string;
      advertiser: { firstName: string | null };
    };
    creator: StaffUser & { id: string };
    postUrl: string | null;
    reviewStatus: PostReviewStatus;
    // What the team last said about the post.
    reviewReason: string | null;
    latestViews: number | null;
    // The last screenshot.
    proof: ProofView | null;
    creatorRatePer1000: number;
    // False once the campaign is closed: its budget went back.
    canSetViews: boolean;
    validViews: number;
    earned: number;
  };
}

export const staffDisputesApi = {
  list: (status: "OPEN" | "RESOLVED" = "OPEN") =>
    call<{ open: number; overdue: number; items: StaffDispute[] }>(
      `/staff/disputes?status=${status}`,
    ),
  decide: (
    id: string,
    input: { outcome: DisputeOutcome; reason: string; views?: number },
  ) =>
    call<DisputeView>(`/staff/disputes/${id}/decide`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
};

export const staffPostsApi = {
  list: (filters: {
    status?: PostQueue;
    network?: SocialNetwork;
    country?: string;
    q?: string;
    sort?: "risk" | "date";
  }) => {
    const params = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v) as [string, string][],
    );
    return call<{
      counts: Record<PostReviewStatus | "ONLINE_CHECK", number>;
      items: StaffPostRow[];
    }>(`/staff/posts?${params}`);
  },
  get: (id: string) => call<PostDossier>(`/staff/posts/${id}`),
  review: (
    id: string,
    input: { decision: PostDecision; views?: number; reason?: string },
  ) =>
    call<PostDossier>(`/staff/posts/${id}/review`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  creator: (id: string) => call<CreatorFile>(`/staff/creators/${id}`),
};

// ---- Modules switched on by the team ----------------------------------------

export type ModuleKey = "LIVE_SALES" | "MARKETPLACE" | "ZEDEKA" | "VIDEO_STUDIO" | "COMPTES_MARQUE";

/** What each module holds today. */
export interface ModuleActivity {
  LIVE_SALES: {
    lives: number;
    running: number;
    shops: number;
    creators: number;
    held: number;
  };
  MARKETPLACE: { shops: number; products: number };
  ZEDEKA: { deliveries: number };
  // Editing runs on each device: nothing held on Viewzo's side.
  VIDEO_STUDIO: Record<string, never>;
  COMPTES_MARQUE: { orders: number; accounts: number; posts: number; held: number };
}

/**
 * The video studio (module VIDEO_STUDIO), served apart: api.viewzo.app ->
 * studio.viewzo.app, api-beta.viewzo.app -> studio-beta.viewzo.app.
 */
export const STUDIO_URL =
  process.env.NEXT_PUBLIC_STUDIO_URL ??
  (/^https:\/\/api(-beta)?\./.test(API_URL)
    ? API_URL.replace(/^https:\/\/api/, "https://studio")
    : "http://localhost:8787");

export interface PlatformModuleView {
  key: ModuleKey;
  name: string;
  description: string;
  enabled: boolean;
  updatedAt: string | null;
}

const patch = (body: object) => ({
  method: "PATCH",
  body: JSON.stringify(body),
});

// The list of switched-on modules is public; only super admins switch them.
export const modulesApi = {
  enabled: () => call<ModuleKey[]>("/modules"),
  all: () => call<PlatformModuleView[]>("/staff/modules"),
  activity: () => call<ModuleActivity>("/staff/modules/activity"),
  set: (key: ModuleKey, enabled: boolean) =>
    call<{ key: ModuleKey; enabled: boolean; cancelled?: number }>(
      `/staff/modules/${key}`,
      patch({ enabled }),
    ),
};

// ---- Apprentissage (back-office, super admins) -----------------------------
// Our own models learn the tasks the AI does, and take them over tier by tier.

export interface LearningVersion {
  version: number;
  status: "ACTIVE" | "RETIRED" | "REJECTED";
  trained: number;
  tested: number;
  accuracy: number;
  threshold: number | null;
  coverage: number;
  surePrecision: number;
  createdAt: string;
}

export interface LearningTaskView {
  key: string;
  name: string;
  tier: number;
  ceiling: number;
  tierSince: string;
  trainedAt: string | null;
  note: string | null;
  rules: { target: number; minSure: number; coverageFor2: number; daysFor2: number; audit: number };
  model: Omit<LearningVersion, "status"> | null;
  last30: {
    cases: number;
    byModel: number;
    byAi: number;
    byRules: number;
    withoutAi: number | null;
    agreement: number | null;
    compared: number;
    surePrecision: number | null;
    sure: number;
    sureShare: number | null;
  };
  month: { spentUsd: number; aiCalls: number; savedUsd: number; byModel: number };
  versions: LearningVersion[];
}

export const learningApi = {
  get: () => call<{ tasks: LearningTaskView[] }>("/staff/learning"),
  setCeiling: (task: string, ceiling: number) =>
    call<LearningTaskView>(`/staff/learning/${task}/ceiling`, {
      method: "PUT",
      body: JSON.stringify({ ceiling }),
    }),
  train: (task: string) =>
    call<{ task: LearningTaskView }>(`/staff/learning/${task}/train`, post({})),
};

// ---- AI switches (back-office, super admins only) ----------------------------
// Never shown to customers: they are not told that an AI is at work.

export type AiFeatureKey = "live-intent" | "brand-replies" | "capture" | "brand-ideas" | "fraud-capture" | "eval";

export interface AiFeatureView {
  key: AiFeatureKey;
  name: string;
  description: string;
  fallback: string;
  enabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  calls: number;
  spentUsd: number;
}

export interface AiSettingsView {
  month: string;
  enabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  keySet: boolean;
  capUsd: number;
  spentUsd: number;
  features: AiFeatureView[];
  log: { at: string; by: string | null; feature: AiFeatureKey | "ALL"; enabled: boolean }[];
}

export const aiSettingsApi = {
  get: () => call<AiSettingsView>("/staff/ai-settings"),
  set: (feature: AiFeatureKey | "ALL", enabled: boolean) =>
    call<{ feature: string; enabled: boolean }>(`/staff/ai-settings/${feature}`, patch({ enabled })),
};

// ---- Comptes Marque: rules and pay per country (back-office) ----------------

export type BrandSettingGroup =
  | "WINDOWS"
  | "WARMUP"
  | "CREATOR_PAY"
  | "BRAND_PRICES"
  | "ELIGIBILITY"
  | "LATE"
  | "HEALTH"
  | "PROFILE";

export interface BrandSettingSpec {
  label: string;
  group: BrandSettingGroup;
  min: number;
  max: number;
  list?: true;
  unit?: string;
}

export type BrandSettingValues = Record<string, number | number[]>;

export interface BrandCountrySettings {
  country: string;
  enabled: boolean;
  timeZone: string;
  overrides: BrandSettingValues;
  /** The country's own defaults: 20 % more in Côte d'Ivoire and Senegal. */
  defaults?: BrandSettingValues;
  values: BrandSettingValues;
  updatedAt: string | null;
}

export const brandSettingsApi = {
  all: () =>
    call<{
      specs: Record<string, BrandSettingSpec>;
      defaults: BrandSettingValues;
      countries: BrandCountrySettings[];
    }>("/staff/brand-accounts/settings"),
  save: (country: string, values: BrandSettingValues, reason?: string) =>
    call<{ country: string; overrides: BrandSettingValues; values: BrandSettingValues }>(
      `/staff/brand-accounts/settings/${country}`,
      { method: "PUT", body: JSON.stringify({ values, reason }) },
    ),
};

// ---- Live selling on TikTok -----------------------------------------------

export type LiveMode = "CREATORS" | "SELF" | "BOOKING";
export type LiveSaleStatus =
  | "PENDING_PAYMENT"
  | "PENDING_REVIEW"
  | "ACTIVE"
  | "COMPLETED"
  | "REJECTED"
  | "CANCELLED";
export type LiveSessionStatus =
  | "INVITED"
  | "ACCEPTED"
  | "RUNNING"
  | "ENDED"
  | "WITHDRAWN"
  | "DECLINED"
  | "MISSED"
  | "CANCELLED";
export type LivePayoutStatus = "NONE" | "TO_REVIEW" | "PAID" | "REFUSED";
export type LiveLeadStatus =
  | "NEW"
  | "CONTACTED"
  | "PAID"
  | "DELIVERED"
  | "CANCELLED";
export type LiveIntent =
  | "achat"
  | "question_prix"
  | "question_produit"
  | "question_livraison"
  | "annulation"
  | "autre";

export const LIVE_STATUS_LABELS: Record<LiveSaleStatus, string> = {
  PENDING_PAYMENT: "À payer",
  PENDING_REVIEW: "En vérification",
  ACTIVE: "Ouverte",
  COMPLETED: "Terminée",
  REJECTED: "Refusée",
  CANCELLED: "Annulée",
};

export const LIVE_STATUS_TONES: Record<LiveSaleStatus, string> = {
  PENDING_PAYMENT: "pending",
  PENDING_REVIEW: "pending",
  ACTIVE: "paid",
  COMPLETED: "neutral",
  REJECTED: "refused",
  CANCELLED: "refused",
};

export const SESSION_STATUS_LABELS: Record<LiveSessionStatus, string> = {
  INVITED: "Invité",
  ACCEPTED: "Prévu",
  RUNNING: "En direct",
  ENDED: "Terminé",
  WITHDRAWN: "Retiré",
  DECLINED: "A refusé",
  MISSED: "Non fait",
  CANCELLED: "Annulé",
};

export const SESSION_STATUS_TONES: Record<LiveSessionStatus, string> = {
  INVITED: "pending",
  ACCEPTED: "pending",
  RUNNING: "paid",
  ENDED: "neutral",
  WITHDRAWN: "refused",
  DECLINED: "neutral",
  MISSED: "refused",
  CANCELLED: "refused",
};

export const PAYOUT_LABELS: Record<LivePayoutStatus, string> = {
  NONE: "Pas de gain",
  TO_REVIEW: "Audience en vérification",
  PAID: "Payé",
  REFUSED: "Paiement refusé",
};

export const LEAD_STATUS_LABELS: Record<LiveLeadStatus, string> = {
  NEW: "Nouveau",
  CONTACTED: "Contacté",
  PAID: "Payé",
  DELIVERED: "Livré",
  CANCELLED: "Annulé",
};

export interface LiveProduct {
  id: string;
  name: string;
  // FCFA.
  price: number;
  // null: no stock limit.
  stock: number | null;
  active: boolean;
}

// An offer: what is sold, when, and how many creators may sell it.
export interface LiveSale {
  id: string;
  title: string;
  mode: LiveMode;
  // E.164; buyers write to it with their code.
  whatsapp: string | null;
  // CREATORS: the period creators choose their hour in. SELF: the planned time.
  startsAt: string;
  endsAt: string | null;
  slots: number;
  countries: string[];
  demo: boolean;
  // Products of the offer; empty means all active products.
  productIds: string[];
  // FCFA in escrow, paid to creators, and returned.
  budget: number;
  fundedAt: string | null;
  spent: number;
  refunded: number;
  // SELF: fee of the comment reading, taken at the first start.
  serviceFee: number | null;
  status: LiveSaleStatus;
  statusReason: string | null;
  completedAt: string | null;
  createdAt: string;
}

// One TikTok live selling an offer: a creator's, or the advertiser's own.
export interface LiveSession {
  id: string;
  liveId: string;
  creatorId: string | null;
  tiktokUsername: string;
  followers: number | null;
  status: LiveSessionStatus;
  scheduledAt: string | null;
  invitedAt: string | null;
  acceptedAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  viewers: number | null;
  peakViewers: number;
  sourceState: string | null;
  sourceMessage: string | null;
  flag: string | null;
  payout: LivePayoutStatus;
  earned: number;
  cost: number;
  payoutReason: string | null;
  creator: { firstName: string | null } | null;
  running?: boolean;
}

export interface LiveLeadItem {
  productId: string | null;
  name: string;
  quantity: number;
  variant: string | null;
  unitPrice: number | null;
}

export interface LiveLead {
  id: string;
  sessionId: string;
  // The buyer sends it on WhatsApp to give their number.
  code: string;
  tiktokUser: string;
  nickname: string;
  intent: LiveIntent;
  items: LiveLeadItem[];
  total: number | null;
  // Their last words in the live.
  comment: string | null;
  // Ends by sending the buyer to the shop's WhatsApp with their code.
  reply: string | null;
  whatsappLink: string | null;
  status: LiveLeadStatus;
  // The buyer wrote a number in a comment; it was masked, not kept.
  phoneSeen: boolean;
  firstAt: string;
  lastAt: string;
}

export interface LiveComment {
  id: string;
  sessionId: string;
  tiktokUser: string;
  nickname: string;
  text: string;
  intent: LiveIntent | null;
  at: string;
}

export interface LiveStats {
  comments: number;
  interested: number;
  buyers: number;
  cancelled: number;
  paid: number;
  forecast: number;
}

export type LiveBoardProduct = Omit<LiveProduct, "active"> & {
  left: number | null;
  imageUrl: string | null;
};

export interface LiveBoard {
  live: LiveSale;
  sessions: LiveSession[];
  stats: LiveStats;
  leads: LiveLead[];
  comments: LiveComment[];
  products: LiveBoardProduct[];
  ai: boolean;
}

export interface LiveInput {
  title: string;
  mode: LiveMode;
  whatsapp: string;
  startsAt: string;
  endsAt?: string;
  slots?: number;
  budget?: number;
  countries?: string[];
  tiktokUsername?: string;
  demo?: boolean;
  productIds?: string[];
}

export interface LiveCandidate {
  id: string;
  firstName: string | null;
  country: string;
  tiktokUsername: string;
  followers: number;
  exampleLinks: string[];
}

export type LiveSaleRow = LiveSale & {
  sessions: Pick<
    LiveSession,
    "id" | "status" | "tiktokUsername" | "scheduledAt" | "startedAt"
  >[];
  _count: { leads: number };
};

export const liveApi = {
  products: () => call<LiveProduct[]>("/me/live/products"),
  sales: () => call<LiveSaleRow[]>("/me/live/sales"),
  create: (input: LiveInput) =>
    call<{ id: string; status: LiveSaleStatus }>("/me/live/sales", post(input)),
  board: (id: string) => call<LiveBoard>(`/me/live/sales/${id}`),
  pay: (id: string) =>
    call<{ funded: true }>(`/me/live/sales/${id}/pay`, post({})),
  cancel: (id: string) =>
    call<{ cancelled: true; refunded: number }>(
      `/me/live/sales/${id}/cancel`,
      post({}),
    ),
  candidates: (id: string) =>
    call<LiveCandidate[]>(`/me/live/sales/${id}/candidates`),
  invite: (id: string, creatorId: string) =>
    call<LiveSession>(`/me/live/sales/${id}/invite`, post({ creatorId })),
  start: (id: string) =>
    call<LiveSession & { running: boolean }>(
      `/me/live/sales/${id}/start`,
      post({}),
    ),
  stop: (id: string) =>
    call<LiveSession>(`/me/live/sales/${id}/stop`, post({})),
  addLead: (
    id: string,
    input: {
      tiktokUser: string;
      sessionId?: string;
      items?: { productId: string; quantity: number; variant?: string }[];
    },
  ) => call<LiveLead>(`/me/live/sales/${id}/leads`, post(input)),
  setLead: (id: string, leadId: string, status: LiveLeadStatus) =>
    call<LiveLead>(`/me/live/sales/${id}/leads/${leadId}`, patch({ status })),
};

// ---- Creators' side of live selling ----

export interface LiveOfferForCreator {
  id: string;
  title: string;
  shop: string | null;
  startsAt: string;
  endsAt: string | null;
  slots: number;
  demo: boolean;
  // What the creator earns per 100 viewers at the peak, and at most.
  ratePer100: number;
  maxEarning: number;
  products: { name: string; price: number; imageUrl: string | null }[];
  placesLeft?: number;
}

export interface CreatorLiveSession {
  id: string;
  status: LiveSessionStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  peakViewers: number;
  payout: LivePayoutStatus;
  earned: number;
  payoutReason: string | null;
  offer: LiveOfferForCreator;
  // A live a shop booked by the hour: fixed hour, set price.
  booking: {
    hourlyRate: number;
    startsAt: string;
    endsAt: string | null;
    respondBy: string | null;
    earning: number;
    status: LiveSaleStatus;
  } | null;
}

// Monday = 0 … Sunday = 6, hours in the creator's local time.
export interface BookingWindow {
  day: number;
  from: string;
  to: string;
}

export const WEEKDAYS = [
  "Lundi",
  "Mardi",
  "Mercredi",
  "Jeudi",
  "Vendredi",
  "Samedi",
  "Dimanche",
];

export interface LiveAvailability {
  hourlyRate: number | null;
  windows: BookingWindow[];
  active: boolean;
  zone: string;
  limits: { min: number; max: number; commission: number };
}

export interface BookableCreator {
  id: string;
  firstName: string | null;
  country: string;
  zone: string;
  tiktokUsername: string;
  followers: number;
  specialties: string[];
  exampleLinks: string[];
  livesDone: number;
  hourlyRate: number;
  windows: BookingWindow[];
}

export interface CreatorLiveHome {
  eligibility: {
    eligible: boolean;
    reason: string | null;
    country: string;
    tiktok: { username: string; followers: number } | null;
  };
  rules: {
    minFollowers: number;
    minMinutes: number;
    blockDays: number;
    banAfter: number;
  };
  offers: (LiveOfferForCreator & { placesLeft: number })[];
  sessions: CreatorLiveSession[];
}

export interface CreatorLiveBoard {
  live: {
    id: string;
    title: string;
    shop: string | null;
    startsAt: string;
    endsAt: string | null;
    demo: boolean;
    status: LiveSaleStatus;
  };
  session: LiveSession;
  running: boolean;
  ai: boolean;
  stats: LiveStats;
  leads: LiveLead[];
  comments: LiveComment[];
  products: LiveBoardProduct[];
}

export const creatorLiveApi = {
  home: () => call<CreatorLiveHome>("/me/live-tasks"),
  board: (sessionId: string) =>
    call<CreatorLiveBoard>(`/me/live-tasks/sessions/${sessionId}`),
  accept: (offerId: string, scheduledAt: string) =>
    call<LiveSession>(
      `/me/live-tasks/offers/${offerId}/accept`,
      post({ scheduledAt }),
    ),
  respond: (sessionId: string, accept: boolean, scheduledAt?: string) =>
    call<LiveSession>(
      `/me/live-tasks/sessions/${sessionId}/respond`,
      post({ accept, scheduledAt }),
    ),
  reschedule: (sessionId: string, scheduledAt: string) =>
    call<LiveSession>(
      `/me/live-tasks/sessions/${sessionId}`,
      patch({ scheduledAt }),
    ),
  withdraw: (sessionId: string) =>
    call<{ status: string; withdrawStreak: number; bannedAt: string | null }>(
      `/me/live-tasks/sessions/${sessionId}/withdraw`,
      post({}),
    ),
  start: (sessionId: string) =>
    call<LiveSession & { running: boolean }>(
      `/me/live-tasks/sessions/${sessionId}/start`,
      post({}),
    ),
  stop: (sessionId: string) =>
    call<LiveSession>(`/me/live-tasks/sessions/${sessionId}/stop`, post({})),
  availability: () => call<LiveAvailability>("/me/live-tasks/availability"),
  setAvailability: (body: {
    hourlyRate: number;
    windows: BookingWindow[];
    active: boolean;
  }) =>
    call<LiveAvailability>("/me/live-tasks/availability", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
};

// ---- Back-office ----

type StaffSession = Omit<LiveSession, "creator"> & {
  creator: { id: string; firstName: string | null; country: string } | null;
};

export interface StaffLiveRow extends LiveSale {
  seller: StaffUser & { shop: { name: string } | null };
  sessions: StaffSession[];
  _count: { leads: number; comments: number };
}

export type StaffLiveSession = StaffSession & {
  live: {
    id: string;
    title: string;
    demo: boolean;
    mode: LiveMode;
    startsAt: string;
    endsAt: string | null;
    budget: number;
    seller: { firstName: string | null; shop: { name: string } | null };
  };
  lastSeenAt: string | null;
};

export interface LiveRate {
  country: string;
  custom: boolean;
  advertiserPer100: number;
  creatorPer100: number;
  selfFee: number;
  bookingMinRate: number;
  bookingMaxRate: number;
  bookingCommission: number;
}

export const staffLiveApi = {
  list: (status?: LiveSaleStatus) =>
    call<StaffLiveRow[]>(
      `/staff/live/sales${status ? `?status=${status}` : ""}`,
    ),
  review: (id: string, status: "ACTIVE" | "REJECTED", reason?: string) =>
    call<LiveSale>(`/staff/live/sales/${id}/review`, post({ status, reason })),
  cancel: (id: string, reason: string) =>
    call<LiveSale>(`/staff/live/sales/${id}/cancel`, post({ reason })),
  sessions: (payout?: LivePayoutStatus) =>
    call<StaffLiveSession[]>(
      `/staff/live/sessions${payout ? `?payout=${payout}` : ""}`,
    ),
  payout: (
    id: string,
    input: {
      decision: "PAY" | "REFUSE";
      peakViewers?: number;
      // Booked live: minutes the team accepts.
      minutes?: number;
      reason?: string;
    },
  ) => call<LiveSession>(`/staff/live/sessions/${id}/payout`, post(input)),
  rates: () =>
    call<{ defaults: Omit<LiveRate, "country" | "custom">; rates: LiveRate[] }>(
      "/staff/live/rates",
    ),
  setRate: (country: string, input: Omit<LiveRate, "country" | "custom">) =>
    call<LiveRate>(`/staff/live/rates/${country}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
};

// --- Viewzo Marché (module MARKETPLACE) -------------------------------------

export type ProductCondition = "NEW" | "LIKE_NEW" | "GOOD" | "FAIR";

export const CONDITION_LABELS: Record<ProductCondition, string> = {
  NEW: "Neuf",
  LIKE_NEW: "Comme neuf",
  GOOD: "Bon état",
  FAIR: "État correct",
};

export interface Variant {
  name: string;
  values: string[];
}

export interface MarketCategory {
  id: string;
  name: string;
  emoji: string | null;
  count: number;
}

export interface MarketShopRef {
  slug: string;
  name: string;
  city: string | null;
  country: string;
  logoUrl: string | null;
  verified: boolean;
}

export interface MarketProduct {
  id: string;
  name: string;
  price: number;
  stock: number | null;
  condition: ProductCondition | null;
  categoryId: string | null;
  images: string[];
  variants: Variant[];
  createdAt: string;
  shop: MarketShopRef;
}

/** "En direct" or the next live of a shop, on its pages. */
export interface MarketLiveBadge {
  sessionId: string;
  status: "LIVE" | "SCHEDULED";
  at: string;
  title: string;
  // The creator who sells, when it is not the shop itself.
  with: string | null;
  tiktokUrl: string;
}

export interface MarketLiveCard {
  id: string;
  title: string;
  status: "LIVE" | "SCHEDULED";
  at: string;
  viewers: number | null;
  host: {
    kind: "SHOP" | "CREATOR";
    name: string | null;
    tiktokUsername: string;
    tiktokUrl: string;
  };
  shop: MarketShopCard;
  productCount: number;
  products: MarketProduct[];
}

/** What a shop writes to its buyers. */
export interface ShopTerms {
  hours: string | null;
  deliveryInfo: string | null;
  deliveryDelay: string | null;
  exchangePolicy: string | null;
}

export interface MarketStats {
  shops: number;
  products: number;
  verifiedShops: number;
  cities: string[];
}

export interface MarketProductPage extends MarketProduct {
  terms: ShopTerms;
  live: MarketLiveBadge | null;
  // The shop delivers in Lomé with Zedeka.
  zedeka: boolean;
  description: string | null;
  category: { id: string; name: string; emoji: string | null } | null;
  more: MarketProduct[];
}

export interface MarketShopCard {
  id: string;
  slug: string;
  name: string;
  tagline: string | null;
  country: string;
  city: string | null;
  tiktok: string | null;
  logoUrl: string | null;
  coverUrl: string | null;
  verified: boolean;
  since: string;
}

export interface MarketShopPage extends MarketShopCard {
  live: MarketLiveBadge | null;
  description: string | null;
  address: string | null;
  terms: ShopTerms;
  zedeka: boolean;
  whatsappUrl: string;
  products: MarketProduct[];
}

export interface Paged<T> {
  total: number;
  page: number;
  pages: number;
  items: T[];
}

export type MarketSort = "recent" | "price_asc" | "price_desc" | "popular";

export interface MarketQuery {
  category?: string;
  q?: string;
  country?: string;
  city?: string;
  min?: number;
  max?: number;
  sort?: MarketSort;
  page?: number;
}

export interface MarketOrder {
  code: string;
  // A delivery by Zedeka was asked.
  delivery: boolean;
  message: string;
  total: number;
  whatsappUrl: string;
}

export interface OwnShop extends ShopTerms {
  id: string;
  slug: string;
  name: string;
  tagline: string | null;
  description: string | null;
  logoId: string | null;
  coverId: string | null;
  logoUrl: string | null;
  coverUrl: string | null;
  country: string;
  city: string | null;
  address: string | null;
  whatsapp: string;
  tiktok: string | null;
  zedeka: boolean;
  pickupAddress: string | null;
  pickupLatitude: number | null;
  pickupLongitude: number | null;
  // Viewzo offers the delivery by Zedeka (module on, key set).
  zedekaAvailable: boolean;
  suspendedAt: string | null;
  suspendReason: string | null;
}

export interface OwnShopStats {
  products: number;
  published: number;
  orders30d: number;
  views: number;
}

export interface ShopInput extends Partial<ShopTerms> {
  name: string;
  slug?: string;
  tagline?: string | null;
  description?: string | null;
  logoId?: string | null;
  coverId?: string | null;
  country: string;
  city?: string | null;
  address?: string | null;
  whatsapp: string;
  tiktok?: string | null;
  zedeka?: boolean;
  pickupAddress?: string | null;
  pickupLatitude?: number | null;
  pickupLongitude?: number | null;
}

export interface SellerProduct {
  id: string;
  name: string;
  price: number;
  stock: number | null;
  active: boolean;
  description: string | null;
  categoryId: string | null;
  condition: ProductCondition | null;
  images: { id: string; url: string }[];
  variants: Variant[];
  published: boolean;
  hiddenAt: string | null;
  hiddenReason: string | null;
  views: number;
  orders: number;
  createdAt: string;
}

export interface ProductInput {
  name: string;
  price: number;
  stock: number | null;
  description: string | null;
  categoryId: string | null;
  condition: ProductCondition | null;
  images: string[];
  variants: Variant[];
  published: boolean;
  active?: boolean;
}

export type DeliveryStatus =
  | "PENDING"
  | "ACCEPTED"
  | "PICKED_UP"
  | "DELIVERED"
  | "CANCELLED"
  | "RELEASED";

export interface MarketDelivery {
  id: string;
  status: DeliveryStatus;
  code: string | null;
  fee: number;
  codAmount: number;
  cashToCollect: number;
  courier: string | null;
  reason: string | null;
  acceptBy: string | null;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
}

export interface DeliveryInput {
  name: string;
  phone: string;
  address: string;
  latitude: number;
  longitude: number;
}

export type OrderState =
  | "TO_CONFIRM"
  | "DELIVERING"
  | "WHATSAPP"
  | "DELIVERED"
  | "CANCELLED";

export interface MarketInquiry {
  id: string;
  state: OrderState;
  imageUrl: string | null;
  code: string;
  productId: string | null;
  name: string;
  variant: string | null;
  quantity: number;
  unitPrice: number;
  createdAt: string;
  buyerName: string | null;
  buyerPhone: string | null;
  deliveryAddress: string | null;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  handedOverAt: string | null;
  cancelledAt: string | null;
  // The live it came from.
  sessionId: string | null;
  delivery: MarketDelivery | null;
}

export interface TrackedOrder {
  code: string;
  name: string;
  variant: string | null;
  quantity: number;
  total: number;
  address: string | null;
  shop: { name: string; slug: string; whatsapp: string };
  createdAt: string;
  handedOverAt: string | null;
  cancelledAt: string | null;
  delivery: MarketDelivery | null;
}

export interface StaffDelivery extends MarketDelivery {
  ref: string;
  remittedAt: string | null;
  remittedBy: string | null;
  order: { code: string; name: string; quantity: number };
  shop: { name: string; slug: string; country: string };
}

const query = (q: object) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : "";
};

export const marketApi = {
  categories: () => call<MarketCategory[]>("/market/categories"),
  stats: () => call<MarketStats>("/market/stats"),
  products: (q: MarketQuery = {}) =>
    call<Paged<MarketProduct>>(`/market/products${query(q)}`),
  product: (id: string) => call<MarketProductPage>(`/market/products/${id}`),
  order: (
    id: string,
    body: {
      quantity: number;
      variant?: string;
      sessionId?: string;
      delivery?: DeliveryInput;
    },
  ) => call<MarketOrder>(`/market/products/${id}/order`, post(body)),
  track: (code: string, phone: string) =>
    call<TrackedOrder>("/market/orders/track", post({ code, phone })),
  lives: (country?: string) =>
    call<{ live: MarketLiveCard[]; upcoming: MarketLiveCard[] }>(
      `/market/lives${query({ country })}`,
    ),
  live: (id: string) => call<MarketLiveCard>(`/market/lives/${id}`),
  shops: (q: { country?: string; q?: string; page?: number } = {}) =>
    call<
      Paged<
        MarketShopCard & { productCount: number; products: MarketProduct[] }
      >
    >(`/market/shops${query(q)}`),
  shop: (slug: string) =>
    call<MarketShopPage>(`/market/shops/${encodeURIComponent(slug)}`),
  report: (body: { productId?: string; shopId?: string; reason: string }) =>
    call<{ ok: true }>("/market/reports", post(body)),
};

export const sellerMarketApi = {
  shop: () =>
    call<{ shop: OwnShop | null; stats: OwnShopStats | null }>(
      "/me/market/shop",
    ),
  saveShop: (body: ShopInput) =>
    call<OwnShop>("/me/market/shop", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  uploadImage: (file: Blob) => {
    const form = new FormData();
    form.append("file", file, "photo.jpg");
    return upload<{ id: string; url: string }>("/me/market/images", form);
  },
  products: () => call<SellerProduct[]>("/me/market/products"),
  create: (body: ProductInput) =>
    call<SellerProduct>("/me/market/products", post(body)),
  update: (id: string, body: Partial<ProductInput>) =>
    call<SellerProduct>(`/me/market/products/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  remove: (id: string) =>
    call<void>(`/me/market/products/${id}`, { method: "DELETE" }),
  orders: () => call<MarketInquiry[]>("/me/market/orders"),
  setOrder: (orderId: string, state: "DELIVERED" | "CANCELLED" | "OPEN") =>
    call<MarketInquiry>(`/me/market/orders/${orderId}`, patch({ state })),
  sendDelivery: (orderId: string) =>
    call<MarketDelivery>(`/me/market/orders/${orderId}/delivery`, post({})),
  cancelDelivery: (orderId: string) =>
    call<MarketDelivery>(
      `/me/market/orders/${orderId}/delivery/cancel`,
      post({}),
    ),
  lives: () => call<SellerLive[]>("/me/market/lives"),
  scheduleLive: (body: {
    title: string;
    startsAt: string;
    tiktokUsername?: string;
    productIds?: string[];
    public?: boolean;
  }) =>
    call<{ id: string; serviceFee: number }>("/me/market/lives", post(body)),
  setLivePublic: (id: string, value: boolean) =>
    call(`/me/market/lives/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ public: value }),
    }),
  creators: () => call<BookableCreator[]>("/me/market/creators"),
  book: (body: {
    creatorId: string;
    startsAt: string;
    hours: number;
    title: string;
    productIds?: string[];
  }) =>
    call<{ id: string; price: number; respondBy: string; startsAt: string }>(
      "/me/market/bookings",
      post(body),
    ),
  cancelBooking: (id: string) =>
    call<{ cancelled: true; refunded: number; kept: number }>(
      `/me/market/bookings/${id}/cancel`,
      post({}),
    ),
  reminders: () => call<string[]>("/me/market/reminders"),
  remind: (sessionId: string) =>
    call<{ reminded: boolean }>(`/me/market/reminders/${sessionId}`, post({})),
  forget: (sessionId: string) =>
    call<{ reminded: boolean }>(`/me/market/reminders/${sessionId}`, {
      method: "DELETE",
    }),
};

export interface SellerLive {
  id: string;
  title: string;
  mode: "CREATORS" | "SELF" | "BOOKING";
  status: string;
  statusReason: string | null;
  booking: {
    price: number;
    hourlyRate: number;
    respondBy: string | null;
    creator: string | null;
    cost: number;
    payout: LivePayoutStatus | null;
    payoutReason: string | null;
  } | null;
  startsAt: string;
  endsAt: string | null;
  public: boolean;
  hiddenAt: string | null;
  hiddenReason: string | null;
  productIds: string[];
  sessions: {
    id: string;
    status: string;
    scheduledAt: string | null;
    startedAt: string | null;
    endedAt: string | null;
    peakViewers: number;
    tiktokUsername: string;
    tiktokUrl: string;
    leads: number;
    reminders: number;
    orders: number;
    ordersTotal: number;
  }[];
}

export interface StaffMarketLive {
  id: string;
  liveId: string;
  title: string;
  status: string;
  at: string | null;
  tiktokUsername: string;
  tiktokUrl: string;
  byCreator: boolean;
  shop: { slug: string; name: string; country: string } | null;
  hiddenAt: string | null;
  hiddenReason: string | null;
}

export interface StaffShop extends MarketShopCard {
  ownerId: string;
  ownerPhone: string | null;
  whatsapp: string;
  suspendedAt: string | null;
  suspendReason: string | null;
  products: number;
  openReports: number;
  orders: number;
}

export interface StaffMarketProduct extends MarketProduct {
  published: boolean;
  active: boolean;
  hiddenAt: string | null;
  hiddenReason: string | null;
  views: number;
  orders: number;
  openReports: number;
}

export interface StaffMarketReport {
  id: string;
  reason: string;
  createdAt: string;
  resolvedAt: string | null;
  question: string | null;
  askedAt: string | null;
  answer: string | null;
  answeredAt: string | null;
  shop: {
    id: string;
    slug: string;
    name: string;
    country: string;
    createdAt: string;
    suspendedAt: string | null;
    verified: boolean;
    products: number;
    // Orders of the last 30 days.
    ordersMonth: number;
    reports: number;
  };
  product: {
    id: string;
    name: string;
    price: number;
    stock: number | null;
    orders: number;
    hiddenAt: string | null;
    imageUrl: string | null;
  } | null;
}

/** What the team asked a shop about a report. */
export interface ShopQuestion {
  id: string;
  question: string;
  askedAt: string;
  answer: string | null;
  answeredAt: string | null;
  resolvedAt: string | null;
  product: { id: string; name: string } | null;
}

export const shopQuestionsApi = {
  list: () => call<ShopQuestion[]>("/me/market/questions"),
  answer: (id: string, answer: string) =>
    call<ShopQuestion[]>(`/me/market/questions/${id}/answer`, post({ answer })),
};

export interface StaffMarketCategory {
  id: string;
  name: string;
  emoji: string | null;
  position: number;
  active: boolean;
  _count: { products: number };
}

export const staffMarketApi = {
  deliveries: (filter: "open" | "due" | "all" = "open") =>
    call<{
      due: { count: number; amount: number };
      deliveries: StaffDelivery[];
    }>(`/staff/market/deliveries${query({ filter })}`),
  remitted: (id: string, paid: boolean) =>
    call<{ id: string; remittedAt: string | null }>(
      `/staff/market/deliveries/${id}/remitted`,
      post({ paid }),
    ),
  shops: (status?: "active" | "suspended", q?: string) =>
    call<StaffShop[]>(`/staff/market/shops${query({ status, q })}`),
  suspend: (id: string, reason: string) =>
    call(`/staff/market/shops/${id}/suspend`, post({ reason })),
  restore: (id: string, reason: string) =>
    call(`/staff/market/shops/${id}/restore`, post({ reason })),
  products: (status?: "visible" | "hidden" | "reported", q?: string) =>
    call<StaffMarketProduct[]>(`/staff/market/products${query({ status, q })}`),
  hide: (id: string, reason: string) =>
    call(`/staff/market/products/${id}/hide`, post({ reason })),
  show: (id: string, reason: string) =>
    call(`/staff/market/products/${id}/show`, post({ reason })),
  reports: (done = false) =>
    call<StaffMarketReport[]>(`/staff/market/reports${done ? "?done=1" : ""}`),
  resolve: (id: string) =>
    call(`/staff/market/reports/${id}/resolve`, post({})),
  askShop: (id: string, question: string) =>
    call(`/staff/market/reports/${id}/ask`, post({ question })),
  lives: () => call<StaffMarketLive[]>("/staff/market/lives"),
  hideLive: (id: string, reason: string) =>
    call(`/staff/market/lives/${id}/hide`, post({ reason })),
  showLive: (id: string, reason: string) =>
    call(`/staff/market/lives/${id}/show`, post({ reason })),
  categories: () => call<StaffMarketCategory[]>("/staff/market/categories"),
  createCategory: (body: {
    id: string;
    name: string;
    emoji?: string;
    position?: number;
  }) => call("/staff/market/categories", post(body)),
  updateCategory: (
    id: string,
    body: Partial<{
      name: string;
      emoji: string | null;
      position: number;
      active: boolean;
    }>,
  ) =>
    call(`/staff/market/categories/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
};

// For the modules that keep their calls in their own file (lib/brand-publish.ts).
export const http = { call, upload };
// ---- Comptes marque, phase 8: measure, pay, health, guarantee ----------------

export type CheckColor = "GREEN" | "ORANGE" | "RED";
export interface CheckLine {
  code: string;
  status: "OK" | "WARN" | "FAIL" | "SKIP";
  message: string;
}

export interface BrandEarningPost {
  id: string;
  account: { handle: string | null; network: SocialNetwork; city: string | null };
  status: string;
  statusLabel: string;
  statusReason: string | null;
  publishedAt: string;
  late: boolean;
  views: number;
  estimated: number | null;
  estimatedAt: string | null;
  earned: number;
  countsUntil: string | null;
  checkResult: CheckColor | null;
}

export interface BrandEarnings {
  credited: number;
  estimated: number;
  refreshedAt: string | null;
  posts: BrandEarningPost[];
}

export interface BrandReportLine {
  key: string;
  posts: number;
  views: number;
  messages: number;
  cost: number;
  costPer1000: number | null;
}

export interface BrandReportView {
  order: { id: string; brandName: string; plan: string; budget: number; spent: number; refunded: number };
  report: {
    from: string;
    to: string;
    total: BrandReportLine;
    byAccount: BrandReportLine[];
    byCity: BrandReportLine[];
    byNetwork: BrandReportLine[];
  };
  accounts: {
    id: string;
    handle: string | null;
    network: SocialNetwork;
    city: string | null;
    status: string;
    statusLabel: string;
    pauseReason: string | null;
    health: number | null;
    healthHistory: { score: number; medianViews: number; latePosts: number; alerts: number; blocked: boolean; at: string }[];
  }[];
  guarantees: {
    id: string;
    handle: string | null;
    reason: string;
    reasonLabel: string;
    status: string;
    statusLabel: string;
    decisionReason: string | null;
    decidedAt: string | null;
    refunded: number;
    createdAt: string;
  }[];
}

export interface BrandWatch {
  posts: {
    id: string;
    account: { handle: string | null; network: SocialNetwork; city: string | null; country: string };
    url: string | null;
    publishedAt: string | null;
    lateMinutes: number | null;
    checkResult: CheckColor | null;
    check: { checks?: CheckLine[]; risk?: number; reading?: { views: number | null } | null } | null;
    views: number;
  }[];
  paused: {
    id: string;
    handle: string | null;
    network: SocialNetwork;
    city: string | null;
    status: string;
    statusLabel: string;
    pausedAt: string | null;
    pauseReason: string | null;
    health: number | null;
  }[];
  guarantees: {
    id: string;
    account: { handle: string | null; network: SocialNetwork; city: string | null; orderId: string };
    reason: string;
    reasonLabel: string;
    postIds: string[];
    createdAt: string;
  }[];
}

export interface EarningSourceLine {
  source: "CAMPAIGN" | "LIVE" | "BRAND_ACCOUNT" | "CLIP" | "REFERRAL" | "OTHER";
  label: string;
  amount: number;
}

const periodQuery = (from?: string, to?: string) => {
  const q = new URLSearchParams();
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  const s = q.toString();
  return s ? `?${s}` : "";
};

// Contract, article 11: a creator contests a refusal within 7 days, a
// second member of the team settles it.
export type BrandAppealEntity = "BrandPost" | "WarmupSession";
export type BrandAppealStatus = "OPEN" | "UPHELD" | "OVERTURNED";

export interface BrandAppealView {
  id: string;
  entity: BrandAppealEntity;
  entityId: string;
  label: string | null;
  reason: string;
  status: BrandAppealStatus;
  decisionReason: string | null;
  contestedDecisionAt: string;
  createdAt: string;
  closedAt: string | null;
}

export interface BrandAppeals {
  days: number;
  contestable: { entity: BrandAppealEntity; entityId: string; label: string; reason: string | null; until: string }[];
  appeals: BrandAppealView[];
}

export interface StaffBrandAppeal extends BrandAppealView {
  contestedReason: string | null;
  /** This member made the contested decision: another one settles it. */
  mine: boolean;
}

export const brandAppealsApi = {
  mine: () => call<BrandAppeals>("/me/brand-appeals"),
  send: (entity: BrandAppealEntity, entityId: string, reason: string) =>
    call<BrandAppealView>("/me/brand-appeals", post({ entity, entityId, reason })),
  staffList: (status: BrandAppealStatus = "OPEN") =>
    call<StaffBrandAppeal[]>(`/staff/brand-appeals?status=${status}`),
  decide: (id: string, overturn: boolean, reason: string) =>
    call<{ id: string; status: BrandAppealStatus }>(`/staff/brand-appeals/${id}/decide`, post({ overturn, reason })),
};

export const brandMeasureApi = {
  earnings: () => call<BrandEarnings>("/me/brand-earnings"),
  report: (orderId: string, from?: string, to?: string) =>
    call<BrandReportView>(`/me/brand-reports/${orderId}${periodQuery(from, to)}`),
  reportCsv: async (orderId: string, from?: string, to?: string) => {
    const res = await send(`/me/brand-reports/${orderId}/csv${periodQuery(from, to)}`, {});
    if (!res.ok) await parse(res);
    return res.blob();
  },
  // 404 while the module is off: the wallet then shows no breakdown.
  sources: () => call<EarningSourceLine[]>("/me/wallet/sources"),
  watch: () => call<BrandWatch>("/staff/brand-accounts/watch"),
  recheck: (postId: string) => call<{ color: CheckColor }>(`/staff/brand-accounts/posts/${postId}/check`, { method: "POST" }),
  verify: (postId: string, body: { approve: boolean; views?: number; reason: string }) =>
    call<{ ok: boolean; status: string }>(`/staff/brand-accounts/posts/${postId}/verify`, post(body)),
  resume: (accountId: string, reason: string) =>
    call<{ resumed: boolean }>(`/staff/brand-accounts/accounts/${accountId}/resume`, post({ reason })),
  networkBlock: (accountId: string, blocked: boolean) =>
    call<{ blocked: boolean }>(`/staff/brand-accounts/accounts/${accountId}/network-block`, post({ blocked })),
  decideGuarantee: (id: string, accept: boolean, reason: string) =>
    call<{ ok: boolean; status: string; refunded: number }>(`/staff/brand-accounts/guarantees/${id}/decide`, post({ accept, reason })),
};

// ---- Comptes Marque: brand account orders ---------------------------------
// Answers 404 MODULE_OFF while the COMPTES_MARQUE module is off.

export type BrandPlan = "TRIAL" | "GROWTH" | "SME_PACK";
// Who opens the account: the creator for the brand, the brand in its own
// business tools, or a WhatsApp channel of the brand.
export type BrandAccountFormula = "PARTNER" | "BRAND_OWNED" | "WHATSAPP_RELAY";
export type BrandPaymentMode =
  | "PER_POST"
  | "PER_VIEWS"
  | "MONTHLY"
  | "SHARED_POOL";
export type BrandOrderStatus =
  | "DRAFT"
  | "PENDING_PAYMENT"
  | "PENDING_REVIEW"
  | "ACTIVE"
  | "REJECTED"
  | "CANCELLED"
  | "COMPLETED";
export type CreatorGender = "FEMALE" | "MALE";
export type AgeRange = "18-24" | "25-34" | "35-44" | "45+";

/** What the brand wants for one account: typed, or picked among AI ideas. */
export interface BrandProfileInput {
  name: string;
  bio: string;
  /** With loginChoice BRAND: this account's own e-mail and phone, all different. */
  loginEmail?: string;
  loginPhone?: string;
}

export interface BrandTargeting {
  cities: string[];
  languages: string[];
  themes: string[];
  genders: CreatorGender[];
  ageRanges: AgeRange[];
}

export interface BrandOrderInput {
  brandName: string;
  network: SocialNetwork;
  formula: BrandAccountFormula;
  country: string;
  cities: string[];
  quantity: number;
  niche: string;
  keywords: string[];
  language: string;
  profiles: BrandProfileInput[];
  targeting: BrandTargeting;
  plan: BrandPlan;
  payMode: BrandPaymentMode;
  months: number;
  monthlyBudget?: number;
  salesGoal?: number;
  /** One of the sectors of the charter; a refused one blocks the order. */
  sector: string;
  /** Banks and microfinance: the number of their licence. */
  licenseNumber?: string;
  /** Who holds the accounts' e-mail and phone: the brand's own, or e-mails Viewzo creates and hands over. */
  loginChoice: BrandLoginChoice;
  loginEmail?: string;
  loginPhone?: string;
}

export type BrandLoginChoice = "BRAND" | "VIEWZO";
export type BrandSectorDecision = "ALLOWED" | "LICENSED" | "ON_HOLD" | "REFUSED";

export interface BrandSector {
  key: string;
  label: string;
  decision: BrandSectorDecision;
  why: string | null;
}

export interface BrandQuoteLine {
  label: string;
  amount: number;
  tax?: boolean;
}

export interface BrandQuote {
  lines: BrandQuoteLine[];
  /** Before tax: what goes into escrow. */
  total: number;
  vatPct: number;
  vat: number;
  /** What the brand pays: total plus VAT. */
  toPay: number;
}

export interface BrandPricing {
  maxAccounts: Record<BrandPlan, number>;
  modes: Record<BrandPlan, BrandPaymentMode[]>;
  trialMinimumPerMonth: number;
  trialPerPost: number;
  trialPer1000Views: number;
  trialCreationFee: number;
  growthPricePerMonth: number;
  growthPostsPerMonth: number;
  growthViewsPerPost: number;
  growthPer1000ViewsBeyond: number;
  smePricePerMonth: number;
  maxMonths: number;
  vatPct: number;
  accountsPerCity: number;
  sectors: BrandSector[];
}

export interface BrandContract {
  version: string;
  title: string;
  text: string;
}

export interface BrandInvoice {
  number: string;
  amount: number;
  currency: string;
  issuedAt: string;
  orderId: string | null;
  orderCode: string | null;
  brandName: string | null;
  lines: BrandQuoteLine[];
  /** True on invoices issued before the VAT was added. */
  beforeTax: boolean;
  subtotal: number;
  vat: number;
  method: "WALLET" | "MOBILE_MONEY";
  paymentReference: string | null;
  buyer: { name: string | null; phone: string | null; email: string | null; country: string };
}

export interface BrandOrderView
  extends Omit<BrandOrderInput, "monthlyBudget" | "salesGoal" | "sector" | "licenseNumber" | "loginEmail" | "loginPhone"> {
  id: string;
  code: string;
  monthlyBudget: number | null;
  salesGoal: number | null;
  status: BrandOrderStatus;
  statusReason: string | null;
  total: number;
  vat: number;
  toPay: number;
  sector: string | null;
  sectorLabel: string | null;
  licenseNumber: string | null;
  loginEmail: string | null;
  loginPhone: string | null;
  /** With loginChoice VIEWZO: the e-mails Viewzo created, handed over to the brand. */
  viewzoEmails: string[];
  /** The brand asked to end: the order ends 7 days later (endsAt). */
  endRequestedAt: string | null;
  /** The unused deposit went back, 15 days after the end. */
  settledAt: string | null;
  spent: number;
  refunded: number;
  fundedAt: string | null;
  contractVersion: string | null;
  contractAcceptedAt: string | null;
  places: { ordered: number; assigned: number; remaining: number };
  invoices: { number: string; amount: number; issuedAt: string }[];
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
}

export interface StaffBrandOrder extends BrandOrderView {
  brand: { id: string; name: string | null; phone: string | null; email: string | null };
}

type BrandQuoteInput = Pick<
  BrandOrderInput,
  "country" | "plan" | "payMode" | "quantity" | "months" | "monthlyBudget" | "salesGoal"
>;

export const brandOrdersApi = {
  pricing: (country: string) =>
    call<BrandPricing>(`/brand-orders/pricing?country=${encodeURIComponent(country)}`),
  quote: (input: BrandQuoteInput) => call<BrandQuote>("/brand-orders/quote", post(input)),
  // How many verified creators fit the targeting, before ordering.
  match: (input: { network: SocialNetwork; country: string; targeting: BrandTargeting }) =>
    call<{ creators: number }>("/brand-orders/match", post(input)),
  profileIdeas: (input: {
    brandName: string;
    network: SocialNetwork;
    niche: string;
    keywords: string[];
    language: string;
    cities: string[];
  }) => call<BrandProfileInput[]>("/brand-orders/profile-ideas", post(input)),
  contract: () => call<BrandContract>("/brand-orders/contract"),
  create: (input: BrandOrderInput) => call<BrandOrderView>("/brand-orders", post(input)),
  // A draft, or an order to pay (it goes back to draft: the contract again).
  update: (id: string, input: BrandOrderInput) =>
    call<BrandOrderView>(`/brand-orders/${id}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  acceptContract: (id: string, version: string, total: number) =>
    call<BrandOrderView>(`/brand-orders/${id}/contract`, post({ version, total })),
  pay: (id: string, method: "WALLET" | "MOBILE_MONEY", phone?: string) =>
    call<{ funded: true } | PaymentView>(
      `/brand-orders/${id}/pay`,
      post(phone ? { method, phone } : { method }),
    ),
  cancel: (id: string) => call<BrandOrderView>(`/brand-orders/${id}/cancel`, post({})),
  // Ends a running order with 7 days' notice.
  end: (id: string) =>
    call<BrandOrderView & { noticeDays: number; settleAfterDays: number }>(`/brand-orders/${id}/end`, post({})),
  charter: () =>
    call<{ charter: { title: string; text: string }[]; sectors: BrandSector[] }>("/brand-charter"),
  list: () => call<BrandOrderView[]>("/me/brand-orders"),
  get: (id: string) => call<BrandOrderView>(`/me/brand-orders/${id}`),
  invoice: (number: string) =>
    call<BrandInvoice>(`/me/invoices/${encodeURIComponent(number)}`),
};

export const staffBrandOrdersApi = {
  list: (status: BrandOrderStatus = "PENDING_REVIEW") =>
    call<StaffBrandOrder[]>(`/staff/brand-orders?status=${status}`),
  approve: (id: string, reason?: string) =>
    call<{ id: string; status: "ACTIVE" }>(
      `/staff/brand-orders/${id}/approve`,
      post(reason ? { reason } : {}),
    ),
  reject: (id: string, reason: string) =>
    call<{ id: string; status: "REJECTED"; refunded: number }>(
      `/staff/brand-orders/${id}/reject`,
      post({ reason }),
    ),
};
