#!/usr/bin/env bash
# Phase 5: copies the files uploaded on the server (proofs, campaign files,
# shop images, identity photos: the uploads volume of the API container) into
# the production R2 bucket viewzo-files, under the same keys, which the
# database already holds. Works whether the API container runs or not.
#
#   HOST=<server> bash scripts/copy-uploads.sh          every file
#   SINCE="3 days ago" HOST=<server> bash scripts/...    files changed since
#
# Prints counts only (the CI logs of this repository are public).
set -euo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
ssh "deploy@$HOST" 'cd /opt/viewzo && docker cp "$(docker compose ps -a -q api)":/data/uploads -' | tar -C "$dir" -xf -
root="$dir/uploads"
[ -d "$root" ] || { echo "No uploads on the server"; exit 0; }

if [ -n "${SINCE:-}" ]; then
  find "$root" -type f -newermt "$SINCE" > "$dir/list"
else
  find "$root" -type f > "$dir/list"
fi
total=$(wc -l < "$dir/list")

put() {
  local f=$1 key=${1#"$root"/} type
  case "${f,,}" in
    *.jpg | *.jpeg) type=image/jpeg ;;
    *.png) type=image/png ;;
    *.webp) type=image/webp ;;
    *.gif) type=image/gif ;;
    *.heic) type=image/heic ;;
    *.pdf) type=application/pdf ;;
    *.mp4) type=video/mp4 ;;
    *.mov) type=video/quicktime ;;
    *) type=application/octet-stream ;;
  esac
  npx wrangler r2 object put "viewzo-files/$key" --file "$f" --content-type "$type" \
    --remote --jurisdiction eu > /dev/null 2>&1 || { echo "failed: one file" >&2; return 1; }
}
export -f put
export root
failed=0
xargs -a "$dir/list" -d '\n' -P 8 -I{} bash -c 'put "$1"' _ {} || failed=1
echo "Files copied to R2 viewzo-files: $total${SINCE:+ (changed since $SINCE)}" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
exit $failed
