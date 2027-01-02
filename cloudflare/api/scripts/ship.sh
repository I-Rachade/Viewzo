#!/usr/bin/env bash
# The steps of a progressive deploy, a rollback and the maintenance page, as
# the workflows run them (cloudflare/EXPLOITATION.md, « Mettre en ligne et
# revenir en arrière »). Built on scripts/release.sh.
#
#   ship.sh api  <env> <worker> <url> <tag> <pct> <minutes>   from cloudflare/api
#       uploads the API without traffic, calls it directly, then <pct> % of
#       visitors for <minutes> minutes, then 100 %. Back to the old version on
#       any problem.
#   ship.sh web  <env> <worker> <url> <tag>                   from cloudflare/web/.build
#       uploads the site without traffic, calls it directly, then 100 %.
#   ship.sh back <api|web> <worker> <url> [commit]
#       back to the version before the active one, or to the one of <commit>.
#   ship.sh maintenance-on  <env> <worker> <url>              from cloudflare/api
#   ship.sh maintenance-off <worker> <url>
#
# <env> is the wrangler environment (beta, production) or - for none.
# Writes to $GITHUB_STEP_SUMMARY when it exists.
set -euo pipefail
R="$(cd "$(dirname "$0")" && pwd)/release.sh"
summary() { echo "$*"; [ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$*" >> "$GITHUB_STEP_SUMMARY"; }
envflag() { [ "$1" = - ] && return 0; echo "--env $1"; }

# What a healthy version answers, without an account.
API_CHECKS=(/health=200 /countries=200 /modules=200 /me=401)
WEB_CHECKS=(/version.json=200 /login=200 /=200)

first_steps() { # worker url tag old new checks...
  local worker="$1" url="$2" tag="$3" old="$4" new="$5"; shift 5
  # The new version joins the deployment at 0 %: no visitor sees it, but the
  # checks can call it by its id.
  bash "$R" deploy "$worker" "main $tag à 0 %" "$new@0" "$old@100"
  if ! bash "$R" check "$worker" "$new" "$url" "$tag" "$@"; then
    bash "$R" deploy "$worker" "main $tag refusée avant tout visiteur" "$old@100"
    summary "❌ $worker : la nouvelle version ($tag) ne répond pas correctement. Aucun visiteur ne l'a vue, l'ancienne reste en ligne."
    return 1
  fi
}

api() {
  local env="$1" worker="$2" url="$3" tag="$4" pct="$5" minutes="$6" old new
  old=$(bash "$R" active "$worker")
  summary "$worker avant : $(bash "$R" describe "$worker" "$old")"
  # shellcheck disable=SC2046
  new=$(bash "$R" upload "$worker" "$tag" $(envflag "$env"))
  first_steps "$worker" "$url" "$tag" "$old" "$new" "${API_CHECKS[@]}"
  if ! bash "$R" canary "$worker" "$new" "$old" "$pct" "$minutes" "$url" "$tag" "${API_CHECKS[@]}"; then
    summary "❌ $worker : problème pendant la mise en ligne à $pct %. Tout le trafic est revenu sur l'ancienne version."
    return 1
  fi
  bash "$R" deploy "$worker" "main $tag à 100 %" "$new@100"
  summary "✅ $worker : $tag en ligne pour tous ($new)."
}

web() {
  local env="$1" worker="$2" url="$3" tag="$4" old new
  old=$(bash "$R" active "$worker")
  summary "$worker avant : $(bash "$R" describe "$worker" "$old")"
  # shellcheck disable=SC2046
  new=$(bash "$R" upload "$worker" "$tag" $(envflag "$env"))
  first_steps "$worker" "$url" "$tag" "$old" "$new" "${WEB_CHECKS[@]}"
  # The site is not split between two versions: a page of one version would
  # ask for the files of the other. The API went first, so the new site
  # finds everything it needs.
  bash "$R" deploy "$worker" "main $tag à 100 %" "$new@100"
  summary "✅ $worker : $tag en ligne pour tous ($new)."
}

back() {
  local kind="$1" worker="$2" url="$3" commit="${4:-}" current target checks
  current=$(bash "$R" active "$worker")
  target=$(bash "$R" previous "$worker" "$commit")
  if [ "$target" = "$current" ]; then summary "$worker : déjà sur cette version."; return 0; fi
  summary "$worker : retour de $(bash "$R" describe "$worker" "$current")"
  summary "$worker : vers $(bash "$R" describe "$worker" "$target")"
  bash "$R" deploy "$worker" "retour en arrière" "$target@100"
  if [ "$kind" = api ]; then checks=("${API_CHECKS[@]}"); else checks=(/login=200 /=200); fi
  if bash "$R" check "$worker" "$target" "$url" - "${checks[@]}"; then
    summary "✅ $worker : revenu en arrière, la version répond."
  else
    summary "⚠️ $worker : revenu en arrière, mais cette version ne répond pas correctement non plus."
    return 1
  fi
}

maintenance-on() {
  local env="$1" worker="$2" url="$3" current new
  current=$(bash "$R" active "$worker")
  if grep -q '· tag maintenance ·' <<<"$(bash "$R" describe "$worker" "$current")"; then
    summary "$worker : la page de maintenance est déjà en ligne."; return 0
  fi
  # shellcheck disable=SC2046
  new=$(bash "$R" upload "$worker" maintenance --config "$(dirname "$R")/../../maintenance/wrangler.jsonc" $(envflag "$env"))
  bash "$R" deploy "$worker" "page de maintenance" "$new@100"
  bash "$R" check "$worker" "$new" "$url" - /=503 /login=503
  summary "🛠️ $worker : page de maintenance en ligne. Pour l'enlever : action maintenance-off."
}

maintenance-off() {
  local worker="$1" url="$2" current
  current=$(bash "$R" active "$worker")
  if ! grep -q '· tag maintenance ·' <<<"$(bash "$R" describe "$worker" "$current")"; then
    summary "$worker : pas de page de maintenance en ligne."; return 0
  fi
  back web "$worker" "$url"
}

cmd="${1:?command}"; shift
"$cmd" "$@"
