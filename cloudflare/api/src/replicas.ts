import type { MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Env } from "./env";

// D1 read replication (phase 2). With D1_REPLICAS=on each request talks to D1
// through a session: a GET may be answered by a read replica, anything else
// starts on the primary. The session hands back a bookmark (the point in the
// database it has seen); the client sends it again, so its next read never
// sees the database older than its own last write. The web keeps it in a
// cookie, the app in the X-D1-Bookmark header.
//
// Off (unset or anything but "on"): every query goes to the primary, as before.

const COOKIE = "vz_d1";
const HEADER = "x-d1-bookmark";
// A bookmark is a short opaque string; anything else is ignored.
const BOOKMARK = /^[\w-]{1,200}$/;

export const replicas: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (c.env.D1_REPLICAS !== "on" || typeof c.env.DB.withSession !== "function") return next();
  const sent = c.req.header(HEADER) ?? getCookie(c, COOKIE);
  const read = c.req.method === "GET" || c.req.method === "HEAD";
  const start = sent && BOOKMARK.test(sent) ? sent : read ? "first-unconstrained" : "first-primary";
  const session = c.env.DB.withSession(start);
  // Every handler, Prisma included, takes D1 from c.env: this request's copy
  // of the bindings now points at the session.
  c.env = { ...c.env, DB: session as unknown as D1Database };
  await next();
  const bookmark = session.getBookmark();
  if (!bookmark) return;
  c.header(HEADER, bookmark);
  setCookie(c, COOKIE, bookmark, {
    httpOnly: true,
    secure: c.env.ENVIRONMENT !== "development",
    sameSite: "Lax",
    path: "/",
    maxAge: 3600,
  });
};
