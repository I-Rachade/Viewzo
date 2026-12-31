import { Hono, type Context, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { verify } from "hono/jwt";
import { isSupportedCountry } from "libphonenumber-js";
import { prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { User } from "./generated/prisma/client";
import { sendMail } from "./mail";
import { sendCode, verifyCode, requestPhoneCode, verifyPhoneCode } from "./otp";
import { hashPassword, verifyPassword } from "./password";
import { clientIp, limit } from "./ratelimit";
import {
  isSessionActive,
  issueSession,
  refreshSession,
  revokeAllSessions,
  revokeSession,
  signJwt,
  type ClientInfo,
  type IssuedSession,
} from "./sessions";
import {
  ALREADY_REGISTERED,
  findByContact,
  findOrCreateByPhone,
  getById,
  parseIdentifier,
  parsePhone,
  phoneRequired,
  register,
  setContact,
  SIGNUP_CLOSED,
  assertCountriesAllowed,
  toView,
  type UserWithProfiles,
} from "./users";
import { body, identifier, isBoolean, isString, length, matches, oneOf, password, sixDigits } from "./validate";

// Same rules as backend/src/auth: 5 wrong passwords lock the account for
// 15 minutes; registration tickets live 15 minutes.
const MAX_FAILED_LOGINS = 5;
const LOCK_MS = 15 * 60 * 1000;
const TICKET_SECONDS = 15 * 60;
const WRONG_CREDENTIALS = "Identifiants incorrects";
export const REFRESH_COOKIE = "vz_refresh";

export interface AuthVars {
  userId: string;
  sessionId: string;
}

type App = { Bindings: Env; Variables: AuthVars };

/** Kept for the probe's other modules. */
export const userView = (env: Env, user: UserWithProfiles) => toView(env, user);

export function client(c: Context): ClientInfo {
  return { userAgent: c.req.header("user-agent"), ip: clientIp(c.req.raw) };
}

/** Bearer access token, checked against the session row on every request. */
export const requireAuth: MiddlewareHandler<App> = async (c, next) => {
  // /me and a router mounted under it both ask: checked once per request.
  if (c.get("userId")) return next();
  const header = c.req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  let payload: { sub?: string; sid?: string; ver?: number; purpose?: string };
  try {
    payload = (await verify(token, c.env.JWT_SECRET, "HS256")) as typeof payload;
  } catch {
    fail(401, "Unauthorized");
  }
  // Registration tickets are signed with the same key but are not sessions.
  if (payload.purpose || !payload.sub || !payload.sid) fail(401, "Unauthorized");
  if (!(await isSessionActive(c.env.DB, payload.sid, payload.sub, payload.ver ?? 0))) {
    fail(401, "Unauthorized");
  }
  c.set("userId", payload.sub);
  c.set("sessionId", payload.sid);
  await next();
};

export const PHONE_REQUIRED = { code: "PHONE_REQUIRED", message: "Ajoute ton numéro de téléphone pour continuer" };

/** After requireAuth on creator actions: a verified phone number first. */
export const requirePhone: MiddlewareHandler<App> = async (c, next) => {
  const user = await prismaFor(c.env).user.findUnique({
    where: { id: c.var.userId },
    select: { phoneVerifiedAt: true, profiles: { select: { type: true } } },
  });
  if (user && phoneRequired(user)) fail(403, PHONE_REQUIRED.message, { code: PHONE_REQUIRED.code });
  await next();
};

/**
 * The web app sends X-Viewzo-Client: web. Its refresh token goes into an
 * httpOnly cookie that page scripts can't read; the app gets it in the body.
 */
function sendSession<T extends IssuedSession>(c: Context, session: T, status: 200 | 201 = 200) {
  if (c.req.header("x-viewzo-client") !== "web") return c.json(session, status);
  setCookie(c, REFRESH_COOKIE, session.refreshToken, {
    httpOnly: true,
    secure: c.env.ENVIRONMENT !== "development",
    sameSite: "Lax",
    path: "/auth",
    expires: session.refreshExpiresAt,
  });
  const { refreshToken: _hidden, ...rest } = session;
  void _hidden;
  return c.json(rest, status);
}

function clearSession(c: Context) {
  deleteCookie(c, REFRESH_COOKIE, { path: "/auth" });
}

function refreshTokenFrom(c: Context, bodyToken?: string) {
  return bodyToken || getCookie(c, REFRESH_COOKIE) || undefined;
}

async function session(c: Context<App>, user: UserWithProfiles) {
  const issued = await issueSession(prismaFor(c.env), c.env, user, client(c));
  return { ...issued, user: toView(c.env, user) };
}

interface RegisterTicket {
  purpose: "register";
  kind: "email" | "phone";
  value: string;
}

const TERMS_REFUSED = "Pour t’inscrire, tu dois avoir 18 ans ou plus et accepter les conditions";
const EMAIL_TAKEN = "Cette adresse e-mail est déjà utilisée par un autre compte";

async function readTicket(env: Env, token: string): Promise<RegisterTicket> {
  try {
    const ticket = (await verify(token, env.JWT_SECRET, "HS256")) as unknown as RegisterTicket;
    if (ticket.purpose === "register") return ticket;
  } catch {
    // Expired or forged: same answer below.
  }
  fail(401, "Vérification expirée, recommence l’inscription");
}

/**
 * The account's password, at login and before a sensitive change: five wrong
 * ones lock the account for 15 minutes.
 */
export async function assertPassword(db: Db, user: User, given: string, wrong = "Mot de passe incorrect", status: 401 | 403 = 403) {
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000);
    fail(429, `Trop de tentatives, réessaie dans ${minutes} min ou réinitialise ton mot de passe`);
  }
  if (!user.passwordHash) {
    fail(403, "Définis ton mot de passe pour te connecter", "PASSWORD_NOT_SET");
  }
  if (!(await verifyPassword(given, user.passwordHash))) {
    // One UPDATE ... RETURNING: parallel attempts all count.
    const { failedLogins } = await db.user.update({
      where: { id: user.id },
      data: { failedLogins: { increment: 1 } },
      select: { failedLogins: true },
    });
    if (failedLogins >= MAX_FAILED_LOGINS) {
      await db.user.update({
        where: { id: user.id },
        data: { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MS) },
      });
    }
    fail(status, wrong);
  }
  if (user.failedLogins > 0 || user.lockedUntil) {
    await db.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } });
  }
}

/** New password: every open session ends, the caller gets a fresh one. */
async function setPassword(db: Db, userId: string, next: string) {
  const updated = await db.user.update({
    where: { id: userId },
    data: {
      passwordHash: await hashPassword(next),
      // Logs out every other session.
      tokenVersion: { increment: 1 },
      failedLogins: 0,
      lockedUntil: null,
    },
    include: { profiles: true },
  });
  await revokeAllSessions(db, userId);
  return updated;
}

// Compared against when the account does not exist, so a wrong identifier
// takes as long as a wrong password.
let decoyHash: Promise<string> | undefined;

export const auth = new Hono<App>();

// --- First screen: the phone number decides between login and sign-up. ----

// Tells whether a number has an account, so the limit is the strict one.
auth.post("/phone/check", limit("CHECK_LIMIT"), async (c) => {
  const dto = await body<{ identifier: string }>(c, { identifier });
  const db = prismaFor(c.env);
  const { e164, country } = parsePhone(dto.identifier, c.env.DEFAULT_REGION);
  const user = await findByContact(db, { kind: "phone", value: e164 });
  if (user) return c.json({ phone: e164, exists: true, hasPassword: !!user.passwordHash });
  // Said now rather than after the whole form.
  await assertCountriesAllowed(db, country, SIGNUP_CLOSED);
  return c.json({ phone: e164, exists: false, hasPassword: false });
});

// --- Sign-up: code to the email or phone, then the password. ---------------

auth.post("/register/start", limit("SEND_CODE_LIMIT"), async (c) => {
  const dto = await body<{ identifier: string }>(c, { identifier });
  const db = prismaFor(c.env);
  const id = parseIdentifier(dto.identifier, c.env.DEFAULT_REGION);
  if (await findByContact(db, id)) fail(409, ALREADY_REGISTERED);
  // Before any code is sent; e-mail sign-ups are checked at the last step.
  if (id.kind === "phone") await assertCountriesAllowed(db, id.country, SIGNUP_CLOSED);
  await sendCode(c.env, id);
  return c.json({ sentTo: id.value });
});

auth.post("/register/verify", limit("CHECK_LIMIT"), async (c) => {
  const dto = await body<{ identifier: string; code: string }>(c, {
    identifier,
    code: sixDigits("Le code contient 6 chiffres"),
  });
  const id = parseIdentifier(dto.identifier, c.env.DEFAULT_REGION);
  await verifyCode(c.env, id, dto.code);
  // A valid code proves the email or phone; the ticket carries that proof.
  const ticket = await signJwt(c.env, { purpose: "register", kind: id.kind, value: id.value }, TICKET_SECONDS);
  return c.json({ ticket });
});

auth.post("/register/complete", limit("CHECK_LIMIT"), async (c) => {
  const dto = await body<{
    ticket: string;
    password: string;
    role: "CREATOR" | "ADVERTISER";
    firstName?: string;
    country?: string;
    email?: string;
    acceptTerms?: boolean;
  }>(c, {
    ticket: { rules: [isString] },
    password: { rules: password },
    role: { rules: [oneOf(["CREATOR", "ADVERTISER"])] },
    firstName: { optional: true, rules: [isString, length(1, 40)] },
    country: { optional: true, rules: [matches(/^[A-Z]{2}$/)] },
    // Typed at a phone sign-up; confirmed later in the profile.
    email: { optional: true, rules: [isString, length(3, 254)] },
    // "J'ai 18 ans ou plus et j'accepte les conditions". Optional: apps
    // installed before it do not send it, their users are asked later.
    acceptTerms: { optional: true, rules: [isBoolean] },
  });
  if (dto.acceptTerms === false) fail(400, TERMS_REFUSED);
  const ticket = await readTicket(c.env, dto.ticket);
  const country = ticket.kind === "phone" ? parsePhone(ticket.value, c.env.DEFAULT_REGION).country : dto.country;
  if (!country || !isSupportedCountry(country)) fail(400, "Choisis ton pays");
  const db = prismaFor(c.env);
  let pendingEmail: string | undefined;
  if (ticket.kind === "phone" && dto.email) {
    const id = parseIdentifier(dto.email, c.env.DEFAULT_REGION);
    if (id.kind !== "email") fail(400, "Adresse e-mail invalide");
    if (await findByContact(db, id)) fail(409, EMAIL_TAKEN);
    pendingEmail = id.value;
  }
  const user = await register(db, {
    contact: { kind: ticket.kind, value: ticket.value },
    country,
    passwordHash: await hashPassword(dto.password),
    role: dto.role,
    firstName: dto.firstName,
    pendingEmail,
    termsFrom: dto.acceptTerms ? client(c) : undefined,
  });
  return sendSession(c, { ...(await session(c, user)), isNew: true }, 201);
});

// --- Login with a password. -------------------------------------------------

auth.post("/login", limit("CHECK_LIMIT"), async (c) => {
  const dto = await body<{ identifier: string; password: string }>(c, {
    identifier,
    password: { rules: [isString, length(1, 128)] },
  });
  const db = prismaFor(c.env);
  const user = await findByContact(db, parseIdentifier(dto.identifier, c.env.DEFAULT_REGION));
  if (!user) {
    decoyHash ??= hashPassword("decoy-password-1");
    await verifyPassword(dto.password, await decoyHash);
    fail(401, WRONG_CREDENTIALS);
  }
  await assertPassword(db, user, dto.password, WRONG_CREDENTIALS, 401);
  return sendSession(c, await session(c, user));
});

// --- Login with a code, on WhatsApp by default. ----------------------------

// Answers the same whether or not the account exists.
auth.post("/code/start", limit("SEND_CODE_LIMIT"), async (c) => {
  const dto = await body<{ identifier: string; channel?: "whatsapp" | "sms" }>(c, {
    identifier,
    channel: { optional: true, rules: [oneOf(["whatsapp", "sms"])] },
  });
  const id = parseIdentifier(dto.identifier, c.env.DEFAULT_REGION);
  if (await findByContact(prismaFor(c.env), id)) await sendCode(c.env, id, dto.channel ?? "whatsapp");
  return c.json({ sentTo: id.value });
});

auth.post("/code/login", limit("CHECK_LIMIT"), async (c) => {
  const dto = await body<{ identifier: string; code: string }>(c, {
    identifier,
    code: sixDigits("Le code contient 6 chiffres"),
  });
  const id = parseIdentifier(dto.identifier, c.env.DEFAULT_REGION);
  const user = await findByContact(prismaFor(c.env), id);
  if (!user) fail(401, "Code expiré, demande un nouveau code");
  await verifyCode(c.env, id, dto.code);
  // The team approves payments: a borrowed phone is not enough.
  if (user.role === "STAFF" && user.passwordHash) {
    fail(403, "Un compte de l’équipe se connecte avec son mot de passe", "PASSWORD_LOGIN_REQUIRED");
  }
  return sendSession(c, await session(c, user));
});

// --- Sessions. -------------------------------------------------------------

const refreshSpec = { refreshToken: { optional: true, rules: [isString, length(0, 200)] } };

// Swaps the refresh token for new tokens; the old one stops working.
auth.post("/refresh", limit("REFRESH_LIMIT"), async (c) => {
  const dto = await body<{ refreshToken?: string }>(c, refreshSpec);
  const token = refreshTokenFrom(c, dto.refreshToken);
  if (!token) fail(401, "Reconnecte-toi");
  const db = prismaFor(c.env);
  try {
    const { user, session: issued } = await refreshSession(db, c.env, token, client(c));
    const full = await db.user.findUniqueOrThrow({ where: { id: user.id }, include: { profiles: true } });
    return sendSession(c, { ...issued, user: toView(c.env, full) });
  } catch (e) {
    clearSession(c);
    throw e;
  }
});

// Ends this device's session on the server, not only in the browser.
auth.post("/logout", async (c) => {
  const dto = await body<{ refreshToken?: string }>(c, refreshSpec);
  const token = refreshTokenFrom(c, dto.refreshToken);
  if (token) await revokeSession(prismaFor(c.env), token);
  clearSession(c);
  return c.body(null, 204);
});

// --- Forgotten password. ------------------------------------------------------

// Answers the same whether or not the account exists.
auth.post("/password/forgot", limit("SEND_CODE_LIMIT"), async (c) => {
  const dto = await body<{ identifier: string }>(c, { identifier });
  const id = parseIdentifier(dto.identifier, c.env.DEFAULT_REGION);
  if (await findByContact(prismaFor(c.env), id)) await sendCode(c.env, id);
  return c.json({ sentTo: id.value });
});

auth.post("/password/reset", limit("CHECK_LIMIT"), async (c) => {
  const dto = await body<{ identifier: string; code: string; password: string }>(c, {
    identifier,
    code: sixDigits("Le code contient 6 chiffres"),
    password: { rules: password },
  });
  const db = prismaFor(c.env);
  const id = parseIdentifier(dto.identifier, c.env.DEFAULT_REGION);
  const user = await findByContact(db, id);
  if (!user) fail(401, "Code expiré, demande un nouveau code");
  await verifyCode(c.env, id, dto.code);
  return sendSession(c, await session(c, await setPassword(db, user.id, dto.password)));
});

// From the profile: the current password, then a new session for this device.
auth.post("/password/change", limit("CHECK_LIMIT"), requireAuth, async (c) => {
  const dto = await body<{ current: string; password: string }>(c, {
    current: { rules: [isString, length(1, 128)] },
    password: { rules: password },
  });
  const db = prismaFor(c.env);
  const user = await getById(db, c.var.userId);
  await assertPassword(db, user, dto.current);
  const issued = await session(c, await setPassword(db, user.id, dto.password));
  if (user.email && user.emailVerifiedAt) {
    c.executionCtx.waitUntil(tellOwner(c.env, user.email, "Ton mot de passe Viewzo a changé"));
  }
  return sendSession(c, issued);
});

/** A mail about a change the owner did not make must reach them; it never blocks the change. */
async function tellOwner(env: Env, to: string, subject: string) {
  const text =
    `${subject}.\n\nSi c’est toi, tu n’as rien à faire. Sinon, réinitialise ton mot de passe tout de suite : ` +
    `ouvre Viewzo, puis « Mot de passe oublié ».`;
  await sendMail(env, { to, subject, text }).catch((e) => console.error("security mail not sent", e));
}

// --- Adds the other way to sign in (email or phone) to the account. --------

// A phone added later belongs to the account's country, which has to be
// open. Checked before the SMS goes out.
async function parseContact(c: Context<App>, raw: string) {
  const db = prismaFor(c.env);
  const user = await getById(db, c.var.userId);
  const id = parseIdentifier(raw, user.country);
  if (id.kind === "phone") {
    const { country } = parsePhone(id.value, user.country);
    if (country !== user.country) {
      fail(400, "Ce numéro doit être du même pays que ton compte", {
        code: "PHONE_COUNTRY_MISMATCH",
        country: user.country,
      });
    }
    await assertCountriesAllowed(db, country, SIGNUP_CLOSED);
  }
  return id;
}

auth.post("/contact/request", limit("SEND_CODE_LIMIT"), requireAuth, async (c) => {
  const dto = await body<{ identifier: string }>(c, { identifier });
  const id = await parseContact(c, dto.identifier);
  const owner = await findByContact(prismaFor(c.env), id);
  if (owner) {
    fail(
      409,
      owner.id === c.var.userId
        ? "Cet identifiant est déjà sur ton compte"
        : "Cet identifiant est déjà utilisé par un autre compte",
    );
  }
  await sendCode(c.env, id);
  return c.json({ sentTo: id.value });
});

auth.post("/contact/verify", limit("CHECK_LIMIT"), requireAuth, async (c) => {
  const dto = await body<{ identifier: string; code: string }>(c, {
    identifier,
    code: sixDigits("Le code contient 6 chiffres"),
  });
  const id = await parseContact(c, dto.identifier);
  await verifyCode(c.env, id, dto.code);
  const db = prismaFor(c.env);
  const before = await getById(db, c.var.userId);
  const updated = await setContact(db, c.var.userId, id);
  // To the address the account had until now: the new one could be a thief's.
  if (before.email && before.emailVerifiedAt) {
    c.executionCtx.waitUntil(
      tellOwner(
        c.env,
        before.email,
        id.kind === "email" ? "L’adresse e-mail de ton compte Viewzo a changé" : "Le numéro de ton compte Viewzo a changé",
      ),
    );
  }
  return c.json(toView(c.env, updated));
});

// --- Code-only login, for accounts from before passwords. ------------------

const phoneSpec = { phone: { rules: [isString, length(6, 20)] } };

auth.post("/otp/request", limit("SEND_CODE_LIMIT"), async (c) => {
  const dto = await body<{ phone: string }>(c, phoneSpec);
  const { e164 } = parsePhone(dto.phone, c.env.DEFAULT_REGION);
  await requestPhoneCode(c.env, e164);
  return c.json({ phone: e164 });
});

auth.post("/otp/verify", limit("CHECK_LIMIT"), async (c) => {
  const dto = await body<{ phone: string; code: string }>(c, { ...phoneSpec, code: sixDigits() });
  const { e164, country } = parsePhone(dto.phone, c.env.DEFAULT_REGION);
  await verifyPhoneCode(c.env, e164, dto.code);
  const { user, isNew } = await findOrCreateByPhone(prismaFor(c.env), e164, country);
  // An account with a password signs in with it: a code alone is not enough.
  if (user.passwordHash) fail(403, "Connecte-toi avec ton mot de passe", "PASSWORD_LOGIN_REQUIRED");
  return sendSession(c, { ...(await session(c, user)), isNew });
});
