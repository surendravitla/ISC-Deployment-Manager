# Test cases

Every page, tab, option and feature, what should happen, the automated test that checks it, and whether it has been seen on a real tenant.
The automated tests run against simulated SailPoint tenants and in a real browser, before every release: `npm test` and `npm run test:screens`.
Names in the "Automated" column are files in `test/`; "screens" is `test/screens/`. Results on real tenants are in [TEST-RESULTS.md](TEST-RESULTS.md).

434 cases. On a real tenant: 350 yes, 13 planned only, 55 not yet, 16 not needed there. A note says when only part of a case was tried.

## Sign-in and header

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 1 | Sign in with single sign-on | Opens the page asked for | screens, walk | Yes |
| 2 | Sign in with user name and password | Goes to SailPoint's own page; the app asks for no password | screens, walk | Yes |
| 3 | Sign-in with a wrong, used, old or foreign answer | Refused | server | Not needed |
| 4 | Sign out; session ends after no use and after its longest time | Back to the sign-in page | server, screens, walk | Yes |
| 5 | Server restarted while a page is open | Says so; signing in returns to the same page | screens, walk | Yes |
| 6 | Light and dark button | Switches and is remembered | screens, buttons | Not needed |
| 7 | Server away | The page says so; Try again brings it back | screens, buttons | Not needed |
| 8 | Header at 1060 to 2560 px wide, and with a long name | One row; name and Sign out at the right | screens, walk | Not needed |
| 9 | Every page at 1360, 768, 390 and 320 px | Nothing too wide, overlapping or under 44 px | screens, walk | Yes |
| 10 | Every page in light and dark | Contrast, labels and keyboard (WCAG 2.2 AA) | screens, walk | Not needed |

## Deployments page

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 11 | List, search and counts | Shows what waits, what deploys and what needs attention | screens, walk | Yes |
| 12 | Refresh, Report a problem | New data; a file with no names or secrets | server, screens, walk | Yes |
| 13 | Changes made outside the app: Check now, list, Accept as is | Found, listed, new starting point | screens, buttons, additions | Yes. On version 1.1 |
| 14 | Held-up deployments of the same object | The later one is held and names the first | app, screens, walk | Yes |
| 15 | Someone who may only look | Sees deployments, nothing else | server, screens, walk | Yes |

## New deployment

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 16 | Compare sandbox and target | New, changed and same objects, and what is only in the target | app, screens, walk | Yes. 1,363 objects |
| 17 | Search, Show, Kind, Select all shown, Clear all shown | Only what is shown is chosen | screens, buttons | Yes |
| 18 | What the chosen objects need: Add, Add all, add when planning | Added; what is in neither tenant is said | additions, screens, buttons | Yes |
| 19 | Objects that share a name | Can't be chosen | analysis | Yes |
| 20 | Object already in another deployment | Said before planning | app, screens, walk | Yes |
| 21 | Delete something only in the target | Planned as a delete | screens, buttons | Yes. On version 1.1 |
| 22 | Attach a connector file; remove it | In the plan with its checksum; or gone again | secretroute, screens, buttons | Yes. On version 1.1 |
| 23 | Attach a finished custom connector | Created if missing, version uploaded | secretroute | Yes. On version 1.1 |
| 24 | Replace secrets already set | Only when ticked; high risk | gitdeploy | Yes |
| 25 | Save, use and delete a template | Fills the page; gone after deleting | screens, buttons | Yes |
| 26 | Each check: change it, defaults back, locked by the admin | Used by this plan only; locked ones can't change | features, screens, buttons | Yes |
| 27 | Test identities by id or name; one not found | Previewed; or the plan is blocked | platform | Yes |
| 28 | No ticket when one is needed | Refused with the reason | app | Yes |
| 29 | Choose Git, a branch, tag or commit | Objects of that one commit | gitdeploy, screens, walk | Yes. A branch, from this page |

## A plan's page

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 30 | Tabs Plan, What changes, Who is affected, Evidence; arrow keys | Each part shown | screens, walk, screens, buttons | Yes |
| 31 | Blockers, cautions and risk | Blocked plans can't be approved; cautions are acknowledged | analysis, coverage | Yes |
| 32 | Choose an owner; remember; stand-in; stand-in for all | On the new plan; an earlier choice stays | owners, screens, buttons | Yes |
| 33 | Plan again; Change and plan again | New plan under the same ticket; approval starts over | additions, screens, buttons | Yes |
| 34 | Plan again without an object | Same deployment without it | screens, buttons | Yes |
| 35 | Plan the ready ones; plan the rest next | Two waves; nothing lost | waves, screens, buttons | Yes. On version 1.1 |
| 36 | Withdraw | Stays in the history | additions, screens, walk | Yes |
| 37 | Change report, evidence zip, activity, problem report, template from a plan | Each saved whole | server, screens, walk, screens, buttons | Yes |
| 38 | Copy evidence now | Files and checksums in the folder | screens, buttons | Yes. Azure, on version 1.1 |

## Approving

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 39 | Approve as a second person | Recorded; deploy opens | engine, screens, walk | Yes |
| 40 | The author approves; an approver deploys | Both refused | engine, app | Yes |
| 41 | Reject without and with a reason | Asks why; recorded | screens, walk | Yes |
| 42 | Several together on the Approvals page | Each checked on its own; one planned again meanwhile is refused | app, screens, walk | Yes |
| 43 | Approve planned deletes | Approved by itself, not with others; the names are listed and the button says how many are deleted | engine, screens, buttons | Yes. On version 1.1 |
| 44 | Plan changed after approval | Needs approving again | e2e, additions | Yes |
| 45 | More approvals by risk, type, people or stage | Each group has to approve | features | Yes. By type, stage and risk |

## Deploying and verifying

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 46 | Deploy and verify | Written in order, checked afterwards | app, objectapi, screens, walk | Yes. Up to 150 objects |
| 47 | Secret typed on the deploy screen | Sent once, kept nowhere | secretroute, screens, buttons | Yes. On version 1.1 |
| 48 | Leave out a workflow that needs a new secret | Stays as it was | coverage, screens, buttons | Yes |
| 49 | Deploy held-back objects | Same rules as the deploy | objectapi, importparts, screens, buttons | Yes |
| 50 | SailPoint slows down, or an allowance is used up | Waits, says so, starts again | ratelimit, resume | Yes |
| 51 | SailPoint stops answering; Resume; Roll back now | Paused; nothing written twice | objectapi, screens, buttons | Yes |
| 52 | Server stopped in the middle | Carries on, or rolls back all of it | crash, shared | Yes. On version 1.1 |
| 53 | SailPoint refuses one object of many | The rest goes; that one is held back | importparts | Yes. On version 1.1 |
| 54 | Identity tasks are running | Waits and tries again | importparts | Yes |
| 55 | Target changed since the plan | Refused | objectapi | Yes |
| 56 | Verification fails: report, roll back, roll back and delete | As chosen in Settings | e2e | Yes. Report; roll back and delete by itself |
| 57 | Next stage | The verified bundle, with that tenant's values | features, screens, walk | Yes. Third tenant: two objects, then rolled back |

## Rolling back

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 58 | Roll back a change | As it was before | app, objectapi | Yes. 30 roles |
| 59 | Also delete what was added | Deleted in the right order | app, coverage | Yes |
| 60 | A delete fails; Try the deletes again | Tried again, only what is left | app, screens, buttons | Yes. On version 1.1 |
| 61 | Older deployment under a newer one | Refused until the newer one is rolled back | app | Yes |
| 62 | A schedule the deployment added | Deleted | everyfeature | Yes. Was left running: fixed |

## Settings: Features, each one off and on

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 63 | Choose owners in the target | A missing owner replaced by someone chosen | owners, screens, buttons | Yes |
| 64 | Values per tenant | Text, part of a text, number, true or false, list, one object, whatever is there; wrong kind or none blocks | gitdeploy, coverage | Yes. Every kind of value |
| 65 | Sources: partial updates and secret checks | Only changed fields; no secret lost | secretroute | Yes |
| 66 | Workflows: switch off, keep secrets, restore | Off, updated, on again; own secrets kept | coverage | Yes. A new, switched-off workflow |
| 67 | Source schedules, attribute sync, native change detection | Each changed or added, and back | everyfeature | Yes. On version 1.1 |
| 68 | Machine identity classification | Changed and back | everyfeature | Yes |
| 69 | Connector files | Uploaded when new or changed | secretroute, gitdeploy | Yes. On version 1.1 |
| 70 | Custom SaaS connectors | Created, version uploaded, deleted by a rollback | secretroute, gitdeploy | Yes. On version 1.1 |
| 71 | Interactive workflow launchers | Launcher made switched off; removed by a rollback | coverage | Yes. On version 1.1 |
| 72 | Workflow parameters by name | Target's own parameter used; a missing one blocks | everyfeature | Plan only. The block only |
| 73 | Event trigger subscriptions | Partial updates; secrets never sent | coverage | Yes. On version 1.1 |
| 74 | Service desk integrations | Created and updated; password never sent on an update | secretroute | Yes. On version 1.1 |
| 75 | Session, lockout, password and public identity settings | Each changed and put back | everyfeature | Yes. Session only |
| 76 | Network allow list | Refused if this address is cut off; confirmed at deploy; put back | coverage, everyfeature | Plan only |
| 77 | Sign-in provider | Name typed at deploy; target's certificate and addresses kept; put back | everyfeature | Plan only. Two faults fixed |
| 78 | Branding | Texts changed; name, sender and logo stay | everyfeature, gitdeploy | Yes. A new one and a change |
| 79 | Access request settings | Changed and put back; fallback approver stays | everyfeature | Yes |
| 80 | Password instructions | Read page by page, changed, removed | coverage | Yes. One new, one changed, rolled back |
| 81 | Notification templates | Changed or added, and back | everyfeature | Yes. A change; a file of another language is refused |
| 82 | Password policies | Changed or added, and back | everyfeature | Yes. An addition and a change, and back |
| 83 | Delete in the target | Transform, connector rule, workflow, form, template, instruction: in use is refused; back after a rollback | coverage, everysetting | Yes. A form |
| 84 | Export to Git | See Export to Git | coverage, gitdeploy | Yes |
| 85 | Deploy from Git | See New deployment and the pipeline | gitdeploy | Yes |
| 86 | Replace secrets already set | High risk; says a rollback can't undo it | gitdeploy | Yes |
| 87 | Owners matched by alias | Shown on the plan; two with one alias is refused | everyfeature | Plan only. On version 1.1; rebuilt since |
| 88 | Entitlements matched by source, attribute and value | Shown on the plan; none or two is refused | everyfeature, owners | Yes |
| 89 | Deprecation notes | Listed; never blocks | deprecations | Yes. On version 1.1 |
| 90 | Secret safety check | Run on a sandbox copy that is removed | secretroute, screens, buttons | Yes. On version 1.1 |
| 91 | Any of these while switched off | A deployment that needs it is blocked and says which one; nothing is written | everyfeature | Yes |

## Settings: every other section

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 92 | Every field of every section | Saved, and read back as typed | everysetting | Plan only. Those the live tests used |
| 93 | Every field with a value that makes no sense (53 cases) | Not saved; said in plain words | everysetting | Not needed |
| 94 | Menu: open and close a group, Unsaved mark, Find a setting | One open at a time; finds any setting by name | screens, walk | Yes. Older menu; new one from rc.13 |
| 95 | Change list, Discard, leaving with unsaved changes | Old and new value listed; asks first | screens, walk | Yes |
| 96 | Where deployments are kept | Folder, space and key shown | screens, walk | Yes |
| 97 | Connections: save, replace, cancel, remove, test | Secrets only shown as set | screens, buttons, connections | Yes |
| 98 | Deployment path: add, order, remove a stage | Used by the next plan | features, screens, buttons | Yes. Two stages |
| 99 | Checks: each default and each lock | Used and locked | features, screens, buttons | Yes |
| 100 | Deploying: method, warnings, read-only, backups and records | Each does what it says | settings, app, secretroute | Yes. On version 1.1; read-only on 1.2 |
| 101 | People and approvals: who may do what; how strict | All 48 requests refused to the wrong people | everysetting, server | Yes |
| 102 | Who may open the app | Others get the no-access page | settings, screens, walk | Yes. On version 1.1 |
| 103 | Approval rules of an older version | They become levels, nobody is asked less than before, and Settings says so | secondlist, settings | Not yet |
| 104 | Deploy windows and freezes | Deploying refused outside them | features, screens, buttons | Yes |
| 105 | Values per tenant: add, edit, remove, examples | As typed | screens, buttons | Yes |
| 106 | Never deploy to a tenant | Left out, and the plan says so | coverage, gitdeploy | Yes. On version 1.1 |
| 107 | Owners in each tenant: forget one | Not used again | screens, buttons, owners | Yes |
| 108 | Secrets from an environment variable | Used at deploy; missing stops before writing | secretroute | Yes. A missing variable not yet |
| 109 | Settings lock; settings changed outside the app | Everything refused until an admin saves | settings | Yes. Again on rc.13 |
| 110 | Git: deployments from one place only | App and pipeline each refuse | gitdeploy | Yes. On rc.13, both ways |
| 111 | Git: branch, folder, push, never export | As set | gitdeploy | Yes |
| 112 | Notifications: each event by email, Slack, Teams, webhook | Sent; a broken channel doesn't stop a deployment | integrations, links | Yes |
| 113 | Change tickets: ServiceNow and Jira | Waits for approval; posts updates | integrations | Yes. Jira; no ServiceNow to test with |
| 114 | Evidence: folder, Azure, S3; a web link as folder | Copied with checksums; the link is refused | features, settings, screens, buttons | Yes. Azure and S3 |
| 115 | Drift and daily summary | Checked on time; sent once a day | additions | Yes. A false change of two workflows fixed |
| 116 | Limits and links; proxy and certificate | Kept to | ratelimit, platform | Yes |
| 117 | SailPoint platform: Mark fixed, Restore allowance, Dismiss | Each does its own | platform, screens, buttons | Yes. On version 1.1 |

## Export to Git

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 118 | Preview, download as a zip | Files, what changed, no secret in them | app, coverage, screens, walk | Yes. On version 1.1 |
| 119 | Push to a new branch | Asks to confirm the address; never the default branch | coverage, gitdeploy | Yes. By the pipeline |
| 120 | A sandbox value left in a file | Not saved; says where | coverage | Yes. On version 1.1 |
| 121 | Rule code in its own file; objects never exported | Written so; left out | gitdeploy | Yes |

## Pipeline and command line

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 122 | Export, plan on a pull request | Pull request opened; plan posted on it | gitdeploy | Yes |
| 123 | Review, merge, deploy, verify | Exactly the reviewed plan | gitdeploy | Yes. Twice |
| 124 | Push without a pull request; review of an older commit; author approves | Refused | workflow only | Yes. The push; others not yet |
| 125 | App set to be the only way in | Pipeline refuses, also an approved plan | gitdeploy | Yes. On rc.13 |
| 126 | Roll back | What it added is deleted | gitdeploy | Yes |
| 127 | Connector files, connectors and logos from Git | Uploaded; a file changed after approval is refused | gitdeploy | Yes. A connector file; logo and connector not yet |
| 128 | build | One tenant's files, no tenant contacted; missing values listed | gitdeploy | Not needed |
| 129 | export, bundle, plan, approve, apply, verify, rollback, report, evidence, drift, sources | Each with its exit code | e2e, engine, offline | Yes |

## Security and data

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 130 | SailPoint tokens and secrets | In no answer, log line or file | server, sealed, connections | Yes |
| 131 | Snapshots on disk | Sealed; another key can't open them | sealed | Yes |
| 132 | Activity record changed by hand | Noticed | shared | Yes. On version 1.1 |
| 133 | Two people, or two computers, on one deployment or tenant | One at a time | shared | Yes. On version 1.1 |
| 134 | Upgrade with the same data | Everything kept | workflow only | Yes. Ten times |
| 135 | Nothing loaded from outside; no console errors | None | screens, walk | Not needed |

## SailPoint's limits

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 136 | All 12 published limits are the ones the app keeps to | The numbers of SailPoint's announcement of Dec 15, 2026 | platform | Yes. Listed on the server under SailPoint platform |
| 137 | Connector rules: create 10 in 20 minutes, change 15 in 10, delete 10 in 20, import 5 in 20 | Waits before the limit; nothing sent twice | platform, ratelimit, ruleapproval | Yes. Create and the wait; change, delete and import not yet |
| 138 | 22 connector files: 20 in 10 minutes | 20 go up, the deploy waits, then sends the last 2 by itself; none twice | secretroute | Yes |
| 139 | Custom connector uploads: 5 in 20 minutes | Waits before the sixth | platform | Yes. Seven connectors; it waited three times and went on by itself |
| 140 | Transforms: 5 in 5 minutes | Not used: all go in one import | platform | Yes. 40 transforms at once |
| 141 | Configuration Hub deploys: 5 in 10 minutes | Waits; keeps room for the rollback | ratelimit | Yes. On version 1.1. A tenant without the licence for scheduled actions is told to prepare the draft by hand |
| 142 | Configuration Hub uploads: 10 in 20 minutes | Waits; a skipped record never fails a deploy | ratelimit | Yes. On version 1.1 |
| 143 | 100 calls in 10 seconds for each client | Kept to 80 | platform | Yes. 1,363 objects compared, no refusal |
| 144 | SailPoint refuses a call: short wait, long wait, no time given | Waited out, or stopped with the time; never called a failure | ratelimit | Yes. On version 1.1 |
| 145 | A waiting step starts again by itself; at most 3 times; switched off in Settings | As set | resume | Yes. On version 1.1 |
| 146 | Several people, computers and older addresses of a call | One shared count | ratelimit, platform | Not needed |
| 147 | SailPoint refuses earlier than published | Slower for a day; after 3 different days until an admin restores it | platform | Yes. The sixth connector upload; the lower number holds for a day |
| 148 | The plan says when a deployment needs more than fits | How many calls, which limit, how long it waits | ruleapproval | Yes |
| 149 | Rollback reaches the limit for deleting rules | Says when; Try the deletes again finishes it | ratelimit | Not yet. SailPoint lets an admin approve a rule only after a second sign-in with an authenticator app |
| 150 | New workflow with an HTTP action, which SailPoint has paused | Held back with SailPoint's reason; the rest deploys | platform, objectapi | Not yet. The test tenant still accepts one |
| 151 | Changed workflow with an HTTP action | Held back before it is switched off | coverage | Yes. The tenants still accept one: deployed and rolled back |
| 152 | The HTTP action is allowed again: Mark fixed, Deploy held-back objects | Deployed under the same approval | platform, screens, buttons | Not yet. SailPoint has given no date |
| 153 | Searches in a large plan | 40 names in a search; counts stop at the setting | features, platform | Yes. 217 objects |

## Values and secrets from files

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 154 | Find values | Addresses, accounts and secrets of sources and workflows, with what each tenant has | valuetable, screens, buttons | Yes. 143 objects, 2,680 values; three faults fixed |
| 155 | Download Excel, fill in, upload | The sandbox's value in every line; read back without a remark | valuetable, buttons | Yes. 472 rows down and back; a name that ends with a blank fixed |
| 156 | One value that repeats in many places | Filled in once, in the second sheet or with one button | valuetable | Yes. Twelve workflows |
| 157 | CSV, with commas or semicolons | Read as Excel saves it | valuetable, buttons | Yes. Both, deployed |
| 158 | Properties files, one for each tenant | Read as Java reads them; a password in one is left out and said | valuetable, buttons | Yes. Deployed |
| 159 | A tenant's usual name in a file or heading, such as prod | Known after one question | valuetable, buttons | Yes |
| 160 | Changed values uploaded again | Only the objects that use them are in the plan | valuetable | Yes |
| 161 | Secrets file on the deploy screen | Fills the boxes; kept nowhere | screens, buttons | Yes |
| 162 | properties and CSV files in Git | Used by the pipeline of that tenant | valuetable | Yes. Properties to two tenants; CSV not yet |
| 163 | Values that are missing: warn, block, exception | As set for the stage | valuetable | Yes. Azure DevOps |
| 164 | Production gets its own values | Never those of the tenant before | features, valuetable | Yes. Transforms through three pipelines; sources and workflows not yet |

## Pipelines with the app

For GitHub, GitLab, Azure DevOps and Jenkins (GH, GL, AZ, JK).

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 165 | Listed in the app, with people, checks and evidence | Beside the app's own deployments | pipelineapp, steps | Yes. All four |
| 166 | Approved in the app | Waits, then deploys exactly that plan | pipelineapp, steps | Yes. All four |
| 167 | Own change, or a person the app can't find | Nobody can approve it | pipelineapp | Yes. GL |
| 168 | One tenant, then the next | Planned again with that tenant's values, approved again | steps, pipelines | Yes. GH, GL, AZ, JK |
| 169 | Roll back the first tenant | As it was | steps, pipelines | Yes. GH, GL, AZ, JK |
| 170 | Roll back only the second tenant: delete what was added | The first stays | steps | Yes. GH, GL, AZ, JK |
| 171 | Roll back only the second tenant: put back what was changed | The first stays | steps | Yes. JK |
| 172 | Stopped halfway, then rolled back | What was written is undone | steps | Yes. GL |
| 173 | Freeze, missing secret, approver who deploys | Refused before anything is written | steps | Yes |
| 174 | The app is updated while a pipeline waits | It goes on waiting | pipelineapp | Yes. JK |
| 175 | Rules changed together with a change | The older rules count, and it is said | steps | Yes. AZ |
| 176 | A script of the customer's own | As the guide says | steps | Yes. A plan, an approval by the author refused, one by somebody else, the deployment and its rollback |

## From non-production to production

How most customers work: two tenants, developed in one and deployed to the other. Each type is created, changed, put back by a rollback and, where the app can, deleted; straight from tenant to tenant and again from Git.

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 177 | Transform | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes |
| 178 | Cloud rule | Created, changed, rolled back; its values, owner and secrets are production's own (planned and reviewed by SailPoint) | e2e, everyfeature, importparts | Not yet between the two |
| 179 | Connector rule | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Created: waits for an admin of the tenant, as SailPoint wants |
| 180 | Source, with schedule, attribute sync and change detection | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes. The schedule, change detection and classification new, changed, rolled back |
| 181 | Connector file, custom connector | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes |
| 182 | Identity profile, lifecycle state | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Created and changed |
| 183 | Identity attributes | Created, changed, rolled back; its values, owner and secrets are production's own (plan only on a shared tenant) | e2e, everyfeature, importparts | Not yet between the two |
| 184 | Access profile | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes |
| 185 | Role | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes |
| 186 | Governance group | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes |
| 187 | SoD policy | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes. The query of an existing one can't change: SailPoint refuses it |
| 188 | Workflow, launcher | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes |
| 189 | Form | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes, after a fix of the rollback |
| 190 | Notification template | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes. Changed and set back; a file of another language is refused |
| 191 | Password policy, password instructions | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes |
| 192 | Event trigger subscription | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes |
| 193 | Service desk integration | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Yes |
| 194 | Organization settings, access request settings, branding | Created, changed, rolled back; its values, owner and secrets are production's own | e2e, everyfeature, importparts | Branding yes; the others not between the two |
| 195 | One application whole: source, rules, transforms, profiles, roles, workflow, form | One deployment, in the right order | e2e | Yes |
| 196 | The same again with nothing changed | Nothing to deploy | e2e | Yes |
| 197 | Three tenants: development, test, production | The same change in each, in order | features, screens | Yes. Few objects |

## Size

Time to compare, plan, deploy, verify and roll back, and the memory used, are written down for each.

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 198 | 100 objects of mixed types in one deployment | Within SailPoint's limits, nothing written twice | ratelimit, platform | Yes. 150 roles, 217 objects |
| 199 | 500 objects of mixed types in one deployment | Within SailPoint's limits, nothing written twice | ratelimit, platform | Yes |
| 200 | 1,000 objects of mixed types in one deployment | Within SailPoint's limits, nothing written twice | ratelimit, platform | Yes. 1,270 |
| 201 | 3,000 objects of mixed types in one deployment | Within SailPoint's limits, nothing written twice | ratelimit, platform | Yes |
| 202 | 5,000 objects of mixed types in one deployment | Within SailPoint's limits, nothing written twice | ratelimit, platform | Yes. Planned in 2 minutes, deployed and verified in 12 |
| 203 | A history of 1,000 deployments | The list opens at once | tenantname | Not needed |
| 204 | A list of thousands to choose from | 25 on a page, search, one type at a time | buttons | Yes. 1,439 objects |

## Two ways to install

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 205 | Shared server with HTTPS: clean install from the README | Ready, with one container and a certificate |  | Yes. Azure |
| 206 | Several people at once | Nobody waits for another's page; one deployment per tenant | shared, server | Yes. Two people, a Linux and a Windows server and a laptop at once |
| 207 | Server restarted during a deployment | Goes on or says what to do | crash | Yes. On version 1.1 |
| 208 | Backup, then restore on another server | Deployments, settings and sealed records are readable |  | Yes. Restored on the same server, read without an error |
| 209 | One Windows computer: unzip and start, without admin rights | Opens in the browser | release | Yes |
| 210 | Laptop sleeps during a deployment | Goes on after it wakes | crash | Yes. Asleep for five minutes while planning and in the middle of 76 objects |
| 211 | Two laptops, one tenant | The second sees that the target changed and doesn't overwrite it | shared, e2e | Yes |
| 212 | Behind a proxy, with the company's certificate | Works with both set | platform | Yes. The proxy; the certificate not yet |
| 213 | Upgrade of either, with its data | Everything kept |  | Yes. The server |

## Taking an application out of use

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 214 | Delete a source that access profiles still use | Refused in the plan, with the names of what uses it | retire | Yes |
| 215 | Role, two access profiles and their source with 250 accounts, deleted in one deployment | The approver sees how many accounts, people and entitlements go; deleted in the right order; verified | retire | Yes |
| 216 | Rolled back | All four are back; the page lists what no copy holds | retire | Yes |
| 217 | Identity profile without identities, deleted and rolled back | Back with its lifecycle states | retire | Yes |
| 218 | The same deployment writes something that needs what it deletes, or takes the last use away | Refused; allowed | retire | Not needed |
| 219 | A page left open while somebody else approves or deploys | Shows it by itself; ticks and typed text stay | buttons | Yes |
| 220 | Send back for changes, plan again, approve | The author sees the comment; the new plan starts without approvals | screens, everyfeature | Yes |

## Several people

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 221 | Two people plan the same object; the first is deployed | The second is stopped before anything is written, and planned again shows only their own change | developers | Yes |
| 222 | The second plans from an older copy, without the first one's change | The plan says whose change it would take back, and which fields | developers | Yes |
| 223 | The first is rolled back after the second was deployed: in the app, from a pipeline | Stopped, with what would be undone; goes ahead when that is asked for | developers, app | Yes |
| 224 | Windows edition, first start: alone, or a team in one shared folder | Two questions, no file to edit; the second person only signs in | server | Yes. A team in one shared folder; alone on version 1.1 |

## What an object needs

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 225 | An object needs a transform, rule, source, access profile, owner, form, cluster, connector file or approver that is neither in the target nor in the plan | Blocked, with the name and where it is used | needs, analysis | Yes |
| 226 | The same, with what it needs in the same plan, in any order of files | Not blocked; deployed in the right order, verified, rolled back | needs | Yes |
| 227 | A create policy uses a transform that uses another transform, or that reads the same source | As 226 | needs | Yes |
| 228 | A new source that can create accounts and has no create policy | Told, not blocked | needs | Yes |
| 229 | A name written with other capitals or spaces than in the target | Blocked, with the right spelling | needs | Yes |
| 230 | A new object whose name differs from one in the target by capitals or spaces only | Told: it would be created beside it | needs | Yes |
| 231 | A rule named in the connection of a source, or in a web service operation, is missing | Blocked | needs | Yes |

## Values of the sandbox in production

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 232 | A source or workflow in both tenants, with another address or user in each | The target keeps its own; the plan lists both | ownvalues | Yes |
| 233 | The author asks for the sandbox's address or user | High risk; each value is named | ownvalues | Yes |
| 234 | The sandbox tenant's address inside a transform, rule, form or workflow | Told, object by object | ownvalues | Yes |
| 235 | A password typed into the code of a rule | Told; the password itself is not shown | ownvalues | Yes. Planned only, then withdrawn |
| 236 | A new source with an address and user of the sandbox | Told; can be given as values per tenant | values | Yes |
| 237 | The owner of a source is written with other capitals, is missing, or shares a name with others | Found whatever the capitals; the other two are blocked when planning | needs | Yes |
| 238 | A rule, call or mail with other addresses inside than the target has, or with one of a test system | Told, with both addresses | ownvalues | Yes |
| 239 | Files that give one object different ids, as when they were exported at different times | The name decides; nothing is reported missing that is in the plan | needs | Yes |
| 240 | Several pipelines and the app deploy to one tenant at once | Each waits for the import of the other; what that one changed is seen first | oneimport | Yes |
| 241 | Names and values with quotes, accents, slashes, emoji, line breaks and 4,000 characters | What SailPoint refuses is told and held back; the rest arrives letter by letter | needs | Yes |
| 242 | Something written needs an object that was held back | The check after the deploy fails and names both | needs | Yes |

## A team with laptops

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 243 | Planned on one laptop, approved on another, deployed on the first | Each sees the other's step at once; the author can't approve | team | Yes |
| 244 | Two laptops deploy at one moment, or change the same object | One waits; the second is held until planned again | team | Yes |
| 245 | A laptop is closed in the middle of a deployment | The others are told in time; any deployer goes on, and nothing is written twice | team | Yes. Closed before the first write and in the middle of an import |
| 246 | A laptop is closed in the middle of a rollback | "Rollback stopped part-way"; rolled back again it is finished | team, cutoff | Yes. A server with 5,000 objects, and a laptop closed while it deleted 76 |
| 247 | The shared folder goes away, also during a deployment | Said with its name; nothing is made in its place; it goes on when it is back | team, cutoff | Yes. Said by name; the check after the deployment waits for it since then |
| 248 | Lost lines, refused calls and expired sign-ins at random moments of a deployment and a rollback | Started again, both end as planned; nothing twice | faults | Not needed |
| 249 | The program is killed at random moments, also twice | As 248 | killed, crash | Yes. The server, at object 41 of 85 |
| 250 | Something needs a held-back object by its name only: a create policy, another transform | Held back with it; "Deploy held-back objects" takes what is needed first | importparts, needs | Yes |
| 251 | A held-back object is deployed later, then the deployment is rolled back | It is checked like the rest, and is not taken for a change of somebody else | coverage | Yes |
| 252 | One approval needed, three approvers (or members of the approver group) press Approve at once | One is recorded; the others read who it was and may still deploy | people | Yes. A fault fixed: on Approvals the second one was told nothing |
| 253 | Two approvals needed, three press at once; one person presses five times or from two devices | Two names recorded; one person counts once | people | Yes. Two people |
| 254 | One approves and one rejects at the same moment | The rejection counts | people | Yes. Approved and rejected within one second: the rejection counts |
| 255 | The approver group holds the author, is emptied or deleted, or a member leaves after approving | The author can't approve; a clear reason; an approval given stays | people | Yes. The group emptied, and a member who left and came back |
| 256 | A rule asks for a second group | Both groups approve; a member of both gives both; who can't add anything reads what is missing | people, features | Yes |
| 257 | Approve and withdraw, two deploys, two rollbacks, two admins saving, at the same moment | One goes through, the other is told why | people | Yes |
| 258 | People sign in with the sandbox tenant, the approver group is in the target | The member is recognised, a non-member is not | people | Yes |
| 259 | A governance group that doesn't exist is entered for a role | Not saved, with the group and the tenant named | people | Yes |
| 260 | More approvals are needed than people may give; an approver is added afterwards | The deployment says so; the approver added later counts | people | Yes |

## What a plan shows first

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 261 | A plan with blockers, points that need attention and others | Blockers, then the worst first, then the smaller ones folded with their number; nothing left out | priority, screens | Yes |
| 262 | The same on Approvals, in the change report, the PDF for the board and a pipeline's log | The same order | priority, versions, screens | Yes, on the page and in the PDF |
| 263 | More than five points of a kind | Five are shown, and a button shows the rest | screens | Yes. Twenty more, behind the button |

## Tokens and clients that end

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 264 | End date, owner and last use of the token in use, for every connection | Shown in the person's time zone and the tenant's; no secret read | expiry | Yes |
| 265 | A token without an end date; an API client; one that may not be read | Told apart, each in its own words | expiry | Yes |
| 266 | 30, 14, 7 and 1 days before, and when it ended | One warning each: in the app, by message, in a pipeline's log | expiry | Not yet |
| 267 | The token ends before the deploy window does | The plan is blocked; within a week it is a caution | expiry | Yes |
| 268 | The token is refused while deploying or rolling back | Paused with the connection and what to do; goes on afterwards | expiry | Not yet |
| 269 | A wrong secret in Settings, for either tenant | Says which connection and what is wrong | expiry, server | Yes. On the server and on a laptop |
| 270 | The secret or the redirect address of the sign-in client is wrong | The sign-in page says which of the two | server | Not yet |

## Moving sources, access and workflows between tenants

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 271 | Create profile, other policies, correlation, schema, delete threshold, schedules, attribute sync, native change detection: each switched to stay | The target keeps its own, the plan says which; a new source gets all; only for named sources if asked | forum | Yes, planned: create profile, correlation and schema |
| 272 | A source refused with SOURCE_IMPORT_FAILED and no reason | Owner, cluster and correlation are looked up and the cause is named; the bare code is never shown | forum | Yes. Three kinds of wrong source: the plan names the cause of each; SailPoint refused one without a reason |
| 273 | Correlation by an attribute the target lacks | Said in the plan | forum | Yes, in the plan |
| 274 | Two entitlements of one name on one source | The one with the same attribute and value; without one the plan stops; the wrong one of the two is a change | forum, everyfeature | Yes |
| 275 | A rollback of an access profile whose entitlement, or an object whose owner, has a namesake | Put back by its id | forum | Yes |
| 276 | JDBC with merging, delimited file, Active Directory, web services: one field changed, deployed, planned again, rolled back | Only that field moves; planning again finds nothing; the source is exactly as before | forum | Yes: delimited file, JDBC and web services. Active Directory keeps a few attributes SailPoint never lets go |
| 277 | A new identity profile with its source and lifecycle state | Created, verified, rolled back | needs, coverage | Yes |
| 278 | A profile that fills an identity attribute the target lacks | Blocked by name; with the switch on, the attribute is added to the target's own and goes in before the profile | forum, secondlist | Planned only. The attributes are one object the whole tenant shares |
| 279 | The order of kinds: settings, rules, transforms, sources, identity attributes, profiles, access profiles, roles, workflows, lifecycle states | As listed, each in a step of its own | forum | Yes |
| 280 | An id inside the filter or a step of a workflow | The target's own id; an id of another product stays; one that is missing blocks | forum | Yes |
| 281 | A workflow, a form and an event trigger that call a workflow by its id, all new, also calling each other | Each calls the target's | forum | Yes, workflows and a form |
| 282 | A new workflow started from outside; a secret in an HTTP step | Created switched off with what to do next; the target's own secret stays | coverage, objectapi | Yes |
| 283 | Values per tenant in a list: one entry, part of an entry, several in the place of one, the whole list | As written for the tenant, also from files | forum, gitdeploy | Yes |
| 284 | Export to Git of a rule | Its code is a file of its own (.bsh) beside its settings, and goes back in from there | gitdeploy, objectapi | Yes |
| 285 | A role, an access profile, a form and two workflows in one plan | All in one go, verified, rolled back | objectapi, forum | Yes |

## Faults that came up while testing on real tenants

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 286 | SailPoint creates an object and the answer is lost | Not created twice; found when the deploy goes on | retried | Not needed |
| 287 | A number with 19 digits | Unchanged through export, files, plan and deploy | bignumbers | Yes, except in a workflow: SailPoint rounds it there, and the plan warns |
| 288 | Line ends of Windows in a script | No change; files in Git keep theirs | bignumbers | Not needed |
| 289 | A field that was never filled | Added instead of replaced, which SailPoint refuses | coverage | Yes |
| 290 | One object written in part | The deployment counts as part-way and can be rolled back | coverage | Yes |
| 291 | A secret typed into the body of a request | Named in the plan, shown nowhere, taken out of an export | secondlist | Yes |
| 292 | Two servers on one data folder | The second one stops with the reason | shared | Yes |
| 293 | An older version meets a folder a newer one has written to | Refuses before it writes | shared | Yes |
| 294 | An approver leaves the group, or is no longer active, before the deploy | The deploy stops and says so | people | Yes |
| 295 | Retention, with a rollback that is still possible | What the rollback needs is kept | server | Yes. With minutes in place of days, on seven real deployments; one that could still go back kept everything and was rolled back |

## Compare, go back, report

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 296 | Any two connected tenants compared | What only one has, what differs, a file for Excel; nothing written | versions, screens | Yes |
| 297 | The earlier versions of an object, one planned again | Deployed like any change, and rolled back | versions, screens | Yes |
| 298 | The change request as a PDF | Opens; says who, what, risk, checks and the way back | versions, screens | Yes |
| 299 | Good practice: nine checks and rules for names | A caution each; nothing while off | siem, everysetting | Yes |
| 300 | The security log: Splunk, Microsoft Sentinel, syslog | Each line once and in order; sent later when it was away | siem | Yes. Splunk, Azure Log Analytics (the store of Microsoft Sentinel) and syslog |

## Changes by hand, copies in Git, and SailPoint's preview

| No. | What is tried | What should happen | Automated | On a real tenant |
|---|---|---|---|---|
| 301 | A tenant is marked as changed only through deployments; somebody changes, deletes and adds an object by hand | A violation: admins told, checked without hours set, accepted only with a reason | handmade | Yes, changed by hand |
| 302 | Bring back as it was | A plan with exactly those objects; approved and deployed; the next check finds nothing | handmade | Yes |
| 303 | Record it in Git | Only the files of those objects; the file of a deleted one is taken out | handmade | Yes |
| 304 | Exported twice, with fields and lists in another order | No file changes | handmade | Yes. A tenant read twice, 2,981 files: 95 differ as text, by order and signatures; the comparison finds the 3 that really changed |
| 305 | 6,000 objects and one of 5 MB, a million lines | Exported whole | handmade | Yes. 1,370 objects of a tenant; the biggest simulated |
| 306 | A copy of whole tenants at set times | A branch for each, a commit only when something changed, never the default branch | handmade | Yes. Both tenants |
| 307 | SailPoint's preview finds nothing, though something is missing, or the tenant changed since the plan | Blocked by the app's own checks; the deploy stops before it writes | handmade | Yes. Both |
| 308 | Roll back only some objects: changed, new, brought back | Only those go back; the page, report, ticket and messages name them and what stays | rollbackpart, buttons | Yes. Both tenants, in the app and from Jenkins |
| 309 | A new object chosen that one which stays still uses; one that a newer deployment changed | Refused before anything is written, with both names | rollbackpart, buttons | Yes |
| 310 | The rest rolled back later; all of it in parts; the next tenant of the path | Nothing is taken back twice; "Rolled back" at the end; the next tenant asks for a new deployment | rollbackpart | Yes. Both tenants |
| 311 | SailPoint moves a call to a newer version | The app goes there by itself when the old one is gone; the weekly look prepares the change | apis | Not needed. No such change yet; the weekly look ran on GitHub |
| 312 | Machine account subtypes, classification and mappings of a source | Deployed, compared, rolled back and deleted like other settings of a source; blocked where the tenant has no license | everyfeature | Yes |
| 313 | A SaaS connector as its source, attached or in Git | Built without running anything of it; the same source gives the same file; what can't be built says why and stops only its own deployment | connectorbuild | Yes. Both tenants, as raw files and as a .zip. 36 of 46 public connectors build; the other 10 lack a usable lock file or take a part from elsewhere |
| 314 | A new source on a connector in the cloud | Created in two steps and linked to the connector, so its test and aggregation work | secretroute | Yes. Both tenants, with accounts, entitlements, an access profile and a role |
| 315 | One command: plan, ask, deploy, check | Stops where an approval is needed, also with --yes; found by its ticket from any folder | onecommand | Yes |
| 316 | Free up space: looked at first, then removed | Only finished deployments of that age and leftover files; never one that is open, running or can still be rolled back; who did it is noted | secondlist, buttons | Not needed there |
| 317 | An identity profile whose attributes change | How many people get another lifecycle state, what that state does to them, who gets or loses a role by its rule | reach | Yes. 5 people of an own source, then 10,000: in 78 seconds about 370 of them (200 to 650) losing a role; 300 is right |
| 318 | A transform used by profiles, sources or other transforms | What uses it, also through another transform, and the people behind it | reach | Yes. Two transforms used by a profile |
| 319 | A role or an access profile: rule, contents or only its description changed | How many get it, lose it, get other contents, or keep the same access | reach | Yes. 18 people keep the same access |
| 320 | A lifecycle state | How many people are in it today and what changes for those who move into it | reach | Yes |
| 321 | A source, its schedules and other settings | How many people have an account on it; a new source: nobody yet | reach | Yes. 125 people on one source |
| 322 | A workflow, a form, an event trigger | Its trigger and how often it has run; for whom can't be counted before, and the plan says so | reach | Yes |
| 323 | A rule, connector rule, connector, password policy, governance group | What uses it, and how many people are behind that | reach | Yes. Password policy, connector rule and group |
| 324 | Notification templates, branding, tenant settings, identity attributes | Everybody in the tenant, with the number | reach | Yes. 886 people |
| 325 | A deleted object of any kind | Who loses what, first in the list | reach | Yes |
| 326 | The approval message | Names what is created, changed and deleted, and whom it touches | reach, integrations | Yes. 63 real objects |
| 327 | An object is changed by hand after the deployment, then verified again | The field, both values, when it was changed, and what to do; a rollback asks first | whydiffers | Yes. Changed in SailPoint by hand; named, then rolled back after a question |
| 328 | Clean-up by itself: an age for rollback copies and one for deployment records | Only finished ones of that age; both start at never | server, buttons | Not yet |
| 329 | 10,000 and 50,000 people: numbers in the plan | Worked out from people picked at random, from how many to how many; never "nobody" when only some were looked at; an admin can have everybody looked at | reach | Yes. 10,000 people: 300 looked at, 78 seconds; two such plans at once, 58 seconds each. Everybody looked at: not yet |
| 330 | Workflows a deployment sets off, also ones it doesn't touch | Named with about how many times they start, and what they do then | reach | Yes, in a plan. A real workflow that starts for every new identity was named |
| 331 | SailPoint refuses one attribute, a changed transform or a missing source while people's new values are worked out | That one is named with the reason; the others are still worked out | reach | Yes. All three |
| 332 | A new identity profile whose states SailPoint makes itself | Their names stay, no two get the same priority, and the deployment goes on | objectapi | Yes |
| 333 | A planned new lifecycle state after the deployment | Counts as planned, with the access that follows; what SailPoint has not applied yet is named | offline | Not yet. Seen that SailPoint applies it later |
| 334 | A role whose membership rule looks at accounts or groups on a source, alone or together with identity attributes | The accounts are read and compared, so the plan says how many people get or lose the role, also those without any account | reach | Yes, in a plan. 10 real roles that could not be counted before, among them one that 2 people get |
| 335 | A role rule with a list of values, the way newer roles keep them | Any of the values counts, in the plan and for new people | reach | Yes, in a plan. Real roles with one and with two values |
| 336 | A transform used by a profile that was looked at already, in a plan that has used its searches | The number of people comes from what was looked at; one plan never gives two numbers for the same people | reach | Yes, in a plan. 135 real objects |
| 337 | Somebody the old rule fits doesn't hold the role, or somebody has it already by request | Only people who hold a role can lose it, and nobody gets what they have | reach | Not yet |
| 338 | A workflow that is off after the deployment | No effect on people, not "can't be counted" | reach | Yes. 111 real workflows and forms |
| 339 | Many new lifecycle states that do the same and that nobody is in | One line for each thing they do, with their names | analysis | Yes. 31 real states in two lines |
| 340 | A new identity profile on a source whose people belong to other profiles already | Who stays, who moves because of the higher priority, and how many new identities there are; no longer every account counted as a new person | reach | Yes, in a plan. 132 accounts on a real source: 125 people stay, 7 identities are new |
| 341 | A new source that profiles, transforms or roles of the target name already | The people behind them are counted: the first aggregation can change their values | reach | Not yet |
| 342 | A new lifecycle state whose value people have already | They are counted, with what the state does to them | reach | Not yet |
| 343 | SailPoint fills in a field of its own after a deployment | Told on the page, no failed verification. For roles, access profiles and other access a person still looks | whydiffers | Yes. Three real workflows |
| 344 | A value of the source tenant left inside longer text | Named in the plan with object, field and the value's name | valuetable | Not yet |
| 345 | An export that may not be saved | Every file by name, with the field and the value's name | coverage | Not yet |
| 346 | A message about a deployment that affects nobody, or has a high risk | Says why: all objects new, nothing uses them, workflows switched off; the reasons of the risk | reach | Not yet |
| 347 | A rule, workflow or template that differs in one line | Only the changed lines with what stands around them: comparison, plan, check after a deployment, connector settings, evidence, PDF | textdiff, versions | Yes |
| 348 | One tenant connected twice, as the sandbox and as a stage | Offered once in the comparison | versions, screens | Yes |
| 349 | The object of an earlier version chosen from a list | Kind and name from what deployments changed; another name can be typed | versions, screens | Yes |
| 350 | When a change of access reaches people | Said on the plan and after the deployment: at SailPoint's daily processing, or after Apply Changes | screens | Yes |
| 351 | A role whose rule says starts with, ends with or contains, with a hyphen, a space or signs in the value | The same people as in SailPoint are counted | analysis | Yes |
| 352 | A role whose rule says department is Office, and there is a department "East Office" | Only the first are counted, in any capitals | analysis | Yes |
| 353 | A deployment opened before its plan is ready: a version planned again, changes brought back | The page waits, says what the plan is doing, and opens it. A plan that failed says why | versions, screens | Yes |
| 354 | A new source whose file names a user and no password, such as the domains and forests of Active Directory | Each is named in the plan, with where to enter it, before the deploy | secondlist | Yes. Both users of a new directory source were named |
| 355 | A role in the plan, the access in the directory: accounts created and put in the group for the people the plan counted | The same people in Active Directory, but for those SailPoint has a processing error for | live test | Yes |
| 356 | People with a processing error in SailPoint among those who gain or lose a role | The plan says how many, and where to look | analysis | Not yet |
| 357 | A source whose passwords stand in the file as tokens, one token in two places | Typed once on the deploy screen, sent with this deploy only; SailPoint's connection test passes | secretroute, buttons | Yes |
| 358 | The people behind each number of a plan, by name | The first five beside the number; all of them in a panel at the side, 20 on a page, with search, a file for Excel and the search for SailPoint | analysis, buttons | Yes |
| 359 | Several objects affect people | One is picked at the top of the panel without closing it, or all together | buttons | Yes |
| 360 | Thousands of people lose a role | Up to 10,000 are named, the panel says how many are not, and the search finds all of them | analysis | Yes |
| 361 | An earlier version of an object no deployment has changed | It is in the list: every object the app has a copy of | versions | Yes |
| 362 | The rule of a role that is in use changes: other people get it, those who had it lose it; then it is rolled back | The directory follows the plan both ways, once SailPoint has processed the people | live test | Yes. Ten in and nine out, and back again |
| 363 | A main workflow and the one it calls, both new and both on | The called one is made and switched on first; the main one calls it by its id in the target | forum | Yes |
| 364 | The main one is on, the called one stays off: off in the sandbox, switched off by hand, or without credentials for its trigger | The plan names both and says why, also when the main one isn't in the deployment | forum | Yes, for the one that is off |
| 365 | Only the called workflow changes while the main one is on | The plan says who calls it while it is off for a few seconds | forum | Not yet |
| 366 | Rollback of a main workflow and the one it calls | Both are gone, or as they were, on or off | forum | Yes. New ones, both gone after it |
| 367 | Several objects whose owners, each somebody else, are not in the target | Each is named with their objects; a person is chosen for each, or one stand-in for all | owners, needs, buttons | Yes. Two missing owners of one role: one replaced by a person, one by a stand-in |
| 368 | An additional owner of a role or access profile, or the owner of a policy, is not in the target | Named and replaced like the owner; nobody is an additional owner twice, or beside being the owner | owners, needs | Yes, for a role |
| 369 | Attribute sync of a source: an attribute switched on, one switched off, and rolled back | Only those change; the plan says what SailPoint writes to the accounts from then on, and for how many people | everyfeature, reach | Yes. First name to a real directory; switching one off only as a rollback |
| 370 | A role's rule and the values of its people change in one deployment | Both effects are said together, so nobody reads one of them alone | reach | Yes. 9,989 people: who loses one role and who gets another are both said |
| 371 | A changed connector rule, and its rollback | Sent as a change of the rule that is there; waits for an admin of the tenant; the old text comes back | ruleapproval, e2e | Yes. New and changed, approved by a second person, live, and the old text back |
| 372 | Values change for the people of a large identity profile | SailPoint is asked about 300; when the app's own answers are the same, it works out all the others in minutes, so rare cases are not missed. When one differs, only SailPoint's answers count | reach | Yes. 9,990 people in 89 seconds; before, 39 minutes |
| 373 | A changed transform or identity profile gives people other values, and a role that isn't in the deployment is given by them | The plan says at the top how many get or lose that role; when only some people were looked at and none of them is one, it names the role and what its rule looks at | reach | Yes. Nine people of 9,990 were named, and exactly these nine left the group in the directory |
| 374 | Attribute sync that is on already, and more attributes are switched on | The ones that are on stay on, the new ones are added, and a rollback takes only the new ones back | everyfeature, reach | Yes. Three more on a real directory: fields changed there by hand were written back |
| 375 | A file in Git names another object by its id alone, and that object has a file too | Its name is found, the order is right, and the id of the target is put in; two workflows that call each other work as well | forum | Yes, with two workflows |
| 376 | A workflow calls another one by an id that no file, and nothing in the target, has | The plan says before the approval that the call will not work | forum | Yes. The plan named the id |
| 377 | A rollback of a deployment that created objects | They are deleted, after the page has listed them; clear the box to keep them | buttons, rollbackpart | Yes |
| 378 | An owner is looked for by a name with a hyphen, by the user name or by email | The person is found | owners | Yes |
| 379 | A deployment with a connector rule that still waits for approval in SailPoint is rolled back | The app cancels its request, so nobody can approve it later. A newer request by somebody else stays. If SailPoint does not cancel it, the page says where to reject it | ruleapproval | Yes. The open request was cancelled in SailPoint by the app |
| 380 | An earlier request for the same connector rule is still open | The plan says so before anybody approves it | ruleapproval | Yes. The plan said it before the approval |
| 381 | SailPoint refuses the type or the code of a connector rule it took before | Nothing is written. The message names the type or the code and says that SailPoint Support can switch the new checks off | ruleapproval | Not yet |
| 382 | A changed connector rule is approved in SailPoint after the checks, then rolled back | That is this deployment going live, so the app does not ask about a later change. Other code is still said | ruleapproval | Yes |
| 383 | A connector rule is changed that sources have in their settings | The plan names the sources, and only the code counts as changed | ruleapproval | Yes. The plan named the source, and only the code counted as changed |
| 384 | A source of Active Directory, Entra ID or SharePoint keeps its before and after rules in a list (nativeRules) | A rule that is missing stops the plan, the rule goes in before the source, and a changed rule names the source | needs, ruleapproval | Yes. On a real directory: the rule went in before the source, ran with the old and the new code, and the old code ran again after the rollback |
| 385 | A comparison is older than the hours in Settings | It is made again by itself, and the page says when. Objects that are being chosen stay chosen, and the new list is offered | versions | Yes, on both servers, for the sandbox, Git and two tenants |
| 386 | A source of Active Directory has a before or after script and talks to IQService without TLS | SailPoint skips the script without an error, so the plan says that it will not run and what to switch on | ruleapproval | Yes. Without TLS the script was skipped with no error, and the plan said so; with TLS it ran |
| 387 | Settings, SailPoint platform: the APIs the app uses | Each says where the app uses it and how long it works; only tenants that are connected are listed | apis | Yes |
| 388 | A personal access token has reached its end date, and a deployment or a rollback is started | It stops before anything is written and names the token as the reason | expiry | Yes, for a deployment and a rollback |
| 389 | A changed source or connector rule on a source with many accounts | The plan, the page and the message say that no one changes when it is deployed, when it applies, and how many people have an account there | reach, ruleapproval | Yes |
| 390 | The sandbox is also the first tenant of the deployment path | From the sandbox, the next tenant a deployment may start at is compared and planned for. When there is none, the page says that there is nothing to move | notmoved | Yes |
| 391 | Applications that only the sandbox has, and their feature is off | The comparison names them, and says where to switch them on | notmoved | Not yet |
| 392 | A new application with an owner, a source and access profiles | Created with those of the target. A rollback deletes it | applications | Yes |
| 393 | A changed application | Only what differs is sent, access profiles come and go, and a rollback puts it back | applications | Yes |
| 394 | An application SailPoint makes and then refuses to complete | It is taken away again, so that the next try makes no second one | applications | Not yet |
| 395 | An access profile or a source that an application uses is to be deleted | The plan names the application | applications | Yes |
| 396 | A new object of each kind that has another name in the target | Created there under its name, each link to the right object; the same deployment again has nothing to do; a rollback deletes it | names | Yes: 15 objects of 15 kinds, verified, nothing to do the second time, all 15 deleted by the rollback |
| 397 | A known object is renamed by hand in the sandbox, in the target, or in both | Still one object; the target keeps the name it has there | names | Yes |
| 398 | A name with a * finds an object that is in the target already | The plan stops until somebody links it or chooses another name | names, buttons | Yes, in a plan |
| 399 | A full name in Settings finds an object that is in the target already | Linked, and the plan says to what | names | Not yet |
| 400 | Two objects of the sandbox would get one name | The plan stops and names both | names | Yes |
| 401 | A text in a workflow, form, create profile or transform is the same words as a name that changes | Asked; changed only with "Change it"; asked once, because the target then has the answer | names, buttons | Yes |
| 402 | The code of a rule has a name that changes | The plan stops until somebody confirms the code | names | Yes, in a plan |
| 403 | The membership rule of a role compares with the name of a source | By a field for the source it follows by itself; elsewhere the plan waits for an answer. The source of an account rule is found by its id | names | Yes |
| 404 | An answer about a name is given by the author, in the app or in policy.json, where no approval is asked for | One approval by somebody else is needed. The plan and the evidence say who answered | names | Yes, in the app |
| 405 | A cloud rule has a name that Settings would change | It keeps its name, with the reason | names | Yes |
| 406 | A known object was deleted in the target by hand | The plan says so and creates it again; after a rollback nothing is said | names | Yes |
| 407 | Two stages, each with names of its own | One plan goes through both, each with its names, and both are rolled back | namesflow | Not yet |
| 408 | Compare, drift, back to how it was, an earlier version and a planned delete of an object with another name | It is one object: never missing, never extra, never to be deleted by mistake | namesflow | Yes |
| 409 | A change made by hand in production is recorded in Git, and the object has another name there | It goes into the file of the sandbox's name, with the names of the sandbox inside | namesflow | Not yet |
| 410 | A pipeline without the app, with names per tenant | Without name-pairs.json the plan stops; with the file it knows the objects | names | Yes |
| 411 | A value per tenant, a secret or a part that stays is set for an object with another name | It is kept under the name of the sandbox and holds under the other one | names | Yes, a value per tenant |
| 412 | The preview of a name, unlinking, and a known object that is gone | The number of objects and of names that are there already; an admin can unlink; gone ones are marked | namesflow, buttons | Yes |
| 413 | Code names a source by its technical name | The target's own is looked up in the activity log and shown; connector rules can be changed, cloud rules not; a source that is new or not in the log is said | names | Yes: found in the log of both tenants, stopped the plan, and known afterwards |
| 414 | A new source has the name another source is shown under | The plan stops; without names per tenant it says so | names | Not yet |
| 415 | A workflow, an email or a form has the address of the sandbox | It becomes the target's, for the API, the admin pages and the sign-in page; in code it is only said, and so is any other tenant | names | Yes, in a plan |
| 416 | A role is on in the target and off in the sandbox, or new and off | It stays as it is there, unless the author asks for the other; a new one that is off is said | names | Yes, in a plan |
| 417 | A workflow's HTTP step calls an API that SailPoint is switching off | The plan names the step and the call, as a note and as a check of good practice | names | Yes, in a plan |
| 418 | An object with three owners, one of them not in the target | Each one is looked for; the missing one is named with what was tried | everyfeature, needs | Yes, in a plan |
| 419 | A source is renamed in one tenant | Every text with the old name changes, what refers to it by its id follows, people are told when it feeds an identity profile, and a rollback gives the old name back | rename, buttons | Yes, a source that feeds people, with one more approval |
| 420 | A role, access profile, identity profile, group, workflow, form, password policy or connector rule is renamed in one tenant | Renamed and renamed back | rename | Yes for a group, an access profile, an identity profile, an application and a source |
| 421 | A transform or cloud rule is to be renamed, or the new name is taken | Refused with the reason, before anything is planned | rename | Yes |
| 422 | An approver looks at a plan whose author confirmed names | Each confirmed place is one line at the top of the plan, on the Approvals page and in the message, the worst first | names, buttons | Yes |
| 423 | Names per tenant is switched off and was never used | Names stay as they are; no question, no line and no extra approval about names | names | Yes, in a plan |
| 424 | Names per tenant is switched off after it was used | The plan says at the top which objects would be created a second time; switched on again, they are found | names | Yes |
| 425 | SailPoint doesn't yet find an object that the same deployment created a moment ago | The change is sent again for about a minute, and nothing is made twice | applications | Yes |
| 426 | A rollback deletes a governance group that a new source uses, and a source whose create profile reads its own values | The source goes first, then the group; nothing is left behind. Refused for another reason, the source keeps its create profile | coverage | Yes: 13 objects, nothing left behind |
| 427 | The developer checks the technical points before anybody is asked to approve | No message and no entry on Approvals before that; the same points are not asked again after planning again | levels | Yes |
| 428 | An approver who is not technical opens the email, the Approvals page and the plan | A few plain sentences: what, people, existing objects, risk. The technical part is one click away | levels, integrations, screens | Yes |
| 429 | One, two and three levels | In their order, each asked at their turn, as many as the level asks for, never the same person; the later ones see what was said before | levels, screens | Yes |
| 430 | Two levels: sent back, planned again, low risk, switched on later | The manager hears nothing when it is sent back; both levels start again; the manager is asked only for the risk chosen | levels | Yes |
| 431 | Two levels in a pipeline that is approved in the app | A reviewed pull request is the technical review, and only the manager is asked. Without a review, or reviewed by its author, a colleague is asked | pipelineapp | Not yet |
| 432 | A manager named in no other list | Can open the app, and has Approvals in the menu | screens | Yes |
| 433 | A source was renamed in production, in the sandbox, or another source took its first name; code holds its technical name | The first name stays in the code, the right source is meant, and nothing is guessed | names | Yes |
| 434 | The owner, source, role or person an object refers to was renamed, and SailPoint still shows the old name | No difference in the plan, the verification, drift or a rollback. A really different one is still reported | rename | Yes: a group and an access profile renamed, then nine kinds changed and verified |
| 435 | A point that needs attention | Found, with what was read, or can't be checked, with why. The approvers see it with the developer's note, and the evidence on a click. Only what was found raises the risk | levels, screens | Yes |
| 436 | The developer sends a plan without a note | Refused, with what is missing. The same points keep their notes when planned again | levels | Not yet |
| 437 | The email to an approver of Production | Red label, objects by name, who gets what, source, when, how long it is valid. One button, which opens the page and decides nothing | levels, screens | Yes |
| 438 | Full names | Pages and messages say the full name, the details the user name as well | levels, screens | Yes |
| 439 | A new governance group: members in the source, and a step after the deployment | Shown for reference, added to nothing. Who doesn't exist in the target is named. The step has a person, who is reminded, and the deployment is not finished before it is done | levels, screens | Yes |
| 440 | Approve for Production, and reject | Asked once more, and can be taken back | screens | Yes |
| 441 | Other targets with levels of their own | They need those, and Production its own | levels | Yes |
| 442 | A level only for riskier changes | Asked for a delete, for changed access and from medium risk on, and the plan says why | levels | Yes |
| 443 | The author approves | Never, whatever an older settings file says | levels, screens | Yes |
| 444 | Nobody answers | A reminder after the hours in Settings, three at most | levels | Yes |
| 445 | An approval older than the days in Settings | Doesn't count any more, and the page says so | levels | Not yet |
| 446 | The developer's notes in a pipeline | In the comment on the pull request and in the approver's email. Text from a commit is never read as part of the page | pipelineapp | Yes. The email by the automatic tests |
| 447 | A delete, a connector rule, a connector file, an exception, a rename | A point that needs attention, and no approval of its own | levels, coverage, valuetable | Yes |
| 448 | A pipeline with a point that has no note | Stops before the approval and names the point | pipelineapp | Yes |
| 449 | A planned day | The approver reads the day and who starts it | levels | Not yet |
| 450 | Times on the pages and in messages | In the company's time zone, with its name | zone | Yes |
| 451 | Levels where the same people are needed twice, or an author is needed | Not saved for Production, with the level, the number and the names. Said on the page for other targets | strict, screens | Yes |
| 452 | A person the plan looked for was created before the deployment | The checks run again before the first write. The point shows as changed or solved, on the page and in the evidence | strict, screens | Yes |
| 453 | Something new in the target between the approval and the deployment | Nothing is written, the plan goes back to its developer and needs a new approval | strict | Yes |
| 454 | "Mark as done" while people the step names are missing | Not done: who said it and who is missing, by email address. Reminders go on. Once all are there, the app closes the step by itself | strict, levels, screens | Yes |
| 455 | A note that says something the group can't do yet | Beside the note stands how it is when this deploys: 0 members | levels, screens | Yes |
| 456 | How strict, and the levels | No approval is 0 levels, a second person 1, Strict 2 or more with a ticket and only this copy. Any other mix shows as Custom | screens | Yes |
| 457 | With Strict, one admin changes the approval rules | Waits for a second admin. Approvers and admins get an email. Confirmed or refused, it is in the activity, and the next change reports name it | strict, screens | Not yet |
| 458 | With Strict, the settings file is edited by hand | Nothing is planned or deployed, and one admin can't accept it | strict | Not yet |
| 459 | Two and three levels in a pipeline, approved in the tool | Level 1 is the review of the pull request where the tool names it. Each later level counts only for the people it names | steps | Not yet |
| 460 | Two and three levels in a pipeline, approved in the app | The review is level 1, and the app asks for the others in their order | pipelineapp | Yes |
| 461 | Started more than 4 hours before or after the planned time | Said at the button, and in the change report | strict, screens | Not yet |
| 462 | The email to an approver | Says why this person is asked | screens | Yes |
| 463 | A point is worse at the deployment than in the plan: more people get or lose access, a higher risk | Nothing is written. Its developer and its approvers get both versions, the old note is not enough, and the next approver reads the difference first | strict, screens | Yes |
| 464 | A few people more or less than in the plan | Shown, and the deployment goes on | strict | Not yet |
| 465 | Strict, and a level only for riskier changes | Two levels always apply to Production. Otherwise it is Custom | screens | Not yet |
| 466 | Nobody confirms a change of the approval rules | It lapses after the days an approval for Production is valid. Said by email, in the activity and in the next change reports | strict | Not yet |
| 467 | People's access changes in Production and no test identities are chosen | The plan recommends one or two | screens | Not yet |
| 468 | An approval for Production that is valid for 1 day | Counts after 23 hours and not after 25. Given too early for the planned time, the approver reads it | levels | Not yet |
| 469 | A name with a typing mistake, or the uid of a person, in a role or a level | Settings says it. For a uid it names the user name and puts it in with one click. Saving is never refused for it | strict, screens | Yes |
| 470 | The owner of an object is only in the tenant where it is renamed | The checks right before the deployment find nothing new | rename | Not yet |
| 471 | The only person of a level wrote the change, in a pipeline approved in the app | The deployment says that nobody is left for the level | pipelineapp | Not yet |
| 472 | Somebody joins or leaves the group in the sandbox between the approval and the deployment | It is deployed. The change is said under "Checked again" and the step after the deployment names who is missing | strict | Yes |
| 473 | "Only this copy of the app may deploy" is switched on, then something is planned and something approved earlier is deployed | Both go on. The app's own marker in the tenant is no gap in the export | strict | Yes |
| 474 | The email to the admins about new approval rules | Says in whole sentences who approves today and who would approve after the change | strict | Not yet |
| 475 | More people get a role at the deployment than were approved | It stops. The page, the email and the next approval say why: how many were added to the tenant since the plan, with names, and how many were there before and changed | strict | Yes |
| 476 | A transform or an identity profile changes values, and a role outside the deployment follows them | The manager reads how many people get or lose that role, never "No one gets or loses access" | reach | Yes |
| 477 | It was stopped because of something that is solved when it is planned again | "Changed since the last approval" doesn't name it any more | strict | Not yet |
| 478 | Strict rules, and the second admin is an admin of the app but not of the SailPoint tenant | Reads the settings without a save button and is told who can change them. Can confirm or refuse what a tenant admin asked for | strict | Not yet |
| 479 | A manager approves for Production while points need attention | One question says how many points, and no box has to be ticked | levels, screens | Not yet |
| 480 | Several deployments are approved together and one of them is refused | The top of the page names the ones that went through and the one that didn't, with the reason | screens | Not yet |
| 481 | Many real objects at once, whose source, people and rules are new in the target | Each thing is said once: one line for an object and its entitlements, one for the passwords of a source, one for its rules, one for a missing owner | everyfeature | Yes |
| 482 | Somebody is added in Settings by email address, display name or uid | The user name from SailPoint is saved, and the page says who was found. A name that several people have asks which one; a name nobody has is said | screens | Yes |
| 483 | Three or more new groups in one deployment, or three or more sources whose connection fails already | The approver reads one line with all the names, and not one for each | reach | Yes |
| 484 | Several objects need the same source that the target doesn't have | One line names the source and the objects that use it | priority | Yes |
| 485 | A source or workflow says which column or answer field fills which attribute, such as userName | It is not taken for a user name, an address or a password that is missing | coverage | Yes |
| 486 | Jenkins, GitLab or Azure DevOps: the run of a change failed, and only the faulty file is corrected | The next run takes the whole change along, and not only the corrected file | pipelinefiles | Yes. GitLab |
| 487 | A deployer, an author or somebody who may only look opens the start page | No button and no page that the server would refuse | screens | Yes |
| 488 | An owner is found in the target only by the employee number, and the names differ | The plan says who becomes who, so that the developer can choose somebody else | evidence | Yes |
| 489 | An access profile nobody has and a group without members are deleted | The plan says that nobody loses access and that it can be undone | reach | Yes |
| 490 | A pipeline with one tenant whose connection is called ISC_PRD | It is planned for that tenant and deployed there, and never for the one called ISC_DST | steps | Yes. GitLab and Azure DevOps |
| 491 | A deployment is rolled back from the pipeline, and then another change is merged | The next plan has only the new change, and not what was rolled back. A change whose run had failed still comes along | pipelinefiles | Yes. GitLab |
| 492 | policy.json changes in a commit of its own, and a change of objects follows | The new rules count at once, also when the commits were merged as one | steps | Yes. Azure DevOps |
| 493 | A pipeline whose connection has no tenant, client id or secret | One message names everything that is missing and where to enter it | steps | Yes |
| 494 | An owner who is not in the target, in a pipeline | It is said once, and no note is asked for it | pipelineapp | Yes |
| 495 | An identity profile's priority is taken by another profile between the plan and the deployment | It gets the next free priority, and the activity says so | forum | Yes |
| 496 | Earlier versions of one object, with hundreds of deployments | Everybody else can go on working while they are looked up | versions | Yes |
| 497 | A plan with nothing to deploy | Said once. Nothing to fix, to leave out or to approve is shown | screens | Yes |
| 498 | People lose a role outside the deployment because a value changes | The numbers under Who is affected and the risk count them | secondlist | Yes |
| 499 | A profile and its transforms change the same people | They are named once, and All objects in the panel counts each of them once | buttons | Yes |
| 500 | An entitlement is missing in the source the object names, and other sources have one with that name | Only the missing one is said | analysis | Yes |
| 501 | Rollback, and the earlier owner of a changed object is gone from SailPoint | The owner stays, the rest of the object and everything else goes back, and the page says so | rollbackpart | Yes |
| 502 | Rollback, and SailPoint refuses one object | The others go back. That one is named with SailPoint's reason | rollbackpart | Not yet |
| 503 | A rollback stops part-way | The page says what SailPoint answered, and that rolling back again goes on with what is left | rollbackpart | Yes |
| 504 | A password policy that names a hundred sources is planned | Their connections are not tested, and the plan doesn't take longer | analysis | Yes |
| 505 | A workflow with an approval step that was saved before SailPoint filled in where the request comes from | The check after the deployment passes, and planned again there is nothing to deploy | approvalstep | Not yet |
| 506 | A person stands in a workflow by id, and the user name has other capitals in the other tenant | No change | approvalstep | Not yet |
| 507 | A step of a workflow where no parameter was chosen | No parameter is called missing | everyfeature | Yes |
| 508 | The name in production begins with the name of the sandbox, such as HR and HR PROD | Nothing is asked where the new name stands already, and the object can be deleted | names | Yes |
| 509 | Deploy held-back objects, and the object has another name in production | The sandbox is asked by the name it has there, and the object is deployed | names | Yes |
| 510 | A workflow that a person starts from the Launchpad, or one with an event the app has no words for | The plan says it in words, without the id of the workflow | analysis | Not yet |
| 511 | A workflow names an entitlement or a person by a variable, such as the one of a loop | It is not called missing, and the variable stays as it is | approvalstep | Yes |
| 512 | Several transforms read a source that the target doesn't have, each in another field | One line with the source and all of them | approvalstep | Yes |
| 513 | The filter of a trigger says one thing, such as a department that changes | Said in words | approvalstep | Not yet |
| 514 | A help text starts with a word such as Token or Basic | It is not taken for a password, and it stays in the files | sealed | Yes |
| 515 | Four workflows or more have secrets to enter again, call an API that ends or still have sandbox values | One line for all of them, with the place for each | manynames | Yes |
| 516 | A filter of a trigger says from what to what an attribute changes, or has a list | Said in words | approvalstep | Not yet |
| 517 | A workflow has no trigger yet | The plan says that nothing starts it yet | approvalstep | Not yet |
| 518 | Several workflows need the same workflow parameter | One line with the parameter and all of them | approvalstep | Not yet |
| 519 | The number of points in the line about the risk | The same number that the page lists | priority | Not yet |
