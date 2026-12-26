// Prints who approved this pipeline run's check for an environment, using the Azure DevOps
// Approvals API (GET _apis/pipelines/approvals, $expand=steps). Usage: node record-approver.js <environment>
// Needs SYSTEM_ACCESSTOKEN, and the predefined SYSTEM_COLLECTIONURI, SYSTEM_TEAMPROJECT, BUILD_BUILDID.
// Verify on your first run: the approval's pipeline-run fields are matched by the run id below.
const env = process.env;
const envName = process.argv[2] || '';

async function main() {
  const base = `${env.SYSTEM_COLLECTIONURI}${encodeURIComponent(env.SYSTEM_TEAMPROJECT)}`;
  const url = `${base}/_apis/pipelines/approvals?state=approved&$expand=steps&api-version=7.1`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${env.SYSTEM_ACCESSTOKEN}` } });
  if (!r.ok) throw new Error(`Approvals API answered HTTP ${r.status}`);
  const runId = String(env.BUILD_BUILDID);
  const approvals = ((await r.json()).value || []).filter((a) => {
    const owner = a.pipeline && a.pipeline.owner ? String(a.pipeline.owner.id) : '';
    return owner === runId || JSON.stringify(a).includes(`/${runId}`) || JSON.stringify(a).includes(`buildId=${runId}`);
  });
  const steps = approvals
    .filter((a) => !envName || JSON.stringify(a).toLowerCase().includes(envName.toLowerCase()) || approvals.length === 1)
    .flatMap((a) => a.steps || [])
    .filter((s) => s.status === 'approved' && s.actualApprover)
    .sort((x, y) => String(y.lastModifiedOn || '').localeCompare(String(x.lastModifiedOn || '')));
  if (!steps.length) throw new Error(`No approval found for environment "${envName}" in run ${runId}.`);
  const who = steps[0].actualApprover;
  process.stdout.write(who.uniqueName || who.displayName || who.id);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
