import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { deleteAccount } from "../src/account-deletion";
import { prismaFor } from "../src/db";
import { claim, keyOf, ownerOf } from "../src/directory";
import { findByContact, findOrCreateByPhone, register, setContact } from "../src/users";
import { makeUser } from "./helpers";

// Directory of e-mails and phones (src/directory.ts): the only place that
// keeps an e-mail or a phone to one account once accounts are spread over
// several D1 bases.

const db = () => prismaFor(env);
const email = () => ({ kind: "email" as const, value: `dir-${crypto.randomUUID().slice(0, 8)}@viewzo.test` });
let n = 0;
const phone = () => ({ kind: "phone" as const, value: `+22891${String(++n).padStart(6, "0")}` });
const signUp = (contact: { kind: "email" | "phone"; value: string }, pendingEmail?: string) =>
  register(env, db(), { contact, country: "TG", passwordHash: "x", role: "CREATOR", pendingEmail });
const keys = async (userId: string) =>
  (await db().accountKey.findMany({ where: { userId }, orderBy: { key: "asc" } })).map((k) => k.key);

describe("directory of e-mails and phones", () => {
  beforeAll(async () => {
    await db().allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
  });

  it("records the e-mail and phone of the accounts that existed before it", async () => {
    // Migration 0011 fills the table from User; makeUser does the same for new test accounts.
    const { user, email: mail } = await makeUser();
    expect(await ownerOf(env, { kind: "email", value: mail })).toBe(user.id);
    expect(await ownerOf(env, { kind: "phone", value: user.phone! })).toBe(user.id);
  });

  it("files a sign-up under its e-mail, and finds the account through it", async () => {
    const mail = email();
    const user = await signUp(mail);
    expect(await keys(user.id)).toEqual([keyOf(mail)]);
    expect((await findByContact(env, mail))?.id).toBe(user.id);
  });

  it("lets only one of two simultaneous sign-ups with the same e-mail through", async () => {
    const mail = email();
    const results = await Promise.allSettled([signUp(mail), signUp(mail), signUp(mail)]);
    const won = results.filter((r) => r.status === "fulfilled");
    expect(won).toHaveLength(1);
    expect(await db().user.count({ where: { email: mail.value } })).toBe(1);
    expect(await db().accountKey.count({ where: { key: keyOf(mail) } })).toBe(1);
    // No key left behind by the losers.
    expect(await ownerOf(env, mail)).toBe((won[0] as PromiseFulfilledResult<{ id: string }>).value.id);
  });

  it("creates one account for two simultaneous verifications of the same new phone", async () => {
    const tel = phone();
    const both = await Promise.all([
      findOrCreateByPhone(env, db(), tel.value, "TG"),
      findOrCreateByPhone(env, db(), tel.value, "TG"),
    ]);
    expect(both[0].user.id).toBe(both[1].user.id);
    expect(both.filter((r) => r.isNew)).toHaveLength(1);
    expect(await db().user.count({ where: { phone: tel.value } })).toBe(1);
  });

  it("moves the key when a phone changes, and refuses a phone held by another account", async () => {
    const a = await signUp(phone());
    const b = await signUp(phone());
    const old = { kind: "phone" as const, value: a.phone! };
    const next = phone();
    await setContact(env, db(), a.id, next);
    expect(await ownerOf(env, next)).toBe(a.id);
    expect(await ownerOf(env, old)).toBeNull();
    await expect(setContact(env, db(), a.id, { kind: "phone", value: b.phone! })).rejects.toThrow();
    expect(await ownerOf(env, { kind: "phone", value: b.phone! })).toBe(b.id);
    expect((await db().user.findUniqueOrThrow({ where: { id: a.id } })).phone).toBe(next.value);
  });

  it("gives an unproven e-mail to the account that proves it", async () => {
    const mail = email();
    const typedIt = await signUp(phone(), mail.value);
    expect(await ownerOf(env, mail)).toBe(typedIt.id);
    // Unproven: it opens nothing.
    expect(await findByContact(env, mail)).toBeNull();
    const provedIt = await signUp(mail);
    expect(await ownerOf(env, mail)).toBe(provedIt.id);
    expect((await db().user.findUniqueOrThrow({ where: { id: typedIt.id } })).email).toBeNull();
  });

  it("frees the e-mail and phone of a deleted account for a new one", async () => {
    const mail = email();
    const user = await signUp(mail);
    await deleteAccount(env, user.id);
    expect(await keys(user.id)).toEqual([]);
    const again = await signUp(mail);
    expect(again.id).not.toBe(user.id);
  });

  it("takes over a key left by a sign-up that died, once it is a minute old", async () => {
    const mail = email();
    const ghost = crypto.randomUUID();
    expect(await claim(env, ghost, mail)).toBe(true);
    // Young: perhaps a sign-up on its way, left alone.
    await expect(signUp(mail)).rejects.toThrow();
    await db().accountKey.update({ where: { key: keyOf(mail) }, data: { createdAt: new Date(Date.now() - 120_000) } });
    const user = await signUp(mail);
    expect(await ownerOf(env, mail)).toBe(user.id);
  });
});
