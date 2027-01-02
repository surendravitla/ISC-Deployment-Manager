# Using your own pipeline scripts

You have a pipeline already and want to keep it. This guide says what changes in it, step by step. To start fresh
instead, copy the ready file for your tool: see [README.md](README.md).

**In short:** your triggers, reviews, branches, runners and secret store stay. Only the part that writes to SailPoint is
replaced, by calls to one script, `ci/steps.sh`.

## First: do you need to change a script at all?

| You want | What to do | Script changes |
|---|---|---|
| Git for the files, and the app for everything else | In the app: Settings, Connections, add the repository. Then New deployment, "Take the objects from: Git" | None. Switch off your old deploy job |
| Your pipeline deploys and approvals stay in your tool | Steps 1 to 6 below | The deploy part |
| Your pipeline deploys and people approve in the app | Steps 1 to 7 below | The deploy part, and three settings |

## What stays and what is replaced

| In your script today | Afterwards |
|---|---|
| Trigger on a merge, a tag or a button | Stays |
| Reviews and branch rules in Git | Stay |
| Checking out the repository | Stays. It needs the full history, not only the last commit |
| Your secret store | Stays. Some names change, see step 3 |
| Getting an access token from SailPoint | Remove. The app signs in itself |
| Replacing words or tokens in the files | Move the values to a file, see step 4 |
| Calls that create or update objects, or start an import | Replace with `steps.sh plan` and `steps.sh deploy` |
| Waiting for an import job, reading its result | Remove. `deploy` waits and verifies |
| Your backup before a deployment | May stay. The plan saves a rollback point of what it changes |
| Your rollback script | Replace with `steps.sh rollback` |
| Smoke tests afterwards | Stay, after `deploy` |

## Before you start

- Node.js 22 or later, git and a POSIX shell on the runner. On Windows runners, use the shell that comes with Git.
- The runner reaches your tenants' API addresses, the repository of this product and the npm registry. For a closed
  network see [README.md](README.md).
- A client id and secret for each tenant. The scopes are in the main [README](../README.md).
- A test tenant for the first runs.

## Step 1. Put the files in the form the app reads

The repository needs this:

```
config/                     one file for each object, in a folder for each type
config/prod.target.properties   the values of one tenant (optional)
policy.json                 your rules: the levels of approval, which stages
```

Write the files once from your sandbox, with `ISC_SRC_TENANT`, `ISC_SRC_CLIENT_ID` and `ISC_SRC_CLIENT_SECRET` set:

```sh
node .iscdm/dist/cli.js files --out config
```

Or use Export to Git in the app. Both leave out ids, dates and secrets, so a file changes only when the
configuration does. Copy `policy.json` from [`github/`](github/README.md), which describes it.

**Your files have another form?** Keep them for now, and write the new ones on a branch beside them. Compare the two before you
remove the old ones. If your script already makes one SP-Config export file, that file can be planned without `config/`:

```sh
node .iscdm/dist/cli.js plan --bundle export.json --run runs/CHG0012345 --ticket CHG0012345 --author "$AUTHOR"
```

## Step 2. Fetch the product at a fixed version

Add this before your deploy part. Use a version you have tested, never "latest".

```sh
APP_VERSION=v1.2.0-rc.144
rm -rf .iscdm
git clone --quiet --depth 1 --branch "$APP_VERSION" https://github.com/surendravitla/ISC-Deployment-Manager.git .iscdm
(cd .iscdm && npm ci --no-audit --no-fund && npm run build)
```

Add `.iscdm` and `runs` to `.gitignore`.

## Step 3. Give it the settings

Set these as variables of the job. The ones marked secret come from your secret store.

| Name | Secret | What it is |
|---|---|---|
| `ISC_DST_TENANT` | | The tenant that is deployed to, such as `acme` |
| `ISC_DST_BASE_URL` | | Only when its API address isn't `https://acme.api.identitynow.com` |
| `ISC_DST_CLIENT_ID`, `ISC_DST_CLIENT_SECRET` | yes | Its client |
| `ISCDM_SECRETS_KEY` | yes | Seals the run's files. Make it once with `openssl rand -base64 32` and give every job the same one |
| `TICKET` | | The name of this deployment: letters, digits, dots, dashes and underscores. A change number, or one made from the build number |
| `TITLE` | | A few words about the change |
| `AUTHOR` | | Who made the change, as your tool knows them |
| `ISCDM_SECRET_<NAME>` | yes | One for each password the files name, see step 4 |

If your variables have other names, map them at the top of the script:

```sh
export ISC_DST_CLIENT_ID="$MY_PROD_CLIENT_ID"
export ISC_DST_CLIENT_SECRET="$MY_PROD_CLIENT_SECRET"
```

## Step 4. Move your values and tokens

If your script replaces words in the files today, keep the words and move the values into one file for each tenant:

```
# config/prod.target.properties
%%HR_URL%%=https://hr.acme.example/api
%%HR_USER%%=svc_iga
```

Switch the values on in `policy.json`: `"extras": { "features": { "tenant_values": true } }`, beside the features that are there.
In the object's file, `%%HR_URL%%` stands where the value goes. Other marks, such as `#HR_URL#` or `{{HR_URL}}`, have to
be changed to `%%HR_URL%%` once. Then remove the replacing part of your script, or it changes the files before the app reads them.

**Passwords and tokens never go in that file.** In the object's file write `${secret:HR_PASSWORD}`, and give the job a secret
variable named `ISCDM_SECRET_HR_PASSWORD`. With many of them, use one secret, `ISCDM_SECRETS_JSON`, that holds them all:

```json
{ "ISCDM_SECRET_HR_PASSWORD": "...", "ISCDM_SECRET_ERP_TOKEN": "..." }
```

If the names of the properties files don't match the stage or tenant, say which one to use: `ISCDM_PROPERTIES=prod`.

## Step 5. Replace the deploy part

Your script today probably looks like this:

```sh
get_token
replace_tokens config/
import_to_sailpoint config/
wait_for_job
```

Replace it with this:

```sh
# What changed: from the commit deployed last to the one deployed now.
export HEAD="$(git rev-parse HEAD)"
export BASE="$(git rev-parse HEAD^1)"

sh .iscdm/ci/steps.sh plan                                   # writes nothing to the tenant
```

Then the approval, in whatever way your tool asks a person, and after it:

```sh
APPROVER="$WHO_APPROVED" sh .iscdm/ci/steps.sh approve       # who said yes, from your tool
DEPLOYER="$WHO_DEPLOYS"  sh .iscdm/ci/steps.sh deploy        # deploys, verifies, writes the report
```

Five things to get right:

1. **`BASE`.** `HEAD^1` is right when every merge makes one merge commit and every merge is deployed. Otherwise use the
   commit of your last successful deployment, or changes in between are missed.
2. **`policy.json` comes from `BASE`**, so a change can't loosen the rules for itself. Set `MERGED=yes` when the script deploys the
   main branch after a merge: rules merged on their own before it then count at once. When your tool merges without a merge commit, also
   set `BEFORE` to the commit the main branch was on before this push.
3. **`APPROVER` and `DEPLOYER` come from the tool**, never from a box somebody can type any name in. The app refuses
   an approver who wrote part of the change, and an approver who deploys.
4. **Keep the folder `runs/`** between the jobs and afterwards, hidden files included. The deploy needs it, a rollback needs
   it, and it is your evidence.
5. **The same `TICKET`** in plan, approve and deploy.

The script ends with 0 when all is well, 1 when it was refused or the plan needs fixing, 3 when the check after
the deploy failed, and 75 when SailPoint's allowance is used up and it can be tried again later. Let any number but 0
fail the job.

## Step 6. Replace the rollback

Fetch the `runs/` folder of the deployment, then:

```sh
TICKET=CHG0012345 DEPLOYER="$WHO" REASON="Wrong mapping" sh .iscdm/ci/steps.sh rollback
```

Objects it changed go back to what they were. Objects it created are deleted, unless you set `DELETE_ADDED=false`.
When somebody changed one of its objects after it, the rollback stops and names them; `UNDO_LATER=true` rolls back anyway.
To take back only some objects, name them: `ROLL_BACK_ONLY="ROLE::Acme Finance, WORKFLOW::Acme Joiner"`. The others stay deployed.

## Step 7. Approve in the app (optional)

1. In the app, an admin switches on "Pipeline deployments in the app" (Settings, Features) and makes a key under Settings,
   Pipelines, with "Approve its deployments in the app" on.
2. Give every job these:

   | Name | Value |
   |---|---|
   | `ISCDM_APP_URL` | `https://deployments.acme.example`, the address of your app |
   | `ISCDM_APP_KEY` | The key, as a secret |
   | `APPROVE_IN` | `app` |
   | `REVIEWERS` | With more than one level of approval: who approved the pull request, one on each line. That is level 1; levels 2 and 3 are approved in the app |
   | `NOTES` | The developer's notes about what needs attention, each on a line `Note 1a2b3c4d: the note`. Lines like that in commit messages are found without it |

3. Replace the `approve` line, and your tool's own approval, with `wait`:

   ```sh
   sh .iscdm/ci/steps.sh plan
   DEPLOYER="$WHO_DEPLOYS" sh .iscdm/ci/steps.sh wait         # until it is approved in the app, 60 minutes at most
   DEPLOYER="$WHO_DEPLOYS" sh .iscdm/ci/steps.sh deploy
   ```

4. If your tool knows people by another name than SailPoint does, an admin adds those names under Settings, Pipelines. While
   somebody can't be found, nobody can approve.

To see the deployments in the app and still approve in your tool, set only the first two and keep step 5 as it is.

## A custom SaaS connector in the same repository

Keep its source in `config/custom-connectors/<connector>/`, with `connector-spec.json`, `package.json`, `package-lock.json` and `src/`. `steps.sh plan`
builds it when one of its files changed, and `deploy` uploads it. Remove your own build and upload steps for it. The runner must reach
`registry.npmjs.org`, or the registry in `ISCDM_NPM_REGISTRY` (with `ISCDM_NPM_TOKEN` as a secret variable, if it needs one).

If your connector has a repository and a build of its own, keep them, and let that build put the finished .zip into
`config/custom-connectors/<connector>/` as its last step.

## Test, then production

Name both under `stages` in `policy.json`, as [README.md](README.md) shows, and give the job `ISC_PRD_TENANT`, `ISC_PRD_CLIENT_ID` and
`ISC_PRD_CLIENT_SECRET`. After the first deployment, plan the same change for the next tenant:

```sh
FIRST="$TICKET"
export TICKET="$FIRST-production"
PREVIOUS="$FIRST" STAGE=production sh .iscdm/ci/steps.sh plan
# approve or wait, then deploy, as before
```

It is refused until the first one was deployed and verified.

## Change over safely

1. **Only plan.** Add steps 1 to 5 beside your old script, but only the `plan` line. It writes nothing to a tenant. Run it for some
   real changes and read `runs/<ticket>/plan.md`: does it name the objects you expect, and no others?
2. **Deploy to a test tenant** with one small object. Check it there, then roll it back.
3. **Switch the test tenant over**: remove the old deploy part for it. Never let both deploy to the same tenant.
4. **Then production.** Keep the old script, switched off, until a few deployments went well.

## Checklist

- [ ] The checkout has the full history
- [ ] `config/` and `policy.json` are on the main branch
- [ ] The version is fixed
- [ ] The old replacing of tokens is removed, and the values are in `*.target.properties`
- [ ] No password is in a file; each is a secret variable
- [ ] Every job has the same `ISCDM_SECRETS_KEY`
- [ ] `runs/` is handed from job to job and kept
- [ ] Approver and deployer come from the tool
- [ ] The old deploy part is off for this tenant
- [ ] A rollback was tried on the test tenant

## When something stops

| It says | What to do |
|---|---|
| `TICKET is not set` or another name | Set it in that job. Each job needs its own settings |
| `Nothing under config/ changed` | `BASE` is wrong, or the change is outside `config/` |
| `There is no policy.json on ...` | Merge `policy.json` to the main branch first |
| The plan can't be opened in the deploy job | The jobs have different `ISCDM_SECRETS_KEY` values |
| `... wrote part of this change` | Somebody else has to approve |
| `holds the placeholder ...`, and you just added it to `policy.json` | Values there count from the next deployment on. Put it in `config/<tenant>.target.properties` instead |
| `No note yet about this point that needs attention` | Write the line it shows, `Note 1a2b3c4d: your note`, in a commit message, or in `NOTES` |
| A value or password is missing | Add it to the properties file or the secret store. Or give a reason: `EXCEPTION="reason"`, which the plan shows to the approvers |
| `The app doesn't have the plan` | The runner can't reach `ISCDM_APP_URL`, or the key is wrong |
| The deploy says the target changed | Somebody changed the same object since the plan. Run it again to plan again |
