import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

// Pages built in advance (○ in the build's list: the home page, the legal
// pages, the Marché's shell...) are served as they were built, from the
// Worker's static assets, instead of being rendered again on each visit.
// Their content is the same for everyone: the data of a member or of the
// Marché is read by the browser from the API afterwards. Read-only: no
// revalidation, a new deploy brings the new pages. Pages with a parameter
// (ƒ: /b/<shop>, /marche/p/<id>...) are still rendered on each visit.
// To go back: export default defineCloudflareConfig({}); and deploy.
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
  enableCacheInterception: true,
});
