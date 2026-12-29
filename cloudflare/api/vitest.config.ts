import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside workerd (the Workers runtime) with a local D1.
export default defineConfig(async () => {
  const migrations = await readD1Migrations("migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            JWT_SECRET: "test-secret-at-least-32-characters-long",
            PROBE_TOKEN: "probe-token-for-tests",
            OTP_SECRET: "otp-secret-for-tests-at-least-32-characters",
            // Tests sign in many times from one address.
            RATE_LIMITS: "off",
            PAYMENT_MODE: "local",
            ZEDEKA_WEBHOOK_SECRET: "zedeka-test-secret",
            // A fake Zedeka, answered by the tests (globalThis.fetch).
            ZEDEKA_API_URL: "https://zedeka.test",
            ZEDEKA_API_KEY: "zdk_test",
            LIVE_READER_JURISDICTION: "none",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      // The longest ones play a whole campaign or live; 5 s is short on a busy machine.
      testTimeout: 15_000,
    },
  };
});
