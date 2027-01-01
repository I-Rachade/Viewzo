import type { NextConfig } from "next";
import base from "./next.config.base";

// The web app's own next.config.ts (frontend/web), copied here as
// next.config.base.ts by build.sh, with what OpenNext on Workers needs:
// - Cache Components off: with them on, every page hangs in workerd (Next.js
//   relies on setTimeout behaviour that Workers does not have; OpenNext does
//   not support them yet). The site uses no "use cache". Pages built in
//   advance are served from the static assets (open-next.config.ts); the
//   others are rendered on each visit.
// - no standalone output: OpenNext bundles the server itself.
const { output: _standalone, partialPrefetching: _prefetch, ...rest } = base as NextConfig & {
  partialPrefetching?: boolean;
};
void _standalone;
void _prefetch;

const nextConfig: NextConfig = { ...rest, cacheComponents: false };

export default nextConfig;
