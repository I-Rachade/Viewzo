export interface Env {
  DB: D1Database;
  LIVE_READER: DurableObjectNamespace;
  FILES: R2Bucket;
  // "production" turns on the config check (src/config-check.ts);
  // "development" allows the refresh cookie over plain http.
  ENVIRONMENT?: string;
  JWT_SECRET: string;
  OTP_SECRET: string;
  // didit in production; anything else keeps codes here and logs them.
  OTP_PROVIDER?: string;
  DIDIT_API_KEY?: string;
  // cloudflare in production; empty logs the mails.
  MAIL_PROVIDER?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_EMAIL_TOKEN?: string;
  MAIL_FROM?: string;
  // Comma-separated origins of the web app (CORS with credentials).
  WEB_ORIGIN?: string;
  DEFAULT_REGION: string;
  FOUNDER_BADGE_LIMIT: string;
  MIN_WITHDRAWAL: string;
  // Per-visitor limits (src/ratelimit.ts); "off" only in tests.
  RATE_LIMITS?: string;
  SEND_CODE_LIMIT?: RateLimit;
  CHECK_LIMIT?: RateLimit;
  REFRESH_LIMIT?: RateLimit;
  GLOBAL_LIMIT?: RateLimit;
  // Phase 1 measurements (src/probe.ts), set only on the beta.
  PROBE_TOKEN?: string;
  EULER_API_KEY?: string;
  ZEDEKA_API_URL?: string;
  ZEDEKA_WEBHOOK_SECRET?: string;
  FLUTTERWAVE_WEBHOOK_HASH?: string;
}
