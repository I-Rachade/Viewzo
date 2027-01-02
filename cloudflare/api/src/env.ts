export interface Env {
  /** Which version of the Worker answers (id and tag of the upload); shown by /health. */
  CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
  // The common base: money, campaigns, brands, market (src/shards.ts). Today
  // it still holds everything; with SHARDS=on, accounts live in ACCOUNTS_n.
  DB: D1Database;
  // "on": accounts in ACCOUNTS_0 … ACCOUNTS_7, live comments in FEED (src/shards.ts).
  SHARDS?: string;
  /** Step 3: the queue of background work (src/view-queue.ts), used when JOBS_QUEUE is "on". */
  JOBS?: Queue<import("./view-queue").JobMessage>;
  JOBS_QUEUE?: string;
  /** Beta only (refused in production): posts on loadtest.invalid get made-up views. */
  FAKE_VIEW_COUNTER?: string;
  FAKE_MAIL?: string;
  // 64 base numbers, comma-separated: which account base each bucket uses.
  SHARD_MAP?: string;
  ACCOUNTS_0?: D1Database;
  ACCOUNTS_1?: D1Database;
  ACCOUNTS_2?: D1Database;
  ACCOUNTS_3?: D1Database;
  ACCOUNTS_4?: D1Database;
  ACCOUNTS_5?: D1Database;
  ACCOUNTS_6?: D1Database;
  ACCOUNTS_7?: D1Database;
  FEED?: D1Database;
  LIVE_READER: DurableObjectNamespace;
  // "none" only in local tests: workerd has no jurisdictions.
  LIVE_READER_JURISDICTION?: string;
  FILES: R2Bucket;
  // Daily copies of the database and the files (src/backup.ts).
  BACKUPS: R2Bucket;
  // Who hears about failures besides the super admins (src/alerts.ts), comma-separated.
  ALERT_EMAIL?: string;
  // "production" turns on the config check (src/config-check.ts);
  // "development" allows the refresh cookie over plain http.
  ENVIRONMENT?: string;
  JWT_SECRET: string;
  OTP_SECRET: string;
  // didit in production; anything else keeps codes here and logs them.
  OTP_PROVIDER?: string;
  DIDIT_API_KEY?: string;
  // "didit" in production; otherwise checks go to the team with sample data.
  IDENTITY_PROVIDER?: string;
  // "on" empties the identity checks that opened nothing after 90 days (src/retention.ts).
  IDENTITY_ERASE?: string;
  // cloudflare in production; empty logs the mails.
  MAIL_PROVIDER?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_EMAIL_TOKEN?: string;
  MAIL_FROM?: string;
  // Domain of the sign-in addresses of brand accounts (Comptes Marque), default comptes.viewzo.app.
  BRAND_MAIL_DOMAIN?: string;
  // Comma-separated origins of the web app (CORS with credentials).
  WEB_ORIGIN?: string;
  // Comma-separated origins of the video studio (module VIDEO_STUDIO). It
  // only reads the public list of switched-on modules.
  STUDIO_ORIGIN?: string;
  DEFAULT_REGION: string;
  FOUNDER_BADGE_LIMIT: string;
  MIN_WITHDRAWAL: string;
  // Payments (backend/src/wallet): "local" pays everything at once (tests, dev).
  PAYMENT_MODE?: string;
  PAYMENT_ROUTES?: string;
  PAYOUT_SECOND_APPROVAL_FROM?: string;
  API_PUBLIC_URL?: string;
  FEDAPAY_SECRET_KEY?: string;
  FEDAPAY_ENV?: string;
  CINETPAY_API_KEY?: string;
  CINETPAY_SITE_ID?: string;
  CINETPAY_TRANSFER_PASSWORD?: string;
  CINETPAY_CONTACT_EMAIL?: string;
  FLUTTERWAVE_SECRET_KEY?: string;
  // Creators (backend/src/creators): "TG:+228…,BJ:+229…".
  WHATSAPP_VERIFICATION_NUMBERS?: string;
  YOUTUBE_API_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  INSTAGRAM_DISCOVERY_USER_ID?: string;
  INSTAGRAM_DISCOVERY_TOKEN?: string;
  // View counts (src/view-counters.ts) and account logins (src/connections.ts).
  X_BEARER_TOKEN?: string;
  OAUTH_CONNECTIONS_ENABLED?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  TOKEN_ENCRYPTION_KEY_PREVIOUS?: string;
  TIKTOK_CLIENT_KEY?: string;
  TIKTOK_CLIENT_SECRET?: string;
  INSTAGRAM_APP_ID?: string;
  INSTAGRAM_APP_SECRET?: string;
  FACEBOOK_APP_ID?: string;
  FACEBOOK_APP_SECRET?: string;
  THREADS_APP_ID?: string;
  THREADS_APP_SECRET?: string;
  // Per-visitor limits (src/ratelimit.ts); "off" only in tests.
  RATE_LIMITS?: string;
  SEND_CODE_LIMIT?: RateLimit;
  CHECK_LIMIT?: RateLimit;
  // Public checks of pay receipts (/verifier), apart from sign-in.
  RECEIPT_LIMIT?: RateLimit;
  REFRESH_LIMIT?: RateLimit;
  GLOBAL_LIMIT?: RateLimit;
  // Wider nets per address, behind the limits per person above.
  SEND_CODE_IP_LIMIT?: RateLimit;
  CHECK_IP_LIMIT?: RateLimit;
  REFRESH_IP_LIMIT?: RateLimit;
  GLOBAL_IP_LIMIT?: RateLimit;
  // Daily copy through Cloudflare's export of D1 (src/backup.ts). Token with
  // Account > D1 > Edit: an export locks the database while it runs.
  // CLOUDFLARE_ACCOUNT_ID (above) is shared with the mails.
  D1_EXPORT_TOKEN?: string;
  // Big files sent straight from the browser to R2 (src/direct-upload.ts):
  // an R2 API token with Object Read & Write on the FILES bucket.
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_FILES_BUCKET?: string;
  R2_JURISDICTION?: string;
  /** "off": every part through the Worker again, even with the token set. */
  DIRECT_UPLOADS?: string;
  D1_DATABASE_ID?: string;
  /** "on": reads may come from D1 read replicas (src/replicas.ts). */
  D1_REPLICAS?: string;
  /** "on": public reads go through Cloudflare's cache (src/public-cache.ts). */
  PUBLIC_CACHE?: string;
  // Phase 1 measurements (src/probe.ts), set only on the beta.
  PROBE_TOKEN?: string;
  EULER_API_KEY?: string;
  // Lives (src/live-*.ts): Claude reads the buyers in the comments.
  ANTHROPIC_API_KEY?: string;
  // Push notifications to the app (src/push.ts): the JSON key of a Firebase
  // service account. Without it, nothing is pushed.
  FCM_SERVICE_ACCOUNT?: string;
  // Model reading brand post captures (Comptes marque), default claude-haiku-5-5.
  BRAND_CAPTURE_MODEL?: string;
  // Withdrawal minimum once Comptes marque is open (default 500 FCFA).
  BRAND_MIN_WITHDRAWAL?: string;
  LIVE_AI_MODEL?: string;
  // Model for the reply suggestions of Comptes Marque (default: claude-haiku-5-5).
  BRAND_AI_MODEL?: string;
  // Fake-view detector (src/fraud-reading.ts): "off" stops the reading of
  // campaign proofs. Models: reading (default claude-haiku-5-5) and second
  // look at signs of editing (default claude-sonnet-5-6).
  FRAUD_AI?: string;
  FRAUD_AI_MODEL?: string;
  FRAUD_AI_CHECK_MODEL?: string;
  // Monthly cap on the AI, in dollars (src/ai-budget.ts). Default 300; 0 turns the AI off.
  AI_MONTHLY_CAP_USD?: string;
  // Pause between two comments of a demo live.
  LIVE_DEMO_INTERVAL_MS?: string;
  // Marché deliveries (src/zedeka.ts).
  ZEDEKA_API_URL?: string;
  ZEDEKA_API_KEY?: string;
  ZEDEKA_WEBHOOK_SECRET?: string;
  FLUTTERWAVE_WEBHOOK_HASH?: string;
}
