#!/bin/sh
# The steps of a deployment, the same for every pipeline tool. The templates in ci/gitlab, ci/azure-devops and
# ci/jenkins fetch the app at a pinned version and call this script:
#
#   steps.sh plan       what is deployed: HEAD and BASE (files in Git), or SELECTION (objects of the sandbox)
#                       MERGED=yes on the main branch, and BEFORE: the commit that branch was on before this push
#                       PREVIOUS=<ticket> and STAGE=<name>: the same change for the next tenant of the path in policy.json, once
#                       it was deployed and verified in the one before
#   steps.sh approve    records APPROVER (several: one on each line) and says how many approvals are still needed
#   steps.sh wait       with APPROVE_IN=app: waits until the deployment is approved in the app, for ISCDM_APP_WAIT minutes (60)
#   steps.sh deploy     deploys as DEPLOYER, waits when SailPoint's allowance is used up, verifies, writes the report
#   steps.sh rollback   rolls back as DEPLOYER, with REASON; what it created is deleted too, unless DELETE_ADDED=false.
#                       ROLL_BACK_ONLY="ROLE::Acme Finance, WORKFLOW::Acme Joiner" takes back only these; the rest stays deployed.
#                       It stops when somebody changed one of its objects since; UNDO_LATER=true undoes that too
#
# From the tool: TICKET, TITLE, AUTHOR, ISC_DST_TENANT, ISC_DST_CLIENT_ID, ISC_DST_CLIENT_SECRET, ISCDM_SECRETS_KEY,
# ISC_SRC_* for objects of the sandbox, and ISCDM_SECRET_<NAME> for secrets the files name.
# ISCDM_SECRETS_JSON instead of many single secrets: a JSON object of ISCDM_SECRET_<NAME> and values.
# ISCDM_PROPERTIES=prod when several config/*.target.properties are there and none is named after the stage or tenant.
# EXCEPTION="reason" deploys without values the stage asks for, and the plan shows the reason. For files in Git it can also be a
# line of the commit or merge message: "Exception: the reason".
# NOTES: what you say about the points that need attention. The plan shows each with a code; the note is a line
# "Note 1a2b3c4d: your note" in NOTES or in a commit message. The approvers read it. Without a note the plan is refused and names
# the point, unless "approval_levels": { "check": false } stands in policy.json.
# REPLACE_SECRETS=yes also replaces secrets the target already has.
# ISCDM_APP_URL and ISCDM_APP_KEY show the deployment in the app too. With APPROVE_IN=app it is approved there, and
# deploy asks the app once more before it writes anything.
# REVIEWERS: who approved the pull request, one on each line: that is level 1, where there is more than one level of approval. Left out,
# level 1 is asked for like the others. With APPROVE_IN=app that is in the app, unless it is told under Settings, Pipelines, that every
# change of this pipeline is reviewed.
# Exit codes are the app's: 0 done, 1 refused or the plan needs fixing, 3 the check after the deploy failed, 75 try again later.
set -eu

HERE=$(cd "$(dirname "$0")/.." && pwd)
RUNS=${RUNS:-runs}
export ISCDM_DATA_DIR="${ISCDM_DATA_DIR:-$RUNS}"
iscdm() { node "$HERE/dist/cli.js" "$@"; }
stop() { echo "$1" >&2; exit 1; }
need() { eval "v=\${$1:-}"; [ -n "$v" ] || stop "$1 is not set."; }

# The run's records to the app, where one is named. Only a deployment that is approved there can't go on without it.
tell() {
  [ -n "${ISCDM_APP_URL:-}" ] || { [ "${APPROVE_IN:-}" != app ] || stop "APPROVE_IN is app, but ISCDM_APP_URL is not set."; return 0; }
  iscdm send --run "$RUN" --people "$RUNS/people.txt" --reviewers "$RUNS/reviewers.txt" --repository "${REPOSITORY:-}" --approve-in "${APPROVE_IN:-pipeline}" ${2:+--doing "$2"} && return 0
  [ "${APPROVE_IN:-}" = app ] && [ "$1" = plan ] && stop "The app doesn't have the plan, so nobody can approve it there. Run this again once the app answers."
  echo "WARNING: this is missing in the app. The pipeline goes on without it."
}

# Level 1 of several is the review of the pull request, where the tool says who gave it. In the app, the app does this.
reviewed() {
  [ "${APPROVE_IN:-}" != app ] && [ -s "$RUNS/reviewers.txt" ] && [ -f "$RUN/plan.json" ] || return 0
  while IFS= read -r one; do
    [ -n "$one" ] || continue
    ! grep -qixF "$one" "$RUNS/wrote.txt" 2>/dev/null || continue
    iscdm approve --run "$RUN" --approver "$one" --pull-request < /dev/null
  done < "$RUNS/reviewers.txt"
}

need TICKET
case "$TICKET" in *[!A-Za-z0-9._-]*) stop "TICKET may hold letters, digits, dots, dashes and underscores only.";; esac
RUN="$RUNS/$TICKET"
# The rules the plan was made with go along with it: a later job may have no copy of the repository, or a newer one.
if { [ "${1:-}" != plan ] || [ -n "${PREVIOUS:-}" ]; } && [ -f "$RUNS/policy.json" ]; then export ISCDM_POLICY="$RUNS/policy.json"; fi

case "${1:-}" in
  plan)
    need AUTHOR
    # What the check on a pull request shows must open in the deploy, which may run on another machine.
    need ISCDM_SECRETS_KEY
    mkdir -p "$RUNS"
    # Who approved the pull request: that is level 1. The next tenant keeps it.
    [ -n "${PREVIOUS:-}" ] || { rm -f "$RUNS/reviewers.txt"; printf '%s\n' "${NOTES:-}" > "$RUNS/notes.txt"; }
    [ -f "$RUNS/notes.txt" ] || : > "$RUNS/notes.txt"
    [ -z "${REVIEWERS:-}" ] || printf '%s\n' "$REVIEWERS" > "$RUNS/reviewers.txt"
    if [ -n "${PREVIOUS:-}" ]; then
      need STAGE
      [ -f "$RUNS/$PREVIOUS/plan.json" ] || { echo "Nothing was planned before, so there is nothing to take on."; exit 0; }
      [ -n "${EXCEPTION:-}" ] || EXCEPTION=$(cat "$RUNS/exception" 2>/dev/null || true)
      set -- --previous "$RUNS/$PREVIOUS" --stage "$STAGE" --run "$RUN" --ticket "$TICKET" --title "${TITLE:-$TICKET}" --author "$AUTHOR" --notes "$RUNS/notes.txt"
      [ -z "$EXCEPTION" ] || set -- "$@" --exception "$EXCEPTION"
      [ -f "$RUNS/owners.json" ] && set -- "$@" --owners "$RUNS/owners.json"
      rc=0; iscdm plan "$@" || rc=$?
      [ "$rc" -ne 0 ] || reviewed
      [ ! -f "$RUN/plan.json" ] || tell plan
      exit "$rc"
    fi
    if [ -n "${HEAD:-}" ]; then
      need BASE
      git -c core.quotePath=false diff --name-only "$BASE" "$HEAD" -- config > "$RUNS/changed.txt"
      git rev-parse "$HEAD" > "$RUNS/commit"
      [ -s "$RUNS/changed.txt" ] || { echo "Nothing under config/ changed between $BASE and $HEAD, so there is nothing to deploy."; exit 0; }
      # Everyone who wrote part of it: none of them may approve it.
      git log --format='%ae%n%ce%n%an' "$BASE..$HEAD" | sort -u > "$RUNS/wrote.txt"
      git log --format='%ae%x09%an%n%ce%x09%cn' "$BASE..$HEAD" | sort -u > "$RUNS/people.txt"
      # The rules come from the branch that is deployed, so a change can't loosen them for itself.
      # After a merge that is the branch as it was just before it, with the rules merged since the last deployment: BEFORE when the
      # tool knows it, or else the first parent of a merge commit. Only when one of those merges also changed config/ do the older
      # rules stay, so that it can't have brought its own.
      RULES="$BASE"; at=""
      if [ "${MERGED:-}" = yes ]; then
        if [ -n "${BEFORE:-}" ] && [ "$BEFORE" != "$(git rev-parse "$HEAD")" ] && git merge-base --is-ancestor "$BEFORE" "$HEAD" 2>/dev/null; then at="$BEFORE"
        elif git rev-parse -q --verify "$HEAD^2" > /dev/null; then at=$(git rev-parse "$HEAD^1"); fi
      fi
      if [ -n "$at" ] && git merge-base --is-ancestor "$BASE" "$at" 2>/dev/null; then
        RULES="$at"
        for c in $(git rev-list --first-parent "$BASE..$at" -- policy.json); do
          git diff --quiet "$c^1" "$c" -- config || RULES="$BASE"
        done
      fi
      git show "$RULES:policy.json" > policy.json 2>/dev/null || stop "There is no policy.json on $RULES. See ci/github/README.md."
      git diff --quiet "$RULES" "$HEAD" -- policy.json 2>/dev/null || echo "NOTE: policy.json changed as well. Its new rules and values count from the next deployment on, so a change can't loosen the rules for itself. A value this change needs belongs in config/<tenant>.target.properties."
      [ -n "${EXCEPTION:-}" ] || EXCEPTION=$(git log --format=%B "$BASE..$HEAD" | tr -d '\r' | sed -n 's/^Exception: *//p' | head -1)
      git log --format=%B "$BASE..$HEAD" >> "$RUNS/notes.txt"
      # Values as they were, so that only the objects whose values changed are planned.
      rm -rf "$RUNS/before"; mkdir -p "$RUNS/before"
      git ls-tree --name-only "$BASE" config/ | grep -E '/values\.csv$|\.properties$' | while IFS= read -r f; do git show "$BASE:$f" > "$RUNS/before/${f##*/}"; done || true
      iscdm bundle --folder config --before "$RUNS/before" --changed "$RUNS/changed.txt" --commit "$HEAD" ${REPLACE_SECRETS:+--replace-secrets} --ref "${REF:-$TICKET}" ${REPOSITORY:+--repository "$REPOSITORY"} --out "$RUNS/bundle.json"
    else
      need SELECTION
      iscdm export --prefix ISC_SRC --select "$SELECTION" --out "$RUNS/bundle.json"
    fi
    rm -f "$RUNS/policy.json"; [ ! -f policy.json ] || cp policy.json "$RUNS/policy.json"
    set -- --bundle "$RUNS/bundle.json" --run "$RUN" --ticket "$TICKET" --title "${TITLE:-$TICKET}" --author "$AUTHOR" --notes "$RUNS/notes.txt"
    [ -n "${EXCEPTION:-}" ] && set -- "$@" --exception "$EXCEPTION"
    printf '%s' "${EXCEPTION:-}" > "$RUNS/exception"
    [ -f owners.json ] && cp owners.json "$RUNS/owners.json" && set -- "$@" --owners owners.json
    [ -n "${CANARIES:-}" ] && [ -f "$CANARIES" ] && set -- "$@" --canaries "$CANARIES"
    rc=0; iscdm plan "$@" || rc=$?
    [ "$rc" -ne 0 ] || reviewed
    # The bundle is in the run folder too, sealed. This copy is not, and it must not be kept.
    rm -f "$RUNS/bundle.json"
    [ ! -f "$RUN/plan.json" ] || tell plan
    exit "$rc"
    ;;
  approve)
    [ "${APPROVE_IN:-}" != app ] || { echo "This deployment is approved in the app, not here."; exit 0; }
    need APPROVER
    [ -f "$RUN/plan.json" ] || { echo "Nothing was planned, so there is nothing to approve."; exit 0; }
    # One person on each line. All are checked before the first is recorded.
    printf '%s\n' "$APPROVER" | while IFS= read -r one; do
      [ -n "$one" ] && [ -f "$RUNS/wrote.txt" ] || continue
      for who in "$one" "${APPROVER_EMAIL:-$one}"; do
        # The tool may know a person by an address, by the part before the @, or by name.
        if awk -v who="$who" 'BEGIN { who = tolower(who) } { line = tolower($0); part = line; sub(/@.*/, "", part); if (line == who || part == who) found = 1 } END { exit !found }' "$RUNS/wrote.txt"; then
          stop "$one wrote part of this change, so somebody else has to approve it."
        fi
      done
    done
    printf '%s\n' "$APPROVER" | while IFS= read -r one; do
      [ -z "$one" ] || iscdm approve --run "$RUN" --approver "$one" --comment "${COMMENT:-Approved in the pipeline}" --left "$RUNS/approvals-left" < /dev/null
    done
    tell approve
    ;;
  wait)
    need DEPLOYER
    [ -f "$RUN/plan.json" ] || { echo "Nothing was planned, so there is nothing to wait for."; exit 0; }
    iscdm app-approvals --run "$RUN" --deployer "$DEPLOYER" --wait "${ISCDM_APP_WAIT:-60}"
    ;;
  deploy)
    need DEPLOYER
    [ -f "$RUN/plan.json" ] || { echo "Nothing was planned, so there is nothing to deploy."; exit 0; }
    # A rollback of these files means this one.
    echo "$TICKET" > "$RUNS/last"
    [ "${APPROVE_IN:-}" != app ] || iscdm app-approvals --run "$RUN" --deployer "$DEPLOYER" || exit 1
    tell start deploying
    # 75: SailPoint's allowance is used up for now and nothing more was written. Tried again, twice at most.
    tries=${TRIES:-3}; n=1; rc=0
    while :; do
      rc=0; iscdm apply --run "$RUN" --actor "$DEPLOYER" || rc=$?
      [ "$rc" -eq 75 ] && [ "$n" -lt "$tries" ] || break
      n=$((n + 1)); echo "Waiting ${WAIT:-600} seconds for SailPoint's allowance."; sleep "${WAIT:-600}"
    done
    if [ "$rc" -eq 0 ]; then iscdm verify --run "$RUN" --actor "$DEPLOYER" || rc=$?; fi
    iscdm report --run "$RUN" || true
    tell done
    exit "$rc"
    ;;
  rollback)
    need DEPLOYER; need REASON
    set -- --run "$RUN" --actor "$DEPLOYER" --reason "$REASON"
    [ "${DELETE_ADDED:-true}" = true ] && set -- "$@" --delete-added
    [ "${UNDO_LATER:-false}" = true ] && set -- "$@" --undo-later
    [ -z "${ROLL_BACK_ONLY:-}" ] || set -- "$@" --only "$ROLL_BACK_ONLY"
    tell start 'rolling back'
    # 75: SailPoint takes no more deletes for now. The rest is tried again, twice at most.
    tries=${TRIES:-3}; n=1; rc=0
    while :; do
      rc=0; iscdm rollback "$@" || rc=$?
      [ "$rc" -eq 75 ] && [ "$n" -lt "$tries" ] || break
      n=$((n + 1)); echo "Waiting ${WAIT:-600} seconds for SailPoint's allowance."; sleep "${WAIT:-600}"
    done
    iscdm report --run "$RUN" || true
    tell done
    exit "$rc"
    ;;
  *) stop "Use: steps.sh plan | approve | wait | deploy | rollback" ;;
esac
