import { Hono } from "hono";
import { requireAuth, type AuthVars } from "./auth";
import { prismaFor, type Db } from "./db";
import type { Env } from "./env";
import type { NotificationType } from "./generated/prisma/client";
import { arrayMaxSize, body, each, isUuid } from "./validate";

// In-app messages: the bell on the web and in the app reads them.
// Same as backend/src/notifications.

export interface NotificationInput {
  type: NotificationType;
  title: string;
  body: string;
  link?: string;
}

/** Never fails the action that triggered it. */
export async function notify(env: Pick<Env, "DB">, userId: string, input: NotificationInput) {
  await notifyMany(env, [userId], input);
}

export async function notifyMany(env: Pick<Env, "DB">, userIds: string[], input: NotificationInput) {
  if (!userIds.length) return;
  try {
    await prismaFor(env).notification.createMany({ data: userIds.map((userId) => ({ userId, ...input })) });
  } catch (e) {
    console.error(`Notification ${input.type} not saved`, e);
  }
}

const unreadCount = (db: Db, userId: string) => db.notification.count({ where: { userId, readAt: null } });

export const notifications = new Hono<{ Bindings: Env; Variables: AuthVars }>();
notifications.use("*", requireAuth);

notifications.get("/", async (c) => {
  const db = prismaFor(c.env);
  const [items, unread] = await Promise.all([
    db.notification.findMany({
      where: { userId: c.var.userId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, type: true, title: true, body: true, link: true, readAt: true, createdAt: true },
    }),
    unreadCount(db, c.var.userId),
  ]);
  return c.json({ unread, items });
});

notifications.get("/unread", async (c) => c.json({ unread: await unreadCount(prismaFor(c.env), c.var.userId) }));

notifications.post("/read", async (c) => {
  // Empty or absent: everything is marked read.
  const dto = await body<{ ids?: string[] }>(c, {
    ids: { optional: true, rules: [arrayMaxSize(100), each(isUuid)] },
  });
  const db = prismaFor(c.env);
  await db.notification.updateMany({
    where: { userId: c.var.userId, readAt: null, ...(dto.ids?.length ? { id: { in: dto.ids } } : {}) },
    data: { readAt: new Date() },
  });
  return c.json({ unread: await unreadCount(db, c.var.userId) });
});
