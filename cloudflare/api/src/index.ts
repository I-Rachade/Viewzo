import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { audit } from "./audit";
import { auth, type AuthVars } from "./auth";
import { productionProblems } from "./config-check";
import { countries, staffCountries } from "./countries";
import { creator, staffAccounts } from "./creators";
import { identity, staffIdentity } from "./identity";
import type { Env } from "./env";
import { proofFiles, proofs } from "./proofs";
import { disputes, staffDisputes, staffPosts } from "./posts";
import { report } from "./report";
import { connectionCallbacks, connections } from "./connections";
import { report as reportProblem, routeOf } from "./alerts";
import { scheduled } from "./jobs";
import { consumeFailedJobs, consumeJobs, type JobMessage } from "./view-queue";
import { me } from "./me";
import { modules, staffModules } from "./modules";
import { staffLearning } from "./learning/routes";
import { staffAiSettings } from "./ai-settings";
import { staffBrand } from "./brand-accounts";
import { brandContent, brandQueue, creatorBrandPosts, staffBrandQueue } from "./brand-publish";
import { brandEarnings, brandReports, staffBrandMeasure, walletSources } from "./brand-measure-routes";
import { creatorAppeals, staffAppeals } from "./brand-appeals";
import { brandCharter, brandOrders, myBrandOrders, staffBrandOrders } from "./brand-orders";
import { creatorBrand, staffBrandReview } from "./brand-missions";
import { probe } from "./probe";
import { liveWall, staffLiveWall } from "./live-wall";
import { limit } from "./ratelimit";
import { replicas } from "./replicas";
import { books } from "./books";
import { people } from "./people";
import { team } from "./team";
import { notifications } from "./notifications";
import { campaignPay, payments, staffWallet, wallet } from "./wallet";
import { campaigns, staffCampaigns } from "./campaigns";
import { campaignFileOpen, campaignFileUpload } from "./campaign-files";
import { campaignUploads } from "./campaign-uploads";
import { creatorLive, sellerLive, staffLive } from "./live-routes";
import { market, sellerMarket, shopImages, staffMarket } from "./market";
import { marketLives, sellerLives, staffLives } from "./market-lives";
import { zedekaWebhook } from "./zedeka";

export { LiveReader } from "./live";

const app = new Hono<{ Bindings: Env; Variables: AuthVars }>();

// Unsafe settings in production: nothing is served until they are fixed.
app.use("*", async (c, next) => {
  const problems = productionProblems(c.env);
  if (problems.length) {
    console.error(`Unsafe production settings:\n- ${problems.join("\n- ")}`);
    return c.json({ statusCode: 503, message: "Service indisponible" }, 503);
  }
  await next();
});

// A JSON API: no page of its own may be framed or run scripts (as helmet).
app.use(
  "*",
  secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    crossOriginResourcePolicy: "same-site",
  }),
);

// The web app on another origin; its refresh token travels in a cookie.
app.use("*", (c, next) =>
  cors({
    origin: [c.env.WEB_ORIGIN ?? "http://localhost:3000", c.env.STUDIO_ORIGIN ?? ""]
      .join(",")
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean),
    credentials: true,
    // src/replicas.ts: the app keeps it and sends it back.
    exposeHeaders: ["x-d1-bookmark"],
  })(c, next),
);

app.use("*", limit("GLOBAL_LIMIT"));
app.use("*", replicas);

app.get("/health", async (c) => {
  await c.env.DB.prepare("SELECT 1").first();
  // The version that answers: the tag is the commit of main it was built from
  // (scripts/release.sh), the id the one to give to a rollback.
  const v = c.env.CF_VERSION_METADATA;
  return c.json({ status: "ok", ...(v ? { version: v.tag || null, versionId: v.id } : {}) });
});

app.route("/auth", auth);
app.route("/me", me);
app.route("/me", creator);
app.route("/me/identity", identity);
app.route("/staff/identity", staffIdentity);
app.route("/staff/accounts", staffAccounts);
app.route("/me/wallet", wallet);
app.route("/me/notifications", notifications);
app.route("/campaigns", campaignPay);
app.route("/", campaigns);
app.route("/staff/campaigns", staffCampaigns);
app.route("/me/campaign-files", campaignFileUpload);
app.route("/me/campaign-uploads", campaignUploads);
app.route("/files/campaign", campaignFileOpen);
app.route("/payments", payments);
app.route("/staff", staffWallet);
app.route("/countries", countries);
app.route("/staff/countries", staffCountries);
app.route("/modules", modules);
app.route("/staff/modules", staffModules);
app.route("/staff/learning", staffLearning);
app.route("/staff/ai-settings", staffAiSettings);
app.route("/staff/brand-accounts/queue", staffBrandQueue);
app.route("/staff/brand-accounts", staffBrand);
app.route("/me/brand-orders", brandContent);
app.route("/me/brand-orders", brandQueue);
app.route("/me/brand-posts", creatorBrandPosts);
app.route("/staff/brand-accounts", staffBrandMeasure);
app.route("/me/brand-reports", brandReports);
app.route("/me/brand-earnings", brandEarnings);
app.route("/me/brand-appeals", creatorAppeals);
app.route("/staff/brand-appeals", staffAppeals);
app.route("/me/wallet/sources", walletSources);
app.route("/brand-charter", brandCharter);
app.route("/brand-orders", brandOrders);
app.route("/me", myBrandOrders);
app.route("/staff/brand-orders", staffBrandOrders);
app.route("/staff/brand-review", staffBrandReview);
app.route("/me", creatorBrand);
app.route("/staff/audit", audit);
app.route("/staff/finances", books);
app.route("/staff/users", people);
app.route("/staff", team);
app.route("/", proofs);
app.route("/files/proofs", proofFiles);
app.route("/staff", staffPosts);
app.route("/me/posts", disputes);
app.route("/staff/disputes", staffDisputes);
app.route("/", report);
app.route("/me/connections", connections);
app.route("/connections", connectionCallbacks);
app.route("/me/live", sellerLive);
app.route("/me/live-tasks", creatorLive);
app.route("/staff/live", staffLive);
app.route("/staff/live-wall", staffLiveWall);
app.route("/live-wall", liveWall);
app.route("/market/lives", marketLives);
app.route("/market", market);
app.route("/files/shop", shopImages);
app.route("/me/market", sellerLives);
app.route("/me/market", sellerMarket);
app.route("/staff/market/lives", staffLives);
app.route("/staff/market", staffMarket);
app.route("/webhooks/zedeka", zedekaWebhook);
// Phase 1 measurements, only when the PROBE_TOKEN secret is set (beta).
app.route("/_probe", probe);

// Same 404 as NestJS.
app.notFound((c) =>
  c.json({ message: `Cannot ${c.req.method} ${new URL(c.req.url).pathname}`, error: "Not Found", statusCode: 404 }, 404),
);

app.onError((err, c) => {
  const known = err instanceof HTTPException;
  if (!known) console.error(err);
  // Also a 503 of ours: a payment, code or mail provider that does not answer.
  if (!known || err.status >= 500) {
    c.executionCtx.waitUntil(reportProblem(c.env, `${c.req.method} ${routeOf(new URL(c.req.url).pathname)}`, err));
  }
  if (known) return err.getResponse();
  return c.json({ statusCode: 500, message: "Internal server error" }, 500);
});

// Step 3: the queue viewzo-jobs and its queue of failures (src/view-queue.ts).
async function queue(batch: MessageBatch<JobMessage>, env: Env) {
  if (batch.queue.endsWith("-echecs")) return consumeFailedJobs(batch, env);
  return consumeJobs(batch, env);
}

export default { fetch: app.fetch, scheduled, queue } satisfies ExportedHandler<Env, JobMessage>;
