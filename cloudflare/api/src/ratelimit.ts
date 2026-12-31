import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "./env";
import { fail } from "./errors";
import { parseIdentifier } from "./users";

/**
 * Per-visitor limits, like @Throttle in the backend: sending codes costs
 * money, guessing codes and passwords must stay slow. Counted by
 * Cloudflare's rate limiting binding.
 *
 * In West Africa mobile operators put thousands of subscribers behind one
 * address (carrier-grade NAT), so a limit per address blocks honest people
 * at busy hours. Each limit is therefore counted twice:
 *
 * - per person (the phone or e-mail typed, the session token, the refresh
 *   token), with the strict numbers of `<NAME>`;
 * - per address, with the much wider numbers of `<NAME>_IP` (see
 *   wrangler.jsonc), as a net against someone who changes the number on
 *   every try.
 *
 * Without a person to count (an empty or invalid body), the strict limit
 * falls back to the address, as before. GLOBAL_LIMIT is the exception: an
 * anonymous visitor browsing the Marché only meets the address net, since
 * the strict number would block a whole operator.
 */
export type LimitName = "SEND_CODE_LIMIT" | "CHECK_LIMIT" | "REFRESH_LIMIT" | "GLOBAL_LIMIT" | "RECEIPT_LIMIT";
export type IpLimitName = "SEND_CODE_IP_LIMIT" | "CHECK_IP_LIMIT" | "REFRESH_IP_LIMIT" | "GLOBAL_IP_LIMIT";

const IP_NET: Partial<Record<LimitName, IpLimitName>> = {
  SEND_CODE_LIMIT: "SEND_CODE_IP_LIMIT",
  CHECK_LIMIT: "CHECK_IP_LIMIT",
  REFRESH_LIMIT: "REFRESH_IP_LIMIT",
  GLOBAL_LIMIT: "GLOBAL_IP_LIMIT",
};

// Fields of a JSON body that name the person the request is about.
const PERSON_FIELDS = ["identifier", "phone", "email", "whatsapp", "refreshToken"] as const;
// Same name as REFRESH_COOKIE in auth.ts (not imported: auth.ts imports this file).
const REFRESH_COOKIE = "vz_refresh";

export function clientIp(req: Request) {
  // Set by Cloudflare itself; a Worker is only reached through Cloudflare.
  return req.headers.get("cf-connecting-ip")?.slice(0, 64) ?? undefined;
}

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** "+228 90 00 00 00", "0022890000000" and "90000000" are one person. */
function normalise(field: string, value: string, region: string) {
  if (field === "refreshToken") return `refresh:${value}`;
  try {
    const id = parseIdentifier(value, region);
    return `${id.kind}:${id.value}`;
  } catch {
    return `raw:${value.trim().toLowerCase()}`;
  }
}

/**
 * Who the request is about, hashed so no number or token sits in a key.
 * Reads the body with c.req.text(), which Hono caches: the route's own
 * body() reads the same text afterwards.
 */
export async function personKey(c: Context<{ Bindings: Env }>, withBody: boolean): Promise<string | undefined> {
  const bearer = c.req.header("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (bearer) return digest(`token:${bearer}`);
  if (withBody && c.req.header("content-type")?.includes("application/json")) {
    const text = await c.req.text().catch(() => "");
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (parsed && typeof parsed === "object") {
      for (const field of PERSON_FIELDS) {
        const value = (parsed as Record<string, unknown>)[field];
        if (typeof value === "string" && value.trim() && value.length <= 300) {
          return digest(normalise(field, value, c.env.DEFAULT_REGION ?? "TG"));
        }
      }
    }
  }
  const cookie = getCookie(c, REFRESH_COOKIE);
  if (cookie) return digest(`refresh:${cookie}`);
  return undefined;
}

async function allowed(limiter: RateLimit | undefined, key: string) {
  if (!limiter) return true;
  return (await limiter.limit({ key })).success;
}

export function limit(name: LimitName): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    if (c.env.RATE_LIMITS !== "off") {
      const ip = clientIp(c.req.raw) ?? "unknown";
      const net = IP_NET[name];
      if (net && !(await allowed(c.env[net], `${net}:${ip}`))) fail(429, "ThrottlerException: Too Many Requests");

      // The global limit runs on every request: no body is read there.
      const person = await personKey(c, name !== "GLOBAL_LIMIT");
      const key = person ? `${name}:p:${person}` : name === "GLOBAL_LIMIT" ? undefined : `${name}:${ip}`;
      if (key && !(await allowed(c.env[name], key))) fail(429, "ThrottlerException: Too Many Requests");
    }
    await next();
  };
}
