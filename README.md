# ISC Deployment Manager

| | |
|---|---|
| **Description** | Deploy configuration between SailPoint Identity Security Cloud (ISC) tenants, with a field-level plan, impact checks, approvals, rollback and evidence. |
| **Author** | Surendra Vitla |
| **Legal Agreement** | By using this item, you agree to SailPoint's Terms of Service for the Developer Community. |
| **Supported by** | Community developed. Not part of any SailPoint support plan or SLA. |
| **License** | MIT. See [LICENSE](LICENSE). |

## Quick start (10 minutes)

Nothing in these steps changes a tenant.

1. **Get it.** From the Releases page take the newest release (while the page shows only pre-releases, the
   newest of those) and its Windows installer, or run the team server from the published image
   ([Install the app: team server](#install-the-app-team-server-docker) has the few settings it needs).
   Check the download first ([Check a download](#check-a-download)).
2. **Open it and sign in to a tenant.** The desktop app opens on the UI Development Kit's welcome page with an
   **Environment & Connection** form below it (make the window larger if you don't see the form). Choose
   **+ Create New Environment** and fill in the environment name, tenant name, tenant URL and API base URL; the
   sign-in method is already set to the browser sign-in. Connect. **Deployments** then appears in the menu on
   the left; it isn't there before you connect. Signing in changes nothing in the tenant.
3. **Look around with demo data.** Open Deployments and choose **Try with demo data** (desktop app). You get four
   sample deployments from made-up tenants: one waiting for approval, one approved, one deployed and one
   rolled back. Open each, read the plan and the change report. **Leave the demo** takes you back.
4. **Connect your tenants, read-only.** Settings › Connections: add the sandbox and the target, each with a
   connection that may only read ([Least privilege](#least-privilege)). Press **Test** on each. Under
   Settings › Deploy switch on **Read-only mode**.
5. **Compare.** New deployment reads both tenants and lists what is new or changed.
6. **Plan one small thing.** Tick one transform, give it a ticket and a title, **Create plan**. The plan shows
   every field that would change, who would be affected, and what the sign-ins can and can't see.
7. **When you are ready to deploy,** give the target connection the rights to change what you deploy, switch
   Read-only mode off, and choose a preset under Settings › Features.

The Getting started panel on the Deployments page follows the same steps and ticks them off.

SailPoint now calls the platform SailPoint Human Fabric, part of SailPoint Identity Security; this README says
Identity Security Cloud (ISC), the name its APIs and most documentation still use.

Do not install this on a SailPoint Virtual Appliance. Use a separate computer or VM, or the container, on a
network that can reach your tenants.

## Overview

> **New in version 1.1.0, all switched off.** Sources with secrets, workflows with secrets, event trigger
> subscriptions, service desk integrations, tenant settings, connector files, custom connectors, planned
> deletes, values per tenant, Export to Git and the Secret safety check are new. Each is off until an admin
> switches it on under **Settings › Features**, and each is marked **"Not yet tried on a tenant"** there and in
> every plan that uses it, until you have tried it on your own test tenant and marked it as tried (see
> [TESTING-NEW-FEATURES.md](TESTING-NEW-FEATURES.md)).
>
> While they are off, a plan that would deploy a **workflow that uses a secret**, a **source with a secret inside
> a list** (such as an Active Directory domain password) or an **event trigger subscription with HTTP basic or
> bearer authentication** is stopped with a blocker that says why, instead of losing the secret as version 1.0.0
> could. Try the new features on a partner tenant first: [TESTING-NEW-FEATURES.md](TESTING-NEW-FEATURES.md).

Deploy configuration between SailPoint Identity Security Cloud (ISC) tenants, with impact checks, approvals,
rollback and evidence.

It moves your own configuration (roles, access profiles, sources, transforms, workflows and more) from a
sandbox to QA or production, and keeps the proof that each change was checked and approved. It does not
install or upgrade ISC itself. People sign in with their ISC account and:

1. **Create** a deployment: compare sandbox with production, pick objects, enter the change ticket.
2. **Review** the plan: every field that changes in production, and what changes for real identities.
3. **Approve**: someone other than the author, from your approver group.
4. **Deploy**: someone other than the approver. Each object is written through SailPoint's own APIs
   (or through Configuration Hub, if you prefer); sources and canary identities are checked straight after.
5. **Roll back** with one click if needed, and download the change report for the change board.

No Git or CI tool is needed. Teams that prefer GitHub, GitLab, Azure DevOps or Jenkins can run the same
steps there (see [ci/README.md](ci/README.md)).

What is covered, and how far each object type and feature has been proven on a real tenant, is listed in
[SUPPORTED.md](SUPPORTED.md). The app works alongside SailPoint's Configuration Hub: it can deploy through a
Configuration Hub draft and respects Configuration Hub approvals.

## Requirements

- Two or more ISC tenants: a sandbox you build in and at least one target (QA, production).
- An OAuth client for signing in, and API clients for the sandbox and each target (see [Access needed](#access-needed)).
- One of:
  - Windows, macOS or Linux with Node.js 20 or later and Git, to run the app on your own computer;
  - Docker, to run it on a server for the team;
  - nothing extra, with the desktop app from the Releases page.
- The app screens are added to SailPoint's open-source [UI Development Kit](https://github.com/sailpoint-oss/ui-development-kit) at the commit in `app/UIDK_COMMIT`; the launchers download and patch it for you.

## Guide

1. Pick how to run it: [on a Windows computer](#on-a-windows-computer-no-docker), [with Docker](#install-the-app-docker) or [as a desktop app](#desktop-app-each-person-on-their-own-computer).
2. Sign in as a SailPoint tenant admin and complete **Deployments › Settings** (connections, people, checks).
3. Create a deployment, review its plan, have someone else approve it, deploy, and keep the change report.
4. Try the features under **Settings › Features** on a test tenant first: [TESTING-NEW-FEATURES.md](TESTING-NEW-FEATURES.md).

The rest of this page is the full reference.

## What's in this repository

| Part | Where | What it is |
|---|---|---|
| Engine and `iscdm` command | `src/` | TypeScript, on SailPoint's official SDK (`sailpoint-api-client`) |
| App screens | `app/uidk-deployments.patch` | Deployments, New deployment and plan review screens added to SailPoint's open-source UI Development Kit |
| Container | `app/Dockerfile`, `app/docker-compose.yml` | The kit and the engine in one Node.js container |
| Pipeline templates | `.github/workflows/`, `ci/` | GitHub Actions, GitLab CI/CD, Azure DevOps, Jenkins |
| Tests | `test/` | 255 tests against simulated ISC tenants (with role rules, entitlements and search) and simulated ServiceNow, Jira, Slack, Teams and webhook endpoints |

## Set up

Nobody edits code or settings files. The only thing needed before the app starts is the SailPoint OAuth client people sign in with. Everything else is set up on the app's **Settings** page.

**Before you start:** in the tenant people sign in to, create an OAuth client (**Admin › Global › Security Settings › API Management › New**). Use grant types **Authorization Code** and **Refresh Token**, scope `sp:scopes:all` (a person never gets more than their own user level allows), and redirect URL `http://localhost:3000/api/oauth/callback`, or your server's address. Keep its client ID and secret to hand. Later, on the Settings page, you'll also need an API client in the sandbox (read-only, `sp:config:read`) and one in the target; "Access needed" below lists their rights.

### On a Windows computer (no Docker)

Needs Node.js 20+ and Git.

1. Double-click **Start-Deployment-Manager.cmd** in the product folder. The first start builds SailPoint's UI Development Kit with the Deployments screens (10-15 minutes). It then asks for three things:
   - the tenant address
   - the sign-in client ID
   - the client secret, hidden as you type

   It saves them to `app\.env`, readable by your Windows account only. Later starts take seconds.
2. Your browser opens http://localhost:3000. Click **Authenticate with SailPoint** and sign in as a **SailPoint tenant admin**. Tenant admins are always admins of the app.
3. Open **Deployments › Settings**. Under **Connections**, enter the sandbox and target API clients and press **Test connection** on each. Then add email, Teams, Slack, ServiceNow, Jira or evidence storage if you use them.
4. Work down the rest of Settings: who may author, approve and deploy, which checks run, deploy windows, the deployment path, notifications, and change tickets. Press **Save settings**.

The **Deployments** page shows what is still missing until setup is complete.

- To stop the app: **Stop-Deployment-Manager.cmd**.
- After unzipping a new version over the old one (your `app\.env` and `app\data` stay): **Stop-Deployment-Manager.cmd**, **Update-Deployment-Manager.cmd**, then **Start-Deployment-Manager.cmd**.
- macOS or Linux: `./app/run-local.sh`.

**Other kit components.** A rebuild resets the kit folder before applying the Deployments patch, which removes
anything else added to the kit. To keep another component, put its folder (the one with `add-to-kit.mjs`) in
`app/kit-addons/`, or list its folder in the `KIT_ADDONS` environment variable (separated by `;` on Windows,
`:` elsewhere). The launchers and the Docker build run `node add-to-kit.mjs <kit folder>` for each one after the
patch and before building the kit.

## Which setup to use

| Setup | For | What enforces the rules |
|---|---|---|
| **Team server** (the main product) | Two or more people, approvals that must hold | The server. It alone holds the connection that can change the target tenant; people sign in with their own SailPoint identity and need no write rights of their own. Settings, approvals and the record live on the server, where users can't edit them |
| **On one Windows computer, signed edition** | One person, or trying the product, where unsigned programs are refused | The same team server, started on that computer by a signed `node.exe` and used in the browser. Only that computer can reach it |
| **Desktop app** (optional) | One person who prefers a window of its own and may run unsigned programs | The person's own SailPoint rights. Roles and approvals in a desktop copy guide an honest user; someone who can edit the app's files on their own computer, and holds a token that can change the tenant, can go around them. Treat it as single-user |
| **Read-only mode** (either setup) | A first look, and security reviews | Nothing can be changed. With Settings › Deploy › Read-only mode on, the app plans, shows impact and checks drift, and deploy and roll back are off for everyone, so connections with read rights are enough. Plans leave out source connection tests and SailPoint's import preview, which need rights to change the target |

A team that needs approvals nobody can go around runs the team server (the next section) and gives deploy rights
in SailPoint to the server's connection only.

## On one Windows computer: the signed edition

`ISC-Deployment-Manager-windows-signed.zip` is the Windows download to start with. It holds `node.exe` exactly as
the Node.js project publishes it, signed by the OpenJS Foundation, with the app as readable files beside it.
Windows starts a signed program from a known publisher, so there is no "Windows protected your PC" screen, and
nothing is installed. This project signs nothing in the zip and does not change `node.exe` by a single byte.
Not yet tried on a Windows computer: the same files run in the tested container image, and the start script is
tested on Linux.

1. In the tenant you sign in to, an admin creates an OAuth client (**Admin › Global › Security Settings ›
   API Management › New**): grant types **Authorization Code** and **Refresh Token**, scope `sp:scopes:all`,
   redirect URL `http://localhost:3000/api/oauth/callback`.
2. Unzip the whole zip and double-click **ISC-Deployment-Manager.cmd**. The first start creates `settings.env`
   and stops.
3. Open `settings.env` in Notepad, fill in `TENANT_URL`, `CLIENT_ID` and `CLIENT_SECRET`, and save.
4. Double-click **ISC-Deployment-Manager.cmd** again. Your browser opens `http://localhost:3000`. Keep the
   black window open while you use the app; closing it stops the app.

`START-HERE.txt` in the zip gives the Node.js version and the SHA-256 of `node.exe`; right-click `node.exe` ›
Properties › Digital Signatures shows the signature. Deployments and settings are kept in
`%LOCALAPPDATA%\isc-deployment-manager-server`, apart from the unzipped folder, so a newer zip finds them again.
To remove everything, delete both folders. Only that computer can reach the app. A company that allows only
programs from an approved list will refuse this too.

## Install the app: team server (Docker)

Run it on a server or VM with Docker, behind HTTPS. Nothing else needs installing.

1. Create the sign-in OAuth client as above, with redirect `https://<your host>/api/oauth/callback`.
2. Make a settings file on the server, for example `/opt/iscdm/.env`, readable only by the account that runs
   Docker:

   ```
   TENANT_URL=https://acme.identitynow.com
   CLIENT_ID=<the sign-in client's ID>
   CLIENT_SECRET=<its secret>
   REDIRECT_URI=https://<your host>/api/oauth/callback
   WEBSITE_URL=https://<your host>
   ```

   `WEBSITE_URL` is the address people type; links in emails and chat messages use it. Recommended as well:
   `ISCDM_SECRETS_KEY` from your secret manager (`openssl rand -base64 32`), so the key that encrypts the
   secrets entered on the Settings page isn't stored beside the data.
3. Start it from the published image. Use the version you checked, for example `1.1.0`; `latest` follows full
   releases only, never a pre-release.

   ```
   docker run -d --name iscdm --restart unless-stopped -p 127.0.0.1:3000:3000 \
     --env-file /opt/iscdm/.env -v iscdm-data:/data \
     ghcr.io/surendravitla/isc-deployment-manager:v<version>
   ```

4. Put HTTPS in front of port 3000 with the reverse proxy you already use. One line with Caddy, which gets and
   renews the certificate itself (the host name must resolve to the server, and port 80 or 443 must be
   reachable for the certificate):

   ```
   docker run -d --name caddy --restart unless-stopped --network host -v caddy-data:/data \
     caddy caddy reverse-proxy --from <your host> --to 127.0.0.1:3000
   ```

5. Open `https://<your host>`, sign in as a SailPoint tenant admin, and continue from step 4 of the quick start.

Building from this repository instead: copy `app/.env.example` to `app/.env`, fill it in, and run
`docker compose -f app/docker-compose.yml up -d --build`.

The sign-in page has two buttons. **Authenticate with SailPoint** uses the tenant's usual sign-in, including
single sign-on. **Sign in with a user name and password** opens the tenant's own user name and password page,
for accounts that aren't set up for single sign-on.

To upgrade, pull the new version and start the container again with the same `-v iscdm-data:/data`; settings,
deployments and saved connections are kept, and people sign in again after the restart. Deployments, settings, the encrypted connections and their key all
live in that volume (`app/data/` with docker compose). Back it up: it is your evidence. Without the key, saved
secrets have to be entered again.

## Desktop app (optional, not code-signed)

The installer and the other desktop files are not code-signed, so Windows warns about them and computers that refuse unsigned programs won't run them; use the signed edition above there. For one person, or for trying the product without running a server (see "Which setup to use" above for what a desktop copy can and can't enforce). Each person runs the UI Development Kit's desktop app with Deployments inside and signs in to SailPoint there as usual.

1. Download it from the project's GitHub **Releases** page. Each release has the desktop app for Windows, macOS (`.dmg`) and Linux (`.AppImage`), built on GitHub with a build record you can check (`gh attestation verify <file> --repo surendravitla/ISC-Deployment-Manager`). For Windows there are three files; most people want the first:
   - `ISC-Deployment-Manager-Setup-windows.exe`: the installer. It asks whether to install for you only (no admin rights needed) or for everyone on the computer, lets you choose the folder, and adds Start menu and desktop shortcuts and an entry under Settings › Apps for uninstalling. Installed for everyone it goes to `C:\Program Files\isc-deployment-manager`; installed for you only, to a folder under your own profile. Uninstalling keeps your settings and deployments, and installing a newer version over an older one keeps them too. They are kept apart from the program, in the app's own folder under `%APPDATA%`; **Deployments › Settings › Where deployments are kept** shows the exact folder. Delete that folder after uninstalling to remove them as well.
   - `ISC-Deployment-Manager-Portable-windows.exe`: runs without installing. It unpacks itself on every start, so it takes longer to open, and some antivirus tools stop it.
   - `ISC-Deployment-Manager-windows.zip`: the unpacked program, for computers where installers aren't allowed. Unzip it and run `isc-deployment-manager.exe`.
   - Only one copy runs at a time: opening it again brings the open window to the front.
   - For IT teams: install silently with `ISC-Deployment-Manager-Setup-windows.exe /S` (for you only) or `/S /allusers` (for everyone, run as administrator). Choose the folder with `/D=C:\Path\To\Folder` as the last option.
   - Signing: unless the release was built with a code-signing certificate, Windows SmartScreen shows "Windows protected your PC" the first time (More info › Run anyway), and macOS may ask you to open it from System Settings › Privacy & Security. To sign the Windows files, add the repository secrets `WINDOWS_CERTIFICATE` (the `.pfx` file, base64) and `WINDOWS_CERTIFICATE_PASSWORD` before tagging a release; to sign a build made on your own computer, set `CSC_LINK` (path to the `.pfx`) and `CSC_KEY_PASSWORD` before running `Build-Desktop.cmd`. An organization-wide certificate (for example from the company's own certificate authority, trusted by its computers) also removes the warning inside that organization.
   - To build it yourself instead (for example with your own kit components), double-click `Build-Desktop.cmd` (needs Node.js 20+ and Git; 15-25 minutes). The three Windows files go to `release\desktop\`. The packaging settings are in `app/desktop-builder.json`, and the version shown in the installer and under Settings › Apps comes from `package.json`.
2. In the app, choose your tenant, or on a new install **+ Create New Environment** and fill in the form (environment name, tenant name, tenant URL, API base URL; the sign-in method is on the same form, and OAuth is the browser sign-in), and connect. Deployments appears in the left menu once you are connected. No `.env` or sign-in client of the app's own is needed: Deployments uses the person's own SailPoint sign-in in the desktop app.
3. In **Deployments › Settings › Where deployments are kept**, choose:
   - **This computer** (the default): deployments, settings and evidence stay on that computer. Good for one person.
   - **A shared folder**: a network share (for example `\\fileserver\iam\deployments`) that everyone on the team chooses. Everyone then sees the same deployments, approvals, settings and evidence.

How sharing stays safe:

- Only one computer can deploy, roll back or approve a deployment at a time. The others are told who is doing what, on which computer, and to wait.
- A computer that stops mid-deploy (closed, asleep, off the network) is noticed within a few minutes; the deployment is then marked for checking rather than retried automatically.
- Scheduled re-checks run on one computer at a time.
- Folders kept in sync by OneDrive, SharePoint, Dropbox, Google Drive or iCloud are refused, because syncing copies files between computers and can lose or merge changes. Use a real network share.
- Anyone who can write to the shared folder can change its files. Limit the share to the people who deploy, and back it up: it holds your evidence.

## What every plan checks

Whatever you deploy, the plan runs the checks that apply to each object and says which ran.
Everything here only reads from the tenants.

| Check | What it tells the approver |
|---|---|
| Field changes | Every field that changes in production, object by object |
| Dependencies | Anything a deployed object points to (sources, rules, transforms, access profiles, owners, entitlements, clusters) that production doesn't have **blocks the plan**. Forms shown by workflow steps count too, and the deploy uses the target's id for them. References by id only, and entitlement names that match several entitlements (which Configuration Hub can't resolve), are flagged. After the draft is created, Configuration Hub's own deploy issues also stop the deploy. |
| Identity preview | Attribute changes (including lifecycle state) on real test identities, for identity profile and transform changes |
| Who gains or loses access | For roles: role rules are turned into an identity search on production, giving how many people gain and lose the role, names, and which test identities. For roles and access profiles: what access they add or remove, and how many people hold them today. Rules on accounts or entitlements, or custom rules, are marked "can't be predicted" and checked after deploy. |
| Separation of duties | Test identities who would newly violate any SoD policy, and, for new or changed policies, how many people in production would |
| Workflows | Trigger and steps in plain words; steps that change production (disable, delete, change access, call external systems) and workflows the deploy switches on are flagged. ISC has no workflow dry run. |
| Lifecycle states | What each changed state now does (account actions, access, emails) and how many people are in it today |
| Sources | Connection tested before and after deploy (only sources the deployment touches or refers to; `source_checks` in the policy can make it `all` or `none`; sources ISC can't test, such as delimited files, are marked as such), what changed (correlation, schema, provisioning, credentials), and the steps needed after deploy (secrets, first aggregation) |
| What was checked | A table of every object, the checks that ran, and what couldn't be checked before deploy |

"Review" items don't block; they appear at the top of the plan for the approver and in the change report.
Predicted access changes on test identities are expected by verification, so they don't trigger a rollback.


### Before a plan is made: can the sign-ins see everything?

A sign-in with a lower user level, or without the scopes for a type, gets a partial list from SailPoint without
any error. Before planning, the app checks on both tenants that the sign-in has the user level (`ORG_ADMIN`) and
the scopes the plan's object types need, and compares the count of each type in the export with a second source
(a search count, or a list call's count header).

- Counts that disagree, or a user level that is too low, block the plan and say why. Search can lag behind, so a
  disagreement is counted again a few times first.
- A missing scope is shown as a warning, not a blocker, until the scope names in the rules file have been checked on
  a real tenant.
- A sign-in that doesn't say its user level is a caution the approver acknowledges by approving.
- A type with no second count is listed as not checked.

Lists are read to the end: the app stops on an empty page, not a short one, and refuses a list that ends before
the total SailPoint gave.

### Cautions approvers acknowledge

Some findings don't block a plan but are shown to approvers, who acknowledge them by approving:

- A workflow with an HTTP action. SailPoint has paused creating and changing these on some tenants; if the target
  refuses it, the workflow is held back and the rest deploys (see "Held-back objects"). The deployment page also
  offers **Plan again without it** before deploying.
- An owner who isn't in the target, matches more than one identity, or is inactive there.
- Workflow fields that hold secrets: SailPoint doesn't export them, so they have to be set again after the deploy.
- Very large workflows (over 1.5 MB).

At deploy time the app also notes SailPoint tasks running on the target (identity refreshes, aggregations), since
checks after the deploy may see their effects.

## How changes are applied

By default (`"deploy_via": "auto"`) the app splits each deployment between two supported SailPoint APIs.
No Configuration Hub draft is needed, so nothing waits for a person.

**SP-Config import.** SailPoint's import API covers **sources, transforms, rules, connector rules, identity
profiles, identity object configuration and event trigger subscriptions** (SailPoint docs, "SaaS
configuration"). It skips every other type without an error.

- **While planning**, the import runs as a *preview*, which changes nothing, so SailPoint itself resolves the
  references. Problems it reports block the plan. The preview lists only new objects; silence about an update
  isn't an error.
- **On deploy**, the import runs, and SailPoint backs up the target's configuration just before it. The
  backup's export job is recorded in the change report.

**Per-object APIs.** **Access profiles, roles, governance groups, forms, workflows, SoD policies and lifecycle
states** are written through each type's own create and update API, in dependency order (governance groups
first, lifecycle states last).

- References are translated to the target's ids: sources and identity profiles by name, owners by name or
  display name, entitlements by name and source, and objects created earlier in the same deploy.
- New objects are created; changed objects get only the fields that differ (workflows and SoD policies are
  replaced whole, because their APIs work that way).
- **While planning**, every reference is looked up in the target. A missing source, owner, entitlement or
  governance group blocks the plan, as does a change to a field SailPoint can't update (an access profile's
  source, a lifecycle state's technical name, an SoD policy's type).
- **On deploy**, if a write fails the deploy stops there and is recorded as *partial*, listing what was
  already written. Rollback undoes it.

### Secrets

The app never stores a secret value and has no vault integration in this version.

- **Raw tenant exports are sealed on disk.** SailPoint returns some credentials in plain text, such as a client
  secret or an `Authorization` header typed into a workflow's HTTP step. The bundle, the rollback point
  (`target-before.json`, `target-after.json`), the last comparison and the drift baselines are encrypted
  (AES-256-GCM) with the data folder's key (`connections.key`, or `ISCDM_SECRETS_KEY`). Files left in plain text by
  an older version are sealed the next time the app starts. Keep the key with the data folder: without it, the
  sealed files can't be read.
- **Evidence copies are readable, with credentials blanked**, the same way Export to Git blanks them.
- **A credential typed into a workflow step is a plan caution** of its own: it is copied to the target as it is,
  and a workflow secret would keep it out of exports.

- A secret is any value SailPoint returns masked (`********`) at any depth, plus the fields a source names in
  `connectorAttributes.encrypted`, plus the names in the rules file.
- **A secret already set in the target is never sent or changed.** Sources (with "Sources: partial updates and
  secret checks" on), service desk integrations and event trigger subscriptions are changed with partial updates
  (JSON Patch) of the fields that differ only. Inside a list that holds a secret, such as an Active Directory
  source's `domainSettings`, entries are matched by an identifying field (`domainDN`), never by position, and
  changed field by field. Every write is read back before and after: if a secret that was there is gone, the
  deploy stops and says which.
- **A new secret** (a new source, service desk integration or subscription, or a list entry the target doesn't
  have) is typed on the deploy screen and sent with that deploy only, or read from an environment variable named
  under Settings › Secrets (only the variable's name is kept), or entered in SailPoint after the deploy. A new
  source's connection is tested once its secrets are in, and its aggregation schedule is applied only after
  that test passes.
- **Workflows** (with "Workflows: switch off, keep secrets, restore" on) that are on in the target are switched off
  for the update and switched back on. The target's own secret references are carried over at the same step and
  field, and read back afterwards. A step with a new secret is entered in SailPoint after the deploy, and the
  workflow stays off until then. In a workflow that is on in the target, that is its own high-risk line, and the
  deployer may leave that workflow out of the deploy.
- **SailPoint's import** is used for a source only when the **Secret safety check** passed for its connector type.
  An admin runs it under Settings › Secrets: it makes a short-lived copy of one sandbox source with made-up
  secrets, tries a partial update and an import the way this app sends them, reads the copy back after each, and
  deletes it. Even then, every list that holds a secret is taken out of the import file and changed by path
  afterwards. Every other source is written with partial updates only. A source whose SQL or database address the
  firewall in front of SailPoint refuses in import files is always written through its own API; if an import is
  refused that way, the app says so in plain words.
- **Configuration Hub** hasn't been checked for secrets, so with `"deploy_via": "confighub"` every object that can
  hold one (sources, workflows, service desk integrations, event trigger subscriptions) is written through its
  own API after the Configuration Hub deploy. A source with a secret inside a list never goes through
  Configuration Hub.
- **Rollback** follows the same rules: the saved copy is written back with partial updates and the target's own
  workflow secret references, never with an import that carries a list holding a secret.

### Deploy order

Each plan shows the steps it will run, in this order:

1. Tenant settings, branding, password instructions, governance groups, password policies, custom connectors.
2. SailPoint's import: rules, connector rules, transforms, and sources that passed the Secret safety check.
3. Sources through their own API, their connector files, schedules, attribute sync, native change detection and
   machine classification; service desk integrations.
4. SailPoint's import: identity attribute configuration, identity profiles and anything else it covers.
5. Access request settings, notification templates, forms, workflows, access profiles, roles, SoD policies,
   lifecycle states, event trigger subscriptions, and planned deletes.

### Tenant settings, files and deletes

- **Tenant settings** (session, lockout, password, public identity, network, sign-in provider, branding, access
  request settings, password instructions) are changed field by field; the plan lists each field before and after,
  and the "before" is saved for rollback. Fields in the rules file's `never_copy` list (and those added under
  Settings) are never copied.
- **Network allow list** changes are always high risk. The plan shows the address in Settings that the new list is
  checked against; a change that would shut that address out is refused, and the deployer confirms on the deploy
  screen, each time, that it is still this computer's address.
- **Sign-in provider** changes are always high risk, and the deployer types the target's name to confirm.
- **Connector files** (for example JDBC drivers) and **custom SaaS connector** packages are attached by hand on the
  New deployment page. The plan shows each file's name, size and SHA-256; a connector file is uploaded only when it
  is new or changed in the target. A custom connector is uploaded as a new version and never built on the
  deployer's computer. By default, these need their own "Connector files review" approval.
- **Deletes** are off until an admin switches them on, and only for transforms, connector rules, workflows, forms,
  notification templates and password instructions. A delete is refused while anything in the target still uses
  the object (for a connector rule, sources and service desk integrations are checked), the object is saved
  first, rollback creates it again, and the approver types the object's name to approve. Sources, identity
  profiles, roles, access profiles and governance groups are never deleted: the New deployment page says why.

Types neither route covers are named in the plan as blockers. Those can still be deployed with
`"deploy_via": "confighub"`. `"deploy_via": "spconfig"` uses the import API alone. Configuration Hub's API
can only make drafts through a scheduled action, and on some tenants that produces no draft. In that case
the app tells the deployer to prepare the draft in Configuration Hub, then continues by itself.

## Rate limits (shared per target tenant)

SailPoint limits how often some ISC write calls may be made. The limits are **per tenant**: everyone and
everything writing to the same tenant shares one allowance, whatever account or API client they use. That
includes people deploying in Configuration Hub's own screens, other tools and other teams. Three of these calls
are used here:

| Call | ISC allows (per tenant) | Used by this app |
|---|---|---|
| Configuration Hub deploy (`POST /configuration-hub/v1/deploys`) | 5 per 10 minutes | Deploys and rollbacks with `"deploy_via": "confighub"` (one each; 2 when a failed verification rolls back by itself) |
| Configuration Hub upload (`POST /configuration-hub/v1/backups/uploads`) | 10 per 20 minutes | The same deploys and rollbacks (one each), and the record of each deploy when "Record in Configuration Hub" is on |
| Delete a connector rule (`DELETE /connector-rules/v1/{id}`) | 10 per 20 minutes | Rollback, when deleting connector rules the deployment added |

The default route (`"deploy_via": "auto"`) and `"spconfig"` make **no** Configuration Hub deploys; with
"Record in Configuration Hub" on, each deploy uses one upload. A deployment with the Configuration Hub route
and an automatic rollback uses 2 of the 5 deploys, so a team sharing a target can make about two such
deployments in 10 minutes. Nothing in the app deploys on a schedule or in a batch: re-checks only read.

How the app keeps to them:

- **It counts its own calls per tenant** in the data folder, so every person and computer sharing that folder
  counts together, and it waits up to 90 seconds for room when the allowance is nearly used. A Configuration Hub
  deploy also keeps room for its own automatic rollback, and checks there is room for the deploy before uploading.
- **When ISC refuses a call** (HTTP 429), it honours the `Retry-After` time. A short one (up to 90 seconds) is
  waited out. A longer one stops the step before anything changes and says so in plain words, for example
  *"ISC allows 5 deploys per 10 minutes on acme. The next deploy can start at 14:32."* Without a `Retry-After`,
  it tries twice more after 1 and 2 seconds, then gives the latest time the window can last.
- **Plans count their searches.** SailPoint limits searches per tenant (a plan of 217 access objects was refused
  on a real tenant after 81). Owners and entitlements are looked up 40 to a search, and impact counts stop at
  "Most searches in one plan" (Settings › Limits and links, 60 by default), changed objects first. The plan lists
  what it didn't count. A plan stopped by a limit starts again by itself like a deploy, at most 3 times in a row.
- **A wait is not a failure.** The deployment stays approved and ready, the page shows when it can start, and
  the evidence report lists the wait under "Waits for ISC rate limits". With "Start again by itself after a wait"
  on (Settings › Limits and links, on by default), the deploy, rollback or delete starts again at that time while
  the app is open, and the page follows it. A wait longer than 6 hours is left for a person. A draft prepared before a waiting
  Configuration Hub deploy is used again, so the next attempt needs no second upload. If only the record upload
  after a deploy has to wait, the deploy stands and the record is marked as skipped, with the reason.
- **On the command line**, a wait ends with exit code 75 ("try again later") instead of 1. Set `ISCDM_DATA_DIR`
  to the app's data folder to share its count. The GitHub workflow runs deploys one at a time and waits out a
  limit twice before giving up.
- **A whole deployment is one upload and one deploy** on the Configuration Hub route, however many objects it
  holds, and one SP-Config import job on the default route. Objects are never sent one call each through a
  limited endpoint unless they need their own API (secrets, files, deletes); those calls are spaced too.
- **The wait message says whose number it is.** When Settings keep the app to a lower allowance than
  SailPoint's, it says so, for example *"Settings keep this app to 2 deploys per 10 minutes on acme (ISC allows 5
  per 10)."*
- **If SailPoint changes the limits**, an admin updates them in Settings › Limits and links (or in the rules file for
  the other calls); no new release is needed.

Your own Configuration Hub use counts against the same allowance but isn't seen by the app until ISC refuses a
call. If several teams deploy to one tenant, agree who deploys when, or use the default route.

### Every call, not only these three

All calls to a tenant go through one gate, whichever part of the app makes them:

- **Reads are paced** under SailPoint's per-client allowance (100 calls per 10 seconds; the app keeps to 80).
- **Other published limits are counted too** (transforms, connector rules, connector files and the rest). They
  are listed in `rules/platform-rules.json`, so a new limit is a change to that file, not to the code.
- **A refusal on a call with no published limit teaches one.** The app counts the calls that went through before
  the refusal and keeps to that from then on, for everyone sharing the data folder.
- **Slowing down after a surprise.** When SailPoint refuses a call although the app's own count had room
  (someone else used the allowance), the app keeps to a smaller allowance on that tenant for a day. Refusals like
  that on 3 different calendar days (several on one day count once) make the smaller allowance last until an admin
  restores it under Settings › SailPoint platform. The app never slows itself below half the published allowance,
  or below one deploy plus its rollback; for a learned limit, below 1 per window. A refusal from SailPoint always wins.
- **Writes never follow a redirect.** A moved call is reported instead.
- **The computer's clock** is compared with SailPoint's; more than 2 minutes apart is noted, since waits and
  change windows are worked out from it.

## What SailPoint's answers teach the app

SailPoint's answers are read with `rules/platform-rules.json`: which answers mean a switched-off feature, a
missing permission, a blocked network address, a header SailPoint now requires, a removed or moved call, or a
rate limit, each with a plain sentence and the next step. An admin can load a newer copy into the data folder
without a new release. Its `features_tried` list names the features that have been run on a real tenant; the
others are marked "Not yet tried on a tenant".

What is learned is kept per tenant in the data folder's `observations` folder and shown under Settings ›
SailPoint platform, where admins mark a feature fixed, restore an allowance or dismiss a notice. Each file is
signed with the data folder's key: a file changed outside the app is reported as such and the last state the app
saved is used. (This makes a hand edit visible; it can't stop someone who also holds the key.)

## Held-back objects

When the target refuses an object because SailPoint has switched a feature off on that tenant (today: creating or
changing workflows that contain an HTTP action), the deploy doesn't stop. That object is **held back**, together with
anything in the same deployment that needs it, and everything else is deployed. Nothing of a held-back object is
written, verification leaves it out, and the status shows "Deployed and verified, 1 held back".

The same happens when SailPoint's import fails because it refuses one object. SailPoint fails the whole import job,
or every object of that type in it, without saying which object it is. The app reads what did go in, imports the
rest again in halves until each refused object stands alone (at most 16 more import jobs), and holds those back
with SailPoint's reason. If nothing of the deploy went in, the deploy fails and there is nothing to roll back.

When SailPoint allows it again, **Deploy held-back objects** on the deployment page deploys them under the same
approval, after checking that they haven't changed in the sandbox and that the target hasn't changed since the plan.
If either has, plan them again in a new deployment. The app never retries by itself: every try is a write to the tenant.
If SailPoint refuses an object again, it stays held back and shows "Tried again" with the time. A rollback with
"also delete what this deployment added" lists and counts only what was written, not the objects still held back.

If the app stops while an import is under way, the deployment shows "Deploy stopped part-way". Deploy carries on from
what already reached the target, and a rollback removes it.

Only one deployment is written to a tenant at a time: a deploy, rollback or delete started while another is writing
to the same tenant is refused with a message to wait.

Each time a deployment is planned again, the plan before it is kept with its copies of both tenants.
"Earlier plans kept in full" (Settings › Limits and links, 3 by default) sets how many keep those copies; older
plans keep their plan, approvals and report only. The current plan and its rollback point are never touched.

On the Configuration Hub route the deploy is one job and can't skip one workflow: the deployment is marked stopped
part-way with the workflow named; roll back, then plan again without it.

## Deprecation notes

Switched off until tried on a tenant (Settings › Features, "Deprecation notes on the plan"). When on, every plan
lists what it found of things SailPoint is retiring. It is information only: it never blocks a plan, never needs
acknowledging and never changes the risk.

- **Workflow actions and triggers.** The target's workflow library says which actions and triggers are deprecated
  and, when SailPoint gives one, the date. A step or trigger that uses one is listed by workflow and step name.
- **Retired API paths in the objects.** A workflow HTTP step, a rule or any other text that calls a SailPoint API
  on a path being retired is listed: the non-public APIs (`/cc/api`, `/api`, `/api/v2`, switched off in 2024) and
  the Beta, V3 and yearly collections (support ends in the second quarter of 2028, switched off in the first
  quarter of 2029). A path counts only after a SailPoint API host or a `{{...}}` value, so other addresses and
  plain text are left alone.
- **The app's own calls.** The app calls each service on its own path (for example `/sources/v1`) and keeps the
  older path only for a tenant that doesn't answer the new one yet. When it has to use an older path, or SailPoint
  answers with its `X-Deprecated: true` header, that is recorded per tenant and shown on later plans.

The patterns and dates are in `rules/platform-rules.json` under `deprecations`, so a new retirement is a change to
that file. If the sign-in can't read the workflow library, the plan says so and still checks the rest.

## Fixing, re-approving and withdrawing a deployment

- **A plan with mistakes isn't sent for approval.** Its status is "Needs fixing", approvers aren't notified, and
  nobody can approve it. The problems are listed under Pre-deploy checks.
- **Fix and plan again.** The author or an admin opens the deployment and chooses Fix and plan again. The form opens
  with what was planned (objects, test identities, title, checks) and the same ticket. The corrected plan replaces
  the old one, which is kept with its approvals under the deployment's `history` folder.
- **Any change after approval needs approving again.** Approvals cover one exact plan, so a fixed plan starts with
  none, and approvers are notified once it has no mistakes.
- **Withdraw.** The author or an admin can cancel a deployment that hasn't been deployed, with an optional reason.
  It can't be approved or deployed afterwards and stays in the list as a record. After a deploy, roll back instead.

## Slow jobs, and imports or deploys that stop part-way

An SP-Config import, a Configuration Hub upload or deploy, and an export are jobs SailPoint runs on its side. The
app saves each job's id as soon as it starts. If a job takes longer than usual (30 minutes for an import or export,
an hour for a deploy), the app says it is still running at SailPoint and keeps following it, checking less often.
After 4 hours (`ISCDM_JOB_HARD_LIMIT_MINUTES`) it stops following and reports the step as still running, not
failed; on the command line that is exit code 75. Starting the step again follows the same job instead of
starting another. Waiting for a Configuration Hub draft to be prepared (which may need someone to do it by hand)
keeps its 30-minute limit.

If the app is closed or the computer switches off in the middle of a deploy, the deploy counts as paused. Deploy
continues it: what was written before the stop is not written again, and an object SailPoint created without
answering is recognised as this deploy's own, so it isn't created twice and rollback removes it.

An import that ends FAILED, or COMPLETE with errors, may have imported part of the bundle. So may a Configuration
Hub deploy that ends FAILED. Either way the deployment is marked as stopped part-way, with what SailPoint reported
as imported. The page then offers rollback instead of a second deploy; after rolling back, plan again.

## Paused deploys

A deploy through the default route writes objects one at a time and records each one as it goes. If it has to
stop part-way for a reason that passes (the tenant's allowance is used up, SailPoint stops accepting the sign-in,
or SailPoint doesn't answer), it is **paused**, not failed:

- The deployment page shows what was written, why it stopped and, for a rate limit, when it can go on, with
  **Resume** and **Roll back now** side by side. On the command line, `apply` exits with 75; running it again resumes.
- Resuming re-runs the approval, change-window and policy checks with today's settings, and first checks that
  nothing in the target changed since the plan (objects changed or created by someone else, objects gone, or the
  same name with another id, which suggests the tenant was refreshed). If anything did, it stops before writing.
- Nothing already written is written again; rollback still knows what the deploy created.
- A paused deploy can be resumed for 24 hours (`ISCDM_RESUME_LIMIT_HOURS`), inside the change window if the
  deployment has one. After that it has to be rolled back and planned again.
- Deployers are reminded after 15 minutes, 1 hour and 4 hours.

A write that SailPoint refuses for another reason (the object itself is wrong) stops the deploy as before, with
what was written listed for rollback.
A new workflow is all or nothing: if a step after creating it fails (pointing its trigger at itself, creating its
launcher, switching it on), the workflow and its launcher are deleted again before the deploy stops.

## Rollback

Rollback restores every object the deployment changed from the snapshot taken at planning time. Configuration
Hub can't delete, so objects the deployment **added** are listed for deletion: in the app the deployer ticks
"Also delete the N objects this deployment added" (with a warning for sources, which take their accounts with
them); on the command line, `rollback --delete-added`. Automatic rollbacks delete them only when
`rollback_delete_added` is true in the policy. Cloud rules can only be removed by SailPoint and stay listed.

- A deploy that stopped part-way, or failed, can be rolled back the same way: what it wrote is restored or deleted.
- Launchers a deploy created for new interactive workflows are deleted first, then the workflows they start. A
  workflow that is on is switched off before it is deleted, because SailPoint refuses to delete one that is on.
- A source's own settings (schedules, attribute sync, change detection, classification) go with their source.
- When a delete is refused for a reason that can pass (an object still used by another one, a rate limit), the
  object stays listed as still in the target. **Try the deletes again** on the deployment page deletes what is
  left, once a deployer confirms. Only objects that deployment added are ever deleted.

## Settings screen

Admins change the settings in the app: **Deployments → Settings**. The screen covers:

- the checks every deployment runs, and which ones authors may not change
- how changes are applied, respecting Configuration Hub approvals, and recording each deploy in Configuration Hub (an upload, a backup or both)
- admins, authors, approvers and deployers, separation of duties and the change-ticket rule
- extra approvals for risky changes
- change windows and freezes
- environment-specific values
- where evidence is copied
- the drift check and the daily summary
- limits and links, including a company proxy (without a password in the address) and an extra trusted
  certificate for networks that inspect HTTPS traffic
- **SailPoint platform**: what the app has learned from SailPoint's answers on each tenant, with Mark fixed,
  Restore allowance and Dismiss for admins

**Connections and secrets** are on the same screen: the SailPoint API clients (sandbox, target and each stage), email, Microsoft Teams, Slack, your own webhook, ServiceNow, Jira, and the evidence stores (Azure and S3). Passwords, client secrets, tokens and webhook addresses are hidden while typed, stored encrypted (AES-256-GCM) in `connections.enc.json` in the data folder, and never returned by any API. The screen shows only whether each one is set, by whom and when. An admin can replace a secret or remove it, but can't read it. SailPoint connections have a **Test connection** button. A value entered on the screen takes effect at once, without a restart, and wins over the same setting in the server's `.env` file. Removing it goes back to the `.env` value, if there is one.

The encryption key comes from `ISCDM_SECRETS_KEY` (32 random bytes, base64; generate one with `openssl rand -base64 32`). In production, set it from your secret manager so the key isn't stored beside the data. Without it, the app makes `connections.key` in the data folder on first use, readable by the server's account only (on Windows, protect the folder). Back up the key with the data: without it, stored secrets can't be read and have to be entered again.

Only what the app needs before anyone can sign in stays in `app/.env`: the kit's own sign-in settings and the data and policy paths.

Everyone signed in can read the settings, but only admins can save them: SailPoint tenant admins, and anyone in the admin list (`roles.admins`, usually a governance group). A save is refused with a plain list of problems if anything is invalid. It is also refused if someone else saved in the meantime, or if it would remove your own admin access. Each save keeps the previous file as `policy.previous.json` and records who changed what in `settings-audit.jsonl`. Templates are saved from a deployment's page.

**Respect Configuration Hub approvals.** If your tenants use Configuration Hub's own approvals, turn this on. Every deploy then goes through a Configuration Hub draft and waits for that approval, so the app never deploys around it.

**Record each deploy in Configuration Hub.** Configuration Hub's Deploys list and Activity Log show only deploys it ran from its own drafts, so nothing deployed another way can appear there. With this on, after each deploy the app uploads exactly what it deployed to Configuration Hub's **Uploads**, named "RECORD ONLY - do not deploy: <ticket> · <title>". Configuration Hub still offers "Prepare Draft for Deployment" on any upload, so the name warns against it. Uploads has a limit, so after each new record the app keeps the newest `confighub_records_keep` (default 5; 0 = all) of its own records and deletes the older ones. It only ever touches uploads whose names start with that prefix. Deploys made through Configuration Hub are already there, so they aren't uploaded again. A deploy never fails because of any of this.

**Back up to Configuration Hub after each deploy.** Objects the app writes through SailPoint's APIs are ordinary tenant objects, so Configuration Hub's backups include them. The deploy itself doesn't appear in Configuration Hub's drafts or uploads. With this on, the app asks Configuration Hub for a backup named "After deployment <ticket>" right after each deploy and records whether it appeared. A deploy never fails because of it.

## Checks you can switch on and off

Every plan runs the same core checks (differences, dependencies, blockers, rollback point). The rest are
options. The admin sets the defaults under **Settings › Checks** and can lock any of them;
authors change the unlocked ones per deployment on the New deployment page ("Checks", with a time estimate) or
with `plan --checks "sod=tenant,test_identities=auto"`. The plan and the report record each setting and who
chose it (admin default, admin locked, or the author).

| Check | Values (default first) | What it does |
|---|---|---|
| `source_checks` | `related`, `all`, `none` | Which source connections are tested before and after |
| `source_check_depth` | `connection`, `deep` | Deep adds SailPoint's configuration test and a cluster ping |
| `sod` | `test_identities`, `tenant` | Tenant also estimates new violations across everyone (people who gain one side and hold the other). SailPoint's own SoD prediction always runs for test identities |
| `access_impact` | `true`, `false` | Count who gains or loses each role and access profile |
| `test_identities` | `manual`, `auto` | Auto also picks `auto_test_identities_per_group` (2) people from each affected group: would gain or lose a role, hold a changed role or access profile, in a changed identity profile or lifecycle state, have an account on a changed source |
| `import_preview` | `true`, `false` | SailPoint's SP-Config import preview while planning |
| `config_check_after_deploy` | `false`, `true` | Reads the target again: deployed objects must match the plan (otherwise verification fails); other changes are reported |
| `verify_wait_seconds` | `120` | Time for identity processing before the after-checks |
| `on_verify_failure` | `report`, `rollback`, `rollback_delete` | What happens automatically when verification fails |
| `watch_after_hours` | `0` (off) | Re-check sources and test identities this many hours after a verified deploy, and alert if anything changed |

Older settings (`source_checks`, `verify_wait_seconds`, `auto_rollback`, `rollback_delete_added` at the top
level) still work and become the defaults.

## Deployment path (sandbox → QA → production)

```json
"stages": [
  { "name": "qa",   "target_prefix": "ISC_DST" },
  { "name": "prod", "target_prefix": "ISC_PRD", "requires_previous": true }
]
```

New deployments go to the first stage. A stage with `requires_previous` only takes a deployment that was
deployed **and verified** in the stage before, with the same bundle (same SHA-256 before environment
values): open the QA deployment and choose **Deploy to prod**. It is blocked again at deploy time if the QA
deployment was rolled back or failed its re-check meanwhile. Each stage has its own API client
(`ISC_PRD_TENANT`, `ISC_PRD_CLIENT_ID`, ...), approvals, change windows and environment values.

## Environment-specific values

SP-Config import doesn't apply Configuration Hub's object mappings, so values that differ per tenant (URLs,
hosts, group DNs, email domains) are replaced by the app before planning:

```json
"environments": {
  "prod": { "substitutions": [
    { "find": "hr-sandbox.acme.com", "replace": "hr.acme.com", "types": ["SOURCE"], "path": "connectorAttributes" },
    { "find": "OU=Test,DC=acme", "replace": "OU=Users,DC=acme" },
    { "find": "sandbox-admins", "replace": "iam-admins", "mode": "exact" }
  ] }
}
```

Keys are stage names (or tenant names). `mode` is `contains` (default) or `exact`; `types` and `path` narrow
where it applies. The plan shows every replacement (sandbox value → deployed value), approvers approve the
replaced bundle, and the report keeps the table. Never put secrets here: credentials stay in each tenant.

**Values per tenant** (Settings › Values per tenant, with the feature switched on) do the same with a name for
each value: a placeholder such as `HR_HOST`, the types and path it applies to (`$.connectorAttributes.host`,
`$..host`, `[*]` and `[0]` work), and a value for the sandbox and each stage. Deploys fill in the target's value,
and a plan whose target has no value for a placeholder it uses is marked Needs fixing. Export to Git writes
`%%HR_HOST%%` instead of the sandbox's value, and refuses to save a file that still holds one.

**Owners in the target** (with "Choose owners in the target" switched on). When a sandbox owner isn't in the
target, the plan's caution has a "Choose owner in <target>" button. It searches the target's people by name or
email (reading only) and also offers the person the app signs in as, as a stand-in owner that the plan and report
flag for changing after the deploy. Choosing plans the deployment again, so the new owner is approved. An admin
can tick "Remember for <target>" so every later deployment to that tenant uses the same person; Settings › Owners
in each tenant lists these and can forget one. The app never creates people: on a first deployment, aggregate the
authoritative source first, or use a stand-in.

**Never deploy to a tenant** (same screen) lists objects that exist for one tenant only, such as a test workflow.
They are left out of every plan for the tenants listed, and the plan says so.

## Export to Git

With "Export to Git" switched on and a folder set under Settings › Git, the Export to Git page writes the
sandbox's (or the target's) objects as one JSON file each. Ids, dates and values SailPoint sets itself are left
out, values per tenant become placeholders, and secret fields are left empty. The files are prepared in a
staging folder and checked first: nothing is written to the Git folder while a file still holds a sandbox value.
If pushing is on, the page shows the folder's own remote, and the person confirms it; the app makes a new branch
(never the default branch), commits and pushes with that person's own Git sign-in. GitLab opens a merge request
with the push; on GitHub the GitHub command line opens a pull request if it is installed, otherwise the page links
to one. Plans are not exported.

## Approvals by risk

Each plan gets a risk score (rules, workflows, SoD policies, lifecycle states, sources and identity profiles
weigh most; plus how many people gain or lose access and how many items need review). Extra approvals:

```json
"approval_rules": [
  { "name": "Security review", "when": { "types": ["RULE", "CONNECTOR_RULE", "WORKFLOW", "SOD_POLICY"] },
    "require": { "count": 1, "groups": ["Security Approvers"] } },
  { "name": "Second approver", "when": { "people_over": 500, "risk_at_least": "high" }, "require": { "count": 2 } }
]
```

A rule applies when any of its conditions is true (`types`, `risk_at_least`, `people_over`, `high_findings`,
`stages`). People named only by a rule (e.g. the security group) may approve plans that need them. The
approval panel shows each requirement and who met it.

## Change windows and freezes

```json
"change_windows": [{ "days": [6, 7], "start": "22:00", "end": "04:00", "time_zone": "America/New_York", "stages": ["prod"] }],
"freeze_periods": [{ "from": "2026-12-20", "to": "2027-01-02", "reason": "Year-end freeze", "stages": ["prod"] }]
```

Plans and approvals can happen any time; deploys outside a window or inside a freeze are refused with the
reason. Days are 1 (Monday) to 7 (Sunday); a window may cross midnight.

## Evidence export

After verification, rollback and each re-check the app copies the deployment's records (plan, approvals,
deploy, verification, audit log, report) to your own storage, with `evidence-manifest.json` listing the
SHA-256 of every file. "Copy evidence now" on the plan page (or `iscdm evidence --run ...`) does it on request,
and the plan page warns if a record changed after the last copy.

```json
"evidence": { "folder": "\\\\fileserver\\iam-evidence", "azure_blob": true, "s3": { "bucket": "acme-audit", "prefix": "isc", "region": "us-east-1" } }
```

`folder` can be a network share or a synced SharePoint/OneDrive folder. Azure Blob uses a container SAS URL
in `EVIDENCE_AZURE_SAS_URL` (write and create permission). S3 uses `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY` (and `AWS_SESSION_TOKEN`); give the key write-only access to that prefix, and turn on
S3 Object Lock or Azure immutable storage if the evidence must be unchangeable.

## Also needed: dependencies

After a comparison, the New deployment page lists what the chosen objects refer to that the target doesn't
have (an access profile's source, a source's transforms, a role's access profiles, and so on), followed
through every level, with **Add** and **Add all**. Objects that exist in the target but differ are shown
as optional; the target's version stays in use unless you add them. A reference that exists in neither
tenant is flagged so someone creates it first. "When planning, add anything still missing automatically"
re-checks at planning time, and the plan lists what it added and why. From the command line:
`iscdm export --select objects.txt --with-dependencies required` (or `all`).

## Drift alerts: changes made outside the app

Each stage keeps a starting point (the tenant as the app last knew it). A check compares the tenant with it
and alerts on anything added, deleted or changed directly in the tenant. Objects deployments deploy or roll
back are taken into the starting point without an alert. The Deployments page shows each tenant with
**Check now** and **Accept as is** (approvers and deployers).

```json
"drift": { "every_hours": 6, "stages": ["qa", "prod"], "types": ["SOURCE", "TRANSFORM", "ROLE", "ACCESS_PROFILE", "IDENTITY_PROFILE"] }
```

The first check saves the starting point. A change made directly to an object between that object's deploy
and the next check is taken in without an alert; checking often keeps that window short.

## Approver digest

A daily message (by email to the approver group and to the configured Slack, Teams or webhook channels) with
what is waiting: deployments needing approval (with how long they've waited and their risk), deployments ready
to deploy (and whether a change window applies), ones needing attention, and changes made outside the app.
The Deployments page shows the same one-line summary.

```json
"digest": { "at": "08:00", "time_zone": "America/New_York", "days": [1, 2, 3, 4, 5] }
```

Nothing is sent on days when nothing is waiting, unless `"send_when_empty": true`.

## Templates

Repeat work starts from a template: the objects, test identities, changed checks and the dependency option.
Admins provide templates in the policy (everyone sees them, nobody can change them in the app). Authors save
their own from the New deployment page or from any plan ("Save as a template"). Only the author who saved a
template, or an approver, can delete it.

```json
"templates": [{ "name": "Onboard an application", "keys": ["SOURCE::Acme HR", "TRANSFORM::Acme HR Hire Date"], "include_dependencies": "required", "checks": { "test_identities": "auto" } }]
```

## Check a download

Every release has a `SHA256SUMS.txt` file listing the SHA-256 hash of every file of the release, the desktop
files included, and a build record from GitHub.
Before running a download, check that its hash is the one listed:

- Windows (PowerShell): `Get-FileHash .\ISC-Deployment-Manager-Setup-windows.exe -Algorithm SHA256`, then compare
  the result with the line for that file in `SHA256SUMS.txt`.
- macOS: `shasum -a 256 -c SHA256SUMS.txt --ignore-missing`
- Linux: `sha256sum -c SHA256SUMS.txt --ignore-missing`

To check that the file was built by this repository's release workflow and not changed since:
`gh attestation verify <file> --repo surendravitla/ISC-Deployment-Manager` (needs the GitHub CLI).

The Windows files are not signed with a paid certificate, so Windows SmartScreen warns on first run; the two
checks above are how to know the file is the published one. Where programs can't be run at all, use the
command-line tool or the team server, which need only Node.js or Docker.

The macOS and Linux desktop builds are experimental: the release workflow builds them, and they have not been
run. Windows is the tested desktop platform.

## Editions

| Edition | What it is | For |
|---|---|---|
| Team server | A container image (`ghcr.io/surendravitla/isc-deployment-manager`) or `docker compose` from this repository | Teams; the recommended setup |
| Desktop app | Windows installer, portable program or zip | One person |
| No-program edition | The engine as a Node.js command-line tool (`npm ci && npm run build && npx iscdm`), or the team server | Computers where programs can't be installed or run; pipelines |

## Back up the data folder

Everything the app knows is in its data folder: deployments with their plans, rollback points and activity
records, settings, and the encrypted connections with their key. Back it up like any other record you must
keep. A rollback point exists only as long as its deployment's files do. For one deployment, **Export
evidence (zip)** on its page saves every file with the list of their SHA-256 hashes.

## Adopters

If your team uses ISC Deployment Manager and is happy to be named, open a pull request adding a line here.

## Releases and security review

`npm run release` builds a release in `release/`. It runs every test first and refuses to build with high
or critical runtime vulnerabilities. It contains:

- the product as `.tar.gz`;
- a CycloneDX bill of materials;
- the vulnerability check and the test run;
- `SHA256SUMS`, signed with cosign (`COSIGN_KEY`) or GPG (`RELEASE_GPG_KEY`) when one is set up. This is the
  local build's file. A release on GitHub has one checksum file, `SHA256SUMS.txt`, covering every file there.

Pushing a version tag (`v1.0.1`) runs the same on GitHub, adds a signed build-provenance attestation, and
publishes a GitHub release. The security review is
[docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md); the reporting policy is [SECURITY.md](SECURITY.md).

## Who can do what (Settings › People and approvals)

| Role | What they can do | Set by |
|---|---|---|
| Authors | Compare tenants, create deployments | `roles.authors` |
| Approvers | Approve or reject (never their own) | `roles.approvers` |
| Deployers | Deploy and roll back (never what they approved) | `roles.deployers` |
| Who can open Deployments | See deployments, plans and reports at all | `roles.viewers` |
| Admins | Change the settings | SailPoint tenant admins (always), plus `roles.admins` |

Each role lists ISC **governance groups** and/or user names, for example the group "Deployment Approvers".
Membership is read from the target tenant, so you manage it in ISC. An empty role means anyone signed
in (approvers: anyone except the author). SailPoint tenant admins (ORG_ADMIN) are always admins of the app, so a
new install needs no first-admin step and nobody can be locked out. Add a governance group such as "Deployment
Admins" to make others admins too. The app reads tenant-admin rights from the person's own sign-in; if the sign-in
doesn't carry them, it asks SailPoint through the target connection. Settings shows each person which applies.

**Who can open Deployments.** Left empty, anyone who can sign in may open Deployments and read; the roles above
decide who may act. With people or groups listed, only they, anyone named in another role, and admins can open
it; everyone else sees "You don't have access to Deployments" on every screen and request. With **Tenant admins
need to be listed too** switched on, a SailPoint tenant admin who isn't listed is kept out as well. An admin
can't save settings that would shut themselves out.

**One sign-in per person.** The person behind every action is the owner of the sign-in or personal access token
the app is connected with. People who share one token appear as one person, and the separation rules can't tell
them apart, so each person needs their own. As a second trace, every activity entry made in the desktop app or
on the command line also records the computer name and the account signed in to that computer.

**What the app's own rules can and can't protect.** The tenant is protected by SailPoint: nobody changes a
tenant through this app without a sign-in or token of their own that SailPoint lets make that change, and a
copy of the app with edited files gives nobody such a token. What the settings file holds are this app's own
rules (roles, separation of duties, who can open it). On one person's computer, somebody who can edit that
file can change those rules. So:

- The app notices a settings file edited outside the app, shows a warning to everyone on the Deployments
  page until an admin checks Settings and saves, and records both in the settings history. This shows an
  edit; it can't prevent one.
- **Lock the settings in the target tenant** (Settings, People and approvals). A SailPoint tenant admin
  switches it on; the app then keeps the fingerprint of the saved settings in the target tenant, in one
  transform of its own named "ISC Deployment Manager settings lock" that no identity profile uses and that the
  app never compares or deploys. Every copy of the app asks the tenant whether a lock exists, so the file
  can't switch it off. With a lock, a settings file that isn't the locked one stops planning, approving and
  deploying on that computer (reading still works) until the file is put back or a tenant admin saves
  Settings, and only a tenant admin can change settings or remove the lock. SailPoint's own audit records
  changes to that transform. Each computer with its own settings file must have the same file; teams
  normally share one data folder.
- For rules nobody can edit, keep the data folder where users can't write the settings file: the web version
  on a server, or a shared folder whose settings file only admins may change (ordinary folder permissions).
- Switch on "Respect Configuration Hub approvals" to add an approval kept by SailPoint itself.
- Send evidence to storage the team can't change (Settings, Evidence), so the record of each deployment
  doesn't depend on files on anyone's computer.
- Give deploy rights in SailPoint only to the people who deploy.

**The activity record.** Every activity entry of a deployment carries the SHA-256 of the entry before it. If a
line of the record is changed, removed or added outside the app, the deployment's page says where the record
stops joining up. This shows such edits; it can't show entries cut off the end, or a record rebuilt by someone
who recomputed every hash. Evidence copies in storage the team can't change are the answer to that.

**Closing the app.** Closing the desktop app while a step is running asks first. If it is closed anyway, the
deployment's activity records who closed it, what was running and who had started it; the deployment then
shows "Deploy stopped part-way" with Resume and Roll back.

## Safety rules

- The author can't approve; an approver can't deploy. Approval covers one exact bundle (SHA-256).
- A change ticket is required; blocked object types, plan warnings (Non-Employee sources, unsigned cloud
  rules) and more than 5,000 objects stop the deploy.
- A pending or rejected Configuration Hub draft approval stops the deploy, if that feature is on.
- `checks.on_verify_failure` decides what happens when verification finds unexpected changes, a source that stopped connecting, or a source the deploy created or changed that can't connect. A new source whose secrets are still to be entered in SailPoint is listed as waiting for them and doesn't fail verification.
- Risk-based approvals, change windows and freezes, and the deployment path add their own deploy checks (above).
- With a ticket system, `ticket.require_approved: true` blocks deploys until the change is approved there.

## Notifications (optional, any combination)

Set up the channels under **Settings › Connections** and choose the events under **Settings › Notifications**. The setting names below are only for installs that prefer environment variables.

| Channel | Settings (environment) |
|---|---|
| Email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`; recipients in `policy.notifications.email` (approver group members are emailed when a plan is ready) |
| Slack | `SLACK_WEBHOOK_URL` (incoming webhook) |
| Microsoft Teams | `TEAMS_WEBHOOK_URL` (a Teams *Workflows* webhook; Adaptive Card. The old Office 365 connector webhooks were retired in 2026) |
| Anything else | `WEBHOOK_URL`, `WEBHOOK_SECRET` (JSON POST, signed with HMAC-SHA256 in `X-ISCDM-Signature`) |

Events: planned, approved, rejected, deployed, verify passed/failed, rolled back, failed, watch passed/failed, drift found, digest.
`npx iscdm notify-test` sends a test message to every channel.

Email needs someone to send to: addresses under **Settings › Notifications**, or an approver group whose members have an email address. With neither, the deployment's activity says the email had nobody to send to. On the team server, the button in a message opens the server's own address (`WEBSITE_URL`); the desktop app's messages open the desktop app.

**Links in messages** (Settings › Limits and links). Each message can carry two buttons:

| Button | When | Opens |
|---|---|---|
| Open in the app | "Open in the app" links on (the default) | The desktop app at the deployment, on a computer where it is installed |
| Open in the browser | The web version's address is set to an address other people can reach (not `localhost`) | The web version at the deployment |

Chat apps such as Teams open web links but not app links (`iscdm://`), so "Open in the app" is a web link:

- Without a link page it is `http://127.0.0.1:47613/open?id=<id>`. The desktop app answers it on that computer
  only, while it is open, and comes to the front at the deployment.
- With a link page it also starts a closed app. Put `docs/open.html` on any static host (GitHub Pages works: in
  the repository's settings, Pages, serve the `docs` folder) and enter its address as the link page. The page
  asks an open app first and otherwise starts the app with an `iscdm://` link, which the installer registers
  (the portable app registers itself each time it starts). The deployment id is after `#` in the address, so it
  is never sent to the page's host. The page holds no data and needs no upkeep.

A link only chooses which page the app shows; it can't approve, deploy or change anything. The port (47613 by
default) can be changed in Settings if another program uses it.

## A first deployment to a tenant

A new tenant has no people and no entitlements until its sources are aggregated, so a first deployment goes in
waves. A plan that needs fixing says how many objects are ready now and sorts the rest by what unlocks them:

| Waiting for | What unlocks it |
|---|---|
| People the target doesn't have yet (owners, members named one by one) | Aggregate the authoritative source; or choose an owner in the target or a stand-in |
| Entitlements the target doesn't have yet | Deploy the source, aggregate it, then plan these |
| Connector files | Attach each file when planning |
| Features that are switched off | An admin switches them on under Settings, Features |
| Other objects | Add them to the deployment, or deploy them first |

"Plan the ready objects now" plans only the objects with no blocker, under the same ticket. The others are
listed on the deployment as left for a later one, by what they wait for, and "Plan these as the next deployment"
starts that deployment with them chosen. A usual order: transforms, rules and sources (secrets typed on the deploy screen), then
aggregate, then identity profiles and access profiles, then roles, forms and workflows. Secrets are never
exported by SailPoint: each is listed in the plan to type on the deploy screen or enter in SailPoint afterwards.

## Change tickets (optional)

| System | Settings (environment) | What happens |
|---|---|---|
| ServiceNow | `SN_INSTANCE`, `SN_USER` + `SN_PASSWORD` or `SN_TOKEN` | Reads `change_request.approval`; posts work notes |
| Jira | `JIRA_BASE_URL`, `JIRA_USER` + `JIRA_TOKEN` (Cloud) or `JIRA_PAT` (Server/DC) | Reads the issue status; posts comments |

Connect the system under **Settings › Connections** and choose it under **Settings › Change tickets**. "Must be approved" blocks deploys until the ticket is approved
(`approved_values` lists the accepted values; defaults `approved` for ServiceNow, `Approved` for Jira).
`npx iscdm ticket-check --ticket CHG0012345` shows what the tool sees.

## Command line

Everything the app does is also a command, for pipelines and scripts (`npx iscdm --help`):
`export`, `plan`, `approve`, `apply`, `verify`, `rollback`, `report`, `watch`, `evidence`, `drift`, `sources`,
`notify-test`, `ticket-check`, `demo`. `plan --stage prod --previous runs/CHG1-qa` continues a deployment in the
next stage. Inside the container: `docker compose -f app/docker-compose.yml run --rm app <command>`.

## Least privilege

The connections are API clients (or personal access tokens) you create in each tenant under
**Admin › Global › Security Settings › API Management**. SailPoint limits a client to what its owner may do, so
the owner must be a tenant admin for the plan to see the whole tenant; the scopes then narrow it down.

**To plan, see impact and check drift (read-only mode).** On both tenants:

| For | Scopes |
|---|---|
| Reading configuration | `sp:config:read` |
| Sources, transforms, identity profiles | `idn:sources:read`, `idn:transform:read`, `idn:identity-profile:read` |
| Roles, access profiles, governance groups | `idn:role-unchecked:read`, `idn:role-checked:read`, `idn:access-profile:read`, `idn:workgroup:read` |
| Workflows, forms, connector rules | `sp:workflow:read`, `sp:forms:read`, `idn:rule-management-connector:read` |
| Who is affected (target only) | search and identity read scopes for the test identities |

With these the app can't change anything in either tenant, whatever is clicked. The first plan lists the user
level and scopes it found for each connection and says which object types it could not read.

**To deploy.** Keep the sandbox connection as above. Give the target connection `sp:config:manage` and the
manage scope of each object type you deploy (the table under [Access needed](#access-needed) has them per
feature). On a team server only this connection holds those rights; people sign in with their own identity
and need none of them.

The read-only list has been checked against the app's own scope rules and not yet against a tenant with a
client limited to exactly these scopes.

## Access needed

- **Sandbox client:** `sp:config:read`; read governance groups (to name the groups that approval steps use).
- **Target client:** `sp:config:manage` (SP-Config import and its preview); for the per-object route, create and
  update access profiles, roles, governance groups, form definitions, workflows, SoD policies and lifecycle
  states; Configuration Hub if you use `deploy_via: confighub`; list sources and test their connections; search
  and process identities; identity preview; read governance groups (if roles use them); SoD violation
  prediction (`POST /sod-violations/v1/predict`); for deep source checks, test source configuration and ping cluster.
- **Each extra stage** (e.g. `ISC_PRD_*`) needs the same as the target client.
- **For the features under Settings › Features**, only when switched on (read on the sandbox, manage on the target):

  | Feature | Scopes |
  |---|---|
  | Sources, schedules, native change detection, machine classification | `idn:sources:read`, `idn:sources:manage` |
  | Attribute sync | `idn:attr-sync-source-config:read`, `idn:attr-sync-source-config:manage` |
  | Connector files | `idn:sources-admin:manage` |
  | Connector rules (and their deletes) | `idn:rule-management-connector:read`, `idn:rule-management-connector:manage` |
  | Workflows; parameters; launchers | `sp:workflow:read`, `sp:workflow:manage`; `sp:parameter-storage:read`; `sp:launcher-admin:read`, `sp:launcher-admin:write` |
  | Forms | `sp:forms:read`, `sp:forms:manage` |
  | Event trigger subscriptions | `sp:trigger-service-subscriptions:read`, `sp:trigger-service-subscriptions:manage` |
  | Service desk integrations | `idn:service-desk-integration:read`, `idn:service-desk-integration:manage` |
  | Session, lockout, network and sign-in settings | `sp:auth-org:read`, `sp:auth-org:manage` (or `:update`) |
  | Public identity settings | `idn:public-identity-config:read`, `idn:public-identity-config:manage` |
  | Branding | `idn:branding:read`, `idn:branding:manage` |
  | Access request settings | `idn:access-request-config:read`, `idn:access-request-config:manage` |
  | Notification templates | `idn:notification-templates:read`, `idn:notification-templates:create` |
  | Password policies, password instructions, custom connectors | a user with ORG_ADMIN (no scope names them) |

  The plan's visibility check warns when the target's sign-in has none of a type's scopes.
- **Export to Git** uses the Git sign-in already on the computer (or the server's). The app holds no Git token.
- **Identity processing** (used to refresh canaries in verification) is marked experimental in the SDK; it is
  switched on automatically and the SDK prints a warning when it runs.

## Check on a real tenant first

1. Draft creation. Configuration Hub's API can only create a draft through a one-time `CREATE_DRAFT`
   scheduled action. On some tenants that action is accepted and runs but produces no draft. The app then tells the deployer, after 2 minutes, to open
   Configuration Hub › Uploaded Configurations › `iscdm-<deployment>` › Prepare Draft for Deployment, and
   continues by itself once the draft exists.
   Rollbacks that only remove added objects don't need a draft.
2. `sourceTenant` for drafts made from uploads defaults to the target tenant's name.
3. Governance group members are matched to the signed-in person by identity id from their ISC token, then by
   name or email. Confirm with one approver.
4. ServiceNow, Jira, Teams and Azure DevOps approver lookup: run `ticket-check`, `notify-test` and one pipeline.
5. Access impact uses ISC search: nested access queries (`@access(type:ROLE AND name:"...")`) and `POST /search/v1/count`.
   Compare one role's "gain" count with a search in the ISC UI.
6. Configuration Hub draft issues are read from issue-like fields on the draft; create a draft with a known
   missing reference once and confirm the deploy is stopped.
7. SoD prediction: confirm `POST /sod-violations/v1/predict` answers for your client; if not, the plan shows
   "prediction failed" for each test identity and the other SoD checks still run.
8. Deep source check: `test-configuration` and `ping-cluster` can take longer than a connection test on some
   connectors; time one plan with `source_check_depth: deep`.
9. Config check after deploy: compare one deployed object; SailPoint may add default fields on import. Any
   field it reports as different is shown by name, so you can tell a real difference from a default.
10. Lifecycle states: deleting one on rollback needs the identity profile id in the export; if it is missing the
   state is listed for manual cleanup.

## Known limits

- Configuration Hub never deletes, so rollback can't remove objects a deployment added. The report lists them.
- Deployments never delete anything in the target unless an admin has switched deletes on and the plan lists the
  delete (see "Tenant settings, files and deletes").
- The "still in use" check before a delete can't see rule code that names an object in text, or external systems
  that call a workflow's trigger address; the plan says so for each delete.
- Workflow parameters are matched by name between tenants.
- Identity preview can't evaluate transforms that don't exist in the target yet ("not previewable").
- Keep test identities under 250.
- The tenant-wide SoD estimate counts people who gain one side of a policy and already hold the other; access
  that arrives later (requests, other roles) isn't counted. SailPoint's prediction covers test identities only.
- Re-checks run while the app runs (every 5 minutes it looks for due ones); from the command line, schedule
  `iscdm watch --run ...`.
- Role rules on accounts, entitlements or custom rules can't be predicted before deploy; they are marked as such and checked on test identities afterwards.
- Accounts on a new source exist only after its first aggregation, so they can only be checked after deploy.
- In the desktop app, scheduled checks run only while someone has the app open.
- ISC's per-tenant rate limits (see "Rate limits") are shared with everyone writing to that tenant. The app can
  only count its own calls, so a deploy can still be told to wait because of someone else's.
- Pausing and resuming covers the default route's per-object writes. An SP-Config import or a Configuration Hub
  deploy is one job on SailPoint's side: refused before it starts, it changes nothing; failing part-way, it is
  recorded for rollback (see "Slow jobs").
- The scopes each type needs are listed in `rules/platform-rules.json` from SailPoint's documentation; check them
  against your tenant if a sign-in with custom scopes is blocked.

## Development

Node.js 20 or later: `npm ci`, `npm test` (255 tests), `npm run build`, `npx iscdm demo --out runs`.

## License

MIT. See [LICENSE](LICENSE).

## Screens

| | |
|---|---|
| ![Deployments, with what is waiting and changes made outside the app](docs/screen-dashboard.png) | ![New deployment: compare, choose objects, describe the change](docs/screen-new-deployment.png) |
| ![Approved and ready to deploy](docs/screen-plan-approved.png) | ![Deployed and verified](docs/screen-deployed.png) |
| ![Pre-deploy checks and the checks chosen for this deployment](docs/screen-plan-checks.png) | ![What changes in the target and who is affected](docs/screen-access-impact.png) |
| ![What was checked for each object](docs/screen-coverage.png) | ![Rolled back, with the reason](docs/screen-rolled-back.png) |
| ![Checks chosen per deployment, with locks and a time estimate](docs/screen-checks-panel.png) | ![Approval, deploy, evidence and activity](docs/screen-plan-path-evidence.png) |
| ![Related objects that differ in the target, offered on New deployment](docs/screen-dependencies-templates.png) | ![Changes made outside the app, with Check now and Accept as is](docs/screen-drift-digest.png) |
