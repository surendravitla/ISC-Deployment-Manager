# Supported objects and features

What ISC Deployment Manager covers, and how far each item has been proven.

- **Tested**: run on a real sandbox and target tenant pair.
- **Planned only**: planned on a real tenant; deployed only against simulated tenants in the automated tests.
- **Untested**: covered by the automated tests against simulated tenants or services only.
- **Not built**: not part of this version.

It works alongside SailPoint's Configuration Hub: it can deploy through a Configuration Hub draft and respects
Configuration Hub approvals when they are switched on.

## Object types

| Object type | Status | Notes |
|---|---|---|
| Sources | Tested | Including sources with secrets: partial updates, secrets never sent, read back after each write |
| Source schedules, attribute sync, native change detection | Tested | Deployed with their source |
| Transforms | Tested | |
| Connector rules | Tested | Rules the target refuses are held back and reported |
| Workflows | Tested | Including workflows with secrets (switched off for the update and back on) |
| Forms | Tested | Including a planned delete |
| Access profiles | Tested | Entitlements are matched in the target; a missing one blocks the plan |
| Service desk integrations | Tested | Create with a typed password, update, delete |
| Event trigger subscriptions | Tested | |
| Access request settings | Tested | |
| Notification templates | Tested | |
| Branding | Tested | Text fields. Logo images: not built |
| Password policies | Tested | A new policy |
| Tenant settings (session, lockout, password settings, public identities) | Tested | Session settings; the others use the same route |
| Custom connector packages and connector files | Tested | A finished .zip or file is attached by hand; the app never builds connectors |
| Identity profiles | Tested | Created with its source and removed again by rollback |
| Identity attributes | Planned only | One shared object per tenant: a plan between two unlike tenants was blocked, as it should be |
| Roles | Tested | |
| Governance groups | Tested | |
| Lifecycle states | Tested | |
| SoD policies | Planned only | The test sandbox refused to create one to deploy |
| Cloud rules | Planned only | A missing cloud rule is found and reported; SailPoint installs cloud rules itself after review |
| Password instructions | Untested | Needs custom instructions switched on in both tenants |
| Workflow parameters on deploy | Untested | A missing parameter is found when planning (tested) |
| Machine identity classification | Untested | |
| Sign-in provider and network settings | Untested | Guarded by their own checks |

## Features

| Feature | Status | Notes |
|---|---|---|
| Compare sandbox and target, field-level plan | Tested | |
| Impact on test identities, before and after | Tested | |
| Dependencies and missing references | Tested | |
| Approvals with separation of duties | Tested | With one signed-in person and the rules switched on and off; roles from governance groups with several people: untested |
| Deploy, verify, roll back, delete what a deployment added | Tested | |
| Held-back objects, deploy stopped part-way, resume | Tested | |
| SailPoint rate limits: wait and resume | Tested | |
| First deployment into an empty tenant, in waves | Tested | |
| Values per tenant, Never deploy to a tenant | Tested | |
| Export to Git with placeholders | Tested | Against a local repository |
| Planned deletes | Tested | Forms; other types use the same route |
| Owners chosen or matched in the target | Tested | |
| Drift: changes made outside the app | Tested | |
| Deprecation notes | Tested | |
| Change tickets: Jira | Tested | |
| Notifications: Microsoft Teams | Tested | |
| Evidence to Azure Blob storage | Tested | |
| Links that open a deployment in the app | Tested | `http://127.0.0.1` links; the `iscdm://` link: untested |
| Close warning, computer and account in the activity | Tested | |
| Change tickets: ServiceNow | Untested | |
| Notifications: Slack, email | Tested | |
| Notifications: webhook | Untested | |
| Evidence to Amazon S3 | Untested | |
| Read-only mode, who can open Deployments, warning for settings edited outside the app, activity checksum chain | Tested | |
| Approval by a second person, owners chosen in the target | Tested | |
| Presets, demo data in the app, evidence as a zip, problem report | Tested | |
| Settings lock in the tenant, Getting started panel on a new install | Tested | |
| Newer-release notice | Untested | Needs a full release newer than the one installed |
| Team server (web version, Docker) | Tested | Installed from the published image on a new Linux server, behind HTTPS |
| Several computers sharing one data folder | Untested | |
| Pipeline templates (GitHub, GitLab, Azure DevOps, Jenkins) | Untested | Not run in a real pipeline |
| Clean install and upgrade, team server | Tested | Upgrade kept settings, deployments and connections; everyone signs in again |
| Signed edition for Windows (the team server on one computer, started by a signed node.exe) | Untested | The same files run in the tested container image |
| Clean install, Windows desktop app | Tested in part | Download, checksum and install on a new computer; the demo, upgrade and uninstall not yet |
| macOS and Linux desktop builds | Untested | Experimental |
| Tenants with thousands of objects and identities | Untested | Largest real plan: 272 new objects; largest single deploys: 150 roles, and 100 access profiles with 50 roles that use them; largest compare: about 1,200 objects |
| Plan or deploy from a Git branch | Not built | The app plans from the sandbox tenant; Git is an export |
| Branding logo images | Not built | |
| Building connectors from source | Not built | By design |
| Storing secrets, vault integration | Not built | By design: no secret value is ever stored |
