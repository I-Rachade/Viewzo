#!/usr/bin/env bash
# Versions of a Worker, for the progressive deploys, the rollbacks and the
# maintenance page (cloudflare/EXPLOITATION.md, « Mettre en ligne et revenir
# en arrière »). Uses Cloudflare's API with CLOUDFLARE_API_TOKEN and
# CLOUDFLARE_ACCOUNT_ID, like wrangler.
#
#   release.sh active   <worker>                     id of the version that takes most traffic
#   release.sh upload   <worker> <tag> [wrangler args]  uploads the Worker of the current folder
#                                                    without sending it traffic; prints its id
#   release.sh deploy   <worker> <message> <id>@<pct> [<id>@<pct>]
#   release.sh check    <worker> <id> <base url> <tag or -> <path>=<status>...
#                                                    calls the version <id> directly (header
#                                                    Cloudflare-Workers-Version-Overrides), even at 0 %
#   release.sh canary   <worker> <new> <old> <pct> <minutes> <base url> <tag or -> <path>=<status>...
#                                                    <pct> % of visitors on <new>, checked every
#                                                    20 s, with the visitors' failures once
#                                                    Cloudflare's figures arrive; back to <old>
#                                                    at 100 % on a problem
#   release.sh previous <worker> [version id or tag] the version to go back to
#   release.sh describe <worker> <id>                tag, date and message of a version
#
# Each version uploaded here carries in its message the version that was
# active before it (« avant : <id> »): that is where a rollback goes, so a
# rollback never depends on the order of the versions.
#
# The repository is public and so are the logs: only ids, tags, dates and
# status codes are printed.
set -euo pipefail

: "${CLOUDFLARE_API_TOKEN:?}" "${CLOUDFLARE_ACCOUNT_ID:?}"
CF_API="${CF_API:-https://api.cloudflare.com/client/v4}"  # another address only for the tests of this script
API="$CF_API/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts"
UUID='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

cf() { # method path [json]
  local out
  out=$(curl -sS -X "$1" "$API/$2" -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    -H "Content-Type: application/json" ${3:+--data "$3"})
  if [ "$(jq -r '.success' <<<"$out")" != true ]; then
    echo "Cloudflare refused $1 $2: $(jq -c '.errors' <<<"$out")" >&2
    return 1
  fi
  printf '%s' "$out"
}

active() {
  cf GET "$1/deployments" | jq -r '.result.deployments[0].versions | max_by(.percentage) | .version_id'
}

version() { cf GET "$1/versions/$2" | jq '.result'; }

describe() {
  version "$1" "$2" | jq -r '"\(.id) · tag \(.annotations["workers/tag"] // "aucun") · \(.metadata.created_on // "?") · \(.annotations["workers/message"] // "")"'
}

upload() {
  local worker="$1" tag="$2"; shift 2
  local before out id
  before=$(active "$worker")
  out=$(npx wrangler versions upload --tag "$tag" --message "main $tag (avant : $before)" "$@" 2>&1) || {
    echo "$out" | tail -30 >&2; return 1; }
  id=$(grep -oE "Version ID:? *$UUID" <<<"$out" | grep -oE "$UUID" | tail -1 || true)
  if [ -z "$id" ]; then
    # Older output: the newest version with this tag.
    id=$(cf GET "$worker/versions" | jq -r --arg t "$tag" \
      '[.result.items[] | select(.annotations["workers/tag"] == $t)] | sort_by(.metadata.created_on) | last | .id // empty')
  fi
  [ -n "$id" ] || { echo "Uploaded, but no version id found" >&2; return 1; }
  echo "$id"
}

deploy() {
  local worker="$1" message="$2"; shift 2
  local versions="[]" spec
  for spec in "$@"; do
    versions=$(jq -c --arg id "${spec%@*}" --argjson p "${spec#*@}" '. + [{version_id: $id, percentage: $p}]' <<<"$versions")
  done
  cf POST "$worker/deployments" "$(jq -nc --argjson v "$versions" --arg m "$message" \
    '{strategy: "percentage", versions: $v, annotations: {"workers/message": $m}}')" > /dev/null \
    || cf POST "$worker/deployments" "$(jq -nc --argjson v "$versions" '{strategy: "percentage", versions: $v}')" > /dev/null
}

# One round of calls to the version <id>; prints the failures, returns their count.
probe() {
  local worker="$1" id="$2" base="$3" tag="$4"; shift 4
  local fails=0 spec path want got body seen
  for spec in "$@"; do
    path="${spec%=*}" want="${spec##*=}"
    body=$(mktemp)
    got=$(curl -s -o "$body" -w '%{http_code}' --max-time 20 \
      -H "Cloudflare-Workers-Version-Overrides: $worker=\"$id\"" "$base$path?v=$RANDOM" || echo 000)
    if [ "$got" != "$want" ]; then
      echo "  $path : $got au lieu de $want"; fails=$((fails + 1))
    fi
    # Proof that the call reached the new version and not the old one:
    # /health (API) and /version.json (site) name it.
    case "$path" in
      /health)
        # (versions from before 2 January 2027 do not give their id)
        seen=$(jq -r '.versionId // empty' "$body" 2>/dev/null || true)
        if [ "$got" = 200 ] && [ -n "$seen" ] && [ "$seen" != "$id" ]; then
          echo "  /health : répondu par une autre version"; fails=$((fails + 1)); fi ;;
      /version.json)
        if [ "$tag" != - ] && [ "$got" = 200 ] && [ "$(jq -r '.version // empty' "$body" 2>/dev/null)" != "$tag" ]; then
          echo "  /version.json : répondu par une autre version"; fails=$((fails + 1)); fi ;;
    esac
    rm -f "$body"
  done
  return "$fails"
}

check() {
  local worker="$1" id="$2" base="$3" tag="$4"; shift 4
  local out
  # A new deployment takes a few seconds to reach every place of the network.
  for _ in 1 2 3 4 5 6; do
    if out=$(probe "$worker" "$id" "$base" "$tag" "$@"); then
      echo "Version $id : tout répond."; return 0
    fi
    sleep 10
  done
  echo "Version $id : échec des vérifications"; echo "$out"
  return 1
}

# Failures of real visitors per version, from Workers analytics: responses
# 5xx and uncaught exceptions. Best effort: prints « new_bad new_requests
# old_bad old_requests », or nothing when the token may not read analytics.
# The figures arrive with a delay of several minutes (up to 10 seen on
# 2 January 2027): a version that has just started can still show 0.
errors_by_version() {
  local worker="$1" new="$2" old="$3" since="$4" out
  out=$(curl -sS "$CF_API/graphql" \
    -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" \
    --data "$(jq -nc --arg a "$CLOUDFLARE_ACCOUNT_ID" --arg s "$worker" --arg t "$since" --arg n "$new" --arg o "$old" '{
      query: "query($a: String!, $s: String!, $t: Time!, $v: [string!]) { viewer { accounts(filter: {accountTag: $a}) { workersInvocationsAdaptive(limit: 2000, filter: {scriptName: $s, datetime_geq: $t, scriptVersion_in: $v}) { sum { requests errors } dimensions { scriptVersion httpResponseStatus } } } } }",
      variables: {a: $a, s: $s, t: $t, v: [$n, $o]}}')" 2>/dev/null) || return 0
  jq -e '.errors == null' <<<"$out" > /dev/null 2>&1 || return 0
  jq -r --arg n "$new" --arg o "$old" '
    [.data.viewer.accounts[0].workersInvocationsAdaptive[]?] as $rows
    | def tot(v): [$rows[] | select(.dimensions.scriptVersion == v)]
        | {bad: (map(if (.dimensions.httpResponseStatus // 0) >= 500 then .sum.requests else .sum.errors end) | add // 0),
           r: (map(.sum.requests) | add // 0)};
    "\(tot($n).bad) \(tot($n).r) \(tot($o).bad) \(tot($o).r)"' <<<"$out" 2>/dev/null || true
}

# Whether the failures of the new version say to go back: at least 3, and a
# rate above 1 % and above the old version's.
too_many() { # ne nr oe or
  [ "$1" -ge 3 ] && [ $(($1 * 100)) -gt "$2" ] && [ $(($1 * ($4 + 1))) -gt $(($3 * $2)) ]
}

canary() {
  local worker="$1" new="$2" old="$3" pct="$4" minutes="$5" base="$6" tag="$7"; shift 7
  local since end fails=0 out stats="" ne=0 nr=0 oe=0 or_=0 extra now
  since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  deploy "$worker" "main $tag à $pct %" "$new@$pct" "$old@$((100 - pct))"
  echo "$pct % des visiteurs sur $new pendant $minutes min."
  # CANARY_UNIT and CANARY_STEP: shorter, only for the tests of this script.
  end=$(( $(date +%s) + minutes * ${CANARY_UNIT:-60} ))
  # The figures of the visitors come late: once the time is over, the new
  # version stays at $pct % until they show its first calls (the direct
  # checks count among them), for at most as long again.
  extra=$(( end + minutes * ${CANARY_UNIT:-60} ))
  while :; do
    sleep "${CANARY_STEP:-20}"
    if ! out=$(probe "$worker" "$new" "$base" "$tag" "$@"); then
      fails=$((fails + 1)); echo "$out"
    fi
    stats=$(errors_by_version "$worker" "$new" "$old" "$since")
    if [ -n "$stats" ]; then
      read -r ne nr oe or_ <<<"$stats"
      if too_many "$ne" "$nr" "$oe" "$or_"; then
        echo "  Échecs des visiteurs : $ne sur $nr appels (ancienne version : $oe sur $or_)"
        fails=2
      fi
    fi
    if [ "$fails" -ge 2 ]; then
      deploy "$worker" "retour automatique : main $tag en échec" "$old@100"
      echo "Problème sur la nouvelle version : tout le trafic est revenu sur $old."
      return 1
    fi
    now=$(date +%s)
    [ "$now" -lt "$end" ] && continue
    if [ -z "$stats" ]; then
      echo "Statistiques des visiteurs non lisibles avec ce jeton : seules les vérifications directes ont compté."
      return 0
    fi
    if [ "$nr" -gt 0 ]; then
      echo "Échecs des visiteurs sur la nouvelle version : $ne sur $nr appels (ancienne version : $oe sur $or_)."
      return 0
    fi
    if [ "$now" -ge "$extra" ]; then
      echo "::warning::Les statistiques des visiteurs ne sont pas arrivées à temps : seules les vérifications directes ont compté."
      echo "Statistiques des visiteurs en retard : seules les vérifications directes ont compté."
      return 0
    fi
    [ "$now" -lt $((end + ${CANARY_STEP:-20})) ] && echo "Statistiques des visiteurs pas encore arrivées : la nouvelle version reste à $pct % en attendant."
  done
}

previous() {
  local worker="$1" wanted="${2:-}" current msg id
  if [ -n "$wanted" ]; then
    if [[ "$wanted" =~ ^$UUID$ ]]; then echo "$wanted"; return 0; fi
    id=$(cf GET "$worker/versions" | jq -r --arg t "$wanted" \
      '[.result.items[] | select(.annotations["workers/tag"] == $t)] | sort_by(.metadata.created_on) | last | .id // empty')
    [ -n "$id" ] || { echo "Aucune version avec le tag $wanted" >&2; return 1; }
    echo "$id"; return 0
  fi
  current=$(active "$worker")
  msg=$(version "$worker" "$current" | jq -r '.annotations["workers/message"] // ""')
  id=$(grep -oE "avant : $UUID" <<<"$msg" | grep -oE "$UUID" || true)
  if [ -z "$id" ]; then
    echo "La version active ($current) ne dit pas laquelle la précédait : elle a été mise en ligne avant ce système. Relance avec le champ « version » (id ou commit). Derniers déploiements :" >&2
    cf GET "$worker/deployments" | jq -r '.result.deployments[:8][] | "  \(.created_on) · \(.versions | map("\(.version_id) \(.percentage)%") | join(", "))"' >&2
    return 1
  fi
  echo "$id"
}

cmd="${1:?command}"; shift
"$cmd" "$@"
