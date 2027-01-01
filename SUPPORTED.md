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
| Sources | Tested | Delimited file, JDBC, web services, Active Directory and custom SaaS connectors, new and changed. Including sources with secrets: partial updates, secrets never sent, read back after each write |
| Source schedules, attribute sync, native change detection | Tested | Deployed with their source |
| Transforms | Tested | The type of an existing one can't change: the plan says so |
| Connector rules | Tested | Rules the target refuses are held back and reported |
| Workflows | Tested | Including workflows with secrets (switched off for the update and back on) |
| Forms | Tested | Including a planned delete |
| Access profiles | Tested | Entitlements are matched in the target; a missing one blocks the plan |
| Applications (the ones people find in the Request Center) | Untested | New, changed and deleted, with their owner, source and access profiles. Switched on under Settings, Features, because SailPoint calls this API experimental. Whether the source is used for password management stays as each tenant has it |
| Service desk integrations | Tested | Created with a typed password, updated, deleted. The kind and the cluster are checked in the plan |
| Event trigger subscriptions | Tested | The trigger of an existing one can't change: the plan says so |
| Access request settings | Tested | |
| Notification templates | Tested | |
| Branding | Tested | Colors, texts and the logo. A replaced logo can't be put back by a rollback |
| Password policies | Tested | Created, changed, rolled back. The policies of an existing source stay the target's: SailPoint doesn't let them change |
| Tenant settings (session, lockout, password settings, public identities) | Tested | Session settings; the others use the same route |
| Custom connector packages and connector files | Tested | A finished .zip or file is attached by hand; the app never builds connectors |
| Identity profiles | Tested | New ones with their lifecycle states, transforms and mappings; the source is there or comes along; removed again by rollback |
| Identity attributes | Planned only | One shared object per tenant: a plan between two unlike tenants was blocked, as it should be |
| Roles | Tested | |
| Governance groups | Tested | |
| Lifecycle states | Tested | With their access profiles and account actions |
| SoD policies | Tested | Created, changed, rolled back. SailPoint doesn't let the query of an existing policy change on any API: the plan says so |
| Cloud rules | Planned only | A missing cloud rule is found and reported; SailPoint installs cloud rules itself after review |
| Password instructions | Untested | Needs custom instructions switched on in both tenants |
| Workflow parameters on deploy | Untested | A missing parameter is found when planning (tested) |
| Machine identity classification | Tested | Created, changed, rolled back with its source |
| Sign-in provider and network settings | Untested | Guarded by their own checks |
| Segments, campaign filters, password sync groups | Not built | The comparison names those the sandbox has and the target lacks, so that somebody creates them in SailPoint |
| Dimensions of a role, tags, custom access model metadata, machine identities | Not built | A role with dimensions says so in the plan. The others are not compared |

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
| Deploy from Git, on the server | Tested | From a commit of a private repository |
| Deploy from Git, by pull request on GitHub | Tested | Export, plan, review, deploy, verification and rollback between two tenants. `ci/github/` |
| Secrets from `ISCDM_SECRET_` variables; replacing one already set | Tested | The value is read when deploying and kept nowhere |
| Planned deletes | Tested | Forms; other types use the same route |
| Names per tenant: an object with another name in the target, and everything that names it | Untested | Cloud rules, tenant settings, notification templates and lifecycle states keep their names |
| Renaming one object in a tenant, with the texts that have the old name | Untested | Not for transforms, cloud rules, connectors, lifecycle states and tenant settings |
| Technical names of sources in code, the sandbox's own address in workflows and emails | Untested | The technical name is read from SailPoint's activity log |
| Retiring an application: sources, roles, access profiles, identity profiles deleted | Tested | One application with 250 accounts, and one identity profile |
| Owners chosen or matched in the target | Tested | |
| Drift: changes made outside the app | Tested | |
| Deprecation notes | Tested | |
| Change tickets: Jira | Tested | |
| Notifications: Microsoft Teams | Tested | |
| Evidence to Azure Blob storage | Tested | |
| Change tickets: ServiceNow | Untested | |
| Notifications: Slack, email | Tested | |
| Notifications: webhook | Untested | |
| Evidence to Amazon S3 | Tested | |
| Read-only mode, who can open Deployments, warning for settings edited outside the app, activity checksum chain | Tested | |
| Approval by a second person, owners chosen in the target | Tested | |
| Presets, evidence as a zip, problem report | Tested | |
| Settings lock in the tenant, Getting started panel on a new install | Tested | |
| Parts of a source a tenant keeps as its own (create profile, correlation, schema and others) | Tested | Planned on real tenants; written by the same route as every source |
| A tenant changed only through deployments: violations, accept with a reason, bring back as it was | Tested | |
| Expiry dates of tokens and clients, with warnings | Tested | Read from both tenants; the warnings with simulated dates |
| Two tenants compared, an earlier version of an object planned again, the change request as a PDF, good practice | Tested | |
| Security log: syslog | Tested | |
| Security log: Splunk, Microsoft Sentinel | Untested | |
| Copies of whole tenants in Git at set times | Untested | |
| Team on Windows computers with one shared folder | Tested | Two computers, two people: the same moment, a computer that stops in the middle, clocks ten minutes apart, the folder away |
| Newer-release notice | Untested | Needs a full release newer than the one installed |
| Team server (web version, Docker) | Tested | Installed from the published image on a new Linux server, behind HTTPS |
| Pipeline templates (GitHub, GitLab, Azure DevOps, Jenkins) | Tested | Two tenants, approvals in the app or in the pipeline, rollback of one tenant only |
| Clean install and upgrade, team server | Tested | Upgrade kept settings, deployments and connections; everyone signs in again |
| Signed edition for Windows (the team server on one computer, started by a signed node.exe) | Tested | Each release starts it on a Windows machine, checks the signature and opens the app. Used by two people on two Windows computers |
| Team server on Windows Server 2022 and 2025, without Docker | Tested | Every release is installed, stopped by force, updated, given a new certificate and removed on both. Deployments to a real tenant from Windows Server, also with a restart of the server in the middle of one |
| Version 1.2's own web server and screens | Tested | On a Linux server behind HTTPS, from a computer and a phone |
| Tenants with thousands of objects | Tested | 3,000 objects in one deployment into a tenant with about 1,800; 5,000 planned |
| Deploy from a Git branch, tag or commit | Tested | The commit is fixed when planning |
| Building connectors from source | Not built | By design |
| Storing secrets, vault integration | Not built | By design: no secret value is ever stored |
