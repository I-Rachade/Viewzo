import { Hono } from "hono";
import { requireAuth, type AuthVars } from "./auth";
import type { Env } from "./env";
import type { NotificationType } from "./generated/prisma/client";
import { channelsFor, readSettings, settingSpec, type NotificationGroup } from "./notification-settings";
import { accountDb, accountDbOf, byAccountBase, type AccountDb } from "./shards";
import { pushOn } from "./push";
import { todoFor } from "./todo";
import { arrayMaxSize, body, each, isString, isUuid, length } from "./validate";

// In-app messages: the bell on the web and in the app reads them.
// Same as backend/src/notifications.

export interface NotificationInput {
  type: NotificationType;
  title: string;
  body: string;
  link?: string;
}

type NotifyEnv = Pick<Env, "DB" | "FCM_SERVICE_ACCOUNT">;

/** Never fails the action that triggered it. */
export async function notify(env: NotifyEnv, userId: string, input: NotificationInput) {
  await notifyMany(env, [userId], input);
}

export async function notifyMany(env: NotifyEnv, userIds: string[], input: NotificationInput) {
  if (!userIds.length) return;
  try {
    // Messages and settings are in the base of each account (src/shards.ts).
    for (const [d1, ids] of byAccountBase(env, userIds)) await notifyIn(accountDbOf(d1), ids, input, pushOn(env));
  } catch (e) {
    console.error(`Notification ${input.type} not saved`, e);
  }
}

/**
 * One notification with a fixed id, for the queue (src/notify-queue.ts):
 * written once even when its message comes twice. Throws, to be retried.
 */
export async function saveNotification(env: NotifyEnv, userId: string, input: NotificationInput, id: string) {
  const db = accountDb(env, userId);
  if (await db.notification.findUnique({ where: { id }, select: { id: true } })) return;
  await notifyIn(db, [userId], input, pushOn(env), id);
}

async function notifyIn(db: AccountDb, userIds: string[], input: NotificationInput, push: boolean, id?: string) {
  for (let i = 0; i < userIds.length; i += 90) {
    const people = await db.user.findMany({
      where: { id: { in: userIds.slice(i, i + 90) } },
      select: { id: true, notificationSettings: true, emailVerifiedAt: true },
    });
    const data = people.flatMap((u) => {
      const { app, email } = channelsFor(input.type, u.notificationSettings);
      const emailDue = email && !!u.emailVerifiedAt;
      // By e-mail only: kept as read, so the bell stays quiet.
      // Pushed to the app when the person keeps the app channel on.
      const pushDue = app && push;
      return app || emailDue ? [{ ...(id ? { id } : {}), userId: u.id, ...input, emailDue, pushDue, readAt: app ? null : new Date() }] : [];
    });
    // D1 takes 100 values per query: ten a row at most.
    for (let j = 0; j < data.length; j += 10) {
      await db.notification.createMany({ data: data.slice(j, j + 10) });
    }
  }
}

const unreadCount = (db: AccountDb, userId: string) => db.notification.count({ where: { userId, readAt: null } });

export const notifications = new Hono<{ Bindings: Env; Variables: AuthVars }>();
notifications.use("*", requireAuth);

notifications.get("/", async (c) => {
  const db = accountDb(c.env, c.var.userId);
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

/** What waits for the person, whether or not a message told them. */
notifications.get("/todo", async (c) => c.json(await todoFor(c.env, c.var.userId)));

async function settingsOf(db: AccountDb, userId: string) {
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { notificationSettings: true, emailVerifiedAt: true },
  });
  // Without a confirmed address, the e-mail choices have no effect yet.
  return { settings: readSettings(user.notificationSettings), emailReady: !!user.emailVerifiedAt };
}

notifications.get("/settings", async (c) => c.json(await settingsOf(accountDb(c.env, c.var.userId), c.var.userId)));

/** One switch at a time, so that two devices never undo each other. */
notifications.patch("/settings", async (c) => {
  const dto = await body<{ group: NotificationGroup; app?: boolean; email?: boolean }>(c, settingSpec);
  const db = accountDb(c.env, c.var.userId);
  const { settings } = await settingsOf(db, c.var.userId);
  const { app, email } = settings[dto.group];
  settings[dto.group] = { app: dto.app ?? app, email: dto.email ?? email };
  await db.user.update({ where: { id: c.var.userId }, data: { notificationSettings: JSON.stringify(settings) } });
  return c.json(await settingsOf(db, c.var.userId));
});

/**
 * The Firebase token of the app on this device, or null to stop its pushes.
 * Kept on the session: signing out stops them too.
 */
notifications.put("/push-token", async (c) => {
  const dto = await body<{ token: string | null }>(c, {
    token: { rules: [(v, f) => (v === null ? null : isString(v, f) ?? length(20, 4096)(v, f))] },
  });
  const db = accountDb(c.env, c.var.userId);
  if (dto.token) {
    // The same phone signed in again: only its newest session gets the pushes.
    await db.session.updateMany({
      where: { userId: c.var.userId, pushToken: dto.token, id: { not: c.var.sessionId } },
      data: { pushToken: null },
    });
  }
  await db.session.updateMany({ where: { id: c.var.sessionId, userId: c.var.userId }, data: { pushToken: dto.token } });
  return c.json({ push: pushOn(c.env) && !!dto.token });
});

notifications.get("/unread", async (c) => c.json({ unread: await unreadCount(accountDb(c.env, c.var.userId), c.var.userId) }));

notifications.post("/read", async (c) => {
  // Empty or absent: everything is marked read.
  const dto = await body<{ ids?: string[] }>(c, {
    ids: { optional: true, rules: [arrayMaxSize(100), each(isUuid)] },
  });
  const db = accountDb(c.env, c.var.userId);
  await db.notification.updateMany({
    where: { userId: c.var.userId, readAt: null, ...(dto.ids?.length ? { id: { in: dto.ids } } : {}) },
    data: { readAt: new Date() },
  });
  return c.json({ unread: await unreadCount(db, c.var.userId) });
});
