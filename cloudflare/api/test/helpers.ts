import { env, SELF } from "cloudflare:test";
import { prismaFor } from "../src/db";
import { hashPassword } from "../src/password";

let rank = 0;

/** A user with a password, optionally at profile level 2 and with money. */
export async function makeUser(opts: { level?: number; balance?: number; staffRole?: string } = {}) {
  const db = prismaFor(env);
  rank++;
  const email = `user${rank}-${crypto.randomUUID().slice(0, 6)}@viewzo.test`;
  // Take the rank from the same counter as sign-ups, so both never collide.
  const counter = await db.countryCounter.upsert({
    where: { country: "TG" },
    create: { country: "TG", lastRank: 1 },
    update: { lastRank: { increment: 1 } },
  });
  const user = await db.user.create({
    data: {
      email,
      emailVerifiedAt: new Date(),
      country: "TG",
      priorityRank: counter.lastRank,
      passwordHash: await hashPassword("secret-password"),
      role: opts.staffRole ? "STAFF" : "USER",
      staffRole: (opts.staffRole as never) ?? null,
      phone: `+2289${String(rank).padStart(7, "0")}`,
      phoneVerifiedAt: new Date(),
      profiles: { create: { type: "CREATOR", level: opts.level ?? 1 } },
    },
  });
  // The directory of e-mails and phones (src/directory.ts), as a sign-up fills it.
  await db.accountKey.createMany({
    data: [
      { key: `email:${email}`, userId: user.id },
      { key: `phone:${user.phone}`, userId: user.id },
    ],
  });
  if (opts.balance) {
    await db.transaction.create({
      data: {
        userId: user.id,
        type: "EARNING",
        amount: opts.balance,
        status: "COMPLETED",
        availableAt: new Date(Date.now() - 60_000),
      },
    });
  }
  return { user, email };
}

export async function login(email: string, password = "secret-password") {
  const res = await SELF.fetch("https://api.test/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identifier: email, password }),
  });
  return { res, body: (await res.json()) as any };
}

export async function tokenFor(email: string) {
  const { body } = await login(email);
  return body.accessToken as string;
}
