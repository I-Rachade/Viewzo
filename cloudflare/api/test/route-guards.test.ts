import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// Every private route answers 401 without a token, also when the path is
// written in a way a router could read differently from the middleware that
// guards it (encoded line terminator, encoded slash, double slash, trailing
// slash). Hono before 4.13.25 could skip a wildcard middleware for some of
// these paths; this test keeps that from coming back.

const PRIVATE = [
  "/me",
  "/me/wallet",
  "/me/notifications",
  "/me/identity",
  "/me/campaign-uploads",
  "/me/brand-orders",
  "/me/brand-reports",
  "/me/brand-earnings",
  "/me/market/reminders",
  "/me/market/lives",
  "/me/market/creators",
  "/me/market/bookings",
  "/staff/audit",
  "/staff/finances",
  "/staff/users",
  "/staff/countries",
  "/staff/modules",
  "/staff/campaigns",
  "/staff/brand-accounts",
  "/staff/brand-orders",
  "/staff/market/lives",
];

const variants = (path: string) => [
  path,
  `${path}/`,
  `${path}%0A`,
  `${path}%0D`,
  `${path}/%0A`,
  `${path}%2F`,
  path.replace(/^\//, "//"),
  `${path}/x`,
];

async function status(path: string) {
  const res = await SELF.fetch(`https://api.test${path}`);
  await res.arrayBuffer();
  return res.status;
}

describe("private routes without a token", () => {
  it.each(PRIVATE)("%s answers 401", async (path) => {
    expect(await status(path)).toBe(401);
  });

  it.each(PRIVATE)("%s never answers 2xx, however the path is written", async (path) => {
    for (const v of variants(path)) {
      const s = await status(v);
      expect(s, v).toBeGreaterThanOrEqual(400);
      expect(s, v).not.toBe(500);
    }
  });
});
