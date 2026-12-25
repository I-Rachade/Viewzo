import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Env } from "./env";
import type { LiveReader } from "./live";
import { hashPassword } from "./password";

/**
 * Phase 1 of the migration plan: measurements on the isolated beta.
 * Everything here answers one question of the plan and touches no real data:
 *
 *   GET  /_probe                       page to open on a phone in Lomé (latency)
 *   GET  /_probe/db                    one D1 read, where it was served from
 *   GET  /_probe/scrypt                one password hash (CPU time in the logs)
 *   GET  /_probe/fail                  fails on purpose: the alert must arrive
 *   GET  /_probe/egress                the IP address outgoing calls come from
 *   GET  /_probe/providers             can the Worker reach each provider's API
 *   POST /_probe/live/:user            connect to a real TikTok live
 *   GET  /_probe/live/:user            its status and last comments
 *   DELETE /_probe/live/:user          disconnect
 *   POST /_probe/webhooks/:provider    receive a provider's test webhook
 *   GET  /_probe/webhooks              the webhooks received
 *
 * Without the PROBE_TOKEN secret the routes do not exist. With it, every
 * route but the page and the webhooks asks for the token (header
 * Authorization: Bearer, or ?token= for links opened on a phone).
 */
export const probe = new Hono<{ Bindings: Env }>();

probe.use("*", async (c, next) => {
  if (!c.env.PROBE_TOKEN) throw new HTTPException(404);
  const open = c.req.method === "GET" && /\/_probe\/?$/.test(c.req.path);
  if (open || c.req.path.startsWith("/_probe/webhooks/")) return next();
  const given = c.req.header("authorization")?.replace(/^Bearer /, "") ?? c.req.query("token") ?? "";
  if (!(await sameText(given, c.env.PROBE_TOKEN))) throw new HTTPException(401);
  await next();
});

probe.get("/", (c) => c.html(PAGE));

probe.get("/db", async (c) => {
  const start = Date.now();
  const result = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM User").first<{ n: number }>();
  const meta = (await c.env.DB.prepare("SELECT 1").run()).meta as D1Meta & {
    served_by_region?: string;
    served_by_primary?: boolean;
  };
  return c.json({
    workerColo: colo(c),
    d1Ms: Date.now() - start,
    d1Region: meta.served_by_region ?? null,
    d1Primary: meta.served_by_primary ?? null,
    users: result?.n ?? 0,
  });
});

probe.get("/fail", () => {
  throw new Error("Erreur provoquée pour tester l’alerte");
});

probe.get("/scrypt", async (c) => {
  // Timers stand still during CPU work in a Worker: the real CPU time of this
  // request is in the Workers logs (observability), not in this answer.
  await hashPassword("mesure-du-temps-cpu");
  return c.json({ done: true, see: "Workers > viewzo-api-beta > Logs : CPU time de cette requête" });
});

probe.get("/egress", async (c) => {
  const ips: string[] = [];
  for (let i = 0; i < 5; i++) {
    const res = await fetch(`https://api.ipify.org?format=json&n=${i}`, { cf: { cacheTtl: 0 } });
    ips.push(((await res.json()) as { ip: string }).ip);
  }
  return c.json({
    workerColo: colo(c),
    ips,
    fixed: new Set(ips).size === 1,
    note: "Une IP qui change, ou qui change d'un jour à l'autre, ne peut pas être mise sur une liste blanche.",
  });
});

probe.get("/providers", async (c) => {
  const targets: Record<string, string> = {
    didit: "https://verification.didit.me/",
    fedapay: "https://api.fedapay.com/",
    cinetpay: "https://api-checkout.cinetpay.com/",
    cinetpayTransfers: "https://client.cinetpay.com/",
    flutterwave: "https://api.flutterwave.com/",
    euler: "https://api.eulerstream.com/",
    anthropic: "https://api.anthropic.com/",
    tiktok: "https://www.tiktok.com/",
  };
  if (c.env.ZEDEKA_API_URL) targets.zedeka = c.env.ZEDEKA_API_URL;
  const results = await Promise.all(
    Object.entries(targets).map(async ([name, url]) => {
      const start = Date.now();
      try {
        const res = await fetch(url, { method: "GET", redirect: "manual" });
        return { name, reached: true, status: res.status, ms: Date.now() - start };
      } catch (err) {
        return { name, reached: false, error: (err as Error).message, ms: Date.now() - start };
      }
    }),
  );
  return c.json({ workerColo: colo(c), results });
});

function liveStub(env: Env, user: string) {
  // Comments are personal data: the reader stays in the EU.
  const ns = env.LIVE_READER.jurisdiction("eu");
  return ns.get(ns.idFromName(`probe:${user.toLowerCase()}`)) as DurableObjectStub<LiveReader>;
}

probe.post("/live/:user", async (c) => c.json(await liveStub(c.env, c.req.param("user")).connectLive(c.req.param("user"))));

probe.get("/live/:user", async (c) => {
  const stub = liveStub(c.env, c.req.param("user"));
  return c.json({ ...(await stub.status()), last: await stub.comments(20) });
});

probe.delete("/live/:user", async (c) => c.json(await liveStub(c.env, c.req.param("user")).stop()));

const PROVIDERS = new Set(["fedapay", "cinetpay", "flutterwave", "zedeka"]);

probe.post("/webhooks/:provider", async (c) => {
  const provider = c.req.param("provider");
  if (!PROVIDERS.has(provider)) throw new HTTPException(404);
  const raw = await c.req.text();
  if (raw.length > 64 * 1024) throw new HTTPException(413);
  const signature = await checkSignature(c, provider, raw);
  await ensureWebhookTable(c.env);
  await c.env.DB.prepare(
    `INSERT INTO probe_webhook (id, provider, received_at, signature, headers, body) VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      provider,
      new Date().toISOString(),
      signature,
      JSON.stringify(safeHeaders(c.req.raw.headers)),
      raw,
    )
    .run();
  // Same answer as the API, so the provider sees a normal success.
  return c.json({ received: true });
});

probe.get("/webhooks", async (c) => {
  await ensureWebhookTable(c.env);
  const { results } = await c.env.DB.prepare(
    `SELECT provider, received_at, signature, headers, substr(body, 1, 500) AS body FROM probe_webhook ORDER BY received_at DESC LIMIT 50`,
  ).all();
  return c.json(results);
});

/**
 * Checks a webhook the way the API does: Zedeka signs "timestamp.body" with
 * HMAC-SHA256, Flutterwave sends a shared hash. FedaPay and CinetPay are not
 * signed: the API re-reads the payment from the provider instead.
 */
async function checkSignature(c: Context<{ Bindings: Env }>, provider: string, raw: string) {
  if (provider === "zedeka") {
    const secret = c.env.ZEDEKA_WEBHOOK_SECRET;
    if (!secret) return "pas de secret configuré";
    const ts = c.req.header("x-zedeka-timestamp") ?? "";
    const given = c.req.header("x-zedeka-signature") ?? "";
    const expected = "sha256=" + (await hmacHex(secret, `${ts}.${raw}`));
    return (await sameText(given, expected)) ? "valide" : "invalide";
  }
  if (provider === "flutterwave") {
    const hash = c.env.FLUTTERWAVE_WEBHOOK_HASH;
    if (!hash) return "pas de secret configuré";
    return (await sameText(c.req.header("verif-hash") ?? "", hash)) ? "valide" : "invalide";
  }
  return "non signé (relecture chez le fournisseur)";
}

async function ensureWebhookTable(env: Env) {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS probe_webhook (id TEXT PRIMARY KEY, provider TEXT, received_at TEXT, signature TEXT, headers TEXT, body TEXT)`,
  ).run();
}

/** Headers without anything that could carry a secret. */
function safeHeaders(headers: Headers) {
  const out: Record<string, string> = {};
  for (const [k, v] of headers) {
    if (/authorization|cookie|signature|hash|token|secret/i.test(k)) out[k] = "(masqué)";
    else out[k] = v.slice(0, 200);
  }
  return out;
}

async function hmacHex(secret: string, data: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison of two strings, through their SHA-256. */
async function sameText(a: string, b: string) {
  const [ha, hb] = await Promise.all(
    [a, b].map(async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))),
  );
  return crypto.subtle.timingSafeEqual(ha, hb) && a.length === b.length;
}

function colo(c: Context<{ Bindings: Env }>) {
  return (c.req.raw.cf?.colo as string | undefined) ?? null;
}

/** A page to open on a phone in Lomé: times the API from where users are. */
const PAGE = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Viewzo bêta : mesure de latence</title>
<style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem}
button{font-size:1rem;padding:.6rem 1rem}td{padding:.2rem .6rem}pre{white-space:pre-wrap}</style></head>
<body><h1>Mesure de latence</h1>
<p>Ouvre cette page depuis le Togo (4G et Wi-Fi), colle le jeton de mesure, puis appuie sur le bouton. Envoie-moi le résultat.</p>
<p><input id="t" placeholder="Jeton de mesure" style="width:100%;font-size:1rem"></p>
<button id="go">Mesurer (20 requêtes)</button>
<table id="r"></table><pre id="raw"></pre>
<script>
const q = new URLSearchParams(location.search).get("token"); if (q) document.getElementById("t").value = q;
function med(a){a=[...a].sort((x,y)=>x-y);return a[Math.floor(a.length/2)]}
document.getElementById("go").onclick = async () => {
  const token = document.getElementById("t").value.trim();
  const health = [], db = []; let last = null;
  for (let i = 0; i < 10; i++) { const s = performance.now(); await fetch("/health", {cache:"no-store"}); health.push(performance.now()-s); }
  for (let i = 0; i < 10; i++) { const s = performance.now(); const r = await fetch("/_probe/db?token="+encodeURIComponent(token), {cache:"no-store"}); last = await r.json(); db.push(performance.now()-s); }
  document.getElementById("r").innerHTML =
    "<tr><td>Aller-retour simple (médiane)</td><td>"+Math.round(med(health))+" ms</td></tr>"+
    "<tr><td>Avec lecture D1 (médiane)</td><td>"+Math.round(med(db))+" ms</td></tr>";
  document.getElementById("raw").textContent = JSON.stringify({health: health.map(Math.round), db: db.map(Math.round), last}, null, 1);
};
</script></body></html>`;
