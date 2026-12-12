import { Hono } from "hono";
import { requireAuth, type AuthVars } from "./auth";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { ProfileType } from "./generated/prisma/client";
import { cleanFirstName, getById, toView } from "./users";
import { body, isString, length, oneOf } from "./validate";

/** GET/PATCH /me and POST /me/profiles, as backend/src/users. */
export const me = new Hono<{ Bindings: Env; Variables: AuthVars }>();

me.use("*", requireAuth);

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
