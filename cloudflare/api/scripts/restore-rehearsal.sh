#!/usr/bin/env bash
# The whole way of a backup on this machine (CI): a local Worker makes its
# daily copy from sample rows, then scripts/restore-test.sh restores it.
# Nothing here talks to Cloudflare.
set -euo pipefail
cd "$(dirname "$0")/.."
state=build/restore-rehearsal
port=${PORT:-8790}
rm -rf "$state" && mkdir -p "$state"
npx wrangler d1 migrations apply viewzo-probe --local --persist-to "$state" > /dev/null
npx wrangler d1 execute viewzo-probe --local --persist-to "$state" --file test/restore-seed.sql > /dev/null

npx wrangler dev --port "$port" --ip 127.0.0.1 --test-scheduled --persist-to "$state" --var JWT_SECRET:rehearsal > "$state/wrangler.log" 2>&1 &
server=$!
trap 'kill $server 2> /dev/null || true' EXIT
for _ in $(seq 1 60); do curl -fs -o /dev/null "http://127.0.0.1:$port/health" && break; sleep 1; done
# Three in the morning, whatever the time is now: copies start at 2:00 UTC.
at=$(date -u -d "$(date -u +%F) 03:00" +%s)000
curl -fsS "http://127.0.0.1:$port/cdn-cgi/handler/scheduled?cron=*/10+*+*+*+*&time=$at"
echo
# The jobs go on after the answer.
for _ in $(seq 1 30); do grep -q backupDatabase "$state/wrangler.log" && break; sleep 1; done
kill $server && wait $server 2> /dev/null || true
trap - EXIT
bash scripts/restore-test.sh --local "$state" || { tail -40 "$state/wrangler.log"; exit 1; }
