#!/bin/bash
# Runs ci/gitlab/.gitlab-ci.yml job by job with gitlab-ci-local, which reads the file by GitLab's own rules, against two
# simulated tenants. NO_IMAGE=yes runs the jobs on this computer instead of in the image the file names.
set -euo pipefail
cd "$(dirname "$0")/../.."
APP=$PWD; W=$(mktemp -d); trap 'kill $TENANTS 2>/dev/null || true' EXIT
node test/pipelines/tenants.js & TENANTS=$!
for i in $(seq 30); do ADDR=$(curl -fs http://127.0.0.1:18090/ || true); [ -n "$ADDR" ] && break; sleep 1; done
SRC=$(node -pe "($ADDR).src"); DST=$(node -pe "($ADDR).dst"); PRD=$(node -pe "($ADDR).prd")
git clone --quiet --bare "$APP" "$W/app.git"; git -C "$W/app.git" tag -f under-test "$(git rev-parse HEAD)" >/dev/null
# Inside the image the job runs as root, and git reads only a repository of its own user.
[ -n "${NO_IMAGE:-}" ] || sudo chown -R root:root "$W/app.git"
mkdir "$W/p"; cd "$W/p"; git init --quiet -b main; git config user.name 'Avery Acme'; git config user.email author@acme.example; git config commit.gpgsign false
cp "$APP/ci/gitlab/.gitlab-ci.yml" .; [ -z "${NO_IMAGE:-}" ] || sed -i '/^  image:/d' .gitlab-ci.yml
echo '{"checks":{"verify_wait_seconds":0},"extras":{"features":{"git_deploy":true}}}' > policy.json
echo 'TRANSFORM::Acme Sandbox' > select.txt; printf '.gitlab-ci-local/\nruns/\n.iscdm/\n' > .gitignore
git add .; git commit --quiet -m start; mkdir -p config/transform
echo '{"type":"TRANSFORM","name":"Acme Git","object":{"name":"Acme Git","type":"static","attributes":{"value":"one"}}}' > 'config/transform/Acme Git.json'
git add .; git commit --quiet -m 'A transform'
git remote add origin https://gitlab.com/acme/isc-config.git; git update-ref refs/remotes/origin/main HEAD~1; git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main

export GCL_IGNORE_PREDEFINED_VARS=CI_PIPELINE_SOURCE,CI_DEFAULT_BRANCH,GITLAB_USER_LOGIN,GITLAB_USER_EMAIL
LOCAL=${LOCAL_RUNNER:-npx --yes gitlab-ci-local@4.79.1}
# job  person  expected exit  [NAME=value ...]
job() {
  local j=$1 who=$2 want=$3; shift 3; local more=(); for v in "$@"; do more+=(--variable "$v"); done
  local rc=0
  local how=(--network host --volume "$W/app.git:$W/app.git"); [ -z "${NO_IMAGE:-}" ] || how=(--shell-executor-no-image)
  $LOCAL "$j" "${how[@]}" --variable "APP_REPOSITORY=file://$W/app.git" --variable APP_VERSION=under-test --variable ISC_SRC_TENANT=acme-sb --variable "ISC_SRC_BASE_URL=$SRC" \
    --variable ISC_SRC_CLIENT_ID=x --variable ISC_SRC_CLIENT_SECRET=y --variable ISC_DST_TENANT=acme --variable "ISC_DST_BASE_URL=$DST" --variable ISC_DST_CLIENT_ID=x --variable ISC_DST_CLIENT_SECRET=y \
    --variable ISCDM_SECRETS_KEY=BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc= --variable CI_DEFAULT_BRANCH=main --variable "GITLAB_USER_LOGIN=$who" --variable "GITLAB_USER_EMAIL=$who@acme.example" "${more[@]}" > "$W/$j.log" 2>&1 || rc=$?
  if { [ "$want" = 0 ] && [ $rc -ne 0 ]; } || { [ "$want" != 0 ] && [ $rc -eq 0 ]; }; then tail -40 "$W/$j.log"; echo "$j by $who ended with $rc, not $want"; exit 1; fi
  echo "ok: $j by $who"
}
holds() { local now; now=$(curl -fs http://127.0.0.1:18090/objects); [ "$now" = "$1" ] || { echo "The target holds $now, not $1"; exit 1; }; }

job plan author 0 CI_PIPELINE_SOURCE=push
job approve author 1 CI_PIPELINE_SOURCE=push; grep -q 'wrote part of this change' "$W/approve.log" || { tail -30 "$W/approve.log"; exit 1; }
holds '[]'
job plan author 0 CI_PIPELINE_SOURCE=push
job approve approver 0 CI_PIPELINE_SOURCE=push
job deploy deployer 0 CI_PIPELINE_SOURCE=push
holds '["TRANSFORM::Acme Git"]'
echo 'GitLab: plan, approval, its refusal and deploy work.'

# Two approvals, and an exception in the merge message: one job for each, and the deploy takes what the last one passed on.
sed -i 's/APPROVALS: "1"/APPROVALS: "2"/' .gitlab-ci.yml; sed -i 's/{"checks"/{"min_approvals":2,"checks"/' policy.json; git commit --quiet -am 'Two approvals'
sed -i 's/"one"/"two"/' 'config/transform/Acme Git.json'; git commit --quiet -am 'Another value'
git update-ref refs/remotes/origin/main HEAD~1
job plan author 0 CI_PIPELINE_SOURCE=push
job approve approver 0 CI_PIPELINE_SOURCE=push
job approve-2 second 0 CI_PIPELINE_SOURCE=push
job deploy deployer 0 CI_PIPELINE_SOURCE=push
$LOCAL --list --variable CI_PIPELINE_SOURCE=push --variable CI_DEFAULT_BRANCH=main > "$W/list"; ! grep -q '^approve-3' "$W/list" || { cat "$W/list"; exit 1; }
$LOCAL --list --variable CI_PIPELINE_SOURCE=push --variable CI_DEFAULT_BRANCH=main --variable "CI_COMMIT_MESSAGE=$(printf 'Another value\n\nException: the owner sends it on Monday')" > "$W/list"; grep -q '^approve-3' "$W/list" || { cat "$W/list"; exit 1; }
echo 'GitLab: two approvals work, and an exception asks for a third.'
$LOCAL --list --variable CI_PIPELINE_SOURCE=push --variable CI_DEFAULT_BRANCH=main --variable APPROVE_IN=app > "$W/list"; grep -q '^deploy' "$W/list" && grep -q '^wait' "$W/list" && ! grep -q '^approve' "$W/list" || { cat "$W/list"; exit 1; }
echo 'GitLab: approved in the app, there is no approve job here.'

# Test, then production, and several commits merged without a merge commit.
sed -i 's/APPROVALS: "2"/APPROVALS: "1"/' .gitlab-ci.yml
echo '{"checks":{"verify_wait_seconds":0},"stages":[{"name":"test","target_prefix":"ISC_DST"},{"name":"production","target_prefix":"ISC_PRD","requires_previous":true}],"extras":{"features":{"git_deploy":true}}}' > policy.json; git commit --quiet -am 'Two tenants'
before=$(git rev-parse HEAD)
for n in First Second; do echo "{\"type\":\"TRANSFORM\",\"name\":\"Acme $n\",\"object\":{\"name\":\"Acme $n\",\"type\":\"upper\"}}" > "config/transform/Acme $n.json"; git add .; git commit --quiet -m "$n"; done
git update-ref refs/remotes/origin/main HEAD~1
two=(CI_PIPELINE_SOURCE=push NEXT_STAGE=production CI_COMMIT_BEFORE_SHA=$before ISC_PRD_TENANT=acme-prod "ISC_PRD_BASE_URL=$PRD" ISC_PRD_CLIENT_ID=x ISC_PRD_CLIENT_SECRET=y)
job plan author 0 "${two[@]}"; job approve approver 0 "${two[@]}"; job deploy deployer 0 "${two[@]}"
job plan-next author 0 "${two[@]}"
job approve-next approver 0 "${two[@]}"; job deploy-next deployer 0 "${two[@]}"
now=$(curl -fs http://127.0.0.1:18090/second); [ "$now" = '["TRANSFORM::Acme First","TRANSFORM::Acme Second"]' ] || { grep -hE '> ' "$W/deploy.log" "$W/plan-next.log" | grep -v "npm\|git switch" | tail -60; echo "The second tenant holds $now"; exit 1; }
echo 'GitLab: both commits of one push reach the second tenant, after an approval of its own.'
