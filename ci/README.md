# Running deployments from a pipeline

Most teams use the **app**: sign in with ISC, create, approve, deploy and roll back on screen.
These templates are for teams that would rather run deployments from the tool they already use. Every
template runs the same `iscdm` commands, so the plan, the safety rules and the report are identical.

| Tool | Template | How approval works | Who is recorded |
|---|---|---|---|
| GitHub Actions | [`ci/github/`](github/README.md) | An approving review of the last commit | The reviewer |
| GitLab CI/CD | `ci/gitlab/.gitlab-ci.yml` | Manual `approve` and `deploy` jobs; with protected environments limited to your groups | Whoever starts each job |
| Azure DevOps | `ci/azure-devops/azure-pipelines.yml` | An Approvals check on the environment `deployment-approval`; one on `production` as well when somebody else has to start each deploy | The approver of each stage, from Azure DevOps |
| Jenkins | `ci/jenkins/Jenkinsfile` | `input` steps limited to `APPROVERS` and `DEPLOYERS` | Whoever answers each step |
| Anything else | `ci/steps.sh`, or the `iscdm` commands from any script | Run the `approve` step where your tool records an approval | The name you pass |

**Have your own scripts already?** [YOUR-OWN-PIPELINE.md](YOUR-OWN-PIPELINE.md) says step by step what changes in them.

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
request's text), or fill in the field "exception" when starting by hand. The plan shows the reason as a
point that needs attention. It asks for no approval of its own.

**Who approves.** Only the levels in `policy.json` ask for approvals, one to three of them:

```json
"approval_levels": { "levels": [
  { "name": "Technical review", "count": 1, "when": "always" },
  { "name": "Manager approval", "users": ["casey.jones"], "count": 1, "when": "risk" }
] }
```

`when` is `always`, `production` (the last tenant of the path) or `risk` (something is deleted, people's access changes, or the risk is medium or
high). `other_levels` beside `levels` is for the other tenants. GitLab needs `APPROVALS` set to the number of
approvals all levels ask for together.

**Levels of approval in a pipeline.** Level 1 is the review of the pull request. Where levels 2 and 3 are approved depends on `APPROVE_IN`:

| | Level 1 | Levels 2 and 3 | Who may approve each level |
|---|---|---|---|
| `APPROVE_IN` is `app`, every tool | The review of the pull request. GitHub and Azure DevOps say who gave it. For GitLab and Jenkins tick "Always done in the pull request" (Settings, Pipelines), or a colleague is asked in the app | In the app | Settings, People and approvals: groups and people |
| GitHub | An approving review | More approving reviews of the same pull request | `users` of each level in `policy.json`. The rules of the branch say how many reviews a merge needs |
| GitLab | The job `approve`, because GitLab doesn't tell a pipeline who reviewed | The jobs `approve-2` and `approve-3` | `users` of each level in `policy.json`. The protected environment `deployment-approval` says who may start the jobs |
| Azure DevOps | The review of the pull request | The environments `deployment-approval`, then `exception-approval` | `users` of each level in `policy.json`. The check on each environment says who may press Approve |
| Jenkins | The first answer to "Approve", because Jenkins doesn't know who reviewed | "Approve" is asked again for each | `users` of each level in `policy.json`. The submitters of that step say who may answer |

People in `policy.json` are written as the tool calls them: the user name in GitHub, GitLab and Jenkins, the email address in Azure DevOps. Nobody fills
two levels, and nobody who wrote part of the change fills any.

**Notes.** The plan names each point that needs attention with a code. Write `Note 1a2b3c4d: your note` on a line of a commit message (GitHub: also of
the pull request). Without it the pipeline stops before the approval and says which point has no note. `"check": false` in `approval_levels` switches
that off.

**In the app too.** Where a team also runs the app, a pipeline can send it the records of every deployment: the plan, who
approved, what the deploy and the check after it said, and the rollback. They are listed under Deployments beside the
app's own, with the name of the tool and a link to the run, and their evidence is exported with the rest. In the app,
switch on "Pipeline deployments in the app" (Settings, Features) and make a key under Settings, Pipelines. In the
pipeline, set:

| Name | What it is |
|---|---|
| `ISCDM_APP_URL` | The address of the app, starting with `https://`. The pipeline has to be able to reach it |
| `ISCDM_APP_KEY` | The key, as a secret. It hands in deployments of this pipeline and reads their approval, nothing else |
| `APPROVE_IN` | `app` to approve in the app. Leave it out to approve in the pipeline tool, as above. With `app` nobody is asked in the tool as well: see below |
| `ISCDM_APP_WAIT` | With `app`: minutes the pipeline waits for the approval, 60 unless you say otherwise. Approved later: start the job "wait" (GitLab) or the stage "Wait" (Azure DevOps) again, press "Go on" in the Jenkins build, or run the GitHub job again. The plan and its approval stay |
| `DEPLOY` | With `app`, GitLab, Azure DevOps and Jenkins: `manual` when somebody has to start each deploy in the tool as well |

*One approval, in one place:* with `app`, GitLab and Jenkins and Azure DevOps leave their own approval out. In Azure DevOps, `APPROVE_IN` and `DEPLOY` are
set under `variables` in the file. In GitHub, take the required reviewers off the environment; in GitLab, the approvals of a protected
environment, if you set any. Those belong to the tool, and no file can switch them off.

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

**A change from start to finish, for example with Bitbucket and Jenkins.** The tool that keeps the files needs nothing from
us: any Git server your pipeline tool can read will do.

1. Somebody opens a pull request. The pipeline plans it against the target and writes nothing. The plan is in its log (on
   GitHub also on the pull request itself).
2. It is reviewed and merged as always. Everything that came to the main branch since the last run that went well is one
   change, also when several commits were merged without a merge commit. A change whose run failed comes along with the next
   one; on GitLab, run the failed pipeline again instead. Take a change out of Git when it should not be deployed.
3. The pipeline plans again, against the target as it is now.
4. Somebody who wrote no part of it approves the plan: in the pipeline tool, or in the app.
5. It is deployed, verified, and its evidence is kept with the run. If the same objects were changed in the target in the
   meantime, nothing is written: run it again to plan again.
6. A rollback is started with the number of the deployment.

**Test, then production.** Name the tenants, in order, under `stages` in `policy.json`:

```json
"stages": [ { "name": "test", "target_prefix": "ISC_DST" },
            { "name": "production", "target_prefix": "ISC_PRD", "requires_previous": true } ]
```

Then set `NEXT_STAGE` to `production` (GitLab, GitHub), `NEXT_STAGES` (Jenkins, several separated by commas) or the second line of
`path` (Azure DevOps), and add `ISC_PRD_TENANT`, `ISC_PRD_CLIENT_ID` and `ISC_PRD_CLIENT_SECRET`. The same change is planned for
production only after it was deployed and verified in the first tenant. It gets production's own values
(`production.target.properties`, with `"tenant_values": true` among the features in `policy.json`), a plan and an approval of its own, and can be rolled back on its own.
Where several properties files could be meant, `ISCDM_PROPERTIES` names the first tenant's file and
`ISCDM_PROPERTIES_PRODUCTION` that of the stage "production".

Both tenants use the tool's environment `production` unless you name another one for the first: `FIRST_ENVIRONMENT` (GitHub as a
variable, GitLab in the file) or `environment` in `path` (Azure DevOps). Do that when only production should ask somebody before it deploys.

**In a closed network.** The runner needs to reach the API addresses of your tenants, the repository in `APP_REPOSITORY` and
the npm registry. Copy our repository to your own Git server and point `APP_REPOSITORY` at the copy. A private copy needs a
token that may read it: the secret `APP_REPOSITORY_KEY` in GitHub, the credential `app-repository-key` in Jenkins (take the
comment signs off its line), and in GitLab and Azure DevOps a secret variable in the address, as the comment there shows. Point
npm at your own registry with an `.npmrc` on the runner. For a proxy, set `"network": { "proxy": "http://proxy.example:8080" }` in `policy.json`.

**How long the records are kept.** The files include GitHub 90 days, GitLab a year; Jenkins and Azure DevOps follow the
project's own settings. A rollback needs the files of its deployment. For audits keep them longer: set `evidence` in
`policy.json` to copy them to Amazon S3 or Azure Blob Storage, or send them to the app.

**What this doesn't do.** Deleting a file doesn't delete the object. There is no ready file for Bitbucket Pipelines: use
`ci/steps.sh` there, or Jenkins. On GitLab, Azure DevOps and Jenkins the plan of a pull request is in the job's log, not a
comment on the request.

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
