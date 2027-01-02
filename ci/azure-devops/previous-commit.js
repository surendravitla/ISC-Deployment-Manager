// Prints the commit the last run that went well was made for, on the same branch: what is new since then is this change. A change
// whose run failed is not deployed yet, so it comes along. With no run that went well, it is the run before this one. Several
// commits merged without a merge commit are then one change. Prints nothing when there was none, or it can't be read.
const { SYSTEM_COLLECTIONURI: org, SYSTEM_TEAMPROJECT: project, SYSTEM_DEFINITIONID: definition, BUILD_BUILDID: id, BUILD_SOURCEBRANCH: branch, SYSTEM_ACCESSTOKEN: token } = process.env;
const q = new URLSearchParams({ definitions: definition ?? '', branchName: branch ?? '', queryOrder: 'queueTimeDescending', $top: '50', 'api-version': '7.1' });
fetch(`${org}${encodeURIComponent(project)}/_apis/build/builds?${q}`, { headers: { Authorization: `Bearer ${token}` } })
  .then((r) => (r.ok ? r.json() : { value: [] }))
  .then((b) => { const runs = b.value.filter((x) => x.id < Number(id) && ['individualCI', 'batchedCI'].includes(x.reason)).sort((x, y) => y.id - x.id), before = runs.find((x) => !x.result || /^(succeeded|partiallySucceeded)$/.test(x.result)) ?? runs[0]; if (before) process.stdout.write(before.sourceVersion); })
  .catch(() => undefined);
