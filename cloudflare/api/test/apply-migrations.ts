import { applyD1Migrations, env } from "cloudflare:test";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// Tests switch modules and count alerts straight in D1: no memory in between.
// test/load-guards.test.ts checks both memories with their real delays.
import { setAlertWriteEvery } from "../src/alerts";
import { setCountriesCacheMs } from "../src/countries";
import { setModuleCacheMs } from "../src/modules";
import { setSessionMemoryMs } from "../src/sessions";
setModuleCacheMs(0);
setCountriesCacheMs(0);
setSessionMemoryMs(0);
setAlertWriteEvery(0);
