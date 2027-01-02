#!/usr/bin/env bash
# Builds the web app (frontend/web) for Workers with OpenNext, without
# changing frontend/web: viewzo.app keeps building from it as today.
#
#   NEXT_PUBLIC_API_URL=https://api-beta.viewzo.app ./build.sh
#   cd .build && npx wrangler dev        # local try on http://localhost:8787
#   cd .build && npx wrangler deploy     # beta.viewzo.app
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
src="$here/../../frontend/web"
out="$here/.build"

# Next.js comes from frontend/web/package.json: what is tested there is what
# goes online. OpenNext 1.21 needs 16.4.5 or later.
OPENNEXT_VERSION=1.21.0
WRANGLER_VERSION=4.173.1

rm -rf "$out"
mkdir -p "$out"
tar -C "$src" --exclude=node_modules --exclude=.next -cf - . | tar -C "$out" -xf -
mv "$out/next.config.ts" "$out/next.config.base.ts"
cp "$here/next.config.ts" "$here/open-next.config.ts" "$here/wrangler.jsonc" "$out/"

cd "$out"
npm ci --no-audit --no-fund
npm install --no-audit --no-fund --no-save \
  "@opennextjs/cloudflare@$OPENNEXT_VERSION" "wrangler@$WRANGLER_VERSION"
NEXT_TELEMETRY_DISABLED=1 npx opennextjs-cloudflare build
# Pages built in advance go into the static assets (open-next.config.ts):
# copied now, so that `wrangler deploy` sends them with the rest.
npx opennextjs-cloudflare populateCache local
# Which version of the site answers: https://<site>/version.json. The commit
# comes from the workflow (VIEWZO_COMMIT), or from git for a build by hand.
commit="${VIEWZO_COMMIT:-$(git -C "$here" rev-parse --short HEAD 2>/dev/null || echo local)}"
printf '{"version":"%s","builtAt":"%s"}\n' "$commit" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > .open-next/assets/version.json
