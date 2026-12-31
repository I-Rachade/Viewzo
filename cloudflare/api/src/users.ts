import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
import { prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import { Prisma, type ProfileType, type User, type UserProfile } from "./generated/prisma/client";
import type { Prisma as Accounts } from "./generated/comptes/client";
import { createAccount, readAccount, updateAccountAndRead } from "./accounts";
import { claimOrRepair, ownerOf, release, type Contact } from "./directory";
import type { Identifier } from "./otp";
import { accountDb } from "./shards";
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
// nothing and blocks nobody until its code is checked. The account is found
// through the directory (src/directory.ts), then read in its own base.
export async function findByContact(env: Pick<Env, "DB">, contact: Contact) {
  const userId = await ownerOf(env, contact);
  if (!userId) return null;
  const user = await accountDb(env, userId).user.findUnique({ where: { id: userId }, include: { profiles: true } });
  // A key left by a write that failed halfway points to an account that no longer holds it.
  if (!user || (contact.kind === "email" ? user.email : user.phone) !== contact.value) return null;
  if (contact.kind === "email" && !user.emailVerifiedAt) return null;
  return user as UserWithProfiles;
}

// Takes an unproven e-mail off whichever account typed it, so that the one
// proving it (or typing it last) can use it. A proven one stays where it is.
async function releaseUnverifiedEmail(env: Pick<Env, "DB">, email: string, exceptUserId?: string) {
  const contact: Contact = { kind: "email", value: email };
  const holder = await ownerOf(env, contact);
  if (!holder || holder === exceptUserId) return;
  const db = accountDb(env, holder);
  const { count } = await db.user.updateMany({ where: { id: holder, email, emailVerifiedAt: null }, data: { email: null } });
  // Only when the e-mail was really taken off; a key without its account is left to claimOrRepair.
  if (count === 1) await release(env, holder, contact);
}

/** Whether an account still holds this e-mail or phone (for keys left by a failed write). */
async function holdsContact(env: Pick<Env, "DB">, userId: string, contact: Contact) {
  const user = await accountDb(env, userId).user.findUnique({ where: { id: userId }, select: { email: true, phone: true } });
  return (contact.kind === "email" ? user?.email : user?.phone) === contact.value;
}

const claim = (env: Pick<Env, "DB">, userId: string, contact: Contact) =>
  claimOrRepair(env, userId, contact, (holder) => holdsContact(env, holder, contact));

/** Reserves every contact for the account, or none: null when one belongs to another account. */
async function claimAll(env: Pick<Env, "DB">, userId: string, contacts: Contact[]) {
  const got: Contact[] = [];
  for (const c of contacts) {
    if (!(await claim(env, userId, c))) {
      for (const g of got) await release(env, userId, g);
      return null;
    }
    got.push(c);
  }
  return got;
}

const releaseAll = async (env: Pick<Env, "DB">, userId: string, contacts: Contact[]) => {
  for (const c of contacts) await release(env, userId, c);
};

/** The whole account with its profiles, read in its own base. */
export async function getById(env: Pick<Env, "DB">, id: string) {
  const user = await readAccount(env, id);
  if (!user) fail(404, "Not Found");
  return user as UserWithProfiles;
}

/**
 * A new account with its rank in its country. The backend does both in one
 * transaction; here the counter moves in one atomic statement (upsert +
 * increment), then the account takes that rank, kept unique by the index
 * (country, priorityRank). If the account fails (an e-mail registered at the
 * same moment), the rank stays unused: a gap, never a duplicate.
 */
async function createRanked(
  env: Pick<Env, "DB">,
  country: string,
  data: Omit<Accounts.UserCreateInput, "country" | "priorityRank" | "profiles"> & { id: string },
  role: ProfileType,
) {
  const db = prismaFor(env as Env);
  await assertCountriesAllowed(db, country, SIGNUP_CLOSED);
  // The counter is in the common base, the account in its own (src/accounts.ts).
  const counter = await db.countryCounter.upsert({
    where: { country },
    create: { country, lastRank: 1 },
    update: { lastRank: { increment: 1 } },
  });
  return (await createAccount(env, { ...data, country, priorityRank: counter.lastRank }, { type: role })) as UserWithProfiles;
}

export async function register(
  env: Pick<Env, "DB">,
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
  if (email) await releaseUnverifiedEmail(env, email);
  const id = crypto.randomUUID();
  const contacts: Contact[] = [input.contact, ...(input.pendingEmail ? [{ kind: "email" as const, value: input.pendingEmail }] : [])];
  const keys = await claimAll(env, id, contacts);
  if (!keys) fail(409, ALREADY_REGISTERED);
  try {
    return await createRanked(env, input.country, {
      id,
      ...(input.contact.kind === "email"
        ? { email: input.contact.value, emailVerifiedAt: now }
        : { phone: input.contact.value, phoneVerifiedAt: now, email: input.pendingEmail }),
      passwordHash: input.passwordHash,
      firstName: cleanFirstName(input.firstName),
      ...(input.termsFrom ? acceptedTerms(input.termsFrom, now) : {}),
    }, input.role);
  } catch (e) {
    await releaseAll(env, id, keys);
    if (isUniqueViolation(e)) fail(409, ALREADY_REGISTERED);
    throw e;
  }
}

export async function findOrCreateByPhone(env: Pick<Env, "DB">, phone: string, country: string) {
  const contact: Contact = { kind: "phone", value: phone };
  const existing = await findByContact(env, contact);
  if (existing) return { user: existing, isNew: false };
  const id = crypto.randomUUID();
  if (!(await claim(env, id, contact))) {
    // Two verifications for the same new phone raced; the other one won.
    const user = await findByContact(env, contact);
    if (user) return { user, isNew: false };
    fail(409, ALREADY_REGISTERED);
  }
  try {
    const user = await createRanked(env, country, { id, phone, phoneVerifiedAt: new Date() }, "CREATOR");
    return { user, isNew: true };
  } catch (e) {
    await release(env, id, contact);
    throw e;
  }
}

export async function setContact(env: Pick<Env, "DB">, userId: string, contact: Contact) {
  const now = new Date();
  if (contact.kind === "email") await releaseUnverifiedEmail(env, contact.value, userId);
  const before = await accountDb(env, userId).user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, phone: true } });
  const old = contact.kind === "email" ? before.email : before.phone;
  if (!(await claim(env, userId, contact))) fail(409, CONTACT_TAKEN);
  try {
    const user = (await updateAccountAndRead(
      env,
      userId,
      contact.kind === "email" ? { email: contact.value, emailVerifiedAt: now } : { phone: contact.value, phoneVerifiedAt: now },
    )) as UserWithProfiles;
    if (old && old !== contact.value) await release(env, userId, { kind: contact.kind, value: old });
    return user;
  } catch (e) {
    if (old !== contact.value) await release(env, userId, contact);
    if (isUniqueViolation(e)) fail(409, CONTACT_TAKEN);
    throw e;
  }
}

export { prismaFor };
