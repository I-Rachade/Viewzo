import { Hono } from "hono";
import { requireAuth, requirePhone, type AuthVars } from "./auth";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { LiveLeadStatus } from "./generated/flux/client";
import type { LivePayoutStatus, LiveSaleStatus } from "./generated/prisma/client";
import { availability, setAvailability } from "./live-bookings";
import {
  accept,
  cancelOwn,
  candidates,
  createOffer,
  creatorBoard,
  creatorHome,
  decidePayout,
  invite,
  listRates,
  pay,
  reschedule,
  respond,
  review,
  setRate,
  staffCancel,
  staffSessions,
  startAsCreator,
  startSelf,
  stopAsCreator,
  stopSelf,
  withdraw,
  type CreateLiveInput,
  type LiveRateInput,
  type PayoutDecision,
} from "./live-offers";
import { liveRunner } from "./live-runner";
import {
  addManualLead,
  createProduct,
  dashboard,
  deleteProduct,
  listLives,
  listProducts,
  setLeadStatus,
  staffList,
  updateProduct,
} from "./live-sales";
import { requireModule } from "./modules";
import { feedDb } from "./shards";
import { MODERATION, requireStaff, type StaffVars } from "./staff";
import {
  arrayMaxSize,
  arrayMinSize,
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
  minLength,
  uuidParam,
  type Rule,
  type Spec,
} from "./validate";

// "Vente en live TikTok" (backend/src/live/*.controller.ts). Every route is
// hidden (404) while the LIVE_SALES module is switched off in the back-office.

const TIKTOK_USERNAME = /^@?[A-Za-z0-9._]{2,24}$/;
const LEAD_STATUSES: LiveLeadStatus[] = ["NEW", "CONTACTED", "PAID", "DELIVERED", "CANCELLED"];
const SALE_STATUSES: LiveSaleStatus[] = ["PENDING_PAYMENT", "PENDING_REVIEW", "ACTIVE", "COMPLETED", "REJECTED", "CANCELLED"];
const PAYOUT_STATUSES: LivePayoutStatus[] = ["NONE", "TO_REVIEW", "PAID", "REFUSED"];

/** Whether the live reader is reading a session. */
const reading = (env: Env, sessionId: string) => liveRunner(env).isRunning(sessionId);

// --- Bodies --------------------------------------------------------------------

const productSpec = (partial: boolean): Spec => ({
  name: { optional: partial, rules: [isString, minLength(2), maxLength(120)] },
  price: { optional: partial, rules: [isInt, min(0), max(100_000_000)] },
  // Null: no stock limit.
  stock: { optional: true, rules: [isInt, min(0), max(1_000_000)] },
  active: { optional: true, rules: [isBoolean] },
});

function liveSpec(raw: unknown): Spec {
  const mode = raw && typeof raw === "object" ? (raw as { mode?: unknown }).mode : undefined;
  const self = mode === "SELF";
  // Fields that do not apply to the mode are not checked (ValidateIf).
  const unless = (on: boolean, rules: Rule[]) => (on ? { rules } : { optional: true, rules: [] });
  return {
    title: { rules: [isString, minLength(3), maxLength(80)] },
    mode: { optional: true, rules: [isEnum(["CREATORS", "SELF", "BOOKING"])] },
    whatsapp: { rules: [isString, matches(/^\+?[\d\s.-]{8,20}$/, "Numéro WhatsApp invalide")] },
    startsAt: { rules: [isDateString] },
    endsAt: unless(!self, [isDateString]),
    slots: unless(!self, [isInt, min(1), max(50)]),
    budget: unless(!self, [isInt, min(1_000), max(100_000_000)]),
    countries: unless(!self, [isArray, arrayMinSize(1), arrayMaxSize(20), each(matches(/^[A-Z]{2}$/))]),
    tiktokUsername: unless(self, [isString, matches(TIKTOK_USERNAME, "Nom d’utilisateur TikTok invalide")]),
    demo: { optional: true, rules: [isBoolean] },
    productIds: { optional: true, rules: [isArray, arrayMaxSize(200), each(isUuid)] },
  };
}

/** ManualLeadDto.items, checked line by line like ValidateNested. */
const manualItems: Rule = (v, f) => {
  if (!Array.isArray(v)) return `${f} must be an array`;
  if (v.length > 20) return `${f} must contain no more than 20 elements`;
  for (const [i, line] of v.entries()) {
    const problems = [] as string[];
    if (!line || typeof line !== "object") return `nested property ${f} must be either object or array`;
    const l = line as Record<string, unknown>;
    for (const key of Object.keys(l)) {
      if (!["productId", "quantity", "variant"].includes(key)) problems.push(`${f}.${i}.property ${key} should not exist`);
    }
    if (typeof l.productId !== "string" || isUuid(l.productId, "x")) problems.push(`${f}.${i}.productId must be a UUID`);
    if (typeof l.quantity !== "number" || !Number.isInteger(l.quantity)) {
      problems.push(`${f}.${i}.quantity must be an integer number`);
    } else if (l.quantity < 1) problems.push(`${f}.${i}.quantity must not be less than 1`);
    else if (l.quantity > 999) problems.push(`${f}.${i}.quantity must not be greater than 999`);
    if (l.variant !== undefined && l.variant !== null) {
      if (typeof l.variant !== "string") problems.push(`${f}.${i}.variant must be a string`);
      else if (l.variant.length > 60) problems.push(`${f}.${i}.variant must be shorter than or equal to 60 characters`);
    }
    if (problems.length) return problems.join(", ");
  }
  return null;
};

const enumQuery = <T extends string>(value: string | undefined, values: readonly T[]) => {
  if (value === undefined || value === "") return undefined;
  if (!values.includes(value as T)) fail(400, "Validation failed (enum string is expected)");
  return value as T;
};

// --- Seller: /me/live --------------------------------------------------------------

export const sellerLive = new Hono<{ Bindings: Env; Variables: AuthVars }>();
sellerLive.use("*", requireAuth, requireModule("LIVE_SALES"));

sellerLive.get("/products", async (c) => c.json(await listProducts(prismaFor(c.env), c.var.userId)));

sellerLive.post("/products", async (c) => {
  const dto = await body<{ name: string; price: number; stock?: number | null; active?: boolean }>(c, productSpec(false));
  return c.json(await createProduct(prismaFor(c.env), c.var.userId, dto), 201);
});

sellerLive.patch("/products/:id", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ name?: string; price?: number; stock?: number | null; active?: boolean }>(c, productSpec(true));
  return c.json(await updateProduct(prismaFor(c.env), c.var.userId, id, dto));
});

sellerLive.delete("/products/:id", async (c) => {
  await deleteProduct(prismaFor(c.env), c.var.userId, uuidParam(c.req.param("id")));
  return c.body(null, 204);
});

sellerLive.get("/sales", async (c) => c.json(await listLives(prismaFor(c.env), c.var.userId)));

sellerLive.post("/sales", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const dto = check<CreateLiveInput>(raw, liveSpec(raw));
  return c.json(await createOffer(c.env, c.var.userId, dto), 201);
});

sellerLive.get("/sales/:id", async (c) => {
  const board = await dashboard(c.env, c.var.userId, uuidParam(c.req.param("id")));
  return c.json({
    ...board,
    sessions: await Promise.all(board.sessions.map(async (s) => ({ ...s, running: await reading(c.env, s.id) }))),
    // Kept for the apps already installed, which expect it; always false now
    // that customers are not told about the AI.
    ai: false,
  });
});

// The advertiser's own live only; creators start theirs.
sellerLive.post("/sales/:id/start", async (c) =>
  c.json(await startSelf(c.env, c.var.userId, uuidParam(c.req.param("id")), liveRunner(c.env))),
);

sellerLive.post("/sales/:id/stop", async (c) =>
  c.json(await stopSelf(c.env, c.var.userId, uuidParam(c.req.param("id")), liveRunner(c.env))),
);

sellerLive.post("/sales/:id/pay", async (c) => c.json(await pay(c.env, c.var.userId, uuidParam(c.req.param("id")))));

sellerLive.post("/sales/:id/cancel", async (c) =>
  c.json(await cancelOwn(c.env, c.var.userId, uuidParam(c.req.param("id")))),
);

sellerLive.get("/sales/:id/candidates", async (c) =>
  c.json(await candidates(prismaFor(c.env), c.var.userId, uuidParam(c.req.param("id")))),
);

sellerLive.post("/sales/:id/invite", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ creatorId: string }>(c, { creatorId: { rules: [isUuid] } });
  return c.json(await invite(c.env, c.var.userId, id, dto.creatorId), 201);
});

sellerLive.post("/sales/:id/leads", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ sessionId?: string; tiktokUser: string; items?: { productId: string; quantity: number; variant?: string }[] }>(
    c,
    {
      sessionId: { optional: true, rules: [isUuid] },
      tiktokUser: { rules: [isString, matches(TIKTOK_USERNAME, "Nom d’utilisateur TikTok invalide")] },
      items: { optional: true, rules: [manualItems] },
    },
  );
  return c.json(await addManualLead(prismaFor(c.env), feedDb(c.env), c.var.userId, id, dto), 201);
});

sellerLive.patch("/sales/:id/leads/:leadId", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const leadId = uuidParam(c.req.param("leadId"));
  const dto = await body<{ status: LiveLeadStatus }>(c, { status: { rules: [isEnum(LEAD_STATUSES)] } });
  return c.json(await setLeadStatus(prismaFor(c.env), feedDb(c.env), c.var.userId, id, leadId, dto.status));
});

// --- Creator: /me/live-tasks -------------------------------------------------------

export const creatorLive = new Hono<{ Bindings: Env; Variables: AuthVars }>();
creatorLive.use("*", requireAuth, requireModule("LIVE_SALES"));

creatorLive.get("/", async (c) => c.json(await creatorHome(c.env, c.var.userId)));

creatorLive.get("/availability", async (c) => c.json(await availability(prismaFor(c.env), c.var.userId)));

creatorLive.put("/availability", requirePhone, async (c) => {
  const dto = await body<{ hourlyRate: number; windows: unknown[]; active?: boolean }>(c, {
    hourlyRate: { rules: [isInt, min(0), max(10_000_000)] },
    windows: { rules: [isArray, arrayMaxSize(21)] },
    active: { optional: true, rules: [isBoolean] },
  });
  return c.json(await setAvailability(prismaFor(c.env), c.var.userId, dto));
});

creatorLive.get("/sessions/:id", async (c) =>
  c.json(await creatorBoard(c.env, c.var.userId, uuidParam(c.req.param("id")), (id) => reading(c.env, id))),
);

creatorLive.post("/offers/:id/accept", requirePhone, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ scheduledAt: string }>(c, { scheduledAt: { rules: [isDateString] } });
  return c.json(await accept(c.env, c.var.userId, id, dto.scheduledAt), 201);
});

creatorLive.post("/sessions/:id/respond", requirePhone, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ accept: boolean; scheduledAt?: string }>(c, {
    accept: { rules: [isBoolean] },
    scheduledAt: { optional: true, rules: [isDateString] },
  });
  return c.json(await respond(c.env, c.var.userId, id, dto.accept, dto.scheduledAt));
});

creatorLive.patch("/sessions/:id", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ scheduledAt: string }>(c, { scheduledAt: { rules: [isDateString] } });
  return c.json(await reschedule(c.env, c.var.userId, id, dto.scheduledAt));
});

creatorLive.post("/sessions/:id/withdraw", async (c) =>
  c.json(await withdraw(c.env, c.var.userId, uuidParam(c.req.param("id")))),
);

creatorLive.post("/sessions/:id/start", async (c) =>
  c.json(await startAsCreator(c.env, c.var.userId, uuidParam(c.req.param("id")), liveRunner(c.env))),
);

creatorLive.post("/sessions/:id/stop", async (c) =>
  c.json(await stopAsCreator(c.env, c.var.userId, uuidParam(c.req.param("id")), liveRunner(c.env))),
);

// --- Back-office: /staff/live --------------------------------------------------------

export const staffLive = new Hono<{ Bindings: Env; Variables: StaffVars }>();
staffLive.use("*", requireAuth);

staffLive.get("/sales", requireStaff(), requireModule("LIVE_SALES"), async (c) =>
  c.json(await staffList(c.env, c.var.staff, enumQuery(c.req.query("status"), SALE_STATUSES))),
);

staffLive.post("/sales/:id/review", requireStaff(MODERATION), requireModule("LIVE_SALES"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ status: "ACTIVE" | "REJECTED"; reason?: string }>(c, {
    status: { rules: [isEnum(["ACTIVE", "REJECTED"])] },
    reason: { optional: true, rules: [isString, maxLength(300)] },
  });
  return c.json(await review(c.env, c.var.staff, id, dto));
});

staffLive.post("/sales/:id/cancel", requireStaff(MODERATION), requireModule("LIVE_SALES"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ reason: string }>(c, {
    reason: { rules: [isString, maxLength(300), matches(/\S{3,}/, "Donne une raison")] },
  });
  return c.json(await staffCancel(c.env, c.var.staff, id, dto.reason, liveRunner(c.env).detach));
});

staffLive.get("/sessions", requireStaff(), requireModule("LIVE_SALES"), async (c) =>
  c.json(await staffSessions(prismaFor(c.env), c.var.staff, enumQuery(c.req.query("payout"), PAYOUT_STATUSES))),
);

staffLive.post("/sessions/:id/payout", requireStaff(MODERATION), requireModule("LIVE_SALES"), async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<PayoutDecision>(c, {
    decision: { rules: [isEnum(["PAY", "REFUSE"])] },
    // The audience the team accepts, when it differs from what was read.
    peakViewers: { optional: true, rules: [isInt, min(0), max(10_000_000)] },
    // Booked live: the minutes the team accepts, when TikTok could not be read.
    minutes: { optional: true, rules: [isInt, min(0), max(600)] },
    reason: { optional: true, rules: [isString, maxLength(300)] },
  });
  return c.json(await decidePayout(c.env, c.var.staff, id, dto));
});

staffLive.get("/rates", requireStaff(), requireModule("LIVE_SALES"), async (c) =>
  c.json(await listRates(prismaFor(c.env))),
);

staffLive.put("/rates/:country", requireStaff(["SUPER_ADMIN"]), requireModule("LIVE_SALES"), async (c) => {
  const country = c.req.param("country");
  const amount = (lo: number, hi: number) => [isInt, min(lo), max(hi)];
  const dto = await body<LiveRateInput>(c, {
    advertiserPer100: { rules: amount(0, 1_000_000) },
    creatorPer100: { rules: amount(0, 1_000_000) },
    selfFee: { rules: amount(0, 1_000_000) },
    bookingMinRate: { optional: true, rules: amount(500, 10_000_000) },
    bookingMaxRate: { optional: true, rules: amount(500, 10_000_000) },
    bookingCommission: { optional: true, rules: amount(0, 50) },
  });
  if (!/^[A-Za-z]{2}$/.test(country)) fail(400, "Code pays invalide");
  return c.json(await setRate(c.env, c.var.staff, country, dto));
});
