#!/usr/bin/env bash
# Several D1 bases (src/shards.ts): the 8 account bases and the feed base,
# next to the common one, on the beta or in production.
#
#   bash scripts/d1-bases.sh <beta|production> ids       find or create them (EU), write their ids in wrangler.jsonc
#   bash scripts/d1-bases.sh <beta|production> tables    apply their migrations (migrations-comptes, migrations-flux)
#   bash scripts/d1-bases.sh <beta|production> copy      copy the accounts and live comments of the common base into them
#   bash scripts/d1-bases.sh <beta|production> catch-up  the same, adding only the rows they do not have yet
#
# "copy" reads the common base and writes only the new bases; the common base
# itself is not changed. Every row is an upsert, so it can run again. Once the
# bases are on, only "catch-up" may run: it adds what was written to the
# common base between the copy and the switch, and changes nothing else. The
# logs of this repository are public: only counts are printed, never a row.
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "::error::$1"; exit 1; }
case "${1:-}" in
  beta)
    env=beta source=viewzo-beta
    names=(viewzo-beta-accounts-{0..7} viewzo-beta-flux)
    placeholders=(BETA_ACCOUNTS_{0..7}_ID BETA_FEED_ID)
    ;;
  production)
    env=production source=viewzo
    names=(viewzo-accounts-{0..7} viewzo-flux)
    placeholders=(PROD_ACCOUNTS_{0..7}_ID PROD_FEED_ID)
    ;;
  *) fail "usage: bash scripts/d1-bases.sh beta|production ids|tables|copy|catch-up" ;;
esac
shift

case "${1:-}" in
  ids)
    list=$(npx wrangler d1 list --json)
    for i in "${!names[@]}"; do
      name=${names[$i]}
      id=$(jq -r --arg n "$name" '.[] | select(.name == $n) | .uuid' <<< "$list")
      if [ -z "$id" ]; then
        npx wrangler d1 create "$name" --jurisdiction eu --update-config=false > /dev/null
        list=$(npx wrangler d1 list --json)
        id=$(jq -r --arg n "$name" '.[] | select(.name == $n) | .uuid' <<< "$list")
        echo "created $name"
      fi
      [ -n "$id" ] || fail "$name not found"
      sed -i "s/${placeholders[$i]}/$id/" wrangler.jsonc
    done
    ;;
  tables)
    for name in "${names[@]}"; do npx wrangler d1 migrations apply "$name" --remote --env "$env" > /dev/null; done
    echo "tables of ${#names[@]} bases up to date"
    ;;
  copy | catch-up)
    mode=$1
    work=$(mktemp -d)
    umask 077
    trap 'rm -rf "$work"' EXIT
    # wrangler can echo a failing statement, which holds personal data.
    quiet() {
      if ! "$@" > "$work/wrangler.log" 2>&1; then
        grep -iE 'error|fail' "$work/wrangler.log" | grep -viE 'insert|values|delete from' | cut -c1-200 | head -20
        return 1
      fi
    }
    quiet npx wrangler d1 export "$source" --env "$env" --remote --output "$work/copy.sql" || fail "export of $source"
    if [ "$mode" = catch-up ]; then only=--only-new; else only=; fi
    node scripts/split-copy.mjs $only "$work/copy.sql" "$work/out" 2> /dev/null
    for i in "${!names[@]}"; do
      file=$work/out/${names[$i]#"$source"-}.sql
      quiet npx wrangler d1 execute "${names[$i]}" --env "$env" --remote --yes --file "$file" || fail "import into ${names[$i]}"
    done
    # Each base holds at least what the copy put there (more if it was used since).
    for i in "${!names[@]}"; do
      base=${names[$i]#"$source"-}
      tables=$(jq -r --arg b "$base" '.[$b] // {} | keys[]' "$work/out/counts.json")
      [ -n "$tables" ] || continue
      select=$(for t in $tables; do printf '(SELECT COUNT(*) FROM "%s") AS "%s",' "$t" "$t"; done)
      got=$(npx wrangler d1 execute "${names[$i]}" --env "$env" --remote --json --command "SELECT ${select%,}" 2> /dev/null | jq '.[0].results[0]')
      jq -n --argjson got "$got" --argjson want "$(jq --arg b "$base" '.[$b]' "$work/out/counts.json")" \
        '$want | to_entries | all(.value <= $got[.key])' | grep -qx true || fail "${names[$i]} has fewer rows than the copy"
      echo "${names[$i]}: $(jq -c --arg b "$base" '.[$b]' "$work/out/counts.json")"
    done
    ;;
  *) fail "usage: bash scripts/d1-bases.sh beta|production ids|tables|copy|catch-up" ;;
esac
