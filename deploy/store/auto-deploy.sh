#!/usr/bin/env bash
# Puts every push to main on the real system by itself (ADR-0204): a round every minute as the
# checkout owner's timer (install-auto-deploy-timer.sh). Nobody waits for CI or says «yes»:
#
#   - nothing new on origin/main                      → nothing
#   - only what no image is built from (docs/, *.md, .claude/, .github/, tools/, ci/, the tests,
#     the staff app's sources: outside_system, ADR-0215) → the checkout moves, nothing is rebuilt
#   - only the office's pages (apps/web) or the staff app's screens (apps/mobile, whose browser copy
#     the web image serves under /m/, ADR-0301) → only the web image and its door (about a minute)
#   - anything else, a new migration included         → setup.sh at once (it still refuses a commit
#                                                        CI has already found red), then the edge;
#                                                        nothing waits for CI (ADR-0206)
#   - the till server is rebuilt only when what it is built from changed (the api, packages, the
#     kiosk's pos.html and src/pos, deploy/edge): otherwise the tills do not pause
#
# After an update made while CI was still running, the next rounds look at CI's answer: red →
# rollback.sh to the version before. rollback.sh refuses when a migration stands between them: then the
# red version stays until a fix is pushed, and the log says so (the owner's choice, ADR-0206).
# Each update writes a log with the time of every line, so the slow step can be seen.
# The last step of every round that built, after its result is written (and also of one that
# failed), removes the images it replaced and the build cache above its limit (housekeeping.sh,
# ADR-0211): the disk does not grow with the number of updates. Not between the centre's build and
# the till server's: the edge is built from the centre's fresh layers.
#
#   bash deploy/store/auto-deploy.sh            one round (what the timer runs)
#   bash deploy/store/auto-deploy.sh --check    what a round would do now, without doing it
#
# Logs: $DEPLOY_STATE/auto-deploy.log (one line per decision), $DEPLOY_STATE/runs/<sha>.log.
# Stop it:  systemctl --user disable --now bto-auto-deploy.timer
set -euo pipefail

# --- what a round decides, from the changed files and CI's word (auto-deploy.test.sh) ----------

# True when no image is built from the file and no deploy script runs it: a change of it alone moves
# the checkout and rebuilds nothing (ADR-0205, ADR-0215). Checked against the build configs:
#   - docs/, .claude/, .github/, tools/, ci/: outside the build context (.dockerignore).
#   - apps/api/test/: the api's build compiles src/ only and its image holds dist/ only ("files").
#   - apps/api/src/**/*.spec.ts: excluded by apps/api/tsconfig.build.json. Not .test.ts or
#     .int-spec.ts there: that build would compile them.
#   - packages/{shared,fin-contract,api-client}/src/**/*.test.ts: excluded by their build configs
#     (api-client has no build); nothing imports them.
#   - apps/web/src/**/*.test.ts(x): Vite bundles only what index.html and pos.html import.
#   - deploy/**/*.test.sh: no deploy script runs one.
#   - apps/mobile/**/*.test.{ts,tsx,mjs}, apps/mobile/plugins/: the APK's tests and Android build plugins;
#     the browser copy (ADR-0301) bundles only what the app's screens import. The rest of
#     apps/mobile is the web image's (its /m/ copy); its package.json and tsconfig files stay a
#     whole update (the lockfile, and to be safe).
# Every package.json, tsconfig, Dockerfile and anything else is part of the system.
outside_system() {
  case "$1" in
    docs/* | .claude/* | .github/* | *.md | tools/* | ci/*) return 0 ;;
    */package.json | */tsconfig*.json | */Dockerfile) return 1 ;;
    apps/api/test/* | apps/api/src/*.spec.ts) return 0 ;;
    packages/shared/src/*.test.ts | packages/fin-contract/src/*.test.ts) return 0 ;;
    packages/api-client/src/*.test.ts) return 0 ;;
    apps/web/src/*.test.ts | apps/web/src/*.test.tsx) return 0 ;;
    deploy/*.test.sh) return 0 ;;
    apps/mobile/*.test.ts | apps/mobile/*.test.tsx | apps/mobile/*.test.mjs) return 0 ;;
    apps/mobile/plugins/*) return 0 ;;
  esac
  return 1
}

# Prints one of: none, docs, web, deploy, refuse.
#   $1: CI's verdict on the target (success, failure, pending, cancelled, unknown); then the changed
#   files. Only a verdict already red holds code back; a migration does not wait for CI (ADR-0206).
# `web`: only the office's pages (or the staff app's, its /m/ copy) changed, so only the web image is built and only its door
# restarts (setup.sh --only-web: about a minute instead of four or five); the api is left running.
plan_update() {
  local verdict=$1
  shift
  [ "$#" -gt 0 ] || { echo none; return 0; }
  local file code=no other=no
  for file in "$@"; do
    if outside_system "$file"; then continue; fi
    case "$file" in
      apps/web/Dockerfile | apps/web/package.json) code=yes; other=yes ;;
      apps/mobile/package.json | apps/mobile/tsconfig*.json) code=yes; other=yes ;;
      apps/web/* | apps/mobile/*) code=yes ;;
      *) code=yes; other=yes ;;
    esac
  done
  if [ "$code" = no ]; then echo docs; return 0; fi
  if [ "$verdict" = failure ]; then echo refuse; return 0; fi
  if [ "$other" = no ]; then echo web; return 0; fi
  echo deploy
}

# Prints yes when the till server (deploy/edge) is built from something that changed: its api is
# the api image and its kiosk the web's pos.html. Only then does an update pause the tills. The
# kiosk shares the web's styles (index.css), components and lib with the office, so only the
# office's own screens (features, app, main.tsx, index.html) leave the tills alone (2026-12-04:
# a kiosk fix in index.css went to the office and never reached the tills).
needs_edge() {
  local file
  for file in "$@"; do
    if outside_system "$file"; then continue; fi
    case "$file" in
      apps/web/src/features/* | apps/web/src/app/* | apps/web/src/main.tsx | apps/web/index.html) ;;
      # The staff app's browser copy: the kiosk's image is built without it (STAFF_WEB=0); its
      # package.json still changes the lockfile every image installs from.
      apps/mobile/package.json) echo yes; return 0 ;;
      apps/mobile/*) ;;
      *) echo yes; return 0 ;;
    esac
  done
  echo no
}

# Of the files between the version the api runs and the checkout, prints those a pages-only update
# leaves unbuilt (everything but the office's pages and what is outside the system). After a rollback the checkout
# stays on the code CI refused while the api runs an older one, and a pages-only push after it
# would otherwise move the checkout on with that code never built (owner 2026-11-17).
left_behind() {
  local file
  for file in "$@"; do
    if outside_system "$file"; then continue; fi
    case "$file" in
      apps/web/Dockerfile | apps/web/package.json) printf '%s\n' "$file" ;;
      apps/mobile/package.json | apps/mobile/tsconfig*.json) printf '%s\n' "$file" ;;
      apps/web/* | apps/mobile/*) ;;
      *) printf '%s\n' "$file" ;;
    esac
  done
}

# The office's words (mn.json) are read by the api and the till server too, but only by keys
# their own code names. When a change only ADDS words, no running process can be missing one it
# uses: a new word is used only by new code, and new code of the api is a change of its own that
# makes a whole update anyway. Such a change of mn.json alone is then no reason to rebuild the api
# and pause the tills (2026-12-16: nearly every screen change adds its words, and each of those
# took the 6-7 minute whole update instead of the web's one minute). A changed or removed word,
# or anything that cannot be read, still makes a whole update.
I18N_FILE=packages/shared/i18n/mn.json

# True when every word of <from>'s mn.json is in <to>'s, unchanged (new words may be added).
i18n_adds_only() {
  command -v python3 >/dev/null 2>&1 || return 1
  local dir rc=1
  dir=$(mktemp -d) || return 1
  if git show "$1:$I18N_FILE" >"$dir/old.json" 2>/dev/null &&
    git show "$2:$I18N_FILE" >"$dir/new.json" 2>/dev/null; then
    python3 -I - "$dir/old.json" "$dir/new.json" 2>/dev/null <<'PY' && rc=0
import json, sys
def kept(old, new):
    if isinstance(old, dict):
        return isinstance(new, dict) and all(k in new and kept(v, new[k]) for k, v in old.items())
    return old == new and type(old) is type(new)
with open(sys.argv[1], encoding="utf-8") as f: old = json.load(f)
with open(sys.argv[2], encoding="utf-8") as f: new = json.load(f)
sys.exit(0 if kept(old, new) else 1)
PY
  fi
  rm -rf "$dir"
  return "$rc"
}

# The version the running api answers with (/health), or nothing when it does not answer.
api_version() {
  curl -fsS --max-time 5 http://127.0.0.1/health 2>/dev/null |
    sed -n 's/.*"version":"\([0-9a-f]\{7,40\}\)".*/\1/p' || true
}

# True when the centre answers «ok» within a minute (an api just started needs a few seconds).
centre_answers() {
  local tries=0
  while [ "$tries" -lt 12 ]; do
    if curl -fsS --max-time 5 http://127.0.0.1/health 2>/dev/null | grep -q '"status":"ok"'; then
      return 0
    fi
    tries=$((tries + 1))
    sleep 5
  done
  return 1
}

if [ "${1:-}" = "--source-only" ]; then return 0 2>/dev/null || exit 0; fi

# The round moves this checkout, this file included, while it runs: bash reads a script as it goes,
# so the whole round is one block, read to its end before the first line of it runs.
{

# --- one round -----------------------------------------------------------------------------------

CHECK=no
case "${1:-}" in
  "") ;;
  --check) CHECK=yes ;;
  *)
    echo "Танигдаагүй сонголт: $1 (зөвхөн --check)" >&2
    exit 64
    ;;
esac

cd "$(dirname "$0")/../.."
COMPOSE_FILE=deploy/store/docker-compose.store.yml
ENV_FILE=deploy/store/.env
DOCKER=(docker)
COMPOSE=("${DOCKER[@]}" compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE")
# shellcheck source=deploy/store/deploy-lib.sh
. "$(dirname "$0")/deploy-lib.sh"
mkdir -p "$DEPLOY_STATE/runs"
LOG="$DEPLOY_STATE/auto-deploy.log"

say() {
  local line
  line="$(date '+%F %T') $*"
  echo "$line"
  [ "$CHECK" = yes ] || echo "$line" >>"$LOG"
}
# A decision that repeats every round (refuse, a dirty checkout) is written once per target.
say_once() {
  local key=$1
  shift
  if [ "$(cat "$DEPLOY_STATE/auto-noted" 2>/dev/null)" != "$key" ]; then
    say "$@"
    [ "$CHECK" = yes ] || printf '%s\n' "$key" >"$DEPLOY_STATE/auto-noted"
  elif [ "$CHECK" = yes ]; then
    say "$@"
  fi
}

# One round at a time: an update outlasts the minute.
exec 9>"$DEPLOY_STATE/auto-deploy.lock"
if ! flock -n 9; then
  [ "$CHECK" = yes ] && echo "Шинэчлэлт яг одоо явж байна."
  exit 0
fi

# CI's late answer on an update made before it came (see the head of this file).
follow_ci() {
  local watched verdict now
  watched=$(cat "$DEPLOY_STATE/auto-ci-watch" 2>/dev/null || true)
  [ -n "$watched" ] || return 0
  verdict=$(ci_verdict "$watched")
  case "$verdict" in
    success)
      say "CI ногоон: ${watched:0:8}"
      [ "$CHECK" = yes ] || rm -f "$DEPLOY_STATE/auto-ci-watch"
      ;;
    cancelled)
      # A newer push stopped this run; that push's own run is the one to follow.
      say "CI ${watched:0:8}-ийг шинэ push-ийн улмаас зогсоосон: буцаахгүй"
      [ "$CHECK" = yes ] || rm -f "$DEPLOY_STATE/auto-ci-watch"
      ;;
    failure)
      now=$(deployed_version)
      if [ "$CHECK" = yes ]; then
        say "CI улаан: ${watched:0:8}; ажиллаж буй ${now:-?} бол буцаана"
        return 0
      fi
      rm -f "$DEPLOY_STATE/auto-ci-watch"
      if [ "$now" != "${watched:0:8}" ]; then
        say "CI улаан: ${watched:0:8}, гэхдээ одоо ${now:-?} ажиллаж байгаа тул буцаахгүй"
      elif bash deploy/store/rollback.sh >>"$DEPLOY_STATE/runs/${watched:0:8}.log" 2>&1; then
        say "CI улаан: ${watched:0:8} → өмнөх хувилбар руу буцаалаа ($(deployed_version))"
      else
        say "CI улаан: ${watched:0:8}, БУЦААЖ ЧАДСАНГҮЙ (migration эсвэл өмнөх image алга), засвар push хийтэл энэ хувилбар ажиллана: runs/${watched:0:8}.log"
      fi
      ;;
  esac
}
follow_ci

timeout 60 git fetch -q origin main || {
  say_once "fetch" "GitHub-ээс татаж чадсангүй; дараагийн минутад дахин оролдоно"
  exit 0
}
HEAD_SHA=$(git rev-parse HEAD)
TARGET=$(git rev-parse origin/main)
[ "$HEAD_SHA" != "$TARGET" ] || exit 0
SHORT=${TARGET:0:8}

if ! git merge-base --is-ancestor HEAD "$TARGET"; then
  say_once "diverged-$SHORT" "ЗОГСЛОО: ~/bto нь origin/main-ээс салбарласан тул $SHORT руу шууд шилжих боломжгүй"
  exit 0
fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  say_once "dirty-$SHORT" "ЗОГСЛОО: ~/bto-д хадгалаагүй өөрчлөлт байна; $SHORT тавигдсангүй (git status)"
  exit 0
fi

mapfile -t CHANGED < <(git diff --name-only HEAD "$TARGET")
# What the checkout holds but the api never ran (a rollback, see left_behind) is built this round.
RUNNING=$(api_version)
if [ -n "$RUNNING" ] && git merge-base --is-ancestor "$RUNNING" HEAD 2>/dev/null; then
  mapfile -t BETWEEN < <(git diff --name-only "$RUNNING" HEAD)
  mapfile -t BEHIND < <(left_behind "${BETWEEN[@]}")
  if [ "${#BEHIND[@]}" -gt 0 ]; then
    mapfile -t CHANGED < <(printf '%s\n' "${CHANGED[@]}" "${BEHIND[@]}" | sed '/^$/d' | sort -u)
  fi
fi
# Words only added to mn.json do not need the api or the tills (see i18n_adds_only). Checked from
# the version the api runs, so words a pages-only update moved past are judged too.
I18N_NOTE=""
if printf '%s\n' "${CHANGED[@]}" | grep -qxF "$I18N_FILE"; then
  I18N_BASE=$HEAD_SHA
  if [ -n "$RUNNING" ] && git merge-base --is-ancestor "$RUNNING" HEAD 2>/dev/null; then I18N_BASE=$RUNNING; fi
  if i18n_adds_only "$I18N_BASE" "$TARGET"; then
    mapfile -t CHANGED < <(printf '%s\n' "${CHANGED[@]}" | grep -vxF "$I18N_FILE" || true)
    I18N_NOTE=", mn.json-д зөвхөн шинэ үг нэмэгдсэн"
  fi
fi
VERDICT=$(ci_verdict "$TARGET")
PLAN=$(plan_update "$VERDICT" "${CHANGED[@]}")
# Only added words changed: nothing to build, but the checkout still moves on.
if [ "$PLAN" = none ]; then PLAN=docs; fi

if [ "$CHECK" = yes ]; then
  say "$SHORT: ${#CHANGED[@]} файл өөрчлөгдсөн$I18N_NOTE, CI $VERDICT → $PLAN"
  exit 0
fi

case "$PLAN" in
  none) exit 0 ;;
  refuse)
    say_once "refuse-$SHORT" "$SHORT: CI улаан тул тавихгүй. Засвар push хийхэд түүнийг тавина"
    exit 0
    ;;
  docs)
    git merge --ff-only -q "$TARGET"
    say "$SHORT: зөвхөн баримт бичиг, тест эсвэл хэрэгсэл өөрчлөгдсөн тул шилжүүлээд, дахин бүтээсэнгүй"
    exit 0
    ;;
esac

# web or deploy
RUN="$DEPLOY_STATE/runs/$SHORT.log"
# An update that failed is said at once, three ways, each on its own and none failing the round
# (2026-11-27: four failed updates went unseen for an hour): the owner's Telegram (watch.sh --say,
# when connected), a red «bto-deploy» status on the commit in GitHub, and a message on the team
# board (ADR-0248) that the brain and the second developer's Codex read. Never a secret: only the
# commit, the step and the run log's last error lines, which are build output.
github_status() {
  command -v gh >/dev/null 2>&1 || return 0
  timeout 30 gh api -X POST "repos/{owner}/{repo}/statuses/$TARGET" -f state="$1" \
    -f context=bto-deploy -f description="$2" >/dev/null 2>&1 || true
}
alarm() {
  local text=$1 why
  why=$(grep -E 'unhealthy|ERROR|[Ee]rror:|ЗОГСЛОО' "$RUN" 2>/dev/null | tail -n 3 | cut -c1-200 || true)
  bash deploy/store/watch.sh --say "🔴 $text${why:+
$why}" >/dev/null 2>&1 || true
  github_status failure "$(printf '%s' "$text" | cut -c1-130)"
  if command -v node >/dev/null 2>&1; then
    timeout 60 node tools/brain/board.mjs say all \
      "bto-deploy: $SHORT NOT LIVE: $text. ${why//$'\n'/ | } (log: ~/.local/state/bto-deploy/runs/$SHORT.log)" \
      --as deploy --state "$DEPLOY_STATE/board" >/dev/null 2>&1 || true
  fi
}
stamp() { while IFS= read -r line; do printf '%s %s\n' "$(date +%T)" "$line"; done; }
# The round's last step (ADR-0211): never fails the round, never counted in its times.
tidy() { timeout 600 bash deploy/store/housekeeping.sh --quiet 2>&1 | stamp >>"$RUN" || true; }
EDGE=$(needs_edge "${CHANGED[@]}")
started=$(date +%s)
say "$SHORT: тавьж эхэллээ ($PLAN, ${#CHANGED[@]} файл$I18N_NOTE, касс: $EDGE, CI $VERDICT)"
git merge --ff-only -q "$TARGET"
SETUP=(bash deploy/store/setup.sh)
if [ "$PLAN" = web ]; then SETUP+=(--only-web); fi
if ! "${SETUP[@]}" 2>&1 | stamp >"$RUN"; then
  # A build that stopped half-way left its cache too.
  failed_after=$(($(date +%s) - started))
  # An update that stopped after the primary api was replaced may leave the centre without an
  # answer (ADR-0298): then the version before is put back at once, without waiting for anyone.
  # rollback.sh refuses when a migration stands between them; then the alarm says the centre is down.
  if ! centre_answers; then
    if bash deploy/store/rollback.sh >>"$RUN" 2>&1 && centre_answers; then
      say "$SHORT: төв систем ТАВИГДСАНГҮЙ ($failed_after сек); өмнөх хувилбар руу автоматаар буцаалаа ($(deployed_version))"
      tidy
      alarm "Шинэчлэл $SHORT тавигдсангүй; төв зогсох шахсан тул өмнөх хувилбар руу автоматаар буцаалаа"
      exit 0
    fi
    tidy
    say "$SHORT: төв систем ТАВИГДСАНГҮЙ, ТӨВ ХАРИУЛАХГҮЙ БАЙНА ($failed_after сек): runs/$SHORT.log"
    alarm "Шинэчлэл $SHORT тавигдсангүй, ТӨВ ХАРИУЛАХГҮЙ БАЙНА, буцааж чадсангүй (migration). Засвар push хийнэ үү"
    exit 0
  fi
  tidy
  say "$SHORT: төв систем ТАВИГДСАНГҮЙ ($failed_after сек): runs/$SHORT.log"
  alarm "Шинэчлэл $SHORT тавигдсангүй ($failed_after сек); өмнөх хувилбар ажиллаж байна"
  exit 0
fi
store_done=$(date +%s)
edge_ok=yes
if [ "$EDGE" = yes ]; then bash deploy/edge/setup.sh 2>&1 | stamp >>"$RUN" || edge_ok=no; fi
finished=$(date +%s)
port=$(grep -E '^STORE_HTTP_PORT=' "$ENV_FILE" | head -n 1 | cut -d= -f2-)
health=$(curl -s --max-time 10 "http://127.0.0.1:${port:-80}/health" || true)
running=$(printf '%s' "$health" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
note="төв $((store_done - started)) сек"
if [ "$EDGE" = yes ]; then note="$note, касс $((finished - store_done)) сек"; fi
if [ "$edge_ok" = no ]; then note="$note, КАССЫН СЕРВЕР АЛДААТАЙ"; fi
# After --only-web the api keeps the version it was built at: then the answer only has to be ok.
if [ "$running" = "$SHORT" ] || { [ "$PLAN" = web ] && printf '%s' "$health" | grep -q '"status":"ok"'; }; then
  say "$SHORT: ажиллаж байна ($note)"
  if [ "$edge_ok" = no ]; then alarm "Шинэчлэл $SHORT: төв ажиллаж байна, КАССЫН СЕРВЕР АЛДААТАЙ"
  else github_status success "live ($note)"; fi
else
  say "$SHORT: тавьсан боловч /health «${running:-хариугүй}» гэж хариулж байна ($note): runs/$SHORT.log"
  alarm "Шинэчлэл $SHORT тавьсан боловч /health «${running:-хариугүй}» гэж хариулж байна"
fi
if [ "$VERDICT" != success ]; then printf '%s\n' "$TARGET" >"$DEPLOY_STATE/auto-ci-watch"; fi
tidy
exit 0
}
