# Deploying from Git with GitHub Actions

Three workflows for a repository that holds your SailPoint configuration as files:

| File | Starts when | What it does |
|---|---|---|
| `isc-export.yml` | You run it | Writes the sandbox's objects to `config/` and opens a pull request with what changed |
| `isc-deploy.yml` | A pull request changes `config/` | Makes the plan and posts it on the pull request. Nothing is written to a tenant |
| | The pull request is merged | Checks who approved, deploys the plan that was reviewed, verifies it and keeps the evidence for 90 days |
| `isc-rollback.yml` | You run it | Rolls one deployment back |

## Setting it up

1. **Make a private repository.** The files describe your tenant: names, rules, addresses. Never use a public one.
2. Copy the three `.yml` files to `.github/workflows/` and put a `policy.json` at the top. The smallest one:

   ```json
   { "checks": { "config_check_after_deploy": true },
     "extras": { "features": { "git_deploy": true, "git_export": true, "source_route": true, "workflow_route": true } } }
   ```

   An author can't approve their own change and an approver can't deploy, unless the policy says otherwise.
   **Owners.** An owner the sandbox has and the target doesn't blocks the plan. Name the person to use instead in
   `owners.json`, by user name, and add `"owner_choice": true` to the features in `policy.json`:

   ```json
   { "sandbox.admin": "target.admin" }
   ```
3. Under **Settings, Secrets and variables, Actions**, add:
   - `ISC_SRC_TENANT`, `ISC_SRC_CLIENT_ID`, `ISC_SRC_CLIENT_SECRET`: the sandbox. Read access is enough.
   - `ISC_DST_TENANT`, `ISC_DST_CLIENT_ID`, `ISC_DST_CLIENT_SECRET`: the tenant deployments go to.
   - one `ISCDM_SECRET_<NAME>` for each `${secret:NAME}` in the files, and a line for it in the deploy job of
     `isc-deploy.yml`. Only variables that start with `ISCDM_SECRET_` can be read by a file.
   A tenant whose API address isn't `https://<tenant>.api.identitynow.com` (a demo or partner tenant, say) also needs
   the variable `ISC_SRC_BASE_URL` or `ISC_DST_BASE_URL` on the Variables tab, for example
   `https://acme.api.identitynow-demo.com`.
4. Under **Settings, Actions, General**, allow GitHub Actions to create pull requests, if you use the export.

## Who approves

The approval is an approving review of the pull request's **last commit**, by someone who wrote no part of it. The
deploy checks this itself, so it also holds where the GitHub plan has no required reviewers for private repositories.
A review of an earlier commit, or one taken back, doesn't count. The person who merges is recorded as the deployer and
can't be the approver.

To approve in the app instead, set the variables `ISCDM_APP_URL` and `APPROVE_IN` (`app`) and the secret `ISCDM_APP_KEY`: see
"In the app too" in [ci/README.md](../README.md). The pull request then says where to approve, and merging it deploys.
Merged before the approval, the deploy waits for it, for an hour or `ISCDM_APP_WAIT` minutes. Approved later than that,
"Re-run failed jobs" starts it again.

## One way in

Unless the pipeline sends them to the app, the two don't know of each other's plans. Both refuse to deploy when the tenant changed after the plan.
To let only one of them deploy, choose in the app under Settings, Git, "Deployments may come from":

- **The Git pipeline only:** the app plans and deploys nothing.
- **The sandbox only** or **Git only, planned in this app:** the pipeline plans and deploys nothing.

There is nothing to set up here. The app keeps a marker in the target tenant, a transform named "ISC Deployment Manager
deploys from the app only" that nothing uses, and the pipeline looks for it before each plan and again before each deploy.
So a pull request approved earlier is stopped too. Rolling back works either way.

## What to know

- **Protect the main branch** where your GitHub plan allows it. Without that, someone with write access can push to it;
  such a push is refused by the deploy, because no pull request was reviewed.
- **Anyone who can write to the repository can change a workflow file, and a workflow can read the secrets.** Keep write
  access to the people you would trust with the target tenant. Where your GitHub plan has environments for private
  repositories, keep the target's secrets in the `production` environment and limit it to the main branch; the plan
  then needs its own, read-only API client.
- **Connector files, finished connectors and logos** can be kept under `config/` too; the README of the app says where.
- **Only what the pull request changed is deployed,** not the whole folder. Deleting a file doesn't delete the object.
- If the tenant changed after the plan, or the merge isn't what was planned, nothing is deployed. Push to the branch, or
  open a new pull request, to plan again.
- The plan and evidence files hold configuration of both tenants. Whoever can read the repository can download them.
