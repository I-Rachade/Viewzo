import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
import { prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import { Prisma, type ProfileType, type User, type UserProfile } from "./generated/prisma/client";
import type { Identifier } from "./otp";
import type { ClientInfo } from "./sessions";
import { acceptedTerms, TERMS_VERSION } from "./terms";

// Same messages and rules as backend/src/users/users.service.ts.
export const ALREADY_REGISTERED = "Un compte existe déjà avec cet identifiant, connecte-toi";
export const SIGNUP_CLOSED = "Viewzo n’est pas encore ouvert dans ton pays";
const CONTACT_TAKEN = "Cet identifiant est déjà utilisé par un autre compte";

export type UserWithProfiles = User & { profiles: UserProfile[] };

export function isUniqueViolation(e: unknown) {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

export function parsePhone(input: string, defaultRegion: string) {
  const parsed = parsePhoneNumberFromString(input, defaultRegion as CountryCode);
  if (!parsed || !parsed.isValid() || !parsed.country) fail(400, "Numéro de téléphone invalide");
  return { e164: parsed.number as string, country: parsed.country as string };
}

// Close to class-validator's isEmail: one @, a dotted domain, no spaces.
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,}$/;

/** What a person types to sign up or log in: an email address or a phone. */
export function parseIdentifier(input: string, defaultRegion: string): Identifier {
  const trimmed = input.trim();
  if (trimmed.includes("@")) {
    const value = trimmed.toLowerCase();
    if (!EMAIL.test(value)) fail(400, "Adresse e-mail invalide");
    return { kind: "email", value };
  }
  const { e164, country } = parsePhone(trimmed, defaultRegion);
  return { kind: "phone", value: e164, country };
}

/** Trimmed, single spaces, at most 40 characters; null when empty. */
export function cleanFirstName(value: string | null | undefined) {
  const name = value?.replace(/\s+/g, " ").trim().slice(0, 40);
  return name || null;
}

/** A creator has to prove a phone number before doing anything as one. */
export function phoneRequired(user: { phoneVerifiedAt: Date | null; profiles: { type: string }[] }) {
  return !user.phoneVerifiedAt && user.profiles.some((p) => p.type === "CREATOR");
}

export function jsonList(text: string | null | undefined): string[] {
  try {
    const value = JSON.parse(text ?? "[]");
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

export function toView(env: Env, user: UserWithProfiles) {
  return {
    id: user.id,
    phone: user.phone,
    email: user.emailVerifiedAt ? user.email : null,
    // Typed at sign-up, not proven yet: the profile offers to confirm it.
    pendingEmail: user.emailVerifiedAt ? null : user.email,
    firstName: user.firstName,
    hasPassword: user.passwordHash !== null,
    phoneRequired: phoneRequired(user),
    country: user.country,
    priorityRank: user.priorityRank,
    isFounder: user.priorityRank <= Number(env.FOUNDER_BADGE_LIMIT || 1000),
    locale: user.locale,
    isStaff: user.role === "STAFF" && user.staffRole !== null,
    staffRole: user.role === "STAFF" ? user.staffRole : null,
    // False until the person agrees to the current terms, being 18 or older.
    termsAccepted: user.termsVersion === TERMS_VERSION,
    termsAcceptedAt: user.termsAcceptedAt,
    createdAt: user.createdAt,
    profiles: user.profiles.map((p) => ({ type: p.type, level: p.level })),
  };
}

/** Throws unless every given country is open on Viewzo. */
export async function assertCountriesAllowed(
  db: Db,
  codes: string | string[],
  message = "Viewzo n’est pas encore ouvert dans ce pays",
) {
  const wanted = [...new Set((Array.isArray(codes) ? codes : [codes]).map((c) => c.toUpperCase()))];
  if (!wanted.length) return;
  const open = await db.allowedCountry.findMany({
    where: { code: { in: wanted }, enabled: true },
    select: { code: true },
  });
  const closed = wanted.filter((c) => !open.some((o) => o.code === c));
  if (closed.length) {
    fail(400, `${message} : ${closed.join(", ")}`, { code: "COUNTRY_NOT_ALLOWED", countries: closed });
  }
}

// An e-mail only counts once proven: one typed at a phone sign-up opens
// nothing and blocks nobody until its code is checked.
export async function findByContact(db: Db, contact: { kind: "email" | "phone"; value: string }) {
  const user = await db.user.findUnique({
    where: contact.kind === "email" ? { email: contact.value } : { phone: contact.value },
    include: { profiles: true },
  });
  if (contact.kind === "email" && user && !user.emailVerifiedAt) return null;
  return user;
}

// Takes an unproven e-mail off whichever account typed it, so that the one
// proving it (or typing it last) can use it.
function releaseUnverifiedEmail(db: Db, email: string, exceptUserId?: string) {
  return db.user.updateMany({
    where: { email, emailVerifiedAt: null, ...(exceptUserId ? { id: { not: exceptUserId } } : {}) },
    data: { email: null },
  });
}

export async function getById(db: Db, id: string) {
  const user = await db.user.findUnique({ where: { id }, include: { profiles: true } });
  if (!user) fail(404, "Not Found");
  return user;
}

/**
 * A new account with its rank in its country. The backend does both in one
 * transaction; here the counter moves in one atomic statement (upsert +
 * increment), then the account takes that rank, kept unique by the index
 * (country, priorityRank). If the account fails (an e-mail registered at the
 * same moment), the rank stays unused: a gap, never a duplicate.
 */
async function createRanked(db: Db, country: string, data: Omit<Prisma.UserCreateInput, "country" | "priorityRank">) {
  await assertCountriesAllowed(db, country, SIGNUP_CLOSED);
  const counter = await db.countryCounter.upsert({
    where: { country },
    create: { country, lastRank: 1 },
    update: { lastRank: { increment: 1 } },
  });
  return db.user.create({
    data: { ...data, country, priorityRank: counter.lastRank },
    include: { profiles: true },
  });
}

export async function register(
  db: Db,
  input: {
    contact: { kind: "email" | "phone"; value: string };
    country: string;
    passwordHash: string;
    role: ProfileType;
    firstName?: string;
    // Typed at a phone sign-up, proven later in the profile.
    pendingEmail?: string;
    // The device that agreed to the terms; missing from older apps, which
    // are asked after the sign-up.
    termsFrom?: ClientInfo;
  },
) {
  const now = new Date();
  const email = input.contact.kind === "email" ? input.contact.value : input.pendingEmail;
  if (email) await releaseUnverifiedEmail(db, email);
  try {
    return await createRanked(db, input.country, {
      ...(input.contact.kind === "email"
        ? { email: input.contact.value, emailVerifiedAt: now }
        : { phone: input.contact.value, phoneVerifiedAt: now, email: input.pendingEmail }),
      passwordHash: input.passwordHash,
      firstName: cleanFirstName(input.firstName),
      ...(input.termsFrom ? acceptedTerms(input.termsFrom, now) : {}),
      profiles: { create: { type: input.role } },
    });
  } catch (e) {
    if (isUniqueViolation(e)) fail(409, ALREADY_REGISTERED);
    throw e;
  }
}

export async function findOrCreateByPhone(db: Db, phone: string, country: string) {
  const existing = await db.user.findUnique({ where: { phone }, include: { profiles: true } });
  if (existing) return { user: existing, isNew: false };
  try {
    const user = await createRanked(db, country, { phone, phoneVerifiedAt: new Date() });
    return { user, isNew: true };
  } catch (e) {
    // Two verifications for the same new phone raced; the other one won.
    if (isUniqueViolation(e)) {
      const user = await db.user.findUniqueOrThrow({ where: { phone }, include: { profiles: true } });
      return { user, isNew: false };
    }
    throw e;
  }
}

export async function setContact(db: Db, userId: string, contact: { kind: "email" | "phone"; value: string }) {
  const now = new Date();
  if (contact.kind === "email") await releaseUnverifiedEmail(db, contact.value, userId);
  try {
    return await db.user.update({
      where: { id: userId },
      data:
        contact.kind === "email"
          ? { email: contact.value, emailVerifiedAt: now }
          : { phone: contact.value, phoneVerifiedAt: now },
      include: { profiles: true },
    });
  } catch (e) {
    if (isUniqueViolation(e)) fail(409, CONTACT_TAKEN);
    throw e;
  }
}

export { prismaFor };
