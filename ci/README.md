# Running deployments from a pipeline

Most teams use the **app**: sign in with ISC, create, approve, deploy and roll back on screen.
These templates are for teams that would rather run deployments from the tool they already use. Every
template runs the same `iscdm` commands, so the plan, the safety rules and the report are identical.

| Tool | Template | How approval works | Who is recorded |
|---|---|---|---|
| GitHub Actions | `.github/workflows/deploy.yml` | Environment `production` with required reviewers and *Prevent self-review* | The reviewer, read from the run's approvals |
| GitLab CI/CD | `ci/gitlab/.gitlab-ci.yml` | Manual `approve` and `deploy` jobs, restricted by protected environments | Whoever clicks each job (`GITLAB_USER_LOGIN`) |
| Azure DevOps | `ci/azure-devops/azure-pipelines.yml` | Approvals checks on environments `deployment-approval` and `production` | The approver, from the Approvals API (`record-approver.js`) |
| Jenkins | `ci/jenkins/Jenkinsfile` | `input` steps limited to `deployment-approvers` and `deployment-deployers` | Whoever answers each step |
| Anything else | Call `npx iscdm ...` from any script | Run `iscdm approve --approver <name>` where your tool records approval | The name you pass |

**One key for every job.** The run files are sealed. Where the plan and the deploy run on different machines, give every
job the same `ISCDM_SECRETS_KEY` (`openssl rand -base64 32`, kept in the tool's secret store), or the deploy stops before
writing anything because it can't open the plan. The GitHub workflows in `ci/github/` work it out themselves.

**Deploying from files in Git** instead of straight from the sandbox: see [github/README.md](github/README.md) for ready
workflows. In another tool, use the same commands:

```sh
npx iscdm files  --out config                                    # the sandbox's objects as files
npx iscdm bundle --folder config --commit "$COMMIT" --changed changed.txt --out bundle.json
npx iscdm plan   --bundle bundle.json --run "$RUN_DIR" ...       # then approve, apply and verify as usual
```

`changed.txt` is what `git diff --name-only` prints; leave `--changed` out to take the whole folder. Secrets are read by
the `apply` step from variables named `ISCDM_SECRET_<NAME>`, set from the tool's own secret store.

In every case `iscdm` still refuses an author approving, an approver deploying, or a bundle that changed
after approval. Notifications and change-ticket checks (see the main README) work the same in pipelines.

The run folder (`runs/<ticket>/`) is passed between steps as a pipeline artifact. Keep it: it is the
evidence (plan, approvals, deploy, verification, audit trail, `report.html`).

**Check on first use:** Azure DevOps' `record-approver.js` matches approvals to the run by its build id;
confirm it prints the right person on your first run.
