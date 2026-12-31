#!/usr/bin/env bash
# Fills the beta (D1 viewzo-beta) with a daily copy of production, as made by
# the Worker itself (src/backup.ts, bucket viewzo-copies). Since 13 December
# 2026 production runs on D1 and no PostgreSQL backup is made any more: this
# replaces import-beta.sh for the load tests of step 1.
#
#   bash scripts/import-beta-copy.sh                 newest copy (today or yesterday)
#   bash scripts/import-beta-copy.sh 2026-12-30      that day's copy
#
# Production is neither read nor written: only its copy in R2. The beta sends
# no SMS, no e-mail and makes no payment (PAYMENT_MODE=local). The logs of
# this repository are public, so only counts and times are printed, never a
# row. The copy is deleted from the runner at the end.
set -euo pipefail
cd "$(dirname "$0")/.."

bucket=viewzo-copies
beta=viewzo-beta
work=$(mktemp -d)
umask 077
trap 'rm -rf "$work"' EXIT
t0=$(date +%s)
fail() { echo "::error::$1"; exit 1; }
step() { echo "$1 ($(($(date +%s) - t0)) s)"; }

# wrangler can echo a failing statement, which holds personal data.
quiet() {
  if ! "$@" > "$work/wrangler.log" 2>&1; then
    grep -iE 'error|fail' "$work/wrangler.log" | grep -viE 'insert|values|delete from' | cut -c1-200 | head -20
    return 1
  fi
}
get() { quiet npx wrangler r2 object get "$bucket/$1" --remote --jurisdiction eu --file "$2"; }
db() { npx wrangler d1 execute "$beta" --env beta --remote --yes "$@"; }

days=${1:-"$(date -u +%F) $(date -u -d '-1 day' +%F) $(date -u -d '-2 day' +%F)"}
found=""
for d in $days; do
  if get "db/$d.json" "$work/copy.json" 2> /dev/null; then found=$d; break; fi
done
[ -n "$found" ] || fail "no copy of production for: $days"
get "$(jq -r .key "$work/copy.json")" "$work/copy.sql.gz" || fail "the copy of $found cannot be read"
gunzip -c "$work/copy.sql.gz" > "$work/copy.sql"
[ "$(sha256sum "$work/copy.sql" | cut -d' ' -f1)" = "$(jq -r .sha256 "$work/copy.json")" ] || fail "the copy of $found is damaged"
step "Copy of production from $found: $(jq '.tables | length' "$work/copy.json") tables, $(jq '[.tables[]] | add' "$work/copy.json") rows"

# Empty the beta: every table goes, a child before the table it points to
# (D1 checks foreign keys at the end of a file, defer_foreign_keys or not).
# The copy brings back tables, rows, indexes, triggers and d1_migrations.
db --json --command "SELECT m.name AS child, p.\"table\" AS parent FROM sqlite_master m LEFT JOIN pragma_foreign_key_list(m.name) p
  WHERE m.type = 'table' AND m.name NOT GLOB 'sqlite_*' AND m.name NOT GLOB '_cf_*'" 2> /dev/null \
  | jq -c '.[0].results' > "$work/links.json" || fail "the beta does not answer"
python3 - "$work/links.json" > "$work/tables.txt" <<'PY'
import json, sys
links = json.load(open(sys.argv[1]))
parents = {}
for l in links:
    parents.setdefault(l["child"], set())
    if l["parent"] and l["parent"] != l["child"]:
        parents[l["child"]].add(l["parent"])
order, seen = [], set()
def visit(t, path=()):
    if t in seen or t in path:
        return
    for p in sorted(parents.get(t, ())):
        if p in parents:
            visit(p, path + (t,))
    seen.add(t)
    order.append(t)
for t in sorted(parents):
    visit(t)
print("\n".join(reversed(order)))
PY
{
  echo "PRAGMA defer_foreign_keys = on;"
  while read -r t; do printf 'DROP TABLE IF EXISTS "%s";\n' "${t//\"/\"\"}"; done < "$work/tables.txt"
} > "$work/drop.sql"
quiet db --file "$work/drop.sql" || fail "the beta cannot be emptied"
step "Beta emptied ($(wc -l < "$work/tables.txt") tables)"

quiet db --file "$work/copy.sql" || fail "the copy does not go into the beta"
step "Copy imported into the beta"

# Same checks as restore-test.sh: rows per table, wallet guards, no orphan row.
db --json --command "SELECT $(jq -r '.tables | keys_unsorted | map("(SELECT COUNT(*) FROM \"\(.)\") AS \"\(.)\"") | join(", ")' "$work/copy.json")" 2> /dev/null \
  | jq -S '.[0].results[0]' > "$work/beta.json" || fail "the beta does not answer after the import"
jq -S .tables "$work/copy.json" > "$work/expected.json"
cmp -s "$work/beta.json" "$work/expected.json" || fail "the beta does not have the same number of rows as the copy"
checks=$(db --json --command "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger') AS guards,
  (SELECT COUNT(*) FROM pragma_foreign_key_check) AS orphans" 2> /dev/null | jq -c '.[0].results[0]')
[ "$(jq .guards <<< "$checks")" -ge 2 ] || fail "the guards of the wallet are missing in the beta"
[ "$(jq .orphans <<< "$checks")" = 0 ] || fail "rows point to rows that are missing"
step "Beta checked: same rows per table as the copy, wallet guards in place, no orphan row"
