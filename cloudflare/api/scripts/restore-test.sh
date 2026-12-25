#!/usr/bin/env bash
# Proves that a daily copy can be restored: puts the newest one into an empty
# throwaway database and compares every table with the copy's description.
#
#   bash scripts/restore-test.sh viewzo-copies            newest copy in R2
#   bash scripts/restore-test.sh viewzo-copies 2026-12-24  that day's copy
#   bash scripts/restore-test.sh --local <state>          a local copy (CI)
#
# The live database is neither read nor written: the copy goes into the D1
# "viewzo-restore-test", deleted at the end. The logs of this repository are
# public, so only the number of tables and the time are printed.
set -euo pipefail
cd "$(dirname "$0")/.."

test_db=viewzo-restore-test
work=$(mktemp -d)
umask 077
t0=$(date +%s)

if [ "$1" = --local ]; then
  # wrangler finds a local database through wrangler.jsonc only: the same
  # name, in a state folder of its own.
  bucket=viewzo-probe-copies
  get() { npx wrangler r2 object get "$bucket/$1" --local --persist-to "$state" --file "$2"; }
  db() { npx wrangler d1 execute viewzo-probe --local --persist-to "$work/d1" --yes "$@"; }
  state=$(realpath "$2")
  day=${3:-$(date -u +%F)}
  trap 'rm -rf "$work"' EXIT
else
  bucket=$1
  get() { npx wrangler r2 object get "$bucket/$1" --remote --jurisdiction eu --file "$2"; }
  db() { npx wrangler d1 execute "$test_db" --remote --yes "$@"; }
  drop() { npx wrangler d1 delete "$test_db" --skip-confirmation > /dev/null 2>&1; }
  day=${2:-}
  trap 'drop || true; rm -rf "$work"' EXIT
fi
fail() { echo "::error::$1"; exit 1; }

# wrangler can echo a failing statement, which holds personal data.
quiet() { "$@" > "$work/wrangler.log" 2>&1; }

days=${day:-"$(date -u +%F) $(date -u -d '-1 day' +%F)"}
found=""
for d in $days; do
  if quiet get "db/$d.json" "$work/copy.json"; then found=$d; break; fi
done
[ -n "$found" ] || fail "no copy of the database for: $days"
quiet get "$(jq -r .key "$work/copy.json")" "$work/copy.sql.gz" || fail "the copy of $found cannot be read"
gunzip -c "$work/copy.sql.gz" > "$work/copy.sql"
[ "$(sha256sum "$work/copy.sql" | cut -d' ' -f1)" = "$(jq -r .sha256 "$work/copy.json")" ] || fail "the copy of $found is damaged"

if [ "$1" != --local ]; then
  drop || true # left behind by a run that was cut short
  quiet npx wrangler d1 create "$test_db" --jurisdiction eu --update-config=false || fail "the test database cannot be created"
fi
quiet db --file "$work/copy.sql" || fail "the copy of $found does not go into an empty database"

# One row, one column per table (D1 limits the terms of a UNION).
counts() {
  db --json --command "SELECT $(jq -r '.tables | keys_unsorted | map("(SELECT COUNT(*) FROM \"\(.)\") AS \"\(.)\"") | join(", ")' "$work/copy.json")" 2> /dev/null \
    | jq -S '.[0].results[0]'
}
counts > "$work/restored.json" || fail "the restored database does not answer"
jq -S .tables "$work/copy.json" > "$work/expected.json"
cmp -s "$work/restored.json" "$work/expected.json" || fail "the restored tables do not have the same number of rows"
# The guards of the wallet (migrations/0002) and no row without its parent.
checks=$(db --json --command "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger') AS guards,
  (SELECT COUNT(*) FROM pragma_foreign_key_check) AS orphans" 2> /dev/null | jq -c '.[0].results[0]')
[ "$(jq .guards <<< "$checks")" -ge 2 ] || fail "the guards of the wallet are missing"
[ "$(jq .orphans <<< "$checks")" = 0 ] || fail "rows point to rows that are missing"

echo "Restored the copy of $found: $(jq 'length' "$work/expected.json") tables, same number of rows, wallet guards in place ($(($(date +%s) - t0)) s)"
