#!/usr/bin/env bash
# Builds the video studio (module VIDEO_STUDIO): the open source editor
# OpenReel Video (MIT, https://github.com/Augani/openreel-video) at a fixed
# commit, with Viewzo's name, icon and French as the default language, and a
# gate that opens it only while the module is switched on.
#
#   VIEWZO_API_URL=https://api.viewzo.app ./build.sh
#   cd .build && npx wrangler dev                       # local try
#   cd .build && npx wrangler deploy --env production   # studio.viewzo.app
#
# Editing and export run in the visitor's browser (WebCodecs, WebGPU): the
# studio is only static files, no server work.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/.build"

# A newer OpenReel goes live only by changing this line, after a try.
OPENREEL_COMMIT=ed150e8900a6b75713d4fd57418ea132e1a0a888
PNPM_VERSION=11.7.0
WRANGLER_VERSION=4.173.1
: "${VIEWZO_API_URL:?VIEWZO_API_URL is needed, for example https://api.viewzo.app}"

rm -rf "$out"
mkdir -p "$out/src"
cd "$out/src"
git init -q
git remote add origin https://github.com/Augani/openreel-video.git
git fetch -q --depth 1 origin "$OPENREEL_COMMIT"
git checkout -q FETCH_HEAD

# Only the web editor and what it builds from: no Electron, no desktop app.
CI=1 ELECTRON_SKIP_BINARY_DOWNLOAD=1 npx -y "pnpm@$PNPM_VERSION" install \
  --frozen-lockfile --filter @openreel/web... --filter @openreel/core
npx -y "pnpm@$PNPM_VERSION" build

mv apps/web/dist "$out/dist"
cp LICENSE "$out/dist/LICENSE-OpenReel.txt"
cd "$out"
rm -rf src
node "$here/viewzo.mjs" "$out/dist" "$VIEWZO_API_URL" "$here"
cp "$here/wrangler.jsonc" "$out/"
echo '{ "name": "viewzo-studio", "private": true }' > package.json
npm install --no-audit --no-fund --no-save "wrangler@$WRANGLER_VERSION" > /dev/null
