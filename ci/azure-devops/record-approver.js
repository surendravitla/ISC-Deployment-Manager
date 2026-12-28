// Prints who approved the Approvals check of one stage of this pipeline run. Usage: node record-approver.js <stage> [all]
// Exit code 3: its environment has no such check.
// With "all", everyone who approved, one on each line; without, the one who approved last.
// Needs SYSTEM_ACCESSTOKEN, and the predefined SYSTEM_COLLECTIONURI, SYSTEM_TEAMPROJECT and BUILD_BUILDID.
// The run's timeline holds, under the stage, a record for each approval; the approval of that id says who gave it.
const env = process.env;
const stageName = process.argv[2] || '';

async function get(path) {
  const r = await fetch(`${env.SYSTEM_COLLECTIONURI}${encodeURIComponent(env.SYSTEM_TEAMPROJECT)}/_apis/${path}`, { headers: { Authorization: `Bearer ${env.SYSTEM_ACCESSTOKEN}` } });
  if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) throw new Error(`Azure DevOps answered HTTP ${r.status} to ${path.split('?')[0]}. The pipeline's own token has to be allowed to read builds.`);
  return r.json();
}

async function main() {
  const records = (await get(`build/builds/${env.BUILD_BUILDID}/timeline?api-version=7.1`)).records || [];
  const stage = records.find((x) => x.type === 'Stage' && [x.identifier, x.name].includes(stageName));
  if (!stage) throw new Error(`This run has no stage "${stageName}".`);
  const under = (x) => { for (let r = x, n = 0; r && n < 20; r = records.find((y) => y.id === r.parentId), n += 1) if (r.id === stage.id) return true; return false; };
  const ids = records.filter((x) => x.type === 'Checkpoint.Approval' && under(x)).map((x) => x.id);
  // 3: nobody is asked there at all, which is another thing than an answer that can't be read.
  if (!ids.length) throw Object.assign(new Error(`Stage "${stageName}" has no Approvals check. Add one to its environment, so somebody has to approve it.`), { exit: 3 });
  const approvals = (await get(`pipelines/approvals?approvalIds=${ids.join(',')}&$expand=steps&api-version=7.1`)).value || [];
  const steps = approvals.flatMap((a) => a.steps || []).filter((s) => s.status === 'approved' && s.actualApprover)
    .sort((x, y) => String(y.lastModifiedOn || '').localeCompare(String(x.lastModifiedOn || '')));
  if (!steps.length) throw new Error(`Nobody approved stage "${stageName}".`);
  const names = steps.map((s) => s.actualApprover.uniqueName || s.actualApprover.displayName || s.actualApprover.id);
  process.stdout.write(process.argv[3] === 'all' ? [...new Set(names)].join('\n') : names[0]);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(e.exit || 1);
});
