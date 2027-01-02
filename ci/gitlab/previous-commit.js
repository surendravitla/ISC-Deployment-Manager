// Prints the commit the last pipeline that went well was made for, on the same branch: what is new since then is this change.
// A change whose pipeline failed is not deployed yet, so it comes along. Read from the files of that pipeline's deploy, or of
// the rollback when that was the last one. Prints nothing when there was none, or it can't be read.
const { CI_API_V4_URL: api, CI_PROJECT_ID: id, CI_COMMIT_BRANCH: branch, CI_JOB_TOKEN: token } = process.env;
(async () => {
  for (const job of ['deploy', 'rollback']) {
    const r = await fetch(`${api}/projects/${id}/jobs/artifacts/${encodeURIComponent(branch ?? '')}/raw/runs/commit?job=${job}`, { headers: { 'JOB-TOKEN': token ?? '' } });
    const found = r.ok ? (await r.text()).trim() : '';
    if (/^[0-9a-f]{40}$/.test(found)) return process.stdout.write(found);
  }
})().catch(() => undefined);
