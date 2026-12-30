import type { MiddlewareHandler } from "hono";
import type { Env } from "./env";
import { fail } from "./errors";

/**
 * Per-visitor limits, like @Throttle in the backend: sending codes costs
 * money, guessing codes and passwords must stay slow. Counted by
 * Cloudflare's rate limiting binding, per visitor address.
 */
export type LimitName = "SEND_CODE_LIMIT" | "CHECK_LIMIT" | "REFRESH_LIMIT" | "GLOBAL_LIMIT" | "RECEIPT_LIMIT";

export function clientIp(req: Request) {
  // Set by Cloudflare itself; a Worker is only reached through Cloudflare.
  return req.headers.get("cf-connecting-ip")?.slice(0, 64) ?? undefined;
}

export function limit(name: LimitName): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const limiter = c.env[name];
    if (limiter && c.env.RATE_LIMITS !== "off") {
      const key = `${name}:${clientIp(c.req.raw) ?? "unknown"}`;
      const { success } = await limiter.limit({ key });
      if (!success) fail(429, "ThrottlerException: Too Many Requests");
    }
    await next();
  };
}
