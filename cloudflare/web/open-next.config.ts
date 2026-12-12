import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// No incremental cache: every page of the site is rendered on demand.
export default defineCloudflareConfig({});
