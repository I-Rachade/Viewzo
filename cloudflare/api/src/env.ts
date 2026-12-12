export interface Env {
  DB: D1Database;
  LIVE_READER: DurableObjectNamespace;
  FILES: R2Bucket;
  JWT_SECRET: string;
  DEFAULT_REGION: string;
  FOUNDER_BADGE_LIMIT: string;
  MIN_WITHDRAWAL: string;
  // Phase 1 measurements (src/probe.ts), set only on the beta.
  PROBE_TOKEN?: string;
  EULER_API_KEY?: string;
  ZEDEKA_API_URL?: string;
  ZEDEKA_WEBHOOK_SECRET?: string;
  FLUTTERWAVE_WEBHOOK_HASH?: string;
}
