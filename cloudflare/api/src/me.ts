import { Hono } from "hono";
import { afterDeletion, deleteAccount, deletionState } from "./account-deletion";
import { assertPassword, client, requireAuth, type AuthVars } from "./auth";
import { exportData } from "./data-export";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { deviceOf } from "./devices";
import { fail } from "./errors";
import type { ProfileType } from "./generated/prisma/client";
import { limit } from "./ratelimit";
import { acceptTerms } from "./terms";
import { cleanFirstName, getById, toView } from "./users";
import { body, isString, length, oneOf } from "./validate";

/** /me: the account, its devices and its data. */
export const me = new Hono<{ Bindings: Env; Variables: AuthVars }>();

me.use("*", requireAuth);

/** Agreeing to the terms (18 or older), for accounts that have not yet. */
me.post("/terms", async (c) => {
  const db = prismaFor(c.env);
  await acceptTerms(db, c.var.userId, client(c));
  return c.json(toView(c.env, await getById(db, c.var.userId)), 201);
});

// --- Signed-in devices. ------------------------------------------------------

me.get("/sessions", async (c) => {
  const rows = await prismaFor(c.env).session.findMany({
    where: { userId: c.var.userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastUsedAt: "desc" },
    select: { id: true, userAgent: true, lastUsedAt: true, createdAt: true },
  });
  return c.json(
    rows.map(({ userAgent, ...s }) => ({ ...s, ...deviceOf(userAgent), current: s.id === c.var.sessionId })),
  );
});

me.post("/sessions/end-others", async (c) => {
  await prismaFor(c.env).session.updateMany({
    where: { userId: c.var.userId, id: { not: c.var.sessionId }, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return c.body(null, 204);
});

me.delete("/sessions/:id", async (c) => {
  await prismaFor(c.env).session.updateMany({
    where: { userId: c.var.userId, id: c.req.param("id"), revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return c.body(null, 204);
});

// --- "Mes données". ----------------------------------------------------------

me.get("/export", limit("SEND_CODE_LIMIT"), async (c) => {
  const data = await exportData(c.env, c.var.userId);
  return c.body(JSON.stringify(data, null, 2), 200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="viewzo-mes-donnees-${data.exportedAt.slice(0, 10)}.json"`,
    "Cache-Control": "no-store",
  });
});

/** What to finish first, and what would be lost. */
me.get("/deletion", async (c) => c.json(await deletionState(c.env, prismaFor(c.env), c.var.userId)));

me.post("/deletion", limit("CHECK_LIMIT"), async (c) => {
  const dto = await body<{ password: string }>(c, { password: { rules: [isString, length(1, 128)] } });
  const db = prismaFor(c.env);
  await assertPassword(db, await getById(db, c.var.userId), dto.password);
  const { email } = await deleteAccount(c.env, c.var.userId);
  c.executionCtx.waitUntil(afterDeletion(c.env, email));
  return c.body(null, 204);
});

me.get("/", async (c) => c.json(toView(c.env, await getById(prismaFor(c.env), c.var.userId))));

me.patch("/", async (c) => {
  const dto = await body<{ firstName: string }>(c, { firstName: { rules: [isString, length(1, 40)] } });
  const name = cleanFirstName(dto.firstName);
  if (!name) fail(400, "Indique ton prénom");
  const db = prismaFor(c.env);
  await db.user.update({ where: { id: c.var.userId }, data: { firstName: name } });
  return c.json(toView(c.env, await getById(db, c.var.userId)));
});

const PROFILE_TYPES = ["CREATOR", "ADVERTISER", "PROVIDER"] as const;

me.post("/profiles", async (c) => {
  const dto = await body<{ type: ProfileType }>(c, { type: { rules: [oneOf(PROFILE_TYPES)] } });
  const db = prismaFor(c.env);
  const userId = c.var.userId;
  // A verified identity counts for every profile that depends on it.
  const verified =
    dto.type !== "PROVIDER" && (await db.identityCheck.count({ where: { userId, status: "APPROVED" } })) > 0;
  await db.userProfile.upsert({
    where: { userId_type: { userId, type: dto.type } },
    create: { userId, type: dto.type, level: verified ? 2 : 1 },
    update: {},
  });
  return c.json(toView(c.env, await getById(db, userId)), 201);
});
