# ISC Deployment Manager

| | |
|---|---|
| **Description** | A deployment tool for SailPoint Identity Security Cloud (ISC), not only a backup of it. It plans a change field by field, shows in numbers who is affected, has it approved with separation of duties, fills in each tenant's own values, deploys it, checks it, rolls it back, keeps the evidence, and finds what was changed by hand. With screens and in pipelines; as a server or on a laptop; on Windows, Linux and Docker. |
| **Author** | Surendra Vitla |
| **Legal Agreement** | By using this item, you agree to SailPoint's Terms of Service for the Developer Community. |
| **Supported by** | Community developed. Not part of any SailPoint support plan or SLA. |
| **License** | MIT. See [LICENSE](LICENSE). |

ISC Deployment Manager moves configuration between SailPoint Identity Security Cloud (ISC) tenants the way an auditor and a production owner would want it. It is a
deployment tool: saving the configuration in Git is one of its features, not its purpose.

- **Approvals with separation of duties.** The author can't approve, and the approver can't deploy. Risky changes ask for more people: by type, by risk, by how many
  people are affected. Approvals count for exactly the plan that was read, and are checked again when the deploy starts.
- **What it does to people, in numbers, before it is approved.** Who gains or loses access, who would break a separation of duties policy, who gets another
  lifecycle state. The plan opens with what needs attention in production, the worst first.
- **Rollback.** One click puts back every object as it was, field by field, and removes what was added. What SailPoint never hands out, such as a password, is not touched. A deployment that was cut off is finished or undone, never left half done.
- **Evidence.** Who planned, approved and deployed what, with chained records, a report, a PDF for the change board, and a copy in your own storage or security log.
- **Values per tenant.** One copy of each object works everywhere: addresses, accounts and lists are filled in for the tenant it goes to.
- **Nothing changes behind your back.** It finds what was changed by hand, says who did it, and brings it back or records it in Git. A tenant can be marked as
  changed only through deployments.
- **Production keeps its own.** Addresses, accounts and passwords, and the secrets and on/off state of a workflow stay as production has them. So do the create profile,
  correlation, schema and schedules of a source, each by its own switch. The plan says what was kept.

It has screens for people and a command line for pipelines (GitHub, GitLab, Azure DevOps, Jenkins). It runs as a server for a team or on one person's Windows computer, on
Windows, Linux and Docker.

![The plan of a deployment](docs/screen-plan.png)

## Quick start (10 minutes)

Nothing in these steps changes a tenant.

1. **Get it.** For a team, run the published container image on a server
   ([Install the app: team server](#install-the-app-team-server-docker)). For one person on a Windows computer,
   take `ISC-Deployment-Manager-windows-signed.zip` from the newest release (while the page shows only
   pre-releases, the newest of those): [the signed edition](#on-one-windows-computer-the-signed-edition).
   Check the download first ([Check a download](#check-a-download)).
2. **Sign in to a tenant.** Create the sign-in client ([Set up](#set-up)), put its three values in the settings
   file and start the app. Until then its first page says what is missing. Open it and choose **Sign in to
   SailPoint with SSO**, or the button below it for accounts with a user name and password. Signing in changes
   nothing in the tenant.
3. **Connect your tenants, read-only.** Settings › Connections: add the sandbox and the target, each with a
   connection that may only read ([Least privilege](#least-privilege)). Press **Test** on each. Under
   Settings › Deploying switch on **Read-only mode**.
4. **Compare.** New deployment reads both tenants and lists what is new or changed. Long lists come 25 to a page, with a
   search and a button for each type.
5. **Plan one small thing.** Tick one transform, give it a ticket and a title, **Make the plan**. The plan shows
   every field that would change, who would be affected, and what the sign-ins can and can't see.
6. **When you are ready to deploy,** give the target connection the rights to change what you deploy, switch
   Read-only mode off, and choose how strict approvals should be under Settings › People and approvals.

The Getting started panel on the Deployments page follows the same steps and ticks them off.

SailPoint now calls the platform SailPoint Human Fabric, part of SailPoint Identity Security; this README says
Identity Security Cloud (ISC), the name its APIs and most documentation still use.

Do not install this on a SailPoint Virtual Appliance. Use a separate computer or VM, or the container, on a
network that can reach your tenants.

## Overview

Features that write more kinds of objects start switched off; an admin switches each one on under **Settings, Features**. While one is off, a plan that would
need it is stopped with the reason. Try a new one on your own test tenant first ([TESTING-NEW-FEATURES.md](TESTING-NEW-FEATURES.md)).

Deploy configuration between SailPoint Identity Security Cloud (ISC) tenants, with impact checks, approvals,
rollback and evidence.

It moves your own configuration (roles, access profiles, sources, transforms, workflows and more) from a
sandbox to QA or production, and keeps the proof that each change was checked and approved. It does not
install or upgrade ISC itself. People sign in with their ISC account and:

1. **Create** a deployment: compare sandbox with production, pick objects, enter the change ticket.
2. **Review** the plan: every field that changes in production, and what changes for real identities.
3. **Approve**: someone other than the author, from your approver group. The **Approvals** page lists everything waiting
   for that person, with the risk, what changes and who gains or loses access, and approves or rejects several at once.
4. **Deploy**: someone other than the approver. Each object is written through SailPoint's own APIs
   (or through Configuration Hub, if you prefer); sources and canary identities are checked straight after.
5. **Roll back** with one click if needed, and download the change report for the change board.

No Git or CI tool is needed. Teams that prefer GitHub, GitLab, Azure DevOps or Jenkins can run the same
steps there (see [ci/README.md](ci/README.md)). To keep scripts
you already have, see [ci/YOUR-OWN-PIPELINE.md](ci/YOUR-OWN-PIPELINE.md).

What is covered, and how far each object type and feature has been proven on a real tenant, is listed in
[SUPPORTED.md](SUPPORTED.md). The app works alongside SailPoint's Configuration Hub: it can deploy through a
Configuration Hub draft and respects Configuration Hub approvals.

## Requirements

- Two or more ISC tenants: a sandbox you build in and at least one target (QA, production).
- An OAuth client for signing in, and a personal access token of a service identity for the sandbox and each target (see [Access needed](#access-needed)).
- One of:
  - Docker, to run it on a server for the team;
  - a Windows computer and the signed zip from the Releases page, with nothing to install;
  - Windows, macOS or Linux with Node.js 22 or later, to run it from the source.

## Guide

1. Pick how to run it: [on a server with Docker](#install-the-app-team-server-docker) for a team, [on one Windows computer](#on-one-windows-computer-the-signed-edition), or [from the source](#from-the-source-no-docker).
2. Sign in as a SailPoint tenant admin and complete **Settings** (connections, people, checks).
3. Create a deployment, review its plan, have someone else approve it, deploy, and keep the change report.
4. Try the features under **Settings › Features** on a test tenant first: [TESTING-NEW-FEATURES.md](TESTING-NEW-FEATURES.md).

The rest of this page is the full reference.

## What's in this repository

| Part | Where | What it is |
|---|---|---|
| Engine and `iscdm` command | `src/` | TypeScript, on SailPoint's official SDK (`sailpoint-api-client`) |
| Web server | `server/` | Sign-in, sessions and the way in to the engine. Plain Node.js, no web framework |
| App screens | `ui/` | Deployments, Approvals, New deployment, plan review, Settings and Export to Git (Angular) |
| Container and Windows edition | `app/` | One Node.js container with all three; the start script of the signed Windows edition |
| Pipeline templates | `.github/workflows/`, `ci/` | GitHub Actions, GitLab CI/CD, Azure DevOps, Jenkins |
| Test cases | `docs/TEST-CASES.md` | Every page, tab, option and feature, and how it is tested |
| Tests | `test/` | 364 tests against simulated ISC tenants (with role rules, entitlements, search and sign-in) and simulated ServiceNow, Jira, Slack, Teams and webhook endpoints |

## Set up

Nobody edits code or settings files. The only thing needed before the app starts is the SailPoint OAuth client people sign in with. Everything else is set up on the app's **Settings** page.

**Before you start:** in the tenant people sign in to, create an OAuth client (**Admin › Global › Security Settings › API Management › New**). Use grant types **Authorization Code** and **Refresh Token**, scope `sp:scopes:all` (a person never gets more than their own user level allows), and redirect URL `http://localhost:3000/api/oauth/callback`, or your server's address. Keep its client ID and secret to hand. Later, on the Settings page, you'll also need an API client in the sandbox (read-only, `sp:config:read`) and one in the target; "Access needed" below lists their rights.

## With the app, with a pipeline, or both

The same engine plans, checks, deploys, verifies and rolls back in all three. A team can start with one and add the other
later; the files in Git stay as they are.

| | Approved in | Seen in | For |
|---|---|---|---|
| **The app** | The app, also on a phone | The app | Teams where not everybody works in Git. Governance groups of SailPoint decide who approves |
| **A pipeline** (GitHub, GitLab, Azure DevOps, Jenkins), without any server | The pipeline tool | The pipeline tool, with a full report of each run | Teams that keep the configuration in Git and deploy from there |
| **Both** | Either one, chosen for each pipeline | The app: every deployment in one list, and their evidence in one export | Teams that want one place for approvals and audits. See "In the app too" in [ci/README.md](ci/README.md) |

## Which setup to use

| Setup | For | What enforces the rules |
|---|---|---|
| **Team server** (the main product) | Two or more people, approvals that must hold | The server. It alone holds the connection that can change the target tenant; people sign in with their own SailPoint identity and need no write rights of their own. Settings, approvals and the record live on the server, where users can't edit them |
| **On one Windows computer, signed edition** | One person, or trying the product | The same server, started on that computer by a signed `node.exe` and used in the browser. Only that computer can reach it. Roles and approvals there guide an honest user: someone who can edit the app's files on their own computer can go around them |
| **Read-only mode** (either setup) | A first look, and security reviews | Nothing can be changed. With Settings › Deploying › Read-only mode on, the app plans, shows impact and checks drift, and deploy and roll back are off for everyone, so connections with read rights are enough. Plans leave out source connection tests and SailPoint's import preview, which need rights to change the target |

**No server?** Use the signed edition on a Windows computer: it has the same pages, plans, checks and rollback, for one person or for a team
with a shared folder. The [one command](#one-command-without-the-app) is for scripts, and for one person who prefers a terminal.

What differs between the three ways to run the app (the first page of the Windows edition shows the same):

| | Just me | My team | Company server |
|---|---|---|---|
| Who can see the deployments | Only you | Everyone who can open the shared folder | Everyone you give access to |
| What people install | The Windows app | The Windows app, on every computer | Nothing. They open a web address |
| Where people approve | No approval is needed | On their own computer, in the app | On any computer or phone, in the browser |
| Can someone skip the approval? | No approval is needed | Yes, if they change the app's files or the shared folder | No. People have no access to the app's files |
| Where the tenant connections are saved | On your computer, with encrypted secrets | In the shared folder, with encrypted secrets | On the server only, with encrypted secrets |
| If you close your laptop during a deployment | It pauses. You resume it later | It pauses. You or another deployer resumes it | It continues on the server |
| Scheduled checks and the daily summary | Run only while the app is open | Run only while someone has the app open | Run day and night |
| Can pipelines ask for approval in the app? | No | No | Yes |
| Links in emails and chat messages | Not included | Not included | Open the deployment directly |
| Updating to a new version | On your computer | On every computer | Once, on the server |
| What you need | A Windows computer | Windows computers and a network folder | A Windows or Linux server, a web address and an HTTPS certificate |

Planning, checks, verification and rollback work the same way in all three.

A team that needs approvals nobody can go around runs the team server (the next section) and gives deploy rights
in SailPoint to the server's connection only.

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
3. Start it from the published image. Use the version you checked, for example `1.2.0`; `latest` follows full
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

5. Open `https://<your host>`, sign in as a SailPoint tenant admin, and continue from step 3 of the quick start.

**Who can reach it.** The app has no address limits of its own; your network decides.

- **On the internet**, so that people approve from anywhere, also on a phone with mobile data. Everybody signs in with
  SailPoint first, with whatever second step it asks for. Before opening it: under Settings, People and approvals, fill in
  "Who can view the Deployments page" and "Approvers". While nobody is listed, the app reminds its admins, because everyone who
  can sign in to the tenant could open it. Open port 443 (and 80 if your certificate needs it), never port 3000.
- **Inside your company network or VPN** only, by a rule of your firewall. Emails and chat messages then link to an
  address that opens there alone.

The app itself needs to reach your tenants' API addresses, and your Git, mail and ticket systems if you connect them.

Building from this repository instead: copy `app/.env.example` to `app/.env`, fill it in, and run
`docker compose -f app/docker-compose.yml up -d --build`.

Without `TENANT_URL`, `CLIENT_ID` and `CLIENT_SECRET` nobody can sign in: the server shows one page that says how to
set them up, and answers every other request with a refusal.

The sign-in page has two buttons. **Sign in to SailPoint with SSO** uses the tenant's usual sign-in. **Sign in to
SailPoint with user name and password** opens the tenant's own user name and password page, for accounts that
company single sign-on does not know. Both are SailPoint's pages: the app never sees a password. A link to a
deployment opens that deployment after signing in.

Sign-ins are kept in the server's memory only, never on disk. A sign-in lasts at most 24 hours, ends after 8 hours
without use, and is renewed with SailPoint while it lasts, so a closed account or changed rights are noticed.
Restarting the server signs everyone out; they return to the page they were on after signing in again. A deploy that
was running when the server stopped is shown as paused, and **Resume** carries on after the last object written.

To upgrade, pull the new version and start the container again with the same `-v iscdm-data:/data`; settings,
deployments and saved connections are kept, and people sign in again after the restart. This includes upgrading
from version 1.1: the settings file and the sign-in client stay as they are (`JWT_SECRET` and `SESSION_SECRET`
are no longer used and can be removed from it). Deployments, settings, the encrypted connections and their key all
live in that volume (`app/data/` with docker compose). Back it up: it is your evidence. Without the key, saved
secrets have to be entered again.

## Install the app: team server on Windows Server

For companies that run Windows only. It is the same server as in the Docker image, without Docker, IIS or any other program. It
runs on Windows Server 2022 and 2025; every release is installed, stopped, updated and removed on both by GitHub.

You need: a name for the app that points to the server in your DNS, for example `deployments.company.com`; a certificate for that
name as a `.pfx` file with its private key, from your IT or any certificate provider; and the OAuth client described under
"Before you start", with the redirect URL `https://deployments.company.com/api/oauth/callback`.

1. Download `ISC-Deployment-Manager-windows-signed.zip` on the server, unblock it (Properties, Unblock) and unzip it.
2. In the folder `server`, double-click **Install-Server.cmd** and allow it to run as an administrator.
3. Enter the address, the certificate file and its password, the tenant address, and the client ID and secret.
4. Open the address in a browser and sign in as a SailPoint tenant admin.

What it sets up:

| | |
|---|---|
| The program | `C:\Program Files\ISC Deployment Manager` |
| Deployments, settings, certificate and log | `C:\ProgramData\ISC Deployment Manager`. Only administrators and the app can open it. Back it up |
| Starting | A scheduled task, "ISC Deployment Manager". It starts with Windows, with nobody signed in, and again within a minute if it stops |
| Rights | It runs as `LOCAL SERVICE`, not as an administrator |
| Network | The app answers HTTPS on port 443 itself, and the Windows firewall lets that port in. Port 80 only sends people on to HTTPS, if no other web server uses it |

- **Deployments from Git, or exports to Git:** install Git for Windows on the server as well. Everything else works without it.
- **Update:** unzip the newer download and run its `Install-Server.cmd`. Nothing is asked again; deployments and settings stay.
- **New certificate:** `Install-Server.cmd -CertificateFile C:\new.pfx`.
- **Another port than 443:** put it in the address, `https://deployments.company.com:8443`.
- **IIS or a load balancer answers HTTPS already:** `Install-Server.cmd -BehindProxy`. The app then listens on `http://127.0.0.1:3000` of that
  computer only; pass on the host name people typed.
- **Remove it:** `Uninstall-Server.cmd`. Deployments and settings are kept, unless you add `-RemoveData`.
- **Where scripts have to be signed:** the two scripts are short and readable, and not signed. Your IT can sign them with your
  company's certificate, or run the same steps by hand.

## What it costs to run

The app needs no database and no other paid program.

| Setup | What is needed | Usual cost |
|---|---|---|
| Windows computers with a shared folder | A network folder everybody on the team may write to | None: most companies have one |
| A Windows server you have | About 150 MB of memory for the app. No Docker, no IIS | None |
| A Linux server you have | Docker, and about 150 MB of memory for the app | None |
| A new small server in a cloud | 1 processor, 2 GB of memory, a few GB of disk | What your provider asks for its smallest servers |

A server also needs a name and an HTTPS certificate; neither has to be bought. Inside the company, IT gives both. On the internet,
a cloud provider gives a name with the server, or a subdomain of your own is pointed at it, and Caddy gets a free certificate and
renews it (ports 80 and 443). The app only has to reach SailPoint, so a server inside the company network or VPN is enough and is
the better choice. The Windows edition needs neither.

What does take time: setting the server up once, installing new versions, and keeping a backup of the data folder.

## On one Windows computer: the signed edition

`ISC-Deployment-Manager-windows-signed.zip` is the download for Windows. It holds `node.exe` exactly as
the Node.js project publishes it, signed by the OpenJS Foundation, with the app as readable files beside it.
Windows starts a signed program from a known publisher, so there is no "Windows protected your PC" screen, and
nothing is installed. This project signs nothing in the zip and does not change `node.exe` by a single byte.
Every release starts the zip once on a Windows machine at GitHub, checks the signature there and opens the
app. It was started and connected to a real tenant from a person's own Windows computer.

Unzip the whole zip and double-click **ISC-Deployment-Manager.cmd**. Your browser opens `http://localhost:3000`. Keep the
black window open while you use the app; closing it stops the app. The first time, the page **Connect your tenant** opens:

1. In the tenant you sign in to, an admin creates an OAuth client (**Admin › Global › Security Settings ›
   API Management › New**): grant types **Authorization Code** and **Refresh Token**, scope `sp:scopes:all`, and the
   redirect URL the page shows, with a button that copies it.
2. Enter the tenant address, the client ID and the client secret on the page and press **Check and connect**. The app asks
   SailPoint whether they are right, keeps the secret encrypted on that computer, and shows the sign-in.

There is no file to edit. **Connect another tenant** on the sign-in page changes it later.

It is the same app as on a server, with the same checks and the same rules. What differs is who sees what:

| Two people change the same object | On a server | Two computers, each its own folder | Two computers, one shared folder |
|---|---|---|---|
| Each sees the other's plan, and the later one is held | Yes | No | Yes |
| A deploy stops when the tenant changed since its plan | Yes | Yes | Yes |
| Another person approves | From any device | On the same computer | On their own computer |

Update all computers that share a folder on the same day: version 1.1 doesn't know the newer data and could write over it. From 1.2 on, an older version refuses a folder a newer one has written to.

The first page asks **Just me** or **My team**. For a team, everybody enters the same shared folder: the first person connects the
tenant, the others only sign in. Use a network share, not a OneDrive or Dropbox folder. If the share can't be reached for a while,
the app says so, and a deployment that is running waits up to 30 minutes for it and then goes on. Give only the team
access to it: it holds the saved connections and, unless `ISCDM_SECRETS_KEY` is set, the key they are encrypted with. When to use the server instead: "Which setup to use" above.

`START-HERE.txt` in the zip gives the Node.js version and the SHA-256 of `node.exe`; right-click `node.exe` ›
Properties › Digital Signatures shows the signature. Deployments and settings are kept in
`%LOCALAPPDATA%\isc-deployment-manager-server`, apart from the unzipped folder, so a newer zip finds them again.
To use another folder or port,
rename `settings.example.env` to `settings.env` and set it there. To remove everything, delete both folders. Only that computer can reach the app. A company that allows only
programs from an approved list will refuse this too.

## From the source (no Docker)

Needs Node.js 22 or later.

1. On Windows, double-click **Start-Deployment-Manager.cmd** in the product folder; on macOS or Linux run
   `./app/run-local.sh`. The first start builds the app (a few minutes). It then asks for three things:
   - the tenant address
   - the sign-in client ID
   - the client secret, hidden as you type

   It saves them to `app\.env`, readable by your account only. Later starts take seconds.
2. Your browser opens http://localhost:3000. Click **Sign in to SailPoint with SSO** and sign in as a **SailPoint tenant admin**. Tenant admins are always admins of the app.
3. Open **Settings**. Under **Connections**, enter the sandbox and target API clients and press **Test connection** on each. Then add email, Teams, Slack, ServiceNow, Jira or evidence storage if you use them.
4. Work down the rest of Settings: who may author, approve and deploy, which checks run, deploy windows, the deployment path, notifications, and change tickets. Press **Save settings**.

The **Deployments** page shows what is still missing until setup is complete.

- To stop the app: **Stop-Deployment-Manager.cmd**, or Ctrl+C.
- After unzipping a new version over the old one (your `app\.env` and `app\data` stay): **Stop-Deployment-Manager.cmd**, **Update-Deployment-Manager.cmd**, then **Start-Deployment-Manager.cmd**. On macOS or Linux: `./app/run-local.sh --rebuild`.

## Coming from the desktop app of version 1.1

Version 1.2 has no separate desktop program; the signed Windows edition takes its place. To carry on with the
deployments and settings of the desktop app, set `ISCDM_DATA` in `settings.env` to its data folder (shown there
under Settings, "Where deployments are kept"), and close the desktop app first. A team that shared one network
folder between desktop apps should move to the team server: copy that folder's files into the server's data volume.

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
| Every object, whatever its kind | "People affected by each object", under "Who is affected": one line for each object with the number of people and how they are affected. For an identity profile or a transform: how many people get another lifecycle state, what that state does to them, and who gets or loses a role because their values change (SailPoint is asked about up to 300 people of a profile, picked at random. When the app's own answers are the same for all of them, it works out everybody else; otherwise the numbers are scaled up). For a source and its settings: people with an account on it. For rules, transforms, password policies, connectors and governance groups: what uses them, and the people behind that. For notification templates, branding and tenant settings: everybody in the tenant. For a workflow: its trigger and how often it has run. What SailPoint can't count before a deploy is shown as "Not known". The approval message has the same in short. The first names stand beside each number. **Show people** opens all of them in a panel at the side, 20 on a page: by object and by what happens to them, with a search, a file for Excel, and the query that finds the same people in SailPoint |
| When it reaches people | SailPoint saves a role, access profile, identity profile or transform at once, but gives and removes access only when it processes identities: according to its documentation changed roles once a day at 6:00 PM ([Managing Roles](https://documentation.sailpoint.com/saas/help/access/roles.html)) and changed values of people at 8:00 AM and 8:00 PM ([Processing Identity Data](https://documentation.sailpoint.com/saas/help/setup/identity_processing.html)), in the time zone of the tenant, or after someone selects Apply Changes on the Roles page, which processes every identity in the tenant. The plan and the page of a finished deployment say so |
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

### What a plan shows first

**Needs attention** is the first thing on the page of a plan: what has to be fixed, then what was found in the target or can't be checked, the worst
first. What is good to know, the checks that ran, values, sources, workflows and secrets are folded below. Approving covers all of them.

### Cautions approvers acknowledge

Some findings don't block a plan but are shown to approvers, who acknowledge them by approving:

- A workflow with an HTTP action, on a target where SailPoint refused one before. The workflow is held back and the
  rest deploys (see "Held-back objects"). The deployment page also offers **Plan again without it** before deploying.
- An owner who isn't in the target, matches more than one identity, or is inactive there.
- Workflow fields that hold secrets: SailPoint doesn't export them, so they have to be set again after the deploy.
- Very large workflows (over 1.5 MB).
- Anything somebody has to do by hand afterwards, or that a rollback can't put back.

What only explains how something is written (a source with partial updates,
waiting for SailPoint's rate limits) is a note on the deployment page and in the report. Nobody has to acknowledge it.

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
  source, a lifecycle state's technical name, an SoD policy's type or the query of a general policy).
- **On deploy**, if a write fails the deploy stops there and is recorded as *partial*, listing what was
  already written. Rollback undoes it.

### Secrets

Secrets of your sources, workflows and other objects are never stored. The app's own credentials (the API clients of the tenants, email,
tickets, the Git repository) are kept encrypted, see "Connections and secrets". There is no vault integration in this version.

- **Raw tenant exports are sealed on disk.** SailPoint returns some credentials in plain text, such as a client
  secret or an `Authorization` header typed into a workflow's HTTP step. The bundle, the rollback point
  (`target-before.json`, `target-after.json`), the last comparison and the drift baselines are encrypted
  (AES-256-GCM) with the data folder's key (`connections.key`, or `ISCDM_SECRETS_KEY`). Files left in plain text by
  an older version are sealed the next time the app starts. Keep the key with the data folder: without it, the
  sealed files can't be read.
- **A plan names the people it affects**: name, user name and email, up to 10,000 for each object and each thing that happens
  to them, in `people.json`, encrypted like the exports. They are removed with the other copies of an old deployment. The first
  five of each stand in the plan and the change report too. `ISCDM_PEOPLE_NAMED` in the server's settings sets another number, and 0 names nobody.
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
- **A workflow that calls another one** calls the target's: its id is replaced, also when both are new or call each
  other. The one that is called is made and switched on first. When a workflow is on after the deploy and calls one
  that stays off, the plan names both, whether or not the calling one is part of the deployment.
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
- **A source's schemas, provisioning policies and correlation** are written right after the source, through their own calls,
  and only where they differ. One that only the target has stays; a rollback puts all of them back as they were.
- **Rollback** follows the same rules: the saved copy is written back with partial updates and the target's own
  workflow secret references, never with an import that carries a list holding a secret.

### Deploy order

Each plan shows the steps it will run, in this order:

1. Tenant settings, branding, password instructions, governance groups, password policies, custom connectors.
2. SailPoint's import: rules, connector rules, transforms, and sources that passed the Secret safety check.
3. Sources through their own API, their connector files, schedules, attribute sync, native change detection and
   machine accounts (subtypes, classification, mappings); service desk integrations.
4. SailPoint's import: identity attribute configuration, identity profiles and anything else it covers.
5. Access request settings, notification templates, forms, workflows, access profiles, applications, roles, SoD policies,
   lifecycle states, event trigger subscriptions, and planned deletes.

### Tenant settings, files and deletes

- **Tenant settings** (session, lockout, password, public identity, network, sign-in provider, branding, access
  request settings, password instructions) are changed field by field; the plan lists each field before and after,
  and the "before" is saved for rollback. Fields in the rules file's `never_copy` list (and those added under
  Settings) are never copied.
- **Network allow list** changes are always high risk. The plan shows the address in Settings that the new list is
  checked against; a change that would shut that address out is refused, and the deployer confirms on the deploy
  screen, each time, that it is still the address of the computer the app runs on. A deployment without a list is
  refused where the target has one, because it would open the target to every address.
- **Sign-in provider**: only whether single sign-on is on, and whether people may go around it, is deployed. The
  identity provider's addresses, certificate, names and mapping always stay the target's own: with another tenant's,
  nobody could sign in. Always high risk, and the deployer types the target's name to confirm.
- **Connector files** (for example JDBC drivers) and **custom SaaS connectors** are attached by hand on the
  New deployment page or kept in Git. The plan shows each file's name, size and SHA-256; a connector file is uploaded only when it
  is new or changed in the target. A custom connector is uploaded as a new version, from a finished .zip or from its source
  (see "A custom SaaS connector from its source" below). By default, these need their own "Connector files review" approval. SailPoint keeps
  each file with its source, as if it had been added on the source's connection settings. A rollback that deletes what
  was added takes new files off again. A replaced file can't be put back: the plan names it as a caution first.
- **Deletes** are off until an admin switches them on, and for transforms, connector rules, workflows, forms,
  notification templates and password instructions. A delete is refused while anything in the target still uses
  the object (for a connector rule, sources and service desk integrations are checked), the object is saved
  first, and rollback creates it again.
- **Retire sources, roles and profiles** is a switch of its own, off until an admin switches it on. It adds planned
  deletes of sources, access profiles, roles, identity profiles, lifecycle states, governance groups, SoD and password
  policies, event triggers, service desk integrations, brandings and applications, for an application that is taken out of use.
  Choose its role, access profiles and source together: the deployment deletes them in the right order. The plan
  counts who and what is affected and shows it to the approver as a caution. It stops the plan only where SailPoint
  would refuse the delete: something that stays still uses the object, or an identity profile still has identities.
  A rollback creates the objects again. It can't bring back a source's accounts, entitlements, passwords and files,
  or who had the access; the deployment page lists what is left to do.

Types neither route covers are named in the plan as blockers. Those can still be deployed with
`"deploy_via": "confighub"`. `"deploy_via": "spconfig"` uses the import API alone. Configuration Hub's API
can only make drafts through a scheduled action, and on some tenants that produces no draft. In that case
the app tells the deployer to prepare the draft in Configuration Hub, then continues automatically.

### A custom SaaS connector from its source

Attach a .zip of the connector's source folder on the New deployment page (the .zip GitHub makes of a repository works), or keep the
folder in Git under `custom-connectors/<connector>/`. The app recognizes it by `connector-spec.json` beside `package.json`, builds it and
uploads the result as a new version. No pipeline and no Node.js on anybody's computer are needed.

- **What it does:** fetches the packages that `package-lock.json` names, checks each against the checksum in that file, and puts the
  code and packages into one `index.js`, as SailPoint's template does. The same source always gives the same file, so an unchanged connector is
  recognized and not uploaded again. The approval covers the checksum of the finished file.
- **Nothing of the connector is run** while it is built: no install script and no build script. A connector whose `package.json` has build
  steps of its own gets a caution in the plan that names them.
- **It needs** `src/index.ts` (or `.js`, or the file that `"source"` in `package.json` names), and a `package-lock.json` with checksums, from any npm version.
  A lock file that names another registry works too: the public address is tried, and the checksum decides.
- **The server must reach** `registry.npmjs.org`. A company registry goes in `ISCDM_NPM_REGISTRY` in the server's settings, and its
  access token, if it needs one, in `ISCDM_NPM_TOKEN`. The token is sent to that address only.
- **Refused, with the reason in the plan:** no `package-lock.json` (yarn and pnpm files aren't read), packages taken from Git, packages changed
  after installing (`patch-package`), and parts that are programs for one kind of computer. Build these on a computer as before and
  attach the finished .zip.
- Types aren't checked, as a TypeScript compiler would. Test the connector in the sandbox first.

## Rate limits (shared per target tenant)

SailPoint limits how often some ISC write calls may be made. The limits are **per tenant**: everyone and
everything writing to the same tenant shares one allowance, whatever account or API client they use. That
includes people deploying in Configuration Hub's own screens, other tools and other teams. These are the limits SailPoint
states in its API files on December 30, 2026; the project compares them once a week. They are in `rules/platform-rules.json`, so a change needs no new version, and Settings,
SailPoint platform shows each with what is used of it now.

| Call | SailPoint allows (per tenant) | Used by this app |
|---|---|---|
| Configuration Hub deploy (`POST /configuration-hub/v1/deploys`) | 5 per 10 minutes | Deploys and rollbacks with `"deploy_via": "confighub"` (one each; 2 when a failed verification rolls back automatically) |
| Configuration Hub upload (`POST /configuration-hub/v1/backups/uploads`) | 10 per 20 minutes | The same deploys and rollbacks (one each), and the record of each deploy when "Record in Configuration Hub" is on |
| Create a connector rule (`POST /connector-rules/v1`) | 10 per 20 minutes | New rules from Git, one each |
| Change a connector rule (`PUT /connector-rules/v1/{id}`) | 15 per 10 minutes | Changed rules from Git, one each |
| Delete a connector rule (`DELETE /connector-rules/v1/{id}`) | 10 per 20 minutes | Rollback, when deleting connector rules the deployment added |
| Import connector rules (`POST /connector-rules/v1/import`) | 5 per 20 minutes | An import from the sandbox that has rules in it, one each |
| Upload a connector file (`POST /sources/v1/{id}/upload-connector-file`) | 20 per 10 minutes | Each new or changed file |
| Upload a custom connector (`POST /platform-connectors/v1/{id}/versions`) | 5 per 20 minutes | Each connector |
| Create a transform (`POST /transforms/v1`) | 10 per 5 minutes | Not used: transforms go in one import |
| Change a transform (`PUT /transforms/v1/{id}`) | 15 per 5 minutes | Not used, for the same reason |
| Read one workflow (`GET /workflows/v1/{id}`) | 10 per 10 seconds for each client | Plans and checks, kept to that |
| Connector customizer and UI plugin uploads | 5 per 20 minutes each | Not used |
| Every other call | 100 per 10 seconds for each client and API version | Kept to 80 |

A plan that needs more of these calls than fit says so, with the waiting it means. The deploy writes what fits, waits and
continues automatically. SailPoint has also paused creating and changing workflows that have an HTTP action. Existing ones keep
running. The plan says which workflows have one; if the tenant refuses it, that workflow is held back before anything of it
is switched off, and the rest deploys.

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
  *"SailPoint allows 5 deploys per 10 minutes on acme. The next deploy can start at 14:32."* Without a `Retry-After`,
  it tries twice more after 1 and 2 seconds, then gives the latest time the window can last.
- **Plans count their searches.** SailPoint limits searches per tenant (a plan of 217 access objects was refused
  on a real tenant after 81). Owners and entitlements are looked up 40 to a search, and impact counts stop at
  "Most searches in one plan" (Settings › Limits and links, 60 by default), changed objects first. The plan lists
  what it didn't count. A plan stopped by a limit starts again automatically like a deploy, at most 3 times in a row.
- **A wait is not a failure.** The deployment stays approved and ready, the page shows when it can start, and
  the evidence report lists the wait under "Waits for ISC rate limits". With "Start again automatically after a wait"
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
  SailPoint's, it says so, for example *"Settings keep this app to 2 deploys per 10 minutes on acme (SailPoint allows 5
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
without a new release.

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

SailPoint takes no new or changed identity profile while it is still working through identities, for example just after a
deploy of many roles. That passes automatically, so the deploy says so, waits and tries again, for about ten minutes, before
holding the profile back.

When SailPoint allows it again, **Deploy held-back objects** on the deployment page deploys them under the same
approval, after checking that they haven't changed in the sandbox and that the target hasn't changed since the plan.
If either has, plan them again in a new deployment. The app never retries automatically: every try is a write to the tenant.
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

Off until you switch it on (Settings › Features, "Deprecation notes on the plan"). When on, every plan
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

## Approving several deployments at once

The **Approvals** page is in the header for everyone who may approve, with the number that waits for them. Tick the
deployments, add a comment and approve or reject them together. Each one is still decided on its own on the server, with
the same rules, and recorded with the person, the time and the comment. "Select all" leaves high-risk ones out; they are
ticked one by one. A deployment that deletes objects has to be opened, so the list of what is deleted is read first.
If a plan was made again after the page was opened, its approval is refused until the new plan has been read.

## The same object in two deployments

Several deployments can be planned and approved at the same time. When two of them change the same object on the same
tenant, the app keeps them in order, so neither overwrites the other:

- **New deployment** warns before planning, naming the object, the other deployment and who made it.
- **The one planned first goes first.** The later one is marked **Held** in the list, on its own page and on the
  Approvals page, with the objects they share. It can't be deployed until the first is deployed, withdrawn or rolled back.
- **Once the first is deployed, the later one has to be planned again,** because its plan was made against a tenant
  that has changed since. The new plan compares with what is there now and needs approving again.
- **Rolling back an older deployment** is held while a newer one that changed the same objects is still in place.
  Roll back the newer one first.

Deployments with no object in common, or for different tenants, don't wait for each other. Apart from this, every
deploy still checks that nothing it changes was edited in the target since the plan, whoever edited it.

## Fixing, re-approving and withdrawing a deployment

- **A plan with mistakes isn't sent for approval.** Its status is "Needs fixing", approvers aren't notified, and
  nobody can approve it. The problems are listed under Needs your attention.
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
Hub can't delete, so the app deletes the objects the deployment **created** itself. The page lists them first, with a
warning for sources, which take their accounts with them, and the deployer can clear the box to keep them. On the command
line, `rollback --delete-added` deletes them. Automatic rollbacks delete them only when
`rollback_delete_added` is true in the policy. Cloud rules can only be removed by SailPoint and stay listed.

- **Only some objects.** Several people often deploy under one change request, and one faulty object is no reason to take back the
  rest. Choose "Only some objects" when rolling back and tick them; on the command line `rollback --only "ROLE::Acme Finance,WORKFLOW::Acme Joiner"`,
  in a pipeline `ROLL_BACK_ONLY`. Changed objects get their earlier version, new ones are deleted. A new object that one which stays still uses can't
  be deleted: the app names both. The page, the report, the change request, the ticket and the messages name each object that went back and those
  that stay. The rest can still be rolled back later. The next tenant of the path then needs a new deployment, with the corrected objects.
- When somebody changed one of the objects after the deployment, the app names it and asks before a rollback undoes that change too.
- After a rollback the app reads the objects back. One that SailPoint left as the deployment had it is written once more, and if
  it still differs, the deployment lists the fields to set by hand.
- A deploy that stopped part-way, or failed, can be rolled back the same way: what it wrote is restored or deleted.
- Launchers a deploy created for new interactive workflows are deleted first, then the workflows they start. A
  workflow that is on is switched off before it is deleted, because SailPoint refuses to delete one that is on.
- A source's own settings (schedules, attribute sync, change detection, classification) go with their source.
- When a delete is refused for a reason that can pass (an object still used by another one, a rate limit), the
  object stays listed as still in the target. **Try the deletes again** on the deployment page deletes what is
  left, once a deployer confirms. After a rate limit the app does this automatically at the time it can go on, while it is
  running. Only objects that deployment added are ever deleted.

## Settings screen

Admins change the settings in the app: **Settings**. It has 23 sections in five groups, one shown at a time. What you
change in one is kept while you look at the others, sections with unsaved changes are marked, and **Save settings** is
there from every section. The screen covers:

- the checks every deployment runs, and which ones authors may not change
- how changes are applied, respecting Configuration Hub approvals, and recording each deploy in Configuration Hub (an upload, a backup or both)
- admins, authors, approvers and deployers, separation of duties and the change-ticket rule
- one to three levels of approval, for every deployment or only for riskier ones
- change windows and freezes
- environment-specific values
- where evidence is copied
- the drift check and the daily summary
- limits and links, including a company proxy (without a password in the address) and an extra trusted
  certificate for networks that inspect HTTPS traffic
- **SailPoint platform**: what the app has learned from SailPoint's answers on each tenant, with Mark fixed,
  Restore allowance and Dismiss for admins
  It also lists every SailPoint API the app uses, and which of them SailPoint calls experimental or ending. Once a day the app asks each tenant
  whether the lists it reads still answer. When one stops, or gets an end date, the admins get an email before a deployment needs it. The addresses
  are in `rules/platform-rules.json`: a copy of it in the data folder is used instead, so a moved API needs no new version: name its new
  address under `moved`, as in `{ "GET /roles/v1/{id}": "/roles/v2/{id}" }`. It is asked when the present one no longer answers.

**Connections and secrets** are on the same screen: the SailPoint API clients (sandbox, target and each stage), email, Microsoft Teams, Slack, your own webhook, ServiceNow, Jira, and the evidence stores (Azure and S3). Passwords, client secrets, tokens and webhook addresses are hidden while typed, stored encrypted (AES-256-GCM) in `connections.enc.json` in the data folder, and never returned by any API. The screen shows only whether each one is set, by whom and when. An admin can replace a secret or remove it, but can't read it. SailPoint connections have a **Test connection** button. A value entered on the screen takes effect at once, without a restart, and wins over the same setting in the server's `.env` file. Removing it goes back to the `.env` value, if there is one.

#### The key for the app's own credentials

| | |
|---|---|
| What it protects | The saved connections (`connections.enc.json`), the sign-in client of a laptop (`sign-in.enc.json`) and the copies of tenants in the deployments, all with AES-256-GCM |
| Where it is | In `ISCDM_SECRETS_KEY`, if you set it. Otherwise in the file `connections.key` in the data folder, made on first use |
| Who can read it | With `ISCDM_SECRETS_KEY`: whoever can read that variable, so take it from your secret manager. With the file: the account the app runs under and the administrators of that computer. With a shared folder: everybody who may open the folder |
| Who can't | Nobody sees it in the app, and no API returns it. The people who use the app can replace a saved secret, not read it |

Whoever has both the key and the data folder can read the saved credentials. In production, set `ISCDM_SECRETS_KEY`, so that the two are not in one place. Back the key up
as well, somewhere else than the data: without it, the connections have to be entered again and earlier deployments can't be rolled back.

**To change the key,** or to move from the file to `ISCDM_SECRETS_KEY`:

1. Make a new one: `openssl rand -base64 32`. Take a backup of the data folder, and wait until no deployment is running.
2. Stop the app, on every computer that uses the folder.
3. Put the new key in `ISCDM_SECRETS_KEY` and the one used until now in `ISCDM_SECRETS_KEY_OLD`. If the old one is the file `connections.key`, leave the file where it is and set only the new one.
4. Start the app. Before anything else it writes everything again with the new key, and its log says how many files that were. Interrupted, it goes on at the next start.
5. Take `ISCDM_SECRETS_KEY_OLD` away. Delete `connections.key.replaced`, or keep it with the backups made before today: they still need it.

A key that somebody may have seen is not enough to change: change the credentials themselves too, in SailPoint and the other systems.

Only what the app needs before anyone can sign in stays in `app/.env`: the sign-in client and the data and policy paths.

People who plan, approve, deploy or run the app can read the settings (someone who may only look at deployments can't), but only admins can save them: SailPoint tenant admins, and anyone in the admin list (`roles.admins`, usually a governance group). A save is refused with a plain list of problems if anything is invalid. It is also refused if someone else saved in the meantime, or if it would remove your own admin access. Each save keeps the previous file as `policy.previous.json` and records who changed what in `settings-audit.jsonl`. Templates are saved from a deployment's page.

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
| `config_check_after_deploy` | `true`, `false` | Reads the target again: deployed objects must match the plan (otherwise verification fails); other changes are reported |
| `verify_wait_seconds` | `120` | Time for identity processing before the after-checks |
| `on_verify_failure` | `report`, `rollback`, `rollback_delete` | What happens automatically when verification fails |
| `watch_after_hours` | `0` (off) | Re-check sources and test identities this many hours after a verified deploy, and alert if anything changed |

Older settings (`source_checks`, `verify_wait_seconds`, `auto_rollback`, `rollback_delete_added` at the top
level) still work and become the defaults.

## Two tenants or three, with Git or without

Most companies have two tenants: one to build in (the sandbox) and production. That is the setup the app starts with, and it needs
no deployment path.

| You have | Deployments go | What to set |
|---|---|---|
| **Two tenants, no Git** | Sandbox to production | Settings, Connections: the sandbox and the target. Nothing else |
| **Two tenants and Git** | Build in the sandbox, **Export to Git**, review the pull request, then Git to production, from the app or from a pipeline | The same, and the repository. Git never deploys back into the sandbox |
| **Three tenants** (sandbox, test, production) | Sandbox or Git to test, and the verified deployment from there to production | The same, and the deployment path below |

Put the sandbox itself into the deployment path only when files from Git should go there too, for example to bring a sandbox back to
what is in Git after it was refreshed. From the sandbox, the app then skips it and compares with the next tenant.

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

| What differs | How to set it | In a file |
|---|---|---|
| A text | Its sandbox value and one per tenant. A path is optional | `%%HR_HOST%%` |
| Part of a longer text, such as the host in an address | Tick "Also inside longer text" | `https://%%HR_HOST%%/api` |
| A number, or true or false | Give the path. It stays a number, or true or false | `%%HR_PORT:number%%`, `%%HR_TLS:boolean%%` |
| A list or a group of fields | Give the path and the whole value as JSON, `["OU=Staff"]` | `%%HR_BASES:json%%` |
| Something the sandbox changes often | Give the path and tick "Replace whatever the sandbox has there" | `%%NAME%%`, or with its kind |
| One object only | Under Types write the object: `SOURCE::HR` | the same |
| A workflow secret entered in the target beforehand | Its reference there, `$.secrets.<id>`, as the target's value. The workflow can then stay on | `%%NAME%%` |

**The table of applications** on the same page holds the values of each source and workflow: a row for each address,
account and secret, a column for each tenant. "Find values" reads every tenant and lists the fields that usually differ;
what a tenant has already is filled in. The table can be filled in as files, and the page has a template of each:

| File | Form |
|---|---|
| Excel, or CSV | `Object, Field, Kind`, then a column for each tenant: `SOURCE::HR`, `$.connectorAttributes.url`, `value`, ... |
| `prod.target.properties` | `%%HR_URL%%=https://hr.acme.example`, one file for each tenant |
| Secrets, for the deploy screen only | `{ "ISCDM_SECRET_PRODUCTION_HR_PASSWORD": "..." }`, or lines of `NAME=value` |

A file or column may use the stage's or tenant's name, or a usual word for it: prod, prd, production; uat; test; qa; dev;
sandbox. Where that says too little, the app asks once and remembers (`extras.tenant_names`, `{ "uat": "QA" }`).

In Git, `config/values.csv` and `config/<tenant>.target.properties` are read by a pipeline, and a change of a value plans
the objects it is for. Where several properties files are there and none is named after the stage or tenant, set
`ISCDM_PROPERTIES` to the one to use. The app itself uses its Settings, not those files.

A new object that still has the sandbox's address or account is said on the plan. For the last stage of a deployment path
it blocks the plan, and a missing password stops the deploy before anything is written (`extras.missing_values`,
`{ "QA": "warn", "Production": "block" }`). The author can ask for an exception with a reason (`plan --exception`, or a line
"Exception: ..." in the commit, merge or, on GitHub, pull request message). The plan shows the reason.

A value of the wrong kind, such as a word where a number belongs, blocks the plan. Passwords and keys are never values:
see "Secrets for a deployment from Git".

### Parts of a source each tenant looks after by itself

Under Settings, Values per tenant, each of these can stay as the target has it: create profile, other provisioning policies, correlation, account schema, delete
threshold, schedules, attribute sync, native change detection. All are off at first. It counts for a source that is in the target already, for deployments from the sandbox and
from Git; a new source gets everything. The plan says what was kept. The list can be limited to some sources by name.

## Names per tenant

For objects that are called something else in the target, such as `Workday-NonProd` in the sandbox and `Workday-Prod` in production. Switch it on under Settings,
Names per tenant, and give the name for each tenant of the path: a full name, or one with a `*` for the part that stays. "Matches 12 objects" shows what a name
does before it is saved, and how many of the new names are in the target already.

- **Everything that names such an object follows**: the source of an access profile, the access profiles of a role, the transforms of an identity profile, the rules
  of a source, the sources in a create profile, a source in a search of a policy. The plan lists each one.
- **After the first deployment the app knows the two objects by their ids.** Somebody may rename either of them: they are still the same object, and the app never
  renames an object of production to match a name in Settings. Settings lists the known objects, and an admin can unlink two of them.
- **A person answers what the app can't know.** An object that is in the target already and was never deployed from here is linked only after somebody says so; a full
  name in Settings is that answer, and the plan says what it links to. A text in a workflow, form or other object that is the same words is changed only on request.
  A longer text with the name in it stops the plan until somebody chooses to change or to leave it.
  A name in the code of a rule stops the plan until somebody confirms it, and so does one in the membership rule of a role. An answer needs the approval of
  somebody other than the author, also where Settings ask for none. The plan and the evidence say who answered.
  What an approval confirms, one line for each place, is at the top of the plan under "Needs your attention", on the Approvals page and in the message to the approvers.
- **Technical names of sources.** Code often names a source as `HR [source]` or `HR [source-1798759537125]`. SailPoint makes that name when a source is created, and it is
  another one in every tenant. The app reads the target's from SailPoint's activity log and shows it. In a connector rule it can write it; in a cloud rule it can not.
  This works with names per tenant switched off too.
- **Two sources under one name.** A source has a name and a name that is shown. A new source whose name another one is shown under is stopped.
- **Switched off again**, every object keeps its name and nothing about names is asked or shown. One that was deployed under another name before would then be created a
  second time: the plan says so at the top.
- **What keeps its name**: cloud rules, because SailPoint reviews one with another name as a new rule; tenant settings, notification templates and lifecycle states,
  because SailPoint finds them by their name.
- **Compare, drift, deletes, earlier versions and Git** treat the two as one object. Files in Git keep the names of the sandbox, also when a change made by hand in
  production is recorded there. Values per tenant, secrets and "never deploy" name the object as the sandbox does; who may deploy what, and approval rules, go by its kind.

**In a pipeline.** A pipeline that is connected to the app gets the known objects from it. Without the app, keep `name-pairs.json` of the last run in the repository
(`ISCDM_NAME_PAIRS` names another place). Without that file the plan stops, because an object somebody renamed would be created a second time. For the very first
deployment, add the file with `{}` in it. Answers go into `policy.json`, by the id the plan shows:

```json
{ "extras": {
  "features": { "object_names": true },
  "object_names": [{ "type": "SOURCE", "from": "*-NonProd", "names": { "production": "*-Prod" } }],
  "name_answers": { "link|ROLE::Viewer-Prod||Viewer-NonProd": "yes" } } }
```

### The sandbox's own address

A workflow that calls SailPoint's API, or an email with a link, often has the address of the sandbox written into it. In the target it becomes the target's own
address by itself, for the API, the admin pages and the sign-in page; the plan shows each place. In code it is only said. The address of any other tenant stays and is said.
A value per tenant at the same place counts first.

## Rename an object in a tenant

Switch it on under Settings, Features. New deployment then has "Rename an object": choose the tenant, the object and its new name. The plan lists every object that
has the old name as a text, such as a transform, a create profile or a search, and how many refer to the object by its id and follow by themselves. It is approved,
deployed and rolled back like any other deployment; a rollback gives the old name back everywhere.

- For a source that feeds an identity profile the plan says so, with the number of people, and that is a point that needs attention.
- A name inside code, a form or a workflow stops the plan until somebody has looked at each place.
- The next deployment from the sandbox finds the object under its new name, also when it was never deployed from here before.
- The technical name of a source stays, so rules that use it go on working.
- Transforms, cloud rules, custom connectors, lifecycle states and tenant settings keep their names: SailPoint doesn't let them be changed.

## Roles and workflows, on or off

A workflow or a role that is in the target stays on or off as it is there. Under New deployment you can choose "On or off as here", or leave new roles and all workflows off until
later. The plan says where the two tenants differ, and when a new role is created switched off. An existing role is never switched off with the workflows, because people would lose what it gives.

## Replace a credential

When a token or password changes, every workflow and source that uses it has to follow. With "Replace a credential"
switched on (Settings, Features), the **Credentials** page does it for one tenant:

1. **Find it.** SailPoint never shows a stored secret, so the app searches for what stands beside it: the address, the user
   name or client id, or the name of a parameter. Never type the secret there.
2. **Choose where, and ask.** Workflows that are off, and places of different accounts, are left for a person to tick.
3. **Somebody else approves,** under the same rules as a deployment: levels of approval, windows, read-only.
4. **Type the new one** twice. It goes to SailPoint for that run and is kept nowhere. It can go to one place first.

| Where it is | What happens |
|---|---|
| Parameter Storage | The value is replaced once. Every workflow that reads it follows |
| A workflow step | The step is moved to a parameter: version 3 of SailPoint's web request action. The workflow is off for a few seconds. "Undo: use the old secret again" undoes the move |
| A source | The field is replaced, and the connection tested |
| A step the app can't change | Listed with the reason and a link. Somebody types it in SailPoint's own editor, and "Check what is left" says which are still to do |

The app never writes a secret into a workflow step: SailPoint would keep it as readable text, and the step would fail.
Parameter Storage is offered by SailPoint in some regions only; the page says when a tenant has none. Its values are sealed
on the way, so that only SailPoint's own enclave can open them. The connection needs the scopes `sp:parameter-storage:read`
and `sp:parameter-storage:manage`. "Check for secrets anyone can read" lists steps that hold one as plain text today.
A place somebody changed after the approval is left alone, and one that fails doesn't stop the others.

**Owners in the target** (with "Choose owners in the target" switched on). When a sandbox owner isn't in the
target, the plan's caution has a "Choose owner in <target>" button. It searches the target's people by name or
email (reading only) and also offers the person the app signs in as, as a stand-in owner that the plan and report
flag for changing after the deploy. Choosing plans the deployment again, so the new owner is approved. An admin
can tick "Remember for <target>" so every later deployment to that tenant uses the same person; Settings › Owners
in each tenant lists these and can forget one. The app never creates people: on a first deployment, aggregate the
authoritative source first, or use a stand-in.

**Never deploy to a tenant** (same screen) lists objects that exist for one tenant only, such as a test workflow.
They are left out of every plan for the tenants listed, and the plan says so.

## When a token or client ends

Settings, Connections has a table **When the tokens end** with every SailPoint connection: the token or client in use, its owner, when it ends (in
your time and the tenant's), when it was last used, and whether SailPoint still accepts it. **Check now** asks again; the app looks once a day by itself.
Only the dates are read, never a secret.

- Admins are told 30, 14, 7 and 1 days before the end: in the app, by the channels under Notifications, and in the log of every pipeline run.
- A plan is blocked when the token ends before the deploy window does, and has a caution when it ends within a week.
- The owner or a tenant admin can set a later date in SailPoint, for up to 3 months after it ended. The secret stays the same then.
- If SailPoint refuses the connection in the middle of a deploy or a rollback, the step pauses, says which connection and what to do, and goes on after that.
- A client that isn't a personal access token has no end date. The app shows when it was last used, if SailPoint tells it.

## Compare two tenants, and go back to an earlier version

**Compare** in the menu compares any two connected tenants. It lists what is only in one of them and what differs, opens the fields side by side, and
gives a file for Excel. Of rules, workflows and other long texts only the lines that differ are shown, on the plan page too. Nothing is written.

The same page lists the earlier versions of one object: how it was before and after each deployment. **Plan this version** makes an ordinary plan
from one, with the usual checks and approvals. The kind and the name are chosen from every object of the tenant that the app has a copy of. Each plan keeps one of the sources, roles, access profiles, identity profiles, lifecycle states, workflows, transforms, rules, forms, templates, policies and governance groups, and of any other kind, such as segments, when it deploys one. The name of an object that is gone can be typed. Not possible for sources, identity attributes and uploaded files; the page says why.

## Change request for a change board

Each deployment has **Change request (PDF)**: what changes, who is affected, the risk, the checks, how it is taken back, and the approvals so far. It
is made fresh each time, so it always shows the state of that moment.

## Good practice

Settings, Good practice has ten checks a reviewer would make, for example a role anybody can request without an approval, a workflow that calls an API SailPoint is switching off, or a source without a limit
for accounts that disappear, and rules for names by type (`APP - *`). Each is switched on by itself. They give cautions and stop nothing.

## Security log (Splunk, Microsoft Sentinel, syslog)

Who planned, approved, deployed, rolled back and changed settings can be sent to your security log within five minutes. Set it up under
Settings, Connections: the HTTP Event Collector of Splunk, a data collection rule of Microsoft Sentinel, or a syslog server (TLS by default, port 6514).
Each record carries the checksum of the one before, so a record that is missing or changed shows. While the log can't be reached the records wait and are sent later.

## Export to Git

With "Export to Git" switched on and a folder set under Settings › Git, the Export to Git page writes the
sandbox's (or the target's) objects as one JSON file each. Ids, dates and values SailPoint sets itself are left
out, values per tenant become placeholders, and secrets are never written: a name stands in their place. The files are prepared in a
staging folder and checked first: nothing is written to the Git folder while a file still holds a sandbox value.
If pushing is on, the page shows the folder's own remote, and the person confirms it; the app makes a new branch
(never the default branch), commits and pushes with that person's own Git sign-in. GitLab opens a merge request
with the push; on GitHub the GitHub command line opens a pull request if it is installed, otherwise the page links
to one. Plans are not exported. **Download as a zip** gives the same files to someone who commits from their own computer; it
needs no folder and no push. With a folder set, each file is marked new, changed or the same against what is there.

The files hold all a deploy needs later: names for the ids inside an object, and for a source also the copy SailPoint's
API returns, which has fields an export leaves out. Change `object` in a file; leave `api`, `id` and `references` alone.
A rule's code is in a `.bsh` file (or `.ps1`, for the PowerShell of a directory rule) beside its `.json`, so a review shows its changes line by line. Objects listed
under Settings, Git, "Never export" are left out.
A file is written only when it says something new. SailPoint gives fields and many lists in another order each time it is asked; that is not a change, and the file that is there stays as it
is. There is no limit on the size of an object or the number of files.

**A copy at set times.** Settings, Git, can keep a copy of whole tenants in Git every so many hours: each tenant has a branch of its own (`configuration/<tenant>`), with one commit whenever
something changed and none when nothing did. Files of deleted objects are taken out.

With no folder set, the export goes to the repository under Settings, Connections, with its access token: a new branch
is pushed, never the default one, and the page links to where you open the pull request.

## Deploy from Git

Off until you switch it on (Settings, Features, "Deploy from Git"). A deployment then takes its objects from
one commit of a repository instead of the sandbox. The rest is the same: plan, approval, deploy, verification, rollback
and evidence.

1. An admin enters the repository's https address and an access token under Settings, Connections, "Git repository",
   and presses Test connection. Reading is enough for the token, unless exports are pushed with it too. The branch
   offered first and the folder the files are in are under Settings, Git.
2. On New deployment choose **Git**, a branch, tag or commit, and **Compare Git with** the target.
3. Choose objects and make the plan.

- **The plan holds the commit that was compared,** not the branch. An approval covers that commit only, and the commit is
  on the deployment's page, in its report and in its evidence.
- **The sandbox isn't read at all.** References are found in the target by name.
- **Values per tenant:** a `%%NAME%%` placeholder becomes the target's value. One without a value blocks the plan.
- **Files that aren't objects** can be kept in the same folder and go with the object they belong to. They are uploaded
  when new or changed, are part of what is approved, and need their feature switched on (Connector files, Custom SaaS
  connectors, Branding):

  | Path in the folder | What it is |
  |---|---|
  | `connector-files/<source>/<file>` | Files a source needs, such as a JDBC driver |
  | `custom-connectors/<connector>/<file>.zip` | A finished custom connector, one .zip. Chosen automatically on New deployment |
  | `custom-connectors/<connector>/` with its `connector-spec.json`, `package.json` and `package-lock.json` | The source of a custom connector. The app or the pipeline builds it |
  | `branding-logos/<branding>/<tenant or stage>.png` | The logo for one tenant; `default.png` is for the others |

- **A file that was deleted deletes nothing.** Choose a delete under "Only in" the target, as before.
- The address must be https without a redirect. The token is kept encrypted with the other connections and is never put
  on a command line, in a message or in a plan. Symbolic links, hooks and files over 20 MB are refused.

**From one place only.** Under Settings, Git, "Deployments may come from" can be limited to the sandbox, to Git, or to the Git
pipeline. With the last one this app plans and deploys nothing, and can still roll back what it deployed. For the
first two the app keeps a marker in each target tenant (a transform that nothing uses, never compared or deployed), and a
pipeline that finds it plans and deploys nothing. A plan made
before the setting changed can't be deployed against it.

**Look at the result first.** `iscdm build --folder config --tenant "Production" --out built` writes the files as that tenant
would get them, with its values filled in, and contacts no tenant. It lists values that are missing and then ends with
code 1. Secrets stay names.

A pipeline can do the same by pull request, with no server: see [ci/github/README.md](ci/github/README.md).

### Secrets for a deployment from Git

A secret is never in a file. Where one belongs, the file says `${secret:NAME}`, for example `${secret:HR_PASSWORD}`, and
the deploy reads it from the variable `ISCDM_SECRET_HR_PASSWORD`, on the server or in the pipeline that deploys. An export
writes these names automatically; you may change them.

- A tenant's own variable comes first: `ISCDM_SECRET_PRODUCTION_HR_PASSWORD` (the stage's or the tenant's name), then
  `ISCDM_SECRET_HR_PASSWORD`. A new source's secret is found by that name without an entry in Settings.
- Many at once: `ISCDM_SECRETS_JSON` holds a JSON object of such names and values (on GitHub `${{ toJSON(secrets) }}`), or
  `ISCDM_SECRETS_FILE` names a file with one. An entry named `ISCDM_SECRETS_...` may hold such an object itself.
- Only variables that start with `ISCDM_SECRET_` can be read, so a file can't ask for the app's own credentials, and only
  a field that holds a secret can have a token.
- The plan shows each secret's name and field, never its value. If a variable isn't set when the deploy starts, the deploy
  stops before writing anything. On the deploy screen it can be typed instead.
- Sources, service desk integrations and event trigger subscriptions can be given a secret. A new secret in a workflow is
  entered in SailPoint.
- **A secret already set in the target is left alone.** To change one, for example after a password change, an admin
  switches on "Replace secrets already set in the target" under Features and the author ticks it on the deployment. It
  works for sources, not for secrets inside a list. The plan is then high risk and says which are replaced, because
  the old ones can't be read and a rollback can't put them back.

## Who checks, who reviews and who approves

An approver is often a manager and does not work in SailPoint every day. So each person gets their own part:

1. **The developer writes a note** about each point that needs attention, and presses "I checked these, send for approval". Nobody is asked before
   that. A plan without such points goes to the approvers at once.
2. **The approver gets a short plan**, in the email, on the Approvals page and on the deployment: everything that needs attention with the
   developer's note, who gets or loses which access, the objects, the risk, where it goes, when and by whom, and how long the approval is valid.
   Production has a red label. "Technical details" opens the whole plan.

**What needs attention** is one of two kinds, and nothing is shown on a guess:

| | What it says |
|---|---|
| **Found** | The app read it. It says what was read, where, when and what came back. "Show how this was checked" opens the request and the answer, without secrets. Both are in the evidence zip |
| **Can't check** | Only SailPoint can know it, and the point says why |

Only what was found raises the risk. Everything else is under "good to know".

The email has one button. It opens the deployment after a sign-in and never approves anything by itself. An approval for Production and a
rejection are asked once more, with the number of points that need attention.

**Levels of approval** (Settings, People and approvals). One to three, asked one after the other. They are the only thing that asks for an approval:
deletes, rules, connector files, exceptions, names and identity profiles are points that need attention, and add none.

| For each level | |
|---|---|
| Name | For example Technical review or Manager approval |
| Governance groups or people | Nobody named: anyone who can open the app, except the author |
| Approvals needed | How many people of this level |
| When it applies | Always, Production only, or only for riskier changes: something is deleted, people's access changes, or the risk is medium or high |

Two levels are set at first for Production (the last tenant of the deployment path), and one for the other targets, which can have levels of their own. The
plan shows which levels apply and why. One person can approve only one level, and never a change they wrote. Only the people whose turn it is get a
message. The page warns when only one person can answer at a level. Planned again, all levels start from the beginning. A settings file of an older
version goes on working: its number of approvals and its approval rules become levels.

A change advisory board approves in your ticket system, for example ServiceNow, and not here. Its change number goes with the deployment, and the
**Change request (PDF)** can be attached to it.

SailPoint also asks for an approval of each changed connector rule, in the tenant. That is not one of these levels. The plan says it, and the
deployment shows "Deployed, connector rule waits for approval in SailPoint" until then.

**Reminders and how long an approval is valid:** a reminder after 24 hours without an answer, three at most. An approval is valid for 7 days for
Production, where it always has an end, and for 30 days for other targets.

**Steps after the deployment.** "Add the members" to a new group can be planned as a step, with the person who does it. It stands on the list and in the
report, and its person is reminded until it is done. The app looks in the tenant by itself: the deployment is finished when
everybody the step names is in the group, found by email address. Marked as done before that, it says "Marked done by X, but it isn't" and who is still missing.

**Checked again before the deployment.** Days can pass between the plan and the deployment, so the same checks run once more right before anything is
written. What was solved or changed since is shown and goes into the evidence. Something new, or worse than in the plan, stops the deployment: nothing is
written, its developer and those who approved it get the difference, and the new plan needs a new approval. Worse is more than a
tenth more people who get or lose access, or a higher risk. The page and the email say why more people are affected: who was added to the tenant since the plan, and whose details changed. The members of a group never stop it, because they never come along: the change is only said. Started more than 4 hours before or after the planned time, the page says so first and the change report names it.

**Levels that can't be finished** are not saved for Production: one person approves one level only, and the author of a change none. The app works out the
worst case, where somebody listed under Authors asks and the people a later level needs approved an earlier one, and says which level is short of whom.

**How strict.** "No approval" is no level, "A second person approves" is one, and "Strict" is at least two levels that apply to
every change for Production, a change ticket, and only this copy of the
app deploys. Any other mix shows as "Custom". Once Strict is saved, one admin alone can't change the approval rules (levels, people, ticket, path, "Only this
copy of the app may deploy"): the change waits until a second admin confirms it, lapses after as many days as an approval for Production is valid, and every approver and every admin named in Settings gets an email at once. So
Strict needs two admins. One of them, who asks, is an admin of the SailPoint tenant. The second can be any admin of the app. Each change is in the activity, and the next change reports say "Approval rules changed by X on" and the date.

**The developer's notes in a pipeline.** The plan in the comment on the pull request shows each point that needs attention with a short code.
Write `Note 1a2b3c4d: your note` on a line of its own in a commit message, on GitHub also in the description of the pull request. The next plan shows
the note under its point, and the approver in the app gets both, in the email too. Without a note the pipeline stops before the approval and names the point.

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

## Risk

Each plan gets a risk: low, medium or high. Rules, workflows, separation of duties policies, lifecycle states, sources and identity profiles weigh
most, and the number of people whose access changes and of points that were found counts too. What the app can't check doesn't raise it. The risk asks
for no approval by itself: a level of approval can apply "only for riskier changes", see above.

## Change windows and freezes

```json
"change_windows": [{ "days": [6, 7], "start": "22:00", "end": "04:00", "time_zone": "America/New_York", "stages": ["prod"] }],
"freeze_periods": [{ "from": "2026-12-20", "to": "2027-01-02", "time_zone": "America/New_York", "reason": "Year-end freeze", "stages": ["prod"] }]
```

Plans and approvals can happen any time; deploys outside a window or inside a freeze are refused with the
reason. Days are 1 (Monday) to 7 (Sunday); a window may cross midnight, and the
same time twice is the whole day. Without a time zone, both count in UTC.

## Evidence export

After verification, rollback and each re-check the app copies the deployment's records (plan, approvals,
deploy, verification, audit log, report) to your own storage, with `evidence-manifest.json` listing the
SHA-256 of every file. "Copy evidence now" on the plan page (or `iscdm evidence --run ...`) does it on request,
and the plan page warns if a record changed after the last copy.

```json
"evidence": { "folder": "\\\\fileserver\\iam-evidence", "azure_blob": true, "s3": { "bucket": "acme-audit", "prefix": "isc", "region": "us-east-1" } }
```

`folder` is a full path on the computer that runs the app: a network share, or a SharePoint or OneDrive folder
synced to that computer. A web link is refused. Azure Blob uses a container SAS URL
in `EVIDENCE_AZURE_SAS_URL` (write and create permission). S3 uses `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY` (and `AWS_SESSION_TOKEN`); give the key write-only access to that prefix, and turn on
S3 Object Lock or Azure immutable storage if the evidence must be unchangeable.

**Many at once.** "Export evidence" above the list of deployments puts everything the list shows, at most 100, into one .zip:
a folder for each deployment with its manifest, and `deployments.csv`, which says for each who asked, approved, deployed and
rolled back, when, and how it ended. Search first to choose, for example by tenant, person or pipeline. Deployments of
pipelines that send their records to the app are in it too. The export of the target that a rollback uses stays with the
pipeline.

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

**Changed only through deployments.** Under Settings, Drift and daily summary, a tenant can be marked this way. Then every change made by hand is a violation: the tenant is checked
at least every 6 hours, the admins are told whatever is chosen under Notifications, and accepting the change needs a reason that is kept in the history.

Under each list of changes there are two ways on. **Bring back as it was** makes a plan that sets the objects back to the starting point, with the usual checks and approvals: changed
and deleted objects come back, and added ones are deleted when "Delete in the target" is switched on. **Record it in Git** prepares the files of exactly those objects, and takes out the
files of deleted ones.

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

Every release has a `SHA256SUMS.txt` file listing the SHA-256 hash of every file of the release, and a build
record from GitHub.
Before running a download, check that its hash is the one listed:

- Windows (PowerShell): `Get-FileHash .\ISC-Deployment-Manager-windows-signed.zip -Algorithm SHA256`, then compare
  the result with the line for that file in `SHA256SUMS.txt`.
- macOS: `shasum -a 256 -c SHA256SUMS.txt --ignore-missing`
- Linux: `sha256sum -c SHA256SUMS.txt --ignore-missing`

To check that the file was built by this repository's release workflow and not changed since:
`gh attestation verify <file> --repo surendravitla/ISC-Deployment-Manager` (needs the GitHub CLI).

In the Windows zip, `node.exe` carries the signature of the OpenJS Foundation; the app's own files are readable
text and not signed. The two checks above are how to know they are the published ones.

## Editions

| Edition | What it is | For |
|---|---|---|
| Team server | A container image (`ghcr.io/surendravitla/isc-deployment-manager`) or `docker compose` from this repository | Teams; the recommended setup |
| Signed edition for Windows | A zip with a signed `node.exe` and the app | One person, or trying the product |
| No-program edition | The engine as a Node.js command-line tool (`npm ci && npm run build && npx iscdm`), or the team server | Computers where programs can't be installed or run; pipelines |

## Back up the data folder

Everything the app knows is in its data folder: deployments with their plans, rollback points and activity
records, settings, and the encrypted connections with their key. Back it up like any other record you must
keep. A rollback point exists only as long as its deployment's files do. For one deployment, **Export
evidence (zip)** on its page saves every file with the list of their SHA-256 hashes.

### Keep the data folder small

The copies of a tenant are packed (to about a tenth) and encrypted. When the disk gets full, the app says so below 2 GB, and starts nothing new
below 200 MB. An admin can free space in two ways:

- **Now:** Settings, Where deployments are kept, **Delete now**. Choose the dates between which the deployments finished, and whether to delete only their
  rollback copies or their records as well. **Preview** shows what will be deleted and how much space it frees.
- **Automatically:** choose an age for rollback copies (1 day to 1 year) and one for deployment records (1 week to 2 years) under **Delete automatically**, and save the settings.
  Only what is older than that is deleted. Both start at "Never delete".

| | Rollback copy | Deployment record |
|---|---|---|
| What it is | A copy of the tenant from just before the deployment | The plan, approvals, results and history |
| Size | Large, most of the space | Small |
| Needed for | Rolling that deployment back | Audits |
| After it is deleted | The deployment can't be rolled back any more; its record stays | One line stays in `removed-deployments.jsonl`: the ticket, the title, who was involved, the date, the result and who deleted it |

Deployments that are in progress or waiting for approval are never deleted. Those that can still be rolled back are kept too, unless you include them; most successful
deployments are never rolled back, so without that option little may be freed. If you copy evidence to your own storage, a record is kept until its copy is there. The app
never deletes the copies in your own storage: use a retention rule there (S3 Lifecycle, Azure Blob lifecycle management).

## Adopters

If your team uses ISC Deployment Manager and is happy to be named, open a pull request adding a line here.

## Releases and security review

`npm run release` builds a release in `release/`. It runs every test first and refuses to build with high
or critical runtime vulnerabilities. It contains:

- the product as `.tar.gz`;
- two CycloneDX bills of materials: the engine and server, and the packages built into the screens;
- the vulnerability check and the test run;
- `SHA256SUMS`, signed with cosign (`COSIGN_KEY`) or GPG (`RELEASE_GPG_KEY`) when one is set up. This is the
  local build's file. A release on GitHub has one checksum file, `SHA256SUMS.txt`, covering every file there.

Pushing a version tag (`v1.0.1`) runs the same on GitHub, adds a signed build-provenance attestation, and
publishes a GitHub release. The security review is
[docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md); the reporting policy is [SECURITY.md](SECURITY.md).

## Who can do what (Settings › People and approvals)

| Role | What they can do | Set by |
|---|---|---|
| Authors | Compare tenants, choose objects, plan and send for approval. They don't change anything in a tenant | `roles.authors` |
| Approvers | Approve or reject (never their own) | `roles.approvers` |
| Deployers | Press Deploy after the approval, and roll back (never what they approved). Only they write to a tenant | `roles.deployers` |
| Who can view the Deployments page | Only look at deployments, plans and reports. Authors, approvers, deployers and admins get in anyway | `roles.viewers` |
| Admins | Change the settings | SailPoint tenant admins (always), plus `roles.admins` |

Each role lists ISC **governance groups** and/or people, for example the group "Deployment Approvers". Write people
with their user name, email address, display name or uid. When you save, the app looks them up in SailPoint and writes
their user name, because that is what SailPoint tells the app when somebody signs in. Group membership is read from the
target tenant, so you manage it in ISC. An empty role means anyone signed
in (approvers: anyone except the author). SailPoint tenant admins (ORG_ADMIN) are always admins of the app, so a
new install needs no first-admin step and nobody can be locked out. Add a governance group such as "Deployment
Admins" to make others admins too. The app reads tenant-admin rights from the person's own sign-in; if the sign-in
doesn't carry them, it asks SailPoint through the target connection. Settings shows each person which applies.

**Who can view the Deployments page.** Left empty, anyone who can sign in may open Deployments and read; the roles above
decide who may act. With people or groups listed, only they, anyone named in another role, and admins can open
it; everyone else sees "You don't have access to Deployments" on every screen and request. With **Tenant admins
need to be listed too** switched on, a SailPoint tenant admin who isn't listed is kept out as well. An admin
can't save settings that would shut themselves out.

**One sign-in per person.** The person behind every action is the owner of the sign-in or personal access token
the app is connected with. People who share one token appear as one person, and the separation rules can't tell
them apart, so each person needs their own. As a second trace, every activity entry made on
the command line also records the computer name and the account signed in to that computer.

**What the app's own rules can and can't protect.** The tenant is protected by SailPoint: nobody changes a
tenant through this app without a sign-in or token of their own that SailPoint lets make that change, and a
copy of the app with edited files gives nobody such a token. What the settings file holds are this app's own
rules (roles, separation of duties, who can open it). On one person's computer, somebody who can edit that
file can change those rules. So:

- The app notices a settings file edited outside the app, shows a warning to everyone on the Deployments
  page until an admin checks Settings and saves, and records both in the settings history. This shows an
  edit; it can't prevent one.
- **Only this copy of the app may deploy** (Settings, People and approvals). Anybody can start the app on their own computer and
  choose to work alone, where no approval is asked for. To stop that, a SailPoint tenant admin switches this on in the company's
  copy. The app then keeps a marker in every tenant of the deployment path: one transform of its own named "ISC Deployment Manager
  settings lock" that no identity profile uses and that the app never compares or deploys. Every other copy of the app finds it,
  refuses to plan, approve or deploy, and says where to ask instead. Another copy can't change the marker, not even for a tenant
  admin. It also holds the fingerprint of the saved settings, so a settings file changed outside the app stops this copy too, until
  the file is put back or a tenant admin saves Settings. If the company's copy is gone for good, a tenant admin deletes that
  transform in SailPoint. SailPoint's own audit records every change to it.
- The marker stops the app, not SailPoint: somebody with write rights in the tenant can still change it directly. Give those rights to
  the connection of the company's copy only, and let "Changes outside the app" (Settings, Drift and daily summary) report the rest.
- For rules nobody can edit, keep the data folder where users can't write the settings file: the team server.
- Switch on "Respect Configuration Hub approvals" to add an approval kept by SailPoint itself.
- Send evidence to storage the team can't change (Settings, Evidence), so the record of each deployment
  doesn't depend on files on anyone's computer.
- Give deploy rights in SailPoint only to the people who deploy.

**The activity record.** Every activity entry of a deployment carries the SHA-256 of the entry before it. If a
line of the record is changed, removed or added outside the app, the deployment's page says where the record
stops joining up. This shows such edits; it can't show entries cut off the end, or a record rebuilt by someone
who recomputed every hash. Evidence copies in storage the team can't change are the answer to that.

**Stopping the app.** If the app or its computer stops while a step is running, the deployment shows "Deploy
stopped part-way" with Resume and Roll back.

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

Email needs someone to send to: addresses under **Settings › Notifications**, or an approver group whose members have an email address. With neither, the deployment's activity says the email had nobody to send to.

**Links in messages.** Each message carries an **Open in the browser** button that opens the deployment. The
address is the server's own (`WEBSITE_URL`), or the one an admin enters under Settings › Limits and links. A
`localhost` address only opens on one computer, so no link is sent for it. Someone who is signed out signs in
first and then lands on the same deployment. A link only chooses which page opens; it can't approve, deploy or
change anything.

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
`deploy`, `export`, `plan`, `approve`, `apply`, `verify`, `rollback`, `report`, `watch`, `evidence`, `drift`, `sources`,
`notify-test`, `ticket-check`. `plan --stage prod --previous runs/CHG1-qa` continues a deployment in the
next stage. Inside the container: `docker compose -f app/docker-compose.yml run --rm app <command>`.

### One command, without the app

`deploy` plans, shows the plan, asks, deploys and checks, in one go. It needs Node.js 22 or later and the source of a release
(`npm ci`, then `npm run build`), and the target's connection in `ISC_DST_TENANT`, `ISC_DST_CLIENT_ID` and `ISC_DST_CLIENT_SECRET`:

```sh
npx iscdm deploy --ticket CHG1 --folder config            # the files of a folder; --select objects.txt for some of them
npx iscdm deploy --ticket CHG2 --select objects.txt       # straight from the sandbox (ISC_SRC_TENANT and so on)
npx iscdm rollback --run CHG1 --actor "$USER"             # from any folder
```

`--yes` answers the question, for a script. The plan has the same blockers, checks and rollback point as in the app. Where the policy asks for an
approval, it stops before anything is written, also with `--yes`; after `approve` it goes on with `deploy --run CHG1`. A deploy that paused goes on the
same way. Exit codes: 0 done, 1 blocked or failed, 3 the check afterwards found something, 75 waiting or paused, 76 not approved yet.

The records are kept in `.iscdm/runs` in your home folder (`ISCDM_RUNS` names another one), readable by whoever can read that folder. Keep it: a rollback needs it.

What it doesn't have, compared with a server or the signed edition: pages, sign-in with SailPoint (the names of author, approver and deployer
are what the command was given, so an approval there is a note and not a control), scheduled drift checks, the daily summary, protection
from a second computer deploying the same object at the same time, and going on by itself after the computer was switched off.

## Least privilege

The connections are personal access tokens of a service identity in each tenant (its **Preferences › Personal Access
Tokens**; see [Access needed](#access-needed)). SailPoint limits a token to what its owner may do, so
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

**Use a personal access token of a service identity for each tenant.** Make an identity that isn't a person, give it the
Admin user level, sign in as it once and create its token. A client made under API Management with the Client Credentials grant
has no user behind it, and SailPoint refuses many administrative calls without one.

**Then people need no admin rights in the tenant.** Everyone plans, approves and deploys through the app with an ordinary user
level and a role under Settings, People and approvals, so every change has a plan, an approval and a record. Keep one or two
admins for emergencies and for what the app doesn't do, such as virtual appliances. Switch on the check for changes made outside the
app: it lists what they change. A connector rule needs one of them too, since SailPoint waits for an admin
other than the one who sent it. Limit who can reach the app's server and its data folder: they hold the connections.

- **Sandbox client:** `sp:config:read`; read governance groups, segments, forms and
  workflows (to name what approval steps and access items use).
- **Target client:** `sp:config:manage` (SP-Config import and its preview); for the per-object route, create and
  update access profiles, roles, governance groups, form definitions, workflows, SoD policies and lifecycle
  states; Configuration Hub if you use `deploy_via: confighub`; list sources and test their connections; search
  and process identities; identity preview; read governance groups (if roles use them); SoD violation
  prediction (`POST /sod-violations/v1/predict`); for deep source checks, test source configuration and ping cluster.
- **Each extra stage** (e.g. `ISC_PRD_*`) needs the same as the target client.
- **For the features under Settings › Features**, only when switched on (read on the sandbox, manage on the target):

  | Feature | Scopes |
  |---|---|
  | Sources, schedules, native change detection, machine accounts | `idn:sources:read`, `idn:sources:manage` |
  | Attribute sync | `idn:attr-sync-source-config:read`, `idn:attr-sync-source-config:manage` |
  | Connector files | `idn:sources-admin:manage` |
  | Connector rules (and their deletes) | `idn:rule-management-connector:read`, `idn:rule-management-connector:manage` |
  | Retire sources, roles and profiles | the manage scope of each type, and `sp:search:read` to count who is affected |
  | Workflows; parameters; launchers | `sp:workflow:read`, `sp:workflow:manage`; `sp:parameter-storage:read`; `sp:launcher-admin:read`, `sp:launcher-admin:write` |
  | Forms | `sp:forms:read`, `sp:forms:manage` |
  | Event trigger subscriptions | `sp:trigger-service-subscriptions:read`, `sp:trigger-service-subscriptions:manage` |
  | Service desk integrations | `idn:service-desk-integration:read`, `idn:service-desk-integration:manage` |
  | Session, lockout, network and sign-in settings | `sp:auth-org:read`, `sp:auth-org:manage` (or `:update`) |
  | Public identity settings | `idn:public-identity-config:read`, `idn:public-identity-config:manage` |
  | Branding | `idn:branding:read`, `idn:branding:manage` |
  | Access request settings | `idn:access-request-config:read`, `idn:access-request-config:manage` |
  | Notification templates | `idn:notification-templates:read`, `idn:notification-templates:create` |
  | Password policies, password instructions, custom connectors, applications | a user with ORG_ADMIN (no scope names them) |

  The plan's visibility check warns when the target's sign-in has none of a type's scopes.
- **Export to Git** with a folder set uses the Git sign-in already on the computer (or the server's). The repository under
  Settings, Connections has an access token of its own, kept encrypted like the other connections.
- **Identity processing** (used to refresh canaries in verification) is marked experimental in the SDK; it is
  switched on automatically and the SDK prints a warning when it runs.

## Check on a real tenant first

1. Draft creation. Configuration Hub's API can only create a draft through a one-time `CREATE_DRAFT`
   scheduled action. On some tenants that action is accepted and runs but produces no draft. A tenant without the licence for scheduled actions refuses it. The app then tells the deployer (after 2 minutes, or at once without the licence) to open
   Configuration Hub › Uploads › `iscdm-<deployment>` › Prepare Draft for Deployment, and
   continues automatically once the draft exists.
   Seen on a tenant without the licence: the draft made by hand is picked up within seconds.
   A tenant holds 10 uploads; when all places are taken, the app removes the oldest upload of its own deploys, never anyone else's.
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

- One server for one data folder. A second server on the same folder (a second container on one file share, for example) is refused with the reason.
  Laptops that share a folder on purpose are different: they take turns.
- A tenant with a web address of its own needs its API address too: `API_URL` in the server's settings, and the API address in each connection. The app never guesses it.
- An earlier version of a source can't be planned from the Compare page: a copy lacks its passwords and uploaded files. Roll back the deployment instead.
- SailPoint holds a connector rule made or changed through its API until an admin of that tenant approves it (Approvals,
  Connector Rules). The deployment shows that it waits, and who has the request. Who that is follows from SailPoint's own setting (Admin, Global,
  System Settings, Feature Settings, Approval Settings, Connector Rules): with Self Approval off, the admins and Privileged Action Approvers except
  the person whose access the app uses; with it on, only that person. Whoever approves needs an authenticator app. A rollback cancels a request
  that is still open.
- **Before and after scripts of Active Directory and its like run only with TLS.** IQService skips them, without an error, while the source
  talks to it without TLS or while its ScriptExecutor service is off. The plan says so for a source with TLS off
  (`useTLSForIQService`); whether ScriptExecutor is on can only be seen on the IQService computer (`IQService.exe -g --enable ScriptExecutor`).
- Objects are told apart by type and name. Lifecycle states also carry their identity profile ("Employees / Active"), and
  per-source settings their source. Where two objects still share a type and name, the plan is blocked and says so.
- Machine accounts need SailPoint's machine identity license in both tenants; the plan is blocked for a tenant without it. The approval
  settings of a machine account subtype aren't copied.
- Connector customizers aren't deployed.
- Segments and the attributes of the access model aren't deployed. A role or an access profile that uses one gets the target's
  own of the same name, and the plan is blocked while the target has none. The dimensions of a role aren't copied either;
  the plan says so. Certification campaigns, tags, and password sync groups are not covered.
- The members of a governance group and the schedule of an SoD policy aren't copied. The plan says so for each new group and
  each policy with a schedule, so somebody adds them in the target.
- A general SoD policy whose query names objects by id can't be moved, since those ids are other ones in the target: write the
  query with names.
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
- Scheduled checks run only while the app runs. On one person's computer, that is while its window is open.
- ISC's per-tenant rate limits (see "Rate limits") are shared with everyone writing to that tenant. The app can
  only count its own calls, so a deploy can still be told to wait because of someone else's.
- Pausing and resuming covers the default route's per-object writes. An SP-Config import or a Configuration Hub
  deploy is one job on SailPoint's side: refused before it starts, it changes nothing; failing part-way, it is
  recorded for rollback (see "Slow jobs").
- The scopes each type needs are listed in `rules/platform-rules.json` from SailPoint's documentation; check them
  against your tenant if a sign-in with custom scopes is blocked.

## Development

Node.js 22 or later: `npm ci`, `npm test` (364 tests), `npm run build` (engine and server), `npm run build:ui` (screens),
`npm run test:screens` (the screens in Chrome or Edge, against simulated tenants). To start what you built: `./app/run-local.sh`.

## License

MIT. See [LICENSE](LICENSE).

## Screens

| | |
|---|---|
| ![Signing in: single sign-on, or user name and password](docs/screen-welcome.png) | ![Deployments, with what is waiting](docs/screen-dashboard.png) |
| ![A plan waiting for approval: what is written in which order, and the checks](docs/screen-plan.png) | ![Rolled back, with the reason](docs/screen-rolled-back.png) |
| ![New deployment, in dark colours: compare, choose objects, describe the change](docs/screen-new-deployment.png) | ![Settings, in dark colours: people and approvals](docs/screen-settings.png) |
| ![Who is affected: who gains or loses access through this deployment](docs/screen-coverage.png) | ![Approvals: everything waiting, approved together](docs/screen-approvals.png) |
