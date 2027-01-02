#!/usr/bin/env bash
# Rule of the progressive deploys and rollbacks (cloudflare/EXPLOITATION.md,
# « Revenir en arrière ») : while a new version takes its first visitors, and
# after a rollback, the previous version runs on the new schema. A migration
# may therefore only add (tables, columns, indexes). Removing or renaming
# waits for a later release (« élargir puis réduire »), and that migration
# says so on a line of its own:
#
#   -- réduire : <why, and which release stopped using it>
#
#   bash scripts/check-migrations.sh <base commit>
# Checks the migrations added since <base commit> in every migrations folder.
set -euo pipefail
base="${1:?base commit}"
bad=0
while IFS= read -r f; do
  [ -f "$f" ] || continue
  # Comments out, then the words that break the previous version.
  hits=$(sed -e 's/--.*$//' "$f" | grep -inE '\bDROP[[:space:]]+(TABLE|COLUMN|VIEW)\b|\bRENAME\b|\bALTER[[:space:]]+TABLE\b[^;]*\bDROP\b' || true)
  if [ -n "$hits" ]; then
    if grep -qiE '^[[:space:]]*--[[:space:]]*r(é|e|É|E)duire[[:space:]]*:' "$f"; then
      echo "$f : suppression annoncée (« réduire »), acceptée."
    else
      echo "::error file=$f::Cette migration supprime ou renomme, ce qui casse la version précédente pendant une mise en ligne progressive ou après un retour en arrière. Ajoute d'abord, supprime dans une mise en ligne suivante avec une ligne « -- réduire : … »."
      echo "$hits" | sed 's/^/    /'
      bad=1
    fi
  fi
done < <(git diff --relative --name-only --diff-filter=A "$base...HEAD" -- 'migrations*/*.sql')
exit "$bad"
