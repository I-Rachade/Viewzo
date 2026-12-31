#!/usr/bin/env bash
# Several D1 bases on the beta (src/shards.ts): the 8 account bases and the
# feed base, next to viewzo-beta.
#
#   bash scripts/beta-bases.sh ids     find or create them (EU), write their ids in wrangler.jsonc
#   bash scripts/beta-bases.sh tables  apply their migrations (migrations-comptes, migrations-flux)
#   bash scripts/beta-bases.sh copy    copy the accounts and live comments of viewzo-beta into them
#
# "copy" reads viewzo-beta and writes only the new bases; viewzo-beta itself
# is not changed. Every row is an upsert, so it can run again. The logs of
# this repository are public: only counts are printed, never a row.
set -euo pipefail
cd "$(dirname "$0")/.."

names=(viewzo-beta-accounts-{0..7} viewzo-beta-flux)
placeholders=(BETA_ACCOUNTS_{0..7}_ID BETA_FEED_ID)
fail() { echo "::error::$1"; exit 1; }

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
    for name in "${names[@]}"; do npx wrangler d1 migrations apply "$name" --remote --env beta > /dev/null; done
    echo "tables of ${#names[@]} bases up to date"
    ;;
  copy)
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
    quiet npx wrangler d1 export viewzo-beta --env beta --remote --output "$work/copy.sql" || fail "export of viewzo-beta"
    node scripts/split-copy.mjs "$work/copy.sql" "$work/out" 2> /dev/null
    for i in "${!names[@]}"; do
      file=$work/out/${names[$i]#viewzo-beta-}.sql
      quiet npx wrangler d1 execute "${names[$i]}" --env beta --remote --yes --file "$file" || fail "import into ${names[$i]}"
    done
    # Each base holds at least what the copy put there (more if the beta was used since).
    for i in "${!names[@]}"; do
      base=${names[$i]#viewzo-beta-}
      tables=$(jq -r --arg b "$base" '.[$b] // {} | keys[]' "$work/out/counts.json")
      [ -n "$tables" ] || continue
      select=$(for t in $tables; do printf '(SELECT COUNT(*) FROM "%s") AS "%s",' "$t" "$t"; done)
      got=$(npx wrangler d1 execute "${names[$i]}" --env beta --remote --json --command "SELECT ${select%,}" 2> /dev/null | jq '.[0].results[0]')
      jq -n --argjson got "$got" --argjson want "$(jq --arg b "$base" '.[$b]' "$work/out/counts.json")" \
        '$want | to_entries | all(.value <= $got[.key])' | grep -qx true || fail "${names[$i]} has fewer rows than the copy"
      echo "${names[$i]}: $(jq -c --arg b "$base" '.[$b]' "$work/out/counts.json")"
    done
    ;;
  *)
    echo "usage: bash scripts/beta-bases.sh ids|tables|copy" >&2
    exit 2
    ;;
esac
