# Running deployments from a pipeline

Most teams use the **app**: sign in with ISC, create, approve, deploy and roll back on screen.
These templates are for teams that would rather run deployments from the tool they already use. Every
template runs the same `iscdm` commands, so the plan, the safety rules and the report are identical.

| Tool | Template | How approval works | Who is recorded |
|---|---|---|---|
| GitHub Actions | [`ci/github/`](github/README.md) | An approving review of the last commit | The reviewer |
| GitLab CI/CD | `ci/gitlab/.gitlab-ci.yml` | Manual `approve` and `deploy` jobs; with protected environments limited to your groups | Whoever starts each job |
| Azure DevOps | `ci/azure-devops/azure-pipelines.yml` | Approvals checks on the environments `deployment-approval` and `production` | The approver of each stage, from Azure DevOps |
| Jenkins | `ci/jenkins/Jenkinsfile` | `input` steps limited to `APPROVERS` and `DEPLOYERS` | Whoever answers each step |
| Anything else | `ci/steps.sh`, or the `iscdm` commands from any script | Run the `approve` step where your tool records an approval | The name you pass |

GitLab, Azure DevOps and Jenkins fetch the app at the version pinned in the file and run `ci/steps.sh`: `plan`,
`approve`, `deploy` (which waits when SailPoint's allowance is used up, verifies and writes the report) and `rollback`.
Each file deploys what a merge changed under `config/`, or objects of the sandbox under a ticket, and says at its top
which settings and secrets it needs. Nobody who wrote part of a change can approve it.

**More than one approval.** The rules of `policy.json` hold in every step, on whichever machine it runs. Where they ask
for two approvals, GitLab has a job for each (set `APPROVALS` in the file), Azure DevOps takes everybody the check on
`deployment-approval` names (set how many it needs there), and Jenkins asks again until there are enough. Each approval
has to come from somebody else. Approver *groups* can only be checked by the app, which knows the groups of a person in
SailPoint: in a pipeline, name people in `policy.json` or leave it empty, and limit who may approve in the tool itself.

**Deploying without a missing value.** The last tenant of a path is not deployed to while a value or password it needs is
missing. To deploy all the same, add a line `Exception: the reason` to the commit or merge message (GitHub: to the pull
request's text), or fill in the field "exception" when starting by hand. The plan shows the reason and asks for one more
approval: GitLab adds a job, Azure DevOps a check on a third environment, `exception-approval`, and Jenkins asks once more.

**In the app too.** Where a team also runs the app, a pipeline can send it the records of every deployment: the plan, who
approved, what the deploy and the check after it said, and the rollback. They are listed under Deployments beside the
app's own, with the name of the tool and a link to the run, and their evidence is exported with the rest. In the app,
switch on "Pipeline deployments in the app" (Settings, Features) and make a key under Settings, Pipelines. In the
pipeline, set:

| Name | What it is |
|---|---|
| `ISCDM_APP_URL` | The address of the app, starting with `https://`. The pipeline has to be able to reach it |
| `ISCDM_APP_KEY` | The key, as a secret. It hands in deployments of this pipeline and reads their approval, nothing else |
| `APPROVE_IN` | `app` to approve in the app. Leave it out to approve in the pipeline tool, as above |
| `ISCDM_APP_WAIT` | With `app`: minutes the pipeline waits for the approval, 60 unless you say otherwise |
| `DEPLOY` | With `app`, GitLab and Jenkins: `manual` when somebody has to start each deploy. In Azure DevOps keep the check on `production` for that |

*Approved in the app:* the approvers, groups and number of approvals of the app's settings count, on top of the rules in
`policy.json`. Approvers get the app's emails and messages. The pipeline waits for the approval and then deploys
by itself, exactly the plan that was approved. Nobody has to go back to it. Without an approval in time it ends and has
written nothing; after a late one, start the waiting step again. A rejection ends it at once. While it waits it keeps one
runner busy, but holds up no other deployment. A person who wrote part of the change can't approve it, and an
approver can't deploy, also when the pipeline knows them by another name: the app looks for the email address or user name
in SailPoint, and an admin adds the others under Settings, Pipelines. While somebody can't be found, nobody can approve.
A pipeline set this way stops when the app doesn't answer. One that only sends records goes on, and says what is missing.

The app never starts, stops or rolls back a pipeline, and holds no access to one. Exports of the target taken for a
rollback stay with the pipeline; what is sent has anything that looks like a credential taken out. Whoever can change the
pipeline's own file can change how it approves, so keep that right to few people.

**One key for every job.** The run files are sealed. Where the plan and the deploy run on different machines, give every
job the same `ISCDM_SECRETS_KEY` (`openssl rand -base64 32`, kept in the tool's secret store), or the deploy stops before
writing anything because it can't open the plan. The GitHub workflows in `ci/github/` work it out themselves.

**Deploying from files in Git**: the repository holds `config/`, `policy.json` and, if you need it, `owners.json`, as
[github/README.md](github/README.md) describes. Without `ci/steps.sh` the commands are:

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
