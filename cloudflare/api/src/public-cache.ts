import type { MiddlewareHandler } from "hono";
import type { Env } from "./env";

// Cloudflare's cache in front of the public reads (the Marché, the programme
// of the lives, the lists of countries and modules): the same answer for
// everyone, so one visitor's read serves the others of the same data centre
// for a few seconds instead of going to D1 each time.
//
// Only with PUBLIC_CACHE=on (beta and production, wrangler.jsonc); "off" or
// unset and every request reads D1, as before. Only GET answers 200 are kept,
// and only their body and type: no cookie (the D1 bookmark of src/replicas.ts
// is set after this middleware, on the live answer only), no CORS header (set
// again on each answer by the CORS middleware). Errors, a module switched off
// included, are never kept.

export const CACHE_HEADER = "x-viewzo-cache";

/** Same address, parameters in a fixed order: ?a=1&b=2 and ?b=2&a=1 share one entry. */
function keyOf(url: string): Request {
  const u = new URL(url);
  u.searchParams.sort();
  u.hash = "";
  return new Request(u.toString(), { method: "GET" });
}

export function publicCache(seconds: number): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    if (c.env.PUBLIC_CACHE !== "on" || c.req.method !== "GET" || typeof caches === "undefined") return next();
    const cache = caches.default;
    const key = keyOf(c.req.url);
    const hit = await cache.match(key).catch(() => undefined);
    if (hit) {
      const res = new Response(hit.body, { status: 200, headers: { "content-type": hit.headers.get("content-type") ?? "application/json" } });
      res.headers.set(CACHE_HEADER, "HIT");
      return res;
    }
    await next();
    if (c.res.status !== 200) return;
    const body = await c.res.clone().arrayBuffer();
    const stored = new Response(body, {
      headers: {
        "content-type": c.res.headers.get("content-type") ?? "application/json",
        "cache-control": `public, max-age=${seconds}`,
      },
    });
    c.executionCtx.waitUntil(cache.put(key, stored).catch(() => undefined));
    c.res.headers.set(CACHE_HEADER, "MISS");
  };
}
