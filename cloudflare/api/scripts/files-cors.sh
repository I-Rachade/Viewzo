#!/usr/bin/env bash
# Lets the web app PUT the parts of a big file straight into the FILES bucket
# with a URL signed by the API (src/direct-upload.ts), and read the ETag that
# R2 answers. Only PUT, only from the given sites:
#
#   bash scripts/files-cors.sh viewzo-files https://viewzo.app,https://www.viewzo.app
#
# Run before every deploy: it sets the same rule again.
set -euo pipefail
cd "$(dirname "$0")/.."
bucket=$1
origins=$(printf '%s' "$2" | sed 's/[^,][^,]*/"&"/g')
file=$(mktemp)
trap 'rm -f "$file"' EXIT
cat > "$file" <<JSON
{
  "rules": [
    {
      "allowed": { "origins": [$origins], "methods": ["PUT"], "headers": ["content-type"] },
      "exposeHeaders": ["ETag"],
      "maxAgeSeconds": 3600
    }
  ]
}
JSON
npx wrangler r2 bucket cors set "$bucket" --file "$file" --jurisdiction eu --force > /dev/null
echo "Files: $bucket takes direct uploads from $2"
