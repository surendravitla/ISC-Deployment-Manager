# ISC Deployment Manager: security review

The app runs entirely on your own infrastructure and talks only to your SailPoint
tenants and to services you configure. There is no vendor-hosted service, no telemetry and no
phone-home. This document covers what a security team needs to approve it: components, data flows,
credentials and permissions, stored data, controls, threats and supply chain.

Version covered: 1.0.0. Runtime: Node.js 20. License: MIT.

## Components

| Component | What it is | Where it runs |
|---|---|---|
| Engine | TypeScript library and command line (`iscdm`): export, plan, approve, deploy, verify, rollback, reports | Your server, container or CI runner |
| App screens | Pages added to SailPoint's open-source UI Development Kit (web mode) through `app/uidk-deployments.patch` | Your server or container, behind your network controls |
| CI templates | GitHub Actions, GitLab, Azure DevOps and Jenkins pipelines that call the command line | Your CI |

## Data flows

| From | To | What | When |
|---|---|---|---|
| Engine | Sandbox tenant API | SP-Config export (read only) | Compare, plan |
| Engine | Target tenant API | SP-Config export and import, search, sources, identity preview and processing, SoD prediction, Configuration Hub (optional route), governance groups | Plan, deploy, verify, rollback, drift checks |
| Browser | App (kit server) | Signed-in user's actions; the kit's session cookie and CSRF token | Using the screens |
| Kit server | Target tenant OAuth | The user's sign-in (authorization code flow, the kit's own implementation) | Sign-in |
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
- **User sign-in** uses the UI Development Kit's OAuth client and session handling (`JWT_SECRET`,
  `SESSION_SECRET` must be set to long random values).
- **Optional integrations** read their secrets from environment variables (`SMTP_PASSWORD`, `SN_PASSWORD` or
  `SN_TOKEN`, `JIRA_TOKEN` or `JIRA_PAT`, `WEBHOOK_SECRET`, `EVIDENCE_AZURE_SAS_URL`, `AWS_*`).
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

- **Roles** come from SailPoint governance groups or named users: authors, approvers, deployers.
- **Separation of duties:** authors can't approve their own change, and approvers can't deploy what they
  approved.
- **Approvals** are bound to the bundle's SHA-256. Any change after approval needs a new approval.
- **Approvals by risk** add required approver groups (for example, security for rules and workflows).
- **Deploys are refused** outside change windows and during freezes.
- **Deployment path:** production only accepts a bundle that was verified in QA, by identical hash.
- **Blockers** (missing references, objects SailPoint can't import) stop a deploy.
- **Rollback point:** a snapshot of everything a deployment changes is taken before deploying.
- **Audit:** every step is written to an append-only audit log per deployment. Evidence copies with a
  SHA-256 manifest make later edits to exported records detectable.
- **Web protections:** the app's routes use the kit's CSRF protection and rate limiting. Unexpected engine
  errors return a generic message; details stay in the server log.

## Threats and mitigations

| Threat | Mitigation | Residual risk |
|---|---|---|
| Unapproved change reaches production | Approval bound to bundle hash; separation of duties; path rule; deploy checks re-run at deploy time | An admin with server access can edit the policy; protect the policy file and audit changes to it |
| Stolen engine client secret | Secrets only in environment or secret stores; separate least-privilege clients per tenant; rotate regularly | Anyone holding the target secret can call SailPoint directly, with or without this app |
| Tampering with records after the fact | Evidence copies with SHA-256 manifest to your storage, ideally immutable; plan page flags changed records | Local files are tamper-evident only once exported |
| Changes made outside the app go unnoticed | Drift checks per stage with alerts | Changes to an object between its deploy and the next drift check are taken into the baseline without an alert |
| Spoofed or altered notifications | Messages carry text and one link to the app; optional HMAC signature on webhooks; you choose the endpoints | Endpoints are only as trustworthy as their configuration |
| Cross-site request forgery or session theft | Kit CSRF tokens and session cookies; deploy behind your single sign-on proxy or VPN if exposed | The kit's session design applies |
| Vulnerable dependency | Release stops on any high or critical runtime vulnerability; SBOM per release; versions pinned in `package-lock.json` | New vulnerabilities after release: re-run `npm audit` |
| Tampered download | `SHA256SUMS`, optional cosign or GPG signature, GitHub build-provenance attestation | Users must verify |

## Supply chain

- **Runtime dependencies:** SailPoint's own TypeScript SDK (`sailpoint-api-client`) and `nodemailer`, plus
  their dependencies (62 components in the SBOM). Everything else is development-only.
- **Each release** (`npm run release`, or the `release` GitHub workflow on a version tag) runs every test,
  writes a CycloneDX SBOM, refuses to build with high or critical runtime vulnerabilities, and writes
  `SHA256SUMS`. It signs that file when a cosign or GPG key is set up. On GitHub it also publishes a signed
  build-provenance attestation (`gh attestation verify <file> --repo <owner>/<repo>`).
- **The app screens** are a patch to a fixed commit of SailPoint's UI Development Kit (`app/UIDK_COMMIT`), so
  the kit's code is the version SailPoint published at that commit plus the reviewed patch.

## Testing

There are 42 automated tests, run against simulated SailPoint tenants. They cover export, compare, plan,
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
- **At rest:** AES-256-GCM, one random 96-bit IV per value, in `connections.enc.json` (owner-only permissions where the OS supports them). Key: `ISCDM_SECRETS_KEY`, preferably from a secret manager. Without it, a key file `connections.key` is made beside the store with owner-only permissions; protect the data folder accordingly. A store that can't be decrypted with the current key is ignored, and nothing is exposed.
- **In use:** values are placed in the server process's environment, where the app reads them. Child processes of the server could read them, and the server starts none apart from build tooling.
- **Audit:** every change is appended to `settings-audit.jsonl` with who, when, which setting and set or removed. The value is never recorded.
- **Not stored there:** the kit's own sign-in settings, which are needed before anyone can sign in, stay in `app/.env`.

## Desktop app and shared folders

- **Sign-in:** the desktop app uses the person's own SailPoint sign-in from the UI Development Kit. Requests are refused until someone is signed in. Admin rights are worked out the same way as on the web (tenant admins from the sign-in token, plus `roles.admins`).
- **No web server:** screens talk to the engine inside the app (Electron IPC), so no port is opened.
- **Local mode:** data is kept in the app's own folder for that Windows user.
- **Shared folder mode, what it protects against:** two people acting on the same deployment at once. Locks are files created exclusively, owned by computer and process, renewed every 30 seconds and released at the end. A lock left by a stopped program is taken over safely. Settings saves recheck the version under the lock.
- **Shared folder mode, what it does not protect against:** a person with write access to the folder editing files directly. Approvals and evidence are only as trustworthy as the folder's permissions. Evidence packs keep their hash, so later edits are detectable. Restrict the share to the people who deploy; for strict separation of duties, use the web version on one server instead.
- **Secrets in a shared folder:** connections entered on the Settings screen are encrypted. Without `ISCDM_SECRETS_KEY` set on each computer, the key file sits in the same folder, so anyone who can read the folder can decrypt them. Set `ISCDM_SECRETS_KEY` the same on each computer (from your secret manager) when using a shared folder.
- **Synced folders are refused** (OneDrive, SharePoint, Dropbox, Google Drive, iCloud), because sync tools copy files and can merge or lose lock and record files.
