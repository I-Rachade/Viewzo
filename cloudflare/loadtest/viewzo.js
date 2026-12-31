// Load test of the beta API (step 1 of the audit), run by k6 from
// .github/workflows/loadtest.yml. Never against production.
//
//   k6 run -e SCENARIO=journee viewzo.js     a busy hour for 100 000 accounts
//   k6 run -e SCENARIO=montee viewzo.js      more and more requests until it breaks
//   k6 run -e SCENARIO=palier viewzo.js      200 requests a second held for 5 minutes
//
// The simulated accounts come from seed.mjs (charge-N@loadtest.invalid).
import http from "k6/http";
import { check } from "k6";
import { Counter, Trend } from "k6/metrics";

const BASE = __ENV.API_URL || "https://api-beta.viewzo.app";
if (/\/\/api\.viewzo\.app/.test(BASE)) throw new Error("The load test never runs against production");
const PASSWORD = __ENV.LOADTEST_PASSWORD || "charge-viewzo-2026";
const ACCOUNTS = Number(__ENV.ACCOUNTS || 100000);
const POOL = Number(__ENV.POOL || 600);
const SCENARIO = __ENV.SCENARIO || "journee";

const status429 = new Counter("status_429");
const status5xx = new Counter("status_5xx");
const writeTime = new Trend("write_duration", true);

// About 10 % of 100 000 accounts active in the busiest hour, each opening the
// app a few times and loading about ten things: ~100 requests a second.
const scenarios = {
  journee: {
    executor: "ramping-arrival-rate",
    startRate: 10,
    timeUnit: "1s",
    preAllocatedVUs: 200,
    maxVUs: 1000,
    stages: [
      { target: 100, duration: "2m" },
      { target: 100, duration: "8m" },
      // A campaign ends, everyone looks at the same time.
      { target: 250, duration: "1m" },
      { target: 250, duration: "2m" },
      { target: 0, duration: "30s" },
    ],
  },
  // The goal of the plan: 200 requests a second held for 5 minutes.
  palier: {
    executor: "ramping-arrival-rate",
    startRate: 20,
    timeUnit: "1s",
    preAllocatedVUs: 400,
    maxVUs: 3000,
    stages: [
      { target: 200, duration: "1m" },
      { target: 200, duration: "5m" },
      { target: 0, duration: "15s" },
    ],
  },
  montee: {
    executor: "ramping-arrival-rate",
    startRate: 20,
    timeUnit: "1s",
    preAllocatedVUs: 400,
    maxVUs: 3000,
    stages: [
      { target: 100, duration: "2m" },
      { target: 250, duration: "2m" },
      { target: 500, duration: "2m" },
      { target: 800, duration: "2m" },
      { target: 1200, duration: "2m" },
      { target: 0, duration: "30s" },
    ],
  },
};

export const options = {
  scenarios: { [SCENARIO]: scenarios[SCENARIO] },
  setupTimeout: "10m",
  // Measured, not enforced in "montee": the point is to find where it breaks.
  thresholds: {
    http_req_failed: [{ threshold: "rate<0.02", abortOnFail: SCENARIO === "montee", delayAbortEval: "1m" }],
    "http_req_duration{kind:read}": ["p(95)<800"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

/** Signs in POOL accounts picked across the whole range; returns their tokens. */
export function setup() {
  const tokens = [];
  const step = Math.max(1, Math.floor(ACCOUNTS / POOL));
  for (let start = 0; start < POOL; start += 25) {
    const batch = [];
    for (let i = start; i < Math.min(POOL, start + 25); i++) {
      batch.push([
        "POST",
        `${BASE}/auth/login`,
        JSON.stringify({ identifier: `charge-${i * step}@loadtest.invalid`, password: PASSWORD }),
        { headers: { "content-type": "application/json" }, tags: { kind: "login" } },
      ]);
    }
    for (const r of http.batch(batch)) {
      if (r.status === 200 || r.status === 201) tokens.push(r.json("accessToken"));
    }
  }
  if (tokens.length < POOL / 2) throw new Error(`Only ${tokens.length} of ${POOL} accounts signed in`);
  return { tokens };
}

const READS = [
  [30, "/me", true],
  [20, "/me/notifications/unread", true],
  [15, "/me/wallet", true],
  [15, "/me/tasks", true],
  [10, "/market/products", false], // 404 while the market module is off: not counted as a failure
  [5, "/countries", false],
];

function pick() {
  let r = Math.random() * 100;
  for (const read of READS) {
    r -= read[0];
    if (r < 0) return read;
  }
  return null; // the last 5 %: a write
}

// A few error bodies per VU, to know what failed. The API answers errors with
// a code and a message, never with data of an account.
let shown = 0;
function record(res) {
  if (res.status === 429) status429.add(1);
  if (res.status >= 500 || res.status === 0) {
    status5xx.add(1, { status: String(res.status) });
    if (shown < 3) {
      shown++;
      console.warn(`${res.status} ${res.request.method} ${res.url.replace(BASE, "")} ${res.headers["Cf-Ray"] || ""} ${String(res.body || res.error).slice(0, 160)}`);
    }
  }
}

export default function (data) {
  const token = data.tokens[Math.floor(Math.random() * data.tokens.length)];
  const auth = { authorization: `Bearer ${token}` };
  const read = pick();
  if (read) {
    const [, path, signed] = read;
    const ok = path === "/market/products" ? [200, 404] : [200];
    const res = http.get(`${BASE}${path}`, {
      headers: signed ? auth : {},
      tags: { kind: "read", name: path },
      responseCallback: http.expectedStatuses(...ok),
    });
    record(res);
    check(res, { "read ok": (r) => ok.includes(r.status) });
  } else {
    const res = http.patch(`${BASE}/me`, JSON.stringify({ firstName: `Charge ${Math.floor(Math.random() * 1000)}` }), {
      headers: { ...auth, "content-type": "application/json" },
      tags: { kind: "write", name: "PATCH /me" },
    });
    record(res);
    writeTime.add(res.timings.duration);
    check(res, { "write 200": (r) => r.status === 200 });
  }
}
