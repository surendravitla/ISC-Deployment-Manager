// Prints who approved the pull request that brought a commit, one on each line: node reviewers.js <commit>
// Nothing when there was none. Needs SYSTEM_ACCESSTOKEN, and the predefined SYSTEM_COLLECTIONURI, SYSTEM_TEAMPROJECT and
// BUILD_REPOSITORY_ID. Groups and whoever opened the pull request are left out.
const env = process.env;

async function main() {
  const r = await fetch(`${env.SYSTEM_COLLECTIONURI}${encodeURIComponent(env.SYSTEM_TEAMPROJECT)}/_apis/git/repositories/${env.BUILD_REPOSITORY_ID}/pullrequestquery?api-version=7.1`, {
    method: 'POST', headers: { Authorization: `Bearer ${env.SYSTEM_ACCESSTOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ queries: [{ type: 'lastMergeCommit', items: [process.argv[2] || ''] }] }),
  });
  if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) throw new Error(`Azure DevOps answered HTTP ${r.status}. The pipeline's own token has to be allowed to read the repository.`);
  const found = ((await r.json()).results || []).flatMap((x) => Object.values(x).flat()).filter((p) => p.status === 'completed');
  // 10: approved, 5: approved with suggestions.
  const who = found.flatMap((p) => (p.reviewers || []).filter((v) => v.vote >= 5 && !v.isContainer && v.id !== p.createdBy?.id).map((v) => v.uniqueName || v.displayName));
  process.stdout.write([...new Set(who)].join('\n'));
}

// Without an answer a colleague is asked in the app, so the deployment goes on.
main().catch((e) => console.error(`The reviewers of the pull request can't be read: ${e.message}`));
