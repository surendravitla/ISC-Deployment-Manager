#!/bin/bash
# Runs ci/jenkins/Jenkinsfile on a real Jenkins server in a container, against two simulated tenants.
set -euo pipefail
cd "$(dirname "$0")/../.."
APP=$PWD; W=$(mktemp -d); trap 'docker logs iscdm-jenkins 2>/dev/null | tail -60 > "$W/jenkins.log" || true; docker rm -f iscdm-jenkins >/dev/null 2>&1 || true; kill $TENANTS 2>/dev/null || true' EXIT
node test/pipelines/tenants.js & TENANTS=$!
for i in $(seq 30); do ADDR=$(curl -fs http://127.0.0.1:18090/ || true); [ -n "$ADDR" ] && break; sleep 1; done
SRC=$(node -pe "($ADDR).src"); DST=$(node -pe "($ADDR).dst"); PRD=$(node -pe "($ADDR).prd")

# The app at this commit, and a configuration repository with the Jenkinsfile.
git clone --quiet --bare "$APP" "$W/app.git"; git -C "$W/app.git" tag -f under-test "$(git rev-parse HEAD)" >/dev/null
mkdir "$W/config"; cd "$W/config"; git init --quiet -b main; git config user.name 'Avery Acme'; git config user.email author@acme.example
cp "$APP/ci/jenkins/Jenkinsfile" .
sed -i "s#APP_REPOSITORY = .*#APP_REPOSITORY = 'file:///work/app.git'#; s#APP_VERSION = .*#APP_VERSION = 'under-test'#; s#// ISC_DST_BASE_URL = .*#ISC_DST_BASE_URL = '$DST'\n    ISC_SRC_BASE_URL = '$SRC'\n    ISC_PRD_TENANT = 'acme-prod'\n    ISC_PRD_BASE_URL = '$PRD'#; s#// \(string(credentialsId: 'isc-prd\)#\1#; s#APPROVERS = .*#APPROVERS = 'approver,second,author'#; s#DEPLOYERS = .*#DEPLOYERS = 'deployer,approver'#" Jenkinsfile
echo '{"checks":{"verify_wait_seconds":0},"extras":{"features":{"git_deploy":true}}}' > policy.json
echo 'TRANSFORM::Acme Sandbox' > select.txt
git add .; git commit --quiet -m start
mkdir -p config/transform
echo '{"type":"TRANSFORM","name":"Acme Git","object":{"name":"Acme Git","type":"static","attributes":{"value":"one"}}}' > 'config/transform/Acme Git.json'
git add .; git commit --quiet -m 'A transform'
cd "$APP"

mkdir -p "$W/init"; cat > "$W/init/setup.groovy" <<'G'
import jenkins.model.*; import hudson.security.*; import hudson.util.Secret; import hudson.plugins.git.*
import com.cloudbees.plugins.credentials.*; import com.cloudbees.plugins.credentials.domains.Domain
import org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl
import org.jenkinsci.plugins.workflow.job.WorkflowJob; import org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition
def j = Jenkins.get()
def realm = new HudsonPrivateSecurityRealm(false)
['author', 'approver', 'second', 'deployer'].each { realm.createAccount(it, it) }
j.setSecurityRealm(realm); def rights = new GlobalMatrixAuthorizationStrategy()
['author', 'approver', 'second', 'deployer'].each { u -> [Jenkins.READ, hudson.model.Item.READ, hudson.model.Item.BUILD].each { rights.add(it, u) } }
j.setAuthorizationStrategy(rights); j.setCrumbIssuer(null)
def store = SystemCredentialsProvider.getInstance().getStore()
['isc-src-client-id': 'x', 'isc-src-client-secret': 'y', 'isc-dst-client-id': 'x', 'isc-dst-client-secret': 'y', 'isc-prd-client-id': 'x', 'isc-prd-client-secret': 'y', 'iscdm-secrets-key': 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc='].each { k, v ->
  store.addCredentials(Domain.global(), new StringCredentialsImpl(CredentialsScope.GLOBAL, k, k, Secret.fromString(v))) }
def job = j.createProject(WorkflowJob, 'isc')
job.setDefinition(new CpsScmFlowDefinition(new GitSCM([new UserRemoteConfig('file:///work/config', null, null, null)], [new BranchSpec('main')], null, null, []), 'Jenkinsfile'))
job.save(); j.save()
G
chmod -R a+rX "$W"
NODE=$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")
docker build --quiet -t iscdm-jenkins-test - <<'D'
FROM jenkins/jenkins:lts-jdk21
USER root
RUN git config --system --add safe.directory '*'
USER jenkins
RUN jenkins-plugin-cli --plugins workflow-aggregator git credentials-binding plain-credentials copyartifact pipeline-rest-api matrix-auth
D
docker run -d --name iscdm-jenkins --network host -v "$W:/work" -v "$W/init:/var/jenkins_home/init.groovy.d" -v "$NODE:/opt/node:ro" \
  -e PATH=/opt/node/bin:/opt/java/openjdk/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  -e JAVA_OPTS="-Djenkins.install.runSetupWizard=false -Dhudson.plugins.git.GitSCM.ALLOW_LOCAL_CHECKOUT=true" iscdm-jenkins-test >/dev/null
CONFIG="$W/config" node test/pipelines/jenkins.js
