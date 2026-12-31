import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { Env } from "./env";
import { fail } from "./errors";
import { sendMail } from "./mail";
import { accountDb } from "./shards";

// Same rules as backend/src/auth/otp-store.ts.
const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
const FAILURE_WINDOW_MS = 60 * 60 * 1000;
const MAX_FAILURES_PER_WINDOW = 10;
const EXPIRED = "Code expiré, demande un nouveau code";

export function codeHash(env: Pick<Env, "OTP_SECRET">, target: string, code: string) {
  return createHmac("sha256", env.OTP_SECRET).update(`${target}:${code}`).digest("hex");
}

/** Codes generated and checked here, for a phone number or an email. */
export async function issueCode(env: Env, target: string) {
  // Codes are in an account base chosen by the e-mail or phone (src/shards.ts).
  const db = accountDb(env, target);
  const last = await db.otpChallenge.findFirst({ where: { target }, orderBy: { createdAt: "desc" } });
  if (last && Date.now() - last.createdAt.getTime() < RESEND_COOLDOWN_MS) {
    fail(429, "Patiente une minute avant de redemander un code");
  }
  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
  await db.otpChallenge.create({
    data: { target, codeHash: codeHash(env, target, code), expiresAt: new Date(Date.now() + CODE_TTL_MS) },
  });
  return code;
}

export async function checkCode(env: Env, target: string, code: string) {
  const db = accountDb(env, target);
  // Wrong codes over all recent challenges: new codes don't give new guesses.
  const recent = await db.otpChallenge.aggregate({
    where: { target, createdAt: { gt: new Date(Date.now() - FAILURE_WINDOW_MS) } },
    _sum: { attempts: true },
  });
  if ((recent._sum.attempts ?? 0) >= MAX_FAILURES_PER_WINDOW) {
    fail(429, "Trop de codes incorrects, réessaie dans une heure");
  }
  const challenge = await db.otpChallenge.findFirst({
    where: { target, consumedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (!challenge) fail(401, EXPIRED);
  // One UPDATE takes an attempt before comparing: parallel guesses all count.
  const taken = await db.otpChallenge.updateMany({
    where: { id: challenge.id, consumedAt: null, attempts: { lt: MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (taken.count === 0) fail(401, EXPIRED);
  const expected = Buffer.from(challenge.codeHash, "hex");
  const actual = Buffer.from(codeHash(env, target, code), "hex");
  if (!timingSafeEqual(expected, actual)) fail(401, "Code incorrect");
  // A right code is used once; the attempt it took is given back.
  const consumed = await db.otpChallenge.updateMany({
    where: { id: challenge.id, consumedAt: null },
    data: { consumedAt: new Date(), attempts: { decrement: 1 } },
  });
  if (consumed.count === 0) fail(401, EXPIRED);
}

// --- Phone codes ------------------------------------------------------------

const DIDIT_URL = "https://verification.didit.me/v3/phone";

async function didit(env: Env, path: string, payload: object): Promise<{ status?: string }> {
  let res: Response;
  try {
    res = await fetch(`${DIDIT_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": env.DIDIT_API_KEY ?? "" },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    console.error(`Didit ${path} unreachable`, e);
    fail(503, "Service de vérification indisponible");
  }
  if (res.status === 429) fail(429, "Trop de tentatives, réessaie plus tard");
  if (res.status === 400) fail(400, "Numéro de téléphone refusé");
  if (!res.ok) {
    console.error(`Didit ${path} ${res.status}: ${await res.text()}`);
    fail(503, "Service de vérification indisponible");
  }
  return (await res.json()) as { status?: string };
}

export type PhoneChannel = "sms" | "whatsapp";

/**
 * Didit generates, sends and checks phone codes; locally they go to the log.
 * A number without WhatsApp gets the code by SMS (Didit falls back by itself).
 */
export async function requestPhoneCode(env: Env, phone: string, channel: PhoneChannel = "sms") {
  if (env.OTP_PROVIDER === "didit") {
    const body = await didit(env, "/send/", {
      phone_number: phone,
      options: { code_size: 6, locale: "fr", preferred_channel: channel },
    });
    if (body.status === "Blocked") fail(403, "Envoi du code refusé pour ce numéro");
    return;
  }
  const code = await issueCode(env, phone);
  console.log(`[${channel}] ${phone}: Ton code Viewzo : ${code}`);
}

export async function verifyPhoneCode(env: Env, phone: string, code: string) {
  if (env.OTP_PROVIDER !== "didit") return checkCode(env, phone, code);
  const body = await didit(env, "/check/", { phone_number: phone, code });
  switch (body.status) {
    case "Approved":
      return;
    case "Failed":
      fail(401, "Code incorrect");
    case "Declined":
      fail(401, "Vérification refusée, demande un nouveau code");
    default:
      fail(401, EXPIRED);
  }
}

// --- Email codes ------------------------------------------------------------

export async function requestEmailCode(env: Env, email: string) {
  const code = await issueCode(env, email);
  await sendMail(env, {
    to: email,
    subject: `${code} est ton code Viewzo`,
    text: `Ton code Viewzo : ${code}\n\nIl est valable 10 minutes. Si tu n’as rien demandé, ignore ce message.`,
    html:
      `<p>Ton code Viewzo :</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${code}</p>` +
      "<p>Il est valable 10 minutes. Si tu n’as rien demandé, ignore ce message.</p>",
  });
}

export type Identifier = { kind: "email"; value: string } | { kind: "phone"; value: string; country: string };

export function sendCode(env: Env, id: Identifier, channel?: PhoneChannel) {
  return id.kind === "email" ? requestEmailCode(env, id.value) : requestPhoneCode(env, id.value, channel);
}

export function verifyCode(env: Env, id: Identifier, code: string) {
  return id.kind === "email" ? checkCode(env, id.value, code) : verifyPhoneCode(env, id.value, code);
}
