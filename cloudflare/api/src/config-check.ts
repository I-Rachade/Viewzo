import type { Env } from "./env";

/**
 * Settings that are only safe on a developer machine, as
 * backend/src/config-check.ts. In production the Worker answers 503 to
 * everything until they are fixed, and says why in its logs.
 */
export function productionProblems(env: Env): string[] {
  if (env.ENVIRONMENT !== "production") return [];
  const problems: string[] = [];
  if (env.OTP_PROVIDER !== "didit") problems.push("OTP_PROVIDER must be didit (codes would be logged)");
  if (env.MAIL_PROVIDER !== "cloudflare") problems.push("MAIL_PROVIDER must be cloudflare (email codes would be logged)");
  for (const key of ["JWT_SECRET", "OTP_SECRET"] as const) {
    if ((env[key] ?? "").length < 32) problems.push(`${key} must be at least 32 characters`);
  }
  if (env.RATE_LIMITS === "off") problems.push("RATE_LIMITS=off removes the limits on codes and passwords");
  if (env.FAKE_VIEW_COUNTER) problems.push("FAKE_VIEW_COUNTER makes up views: load tests of the beta only");
  if (env.FAKE_MAIL) problems.push("FAKE_MAIL skips mails: load tests of the beta only");
  return problems;
}
