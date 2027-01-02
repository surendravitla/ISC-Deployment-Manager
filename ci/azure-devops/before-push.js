// Prints the commit the branch was on before the push this run was started for: the rules in policy.json of that commit count.
// Prints nothing when the files aren't in Azure Repos, or it can't be read.
const { SYSTEM_COLLECTIONURI: org, SYSTEM_TEAMPROJECT: project, BUILD_REPOSITORY_ID: repository, BUILD_SOURCEVERSION: commit, BUILD_SOURCEBRANCH: branch, SYSTEM_ACCESSTOKEN: token } = process.env;
const get = async (path) => {
  const r = await fetch(`${org}${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repository)}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return r.ok ? r.json() : {};
};
(async () => {
  const { push } = await get(`commits/${commit}?api-version=7.1`);
  const { refUpdates = [] } = push ? await get(`pushes/${push.pushId}?includeRefUpdates=true&api-version=7.1`) : {};
  const old = refUpdates.find((u) => u.name === branch)?.oldObjectId ?? '';
  if (/^(?!0+$)[0-9a-f]{40}$/.test(old)) process.stdout.write(old);
})().catch(() => undefined);
