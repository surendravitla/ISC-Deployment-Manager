# ISC Deployment Manager: security review

The app runs entirely on your own infrastructure and talks only to your SailPoint
tenants and to services you configure. There is no vendor-hosted service, no telemetry and no
phone-home. This document covers what a security team needs to approve it: components, data flows,
credentials and permissions, stored data, controls, threats and supply chain.

Version covered: 1.2.0. Runtime: Node.js 22. License: MIT.

## Components

| Component | What it is | Where it runs |
|---|---|---|
| Engine | TypeScript library and command line (`iscdm`): export, plan, approve, deploy, verify, rollback, reports | Your server, container or CI runner |
| Web server | Our own, on Node.js without a web framework (`server/`): sign-in, sessions, static files, and the way in to the engine | Your server or container, behind your network controls |
| App screens | An Angular app (`ui/`) that the web server serves as static files. It loads nothing from other sites | The browser |
| CI templates | GitHub Actions, GitLab, Azure DevOps and Jenkins pipelines that call the command line | Your CI |

## Data flows

| From | To | What | When |
|---|---|---|---|
| Engine | Sandbox tenant API | SP-Config export (read only) | Compare, plan |
| Engine | Target tenant API | SP-Config export and import, search, sources, identity preview and processing, SoD prediction, Configuration Hub (optional route), governance groups | Plan, deploy, verify, rollback, drift checks |
| Browser | Web server | Signed-in user's actions, a session cookie and a CSRF token | Using the screens |
| Web server | The sign-in tenant's OAuth | The user's sign-in (authorization code flow) and its renewal | Sign-in, and when a token is due |
| Engine | SMTP, Slack, Teams, webhook (each optional) | Deployment title, ticket, target tenant name, summary lines, link to the app | Events the policy lists |
| Engine | ServiceNow or Jira (optional) | Ticket number lookup and a work note or comment with the outcome | Plan, deploy |
| Engine | Evidence storage (optional): folder, Azure Blob (SAS), S3 | The deployment's records and SHA-256 manifest | After verify, rollback, re-checks, on request |

Nothing else leaves the server. Notifications contain no identity attribute values or credentials. Webhook
bodies can be signed (HMAC-SHA256 in `X-ISCDM-Signature`).

## Credentials

- **Engine API clients** (`ISC_SRC_*`, `ISC_DST_*`, one per extra stage such as `ISC_PRD_*`): OAuth client
  credentials read from environment variables (a `.env` file next to the app, container secrets or CI
  secrets). They are never written to run folders, reports, logs or notifications.
- **The sandbox client only needs read access.** Use a separate client per tenant; never reuse the
  production client elsewhere.
- **User sign-in** uses an OAuth client of its own (`CLIENT_ID`, `CLIENT_SECRET`), read from the environment. Each
  sign-in carries a random `state` that works once, for ten minutes, only in the browser that started it. SailPoint's tokens
  stay in the server's memory: they are never written to disk, logged or sent to the browser, which holds only a
  random session number in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` and bound to the host on https).
- **Sessions** end after 8 hours without use, after 24 hours in any case, on sign out, on a restart, and when
  SailPoint refuses to renew the sign-in. Rights are read again from each renewed token.
- **Optional integrations** read their secrets from environment variables (`SMTP_PASSWORD`, `SN_PASSWORD` or
  `SN_TOKEN`, `JIRA_TOKEN` or `JIRA_PAT`, `WEBHOOK_SECRET`, `EVIDENCE_AZURE_SAS_URL`, `AWS_*`).
- **The Git repository** (optional) has an access token, entered under Settings, Connections and kept encrypted. It is
  handed to git in its environment, never on a command line, and taken out of any message. Use a token for that one
  repository, read only unless exports are pushed with it.
- **Secrets for deployments from Git** are read at deploy time from variables that start with `ISCDM_SECRET_`. Files,
  plans, records and logs hold the variable's name only.
- The app never asks users for passwords; it signs them in through SailPoint.

## Permissions needed in SailPoint

Grant the narrowest scopes your tenant offers for these calls:

| Client | Needs |
|---|---|
| Sandbox | SP-Config export (read); read governance groups (to name the groups approval steps use) |
| Target (and each extra stage) | SP-Config export and import (`sp:config:manage`); create and update access profiles, roles, governance groups, form definitions, workflows, SoD policies and lifecycle states (only with the default `deploy_via: auto`); search identities, entitlements, access profiles and roles; read sources and test their connection (and, for the deep check, test configuration and ping cluster); identity preview and process identities; SoD violation prediction; read governance groups (when roles use them); delete access profiles, roles, transforms and other added objects (only when "roll back and delete added objects" is used); Configuration Hub upload, drafts and deploy (only with `deploy_via: confighub`) |

Identity processing is marked experimental in SailPoint's SDK, so the engine turns on the SDK's
`experimental` flag for that call.

## Stored data

Everything is kept under the data folder (`ISCDM_DATA`, default `/data` in the container):

| Data | Contents | Sensitivity |
|---|---|---|
| Run folders (`runs/<id>/`) | Exported configuration (bundle, target before and after), plan, approvals, deploy and verify records, audit log, report | Configuration of the tenants. SailPoint's export doesn't contain connector secrets in plain text, but treat it as confidential configuration |
| Test identity snapshots | Names, lifecycle state and access of the test identities authors choose (or the app picks) | Personal data of a few identities |
| Drift baselines (`drift/`) | Exported configuration per stage | Confidential configuration |
| Scan cache (`scan/`) | Last sandbox and target exports, for dependency suggestions | Confidential configuration |
| Jobs, templates, digest state | Step progress, saved templates, the last digest date | Low |

Protect the data folder like configuration backups: restrict access to the service account, back it up, and
set a retention period (nothing is deleted automatically). Evidence copies can go to storage with
immutability (S3 Object Lock, Azure immutable blobs) for audit retention.

## Built-in controls

- **Roles** come from SailPoint governance groups or named users: authors, approvers, deployers, and people who may
  only look. Someone who may only look gets no settings from the server, not just no link to them.
- **Separation of duties:** authors can't approve their own change, and approvers can't deploy what they
  approved.
- **Approvals** are bound to the bundle's SHA-256. Any change after approval needs a new approval.
- **Several approvals at once** on the Approvals page are separate decisions, each checked and recorded on its own. A
  decision names the plan that was read; if the plan was made again since, it is refused.
- **Approvals by risk** add required approver groups (for example, security for rules and workflows).
- **Deploys are refused** outside change windows and during freezes.
- **Deployment path:** production only accepts a bundle that was verified in QA, by identical hash.
- **Blockers** (missing references, objects SailPoint can't import) stop a deploy.
- **Rollback point:** a snapshot of everything a deployment changes is taken before deploying.
- **Audit:** every step is written to an append-only audit log per deployment. Evidence copies with a
  SHA-256 manifest make later edits to exported records detectable.
- **Sign-ins** are kept in the server's memory only. Restarting the server signs everyone out; nothing about a sign-in
  is written to disk.
- **Web protections:** every request that changes something needs a CSRF token bound to the session. Sign-in and all
  other requests are rate limited. A strict content security policy lets the pages run only the app's own scripts and
  keeps them out of frames; change reports are served so that they can run nothing. Unexpected errors return a
  general message, and details stay in the server log.
- **Without a sign-in client** nobody can sign in, and every request about deployments is refused. Only the page that says how to
  set up signing in is shown.

## Threats and mitigations

| Threat | Mitigation | Residual risk |
|---|---|---|
| Unapproved change reaches production | Approval bound to bundle hash; separation of duties; path rule; deploy checks re-run at deploy time | An admin with server access can edit the policy; protect the policy file and audit changes to it |
| Stolen engine client secret | Secrets only in environment or secret stores; separate least-privilege clients per tenant; rotate regularly | Anyone holding the target secret can call SailPoint directly, with or without this app |
| Tampering with records after the fact | Evidence copies with SHA-256 manifest to your storage, ideally immutable; plan page flags changed records | Local files are tamper-evident only once exported |
| Changes made outside the app go unnoticed | Drift checks per stage with alerts | Changes to an object between its deploy and the next drift check are taken into the baseline without an alert |
| Spoofed or altered notifications | Messages carry text and one link to the app; optional HMAC signature on webhooks; you choose the endpoints | Endpoints are only as trustworthy as their configuration |
| Cross-site request forgery or session theft | CSRF token on every change; `HttpOnly`, `SameSite` cookie; new session number at each sign-in; `state` bound to the browser; put it behind HTTPS, and your VPN if exposed | Someone with control of a signed-in person's browser can act as them |
| A change in the Git repository that nobody meant to deploy | The approval covers one commit; https only, no redirects, hooks or symbolic links; files are size limited and checked; a token is accepted only as the whole value of a secret field | Someone who may write to the repository can propose anything: the approver reads the plan |
| A file in Git asking for the app's own credentials | Only variables named `ISCDM_SECRET_...` can be read | Those secrets can be named by any file: the plan shows which field gets which |
| A pipeline that reads its secrets for someone else | Forks get none; the rules come from the target branch; see `ci/github/README.md` | In a private repository without environments, everyone with write access can reach the pipeline's secrets |
| Vulnerable dependency | Release stops on any high or critical runtime vulnerability; SBOM per release; versions pinned in `package-lock.json` | New vulnerabilities after release: re-run `npm audit` |
| Tampered download | `SHA256SUMS`, optional cosign or GPG signature, GitHub build-provenance attestation | Users must verify |

## Supply chain

- **Runtime dependencies:** SailPoint's own TypeScript SDK (`sailpoint-api-client`), `axios` and `nodemailer`, plus
  their dependencies (62 components in the SBOM). Everything else is development-only.
- **Each release** (`npm run release`, or the `release` GitHub workflow on a version tag) runs every test,
  writes a CycloneDX SBOM, refuses to build with high or critical runtime vulnerabilities, and writes
  `SHA256SUMS`. It signs that file when a cosign or GPG key is set up. On GitHub it also publishes a signed
  build-provenance attestation (`gh attestation verify <file> --repo <owner>/<repo>`).
- **The app screens** are built from `ui/` with the versions pinned in `ui/package-lock.json`. Their packages have a
  bill of materials of their own (`sbom-ui.cdx.json`), and a release also stops on their high or critical vulnerabilities.

## Testing

There are 364 automated tests, and a run of the screens in a real browser, run against simulated SailPoint tenants. They cover sign-in (wrong, used, old and
foreign states), sessions, the CSRF check, who may open the app, that tokens are in no answer, export, compare, plan,
approvals and separation of duties, both deploy routes, verify, rollback (including deleting added objects),
impact analysis, the optional checks, environment values, the deployment path, approvals by risk, windows and
freezes, re-checks, evidence export with hash checks, dependencies, drift, digest and templates. The real-tenant
checklist lists the steps verified on non-production tenants.

## Reporting a vulnerability

See `SECURITY.md`.

## Settings screen

- Only admins can save settings, checked on the server for every save: SailPoint tenant admins (ORG_ADMIN, from the person's own sign-in token held in the server's session store, or from SailPoint's auth-users API when the token doesn't carry it) and members of `roles.admins` (governance groups or named people, membership read from the target tenant).
- Saves are validated on the server. A save based on an older version is refused, and so is one that would remove the saving admin's own access.
- Every save keeps the previous file (`policy.previous.json`) and appends who changed what, with before and after values, to `settings-audit.jsonl`.
- No secrets are shown or stored by the screen. Passwords, keys and SAS URLs stay in the server's environment variables.
- "Back up to Configuration Hub after each deploy" uses the Configuration Hub scheduled-actions API (BACKUP) and listing backups, so the target client needs Configuration Hub access when it is on. "Record each deploy in Configuration Hub" uses Configuration Hub's upload API in the same way. To stay under the Uploads limit it deletes its own older records, and only uploads whose names start with "RECORD ONLY - do not deploy: ".

## Connections and secrets entered on the Settings screen

- **Who can change them:** admins only (`roles.admins`), checked on the server for every change. Sign-in and CSRF protection as for every other change.
- **Write-only:** no API returns a secret's value. The screen gets whether it is set, where from (the screen or the server's `.env`), and when and by whom it was set on the screen. Secret fields are password fields (`autocomplete="new-password"`), so browsers neither show nor keep them.
- **At rest:** AES-256-GCM, one random 96-bit IV per value, in `connections.enc.json` (owner-only permissions where the OS supports them). Key: `ISCDM_SECRETS_KEY`, preferably from a secret manager. Without it, a key file `connections.key` is made beside the store with owner-only permissions; protect the data folder accordingly. To change the key, start the app once with the new key in `ISCDM_SECRETS_KEY` and the old one in `ISCDM_SECRETS_KEY_OLD` (or still in the file): everything is written again before anything is read (`src/newkey.ts`), and the old key is no longer used. A store that can't be decrypted with the current key is ignored, and nothing is exposed.
- **In use:** values are placed in the server process's environment, where the app reads them. Child processes of the server could read them, and the server starts none apart from build tooling.
- **Audit:** every change is appended to `settings-audit.jsonl` with who, when, which setting and set or removed. The value is never recorded.
- **Not stored there:** the sign-in client's settings, which are needed before anyone can sign in, stay in `app/.env`.

## On one person's computer

- The signed Windows edition and the start scripts run the same server, listening on `127.0.0.1` only, so no other
  computer can reach it.
- Data is kept in a folder under that person's profile. Someone who can edit the files there can change the app's own
  rules and records; what they can change in a tenant is still decided by SailPoint. For separation of duties nobody can
  go around, use the team server.
- Folders kept in step by OneDrive, SharePoint, Dropbox, Google Drive or iCloud are unsuitable as the data folder:
  sync tools copy files after the fact and can merge or lose lock and record files.
