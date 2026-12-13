#!/usr/bin/env bash
# Phase 4 of the migration plan: a real copy of production in the beta.
#
#   bash scripts/import-beta.sh <pg_dump file> [--remote]
#
#  1. the dump (a daily backup of production, see deploy/backup) is restored
#     into a throwaway PostgreSQL (PGHOST/PGUSER/PGPASSWORD/PGDATABASE),
#  2. every table is exported as JSON and turned into SQL for D1
#     (scripts/pg-to-d1.mjs, as in the rehearsal),
#  3. a local D1 gets the schema, the rows and the wallet guards, and
#     scripts/verify-beta.mjs compares it with PostgreSQL,
#  4. with --remote only: the beta D1 (viewzo-beta) is emptied, filled with the
#     same rows, its wallet guards put back after the import, and checked the
#     same way.
# Production itself is never touched: only its backup file is read.
# Timings go to build/import/timings.txt.
set -euo pipefail
cd "$(dirname "$0")/.."
# The beta by default; the production switch sets D1_NAME=viewzo D1_ENV=production.
export D1_NAME=${D1_NAME:-viewzo-beta} D1_ENV=${D1_ENV:-beta}

dump=$(realpath "$1")
remote=${2:-}
out=build/import
rm -rf "$out" && mkdir -p "$out/export"
: > "$out/timings.txt"
step() { echo "$1: $(( $(date +%s) - t0 )) s" | tee -a "$out/timings.txt"; t0=$(date +%s); }
t0=$(date +%s)

# The backups are made by a newer pg_dump than this PostgreSQL 16: its
# "SET transaction_timeout" is dropped. Errors are shown without their
# context lines, which can hold row data.
pg_restore --no-owner --no-acl -f - "$dump" | grep -v '^SET transaction_timeout' \
  | psql -q -v ON_ERROR_STOP=1 2>&1 > /dev/null | { grep -viE "insert|values|copy|context|line [0-9]" || true; } | cut -c1-200
step "restore into PostgreSQL"

tables=$(node --input-type=module -e '
  import { parseSchema } from "./scripts/schema-lib.mjs";
  console.log([...parseSchema().models.keys()].join(" "));')
missing=""
for t in $tables; do
  if [ "$(psql -At -c "SELECT to_regclass('public.\"$t\"') IS NOT NULL")" = t ]; then
    psql -v ON_ERROR_STOP=1 -At -c "SELECT coalesce(json_agg(t), '[]'::json) FROM \"$t\" t" > "$out/export/$t.json"
  else
    # A table added to the backend after this backup was taken: empty.
    echo '[]' > "$out/export/$t.json"
    missing="$missing $t"
  fi
done
[ -n "$missing" ] && echo "Tables not in this backup (newer than it, imported empty):$missing"
node scripts/pg-to-d1.mjs "$out/export" "$out/import.sql" > /dev/null
step "export and conversion"

# The money totals of PostgreSQL, compared with D1 afterwards.
psql -v ON_ERROR_STOP=1 -At -c "SELECT coalesce(json_agg(t), '[]'::json) FROM (
  SELECT \"type\"::text AS type, \"status\"::text AS status, COUNT(*)::int AS n, COALESCE(SUM(\"amount\"), 0)::float AS total
  FROM \"Transaction\" GROUP BY 1, 2 ORDER BY 1, 2) t" > "$out/money.json"

# Empties the database first (the beta may hold test rows), drops the wallet
# guards while historical rows go in, and puts them back at the end.
{
  echo 'DROP TRIGGER IF EXISTS "Transaction_no_overdraft";'
  echo 'DROP TRIGGER IF EXISTS "Payment_final_status";'
  echo 'PRAGMA defer_foreign_keys = on;'
  # Children first: ON DELETE RESTRICT is checked at once, even deferred.
  for t in $(node scripts/delete-order.mjs); do echo "DELETE FROM \"$t\";"; done
  # Parents first, so no row ever points to a missing one (the remote import
  # does not keep deferred foreign keys over the whole file).
  node --input-type=module -e '
    import { convert } from "./scripts/pg-to-d1.mjs";
    import { parseSchema } from "./scripts/schema-lib.mjs";
    import { deleteOrder } from "./scripts/delete-order.mjs";
    const models = parseSchema().models;
    const ordered = new Map(deleteOrder().reverse().map((t) => [t, models.get(t)]));
    if (ordered.size !== models.size) throw new Error("tables of 0001_init.sql differ from the schema");
    process.stdout.write(convert(process.argv[1], ordered).sql);' "$out/export"
  cat migrations/0002_wallet_guards.sql
} > "$out/load.sql"

# Wrangler may echo the failing statement, which holds personal data, and the
# CI logs of this repository are public: on failure only the error lines
# without SQL are shown.
quiet() {
  if ! "$@" > "$out/wrangler.log" 2>&1; then
    grep -iE 'error|fail' "$out/wrangler.log" | grep -viE 'insert|values|delete from' | cut -c1-200 | head -20
    return 1
  fi
}
d1local() { quiet npx wrangler d1 execute "$D1_NAME" --env "$D1_ENV" --local --persist-to "$out/state" "$@"; }
d1local --file migrations/0001_init.sql
d1local --file "$out/load.sql"
# Twice: the second run empties a filled database, as on the beta.
d1local --file "$out/load.sql"
step "local D1 import"
node scripts/verify-beta.mjs "$out" --local
step "local check"

if [ "$remote" = "--remote" ]; then
  quiet npx wrangler d1 execute "$D1_NAME" --env "$D1_ENV" --remote --yes --file "$out/load.sql"
  step "beta D1 import (remote)"
  node scripts/verify-beta.mjs "$out" --remote
  step "beta check"
  npx wrangler d1 info "$D1_NAME" --env "$D1_ENV" | tee -a "$out/timings.txt"
fi
