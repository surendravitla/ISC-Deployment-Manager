// Prints the commit the last pipeline that went well was made for, on the same branch: what is new since then is this change.
// A change whose pipeline failed is not deployed yet, so it comes along. Read from the files of that pipeline's deploy, or of
// the rollback when that was the last one.
// Prints no commit when there was no such pipeline, its version kept none, or it can't be read, and says so in the log.
const { CI_API_V4_URL: api, CI_PROJECT_ID: id, CI_COMMIT_BRANCH: branch, CI_JOB_TOKEN: token } = process.env;
(async () => {
  for (const job of ['deploy', 'rollback']) {
    const r = await fetch(`${api}/projects/${id}/jobs/artifacts/${encodeURIComponent(branch ?? '')}/raw/runs/commit?job=${job}`, { headers: { 'JOB-TOKEN': token ?? '' } });
    const found = r.ok ? (await r.text()).trim() : '';
    if (/^[0-9a-f]{40}$/.test(found)) return process.stdout.write(found);
  }
  throw new Error('none');
})().catch(() => console.error('NOTE: No earlier pipeline that went well was found on this branch, so only this push is planned. If a pipeline failed before it, its change is not in this plan: change one of its files again to bring it along.'));
