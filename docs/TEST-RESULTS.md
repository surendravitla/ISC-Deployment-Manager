# Test results, version 1.1.0, on acme-sb and acme-qa

Run on a real sandbox and QA tenant pair. Tenant, person and object names here are made up (acme): the real ones are not published. Test objects were made in the sandbox only. Plans are listed by ticket.

| Step | What | Result | Evidence |
|---|---|---|---|
| 1 | Install and look: every feature switch off and marked "Not yet tried on a tenant" | Pass | Settings, Features (Choose owners switched on for its own test) |
| 2 | Blockers with features off | Pass, one wording fix | TEST30: owner missing and rule missing block the plan; secret lists of an existing source blocked (TEST20AD). Fixed: a new source on SailPoint's import said its secrets could be typed on the deploy screen |
| 3 | Sign-in scopes and counts shown | Pass | TEST30 and TEST21: user level and counts per type for both tenants |
| 4 | Values per tenant | Pass, one wording fix | TEST31: description replaced by the acme-qa value; with the acme-qa value cleared the plan needs fixing. Fixed: the message named the stage ("target") instead of the tenant |
| 5 | Never deploy to a tenant | Pass, two fixes | TEST31: acme-test-source left out. Fixed: the plan said "already matches the target" instead of naming the rule, and its badge said Waiting for approval while it could not be approved. Fixed: Plan again had no objects to plan after everything was left out |
| - | New source deployed (no secrets) | Pass | TEST32: acme-test-source deployed and verified in acme-qa |
| 6 | Export to Git, no push | Pass after two fixes | 695 objects: %%ACME_DESC%% written, no sandbox value left. Fixed: 36 files overwritten where two names differ only by case or by characters Windows doesn't allow. Fixed: settings such as oAuthTokenUrl, tokenUrl, oAuthCredentialLocation and enforcePasswordPolicy were blanked as if secrets |
| 7 | Tenant settings, plan only | Pass | TEST33: Sign-in provider blocked while switched off; Network, Session, Lockout and Branding listed field by field, high risk. Not deployed (existing settings in acme-qa) |
| 9 | Deploy a tenant setting | Not run by choice | Would change an existing acme-qa setting; plan covered by step 7 |
| 10 | Planned delete and its rollback | Pass after five fixes | TEST36: approval refused until the name was typed; form deleted from acme-qa and verified; rollback put it back. Fixed: the "Only in acme-qa" list ignored the search box (984 rows); a deployment that only deletes was refused; planning a delete asked SailPoint to export a "DELETE" type, which it refuses (found only on a real tenant; the test tenant now refuses it too); the rollback offered to delete the deleted object as if the deployment had added it, and listed it under "Delete these by hand" |
| - | New transform deployed | Pass | TEST34: acme-test-transform (only in acme-sb) deployed and verified; rollback test removes it |
| 12 | Secret safety check (acme-sb only) | Pass | Active Directory: "Checked", both secrets (forest and domain list passwords) survived a partial update and an import on a temporary copy. Small fix: the read-back now uses the same field names as the fill |
| - | Source attribute sync, change detection, machine classification (reading) | Fixed, not yet re-run | With the feature on, the comparison stopped: SailPoint needs the X-SailPoint-Experimental header for these reads. Header added in the rules file (2026-12-17.3); a detail SailPoint won't give for one source no longer stops the comparison. In the 11:18 PM build |
| - | Settings side list | Fixed, not yet re-checked | Items squeezed instead of scrolling (the item style reset the flex setting). In the 11:18 PM build |

| 8 | Export to Git with push | Pass | Local test repository (no GitHub): push button stays off until the remote is confirmed; branch export/2026-12-18 pushed with 783 files; main untouched. Secret fields emptied: 255 (was 1323 before the fix) |
| 12b | Safety check copy removed | Pass | No iscdm-check source left in acme-sb |
| - | Source details reading (attribute sync, change detection) | Pass | Comparison of 1136 objects at 3:45 and 6:15 AM, no error |
| - | Settings side list | Pass | Scrolls on its own with normal spacing |
| - | Owner picker on a real plan | Pass | TEST40: search for "Avery" listed active people with Use, terminated ones as "Inactive, can't own objects"; choosing one cleared the owner blocker. TEST42: stand-in chosen with "Remember for acme-qa"; Settings, Owners in each tenant listed it; Forget removed it |
| 13, 14 | AD source new in acme-qa, secrets left empty | Pass, after three fixes | TEST40. 1) The missing cloud rule is resolved through the acme-qa objects that use it. 2) The deploy then stopped on cluster "Acme Sandbox cluster", which acme-qa lacks; exports leave the cluster out, so the plan never checked it. Fixed: the plan now blocks and lists the clusters there (ACME-QA, ACME-QA-DR). 3) Values per tenant were not applied to a source written through its own API. Fixed. With a temporary value VA_CLUSTER (Acme Sandbox cluster to ACME-QA) the source was created, owner Avery Acme, no secret sent (both password fields "To enter"), verified, then rolled back with the source deleted |
| 11 | Connector file | Fixes found, re-test after rebuild | TEST41. "Plan again" dropped the attached file: fixed, it now keeps the earlier plan's files (checked on the tenant). The deploy was then refused by SailPoint (HTTP 400): the source update added fields that only the export format has (provisioningPolicies, correlationConfigDetails and others). Fixed, and a refused source update now names the fields sent. Nothing was written |
| 15 | New workflow with a secret | Pass, one wording fix | TEST42: a switched-off workflow only in acme-sb with HTTP basic authentication was deployed and verified, created switched off, no secret sent. Fixed: the workflow caution counted oAuthTokenUrl and oAuthCredentialLocation as secrets (28 fields) |
| 16 | Trigger subscriptions | Pass (plan only) | TEST43: partial updates only, read back after each write; not deployed |
| 17 | Service desk | Not possible | No service desk integration exists in acme-sb |
| 18 | Configuration Hub route | Pass (plan only) | TEST44: with Deploying set to Configuration Hub, the AD source is written through its own API, never Configuration Hub; set back to Automatic |
| - | Deploy screen layout | Fixed | Password boxes ran past the side panel |
| - | "Only in" note | Fixed | Said deletes need switching on when they were on |
| 11 | Connector file | Pass, after four fixes | TEST41: "Plan again" now keeps attached files; source updates no longer send export-only fields; a refused update names the fields sent; the uploaded file is reported as uploaded. acme-test-driver.jar uploaded with its approved checksum |
| - | Custom SaaS connector | Pass, after three fixes | TEST45: the app now creates a connector the target lacks, then uploads the version (.zip as SailPoint's CLI sends it); SailPoint wants the experimental header on these calls (rules file); a rules copy in the data folder now also changes paths and headers. Rollback with "also delete what was added" removed the connector |
| - | Partial update of an existing source | Pass | TEST46 created acme-test-source; TEST47 changed one field (delimiter , to ;, through a value per tenant) with a partial update, read back with nothing lost |
| - | Rollback of a source update | Pass, after one fix | TEST47 rollback first refused by SailPoint (export-only fields sent); fixed, then the source was put back as planned. TEST46 rollback deleted the source |
| - | Compare with every remaining feature on | Pass, after three fixes | Password instructions have no list call in SailPoint: read page by page (page ids in the rules file). SailPoint wants the experimental header for password instructions, password policies and the other new feature endpoints (rules file 2026-12-18.4). An edited rules file is read again without a restart |
| 17 | Service desk | Pass | TEST50: acme-test-service-desk created in acme-qa with its password left empty (nothing sent); its cluster "Acme Sandbox cluster" mapped to ACME-QA through a value per tenant; verified; rollback deleted it |
| - | Password policy | Pass | TEST50: acme-test-password-policy created in acme-qa and verified; rollback deleted it |
| - | Owners by alias | Pass (plan) | TEST50 with "Match owners by" alias: owner Avery Acme resolved although two identities share the name |
| - | Entitlements by value | Not passed | TEST50: no entitlement on acme-qa's Active Directory has the same value as "Acme Group" in acme-sb (15 share the name). The plan now says which value it looked for. Needs a group with the same value in both tenants |
| - | Rollback of added objects | Pass, after three fixes | Added password instructions, branding and service desk integrations were reported "already gone" without a delete: fixed, they are read through their own APIs. A service desk is now deleted before the source it manages (SailPoint refused the source delete). New: "Try the deletes again" after a rollback; it deleted the leftover acme-test-source in acme-qa |
| - | Workflow parameters | Pass (plan) | TEST52: Acme Contractor Workflow blocked; it uses parameter "Acme Stored Parameter", which acme-qa lacks, and the plan offers to leave it out |
| - | Branding | Pass | TEST53: only the product name and logo differ, and the app never copies those, so the plan shows both as "stays as it is" |
| - | Access request settings | Pass (read) | Same in both tenants: nothing to deploy |
| - | Password instructions, notification templates | Pass (read) | None differ between the tenants: nothing to deploy |
| - | Signed-in person in the desktop app | Pass, after one fix | The Deployments pages said "Sign in first" about 10 minutes after connecting: the token had expired and was not renewed. Renewed now; still signed in 12 minutes after connecting |
| - | Workflow launchers | Pass, after five fixes | TEST51 failed on acme-qa: the workflow's step shows a form by its sandbox id, the form wasn't in acme-qa, and the workflow and its launcher were left there unrecorded. Fixed: the plan finds forms used by workflow steps and blocks when one is missing; the deploy maps the form id; a new workflow whose later step fails is deleted again with its launcher; a failed deploy can be rolled back; deleting an added workflow first deletes launchers that start it. TEST51 rollback then removed the leftover launcher and workflow. TEST54: form and workflow created, disabled launcher created and recorded, workflow switched on (accepted only with the mapped form id), verified |
| - | Rollback of an enabled workflow | Pass, after one fix | TEST54 rollback deleted the launcher, but SailPoint refuses to delete a workflow that is on, and the form was still used by it. Fixed: a workflow is switched off before it is deleted. "Try the deletes again" then deleted the workflow and the form |
| - | Regression on the final build | Pass, after two fixes | TEST55 stopped on the source's attribute sync: SailPoint refuses an empty attribute list, and an empty one was listed as a change. Fixed: an empty attribute sync is nothing set. The failed deploy was rolled back with delete; its two source settings were then counted as gone with their source ("Try the deletes again"). TEST57: password policy, source, its change detection and the service desk created and verified, rollback deleted all four, nothing left |
| - | Entitlements by value | Pass (plan) | TEST56: a changed access profile in both tenants; its entitlement shares its name with another in acme-qa, and the plan matched the right one by source, attribute and value. Withdrawn, nothing deployed |
| - | Export to Git with every feature on | Pass, after two fixes | 775 files, 18 object types including branding, password policy, service desk, attribute sync and change detection; 256 secret fields left empty. Fixed: a one-character value per tenant (the test delimiter) was reported in 773 files; very short values are now matched whole, in their own object types only. Fixed: Entra ID aggregation bookmarks (userDeltaToken and similar) were written to the files; every ...DeltaToken setting is now left out of files and of source updates |
| - | Test suite | Fixed | The pacing test measured when answers came back instead of when calls were sent, so it failed now and then under load; it now measures arrivals at the test tenant (204 tests, stable) |

| - | Configuration Hub route and rate limits | Pass, after four fixes | First run (Dec 19, allowance set to 2 deploys per 10 minutes, SailPoint's is 5): TEST58 and TEST59 deployed through Configuration Hub; TEST60 was held before anything was sent ("Deploy waiting ... next deploy can start at 18:12"), started again by hand after 18:12, deployed and verified. Fixed after that run: a waiting deploy, rollback or delete now starts again by itself at the given time (Settings, on by default); the waiting message no longer stays on the page once the step runs; the message says when the number is the app's own setting and gives SailPoint's; "How it is deployed" shows the Configuration Hub route. Retest on the new build: TEST61 deployed 6 transforms with 1 upload and 1 deploy (no per-transform calls), TEST62 used the second deploy, TEST63 was held with "Settings keep this app to 2 deploys per 10 minutes on acme-qa (ISC allows 5 per 10) ... it starts again by itself then", started again by itself at 19:11, deployed and verified. Rollbacks deleted all 8 transforms with plain deletes (no Configuration Hub deploy needed) |
| - | Test suite | Pass | 207 tests, including three new ones for starting again after a wait and the Configuration Hub plan |

| - | Pre-release checks, Dec 24 | Pass, after six fixes | Release package scanned: no secrets and no real tenant or person names; npm audit 0 vulnerabilities; 62 engine dependencies under permissive licences (MIT, BSD, ISC, Apache-2.0); the kit is MIT. Found and fixed: (1) a deploy stopped by the app closing could not be continued, and an object created without an answer wasn't recorded (tested by killing the process mid-write); (2) raw tenant exports kept credentials typed into acme-qa workflow HTTP steps in plain text (39 client secrets, 15 Authorization headers in 26 workflows, about 70 files): exports are now encrypted on disk, evidence copies blank credentials, and a typed credential is a plan caution; (3) a 217-object plan made one search per object and SailPoint refused it after 81 (an unpublished limit): owners and entitlements are now looked up 40 to a search and impact counts stop at a setting (60); (4) a plan stopped by a limit showed "Not found": it now says it is waiting and starts again by itself; (5) a step that keeps hitting the limit restarted forever: now at most 3 times; (6) owners were never taken from the batched lookup (wrong cache key) |
| - | Regression on acme-qa, Dec 24 | Pass | R1: the 217 plain snapshots left by earlier versions were sealed at start; no readable credential left in the data folder. R2: TEST65, 217 identity and access objects, plan only, about 2 minutes, no refusal; 60 impact searches, 103 rows listed as not counted. R3: TEST66 deployed two new transforms, verified, evidence copied readable, rolled back with delete from the sealed rollback point. R3b: TEST68 changed an existing access profile and restored it from the sealed rollback point. R4: TEST67 (plan only) workflow: evidence copy held 90 acme-qa workflows with 54 credentials blanked and 51 references kept. R5: drift check wrote sealed baseline and current; the 18 changes listed are edits made in QA outside the app |
| - | Large plan on the final build, Dec 24 | Pass | TEST69, the same 217 identity and access objects, plan only, on the final build: finished in about 90 seconds; 26 searches (was 156), 43 counts, 1 import preview, 30 source connection checks; no refusal from acme-qa |
| - | Secret typed on the deploy screen, Dec 24 | Pass, one bug found and fixed | TEST71: new AD test source (owner by stand-in, cluster by a value per tenant). The deployer typed two dummy passwords on the deploy screen. Audit shows secrets-typed (2 fields) and secret-supplied, how typed, with no values; the read-back found both secrets on the new source; the value is in no file of the data folder. The connection test failed as expected (dummy password), and the aggregation schedule was not applied. Bug: verification still said passed, because only sources that worked before the deploy were counted. Fixed: a source the deploy created or changed that can't connect now fails verification; a new source whose secrets were left to enter is listed as waiting for them. Rolled back with delete |
| - | Typed secret retest, Dec 24 | Pass | TEST72 on the build with the fix: two dummy passwords typed on the deploy screen; verification now shows Failed with "acme-test-directory can't connect" (virtual appliance timeout). Rolled back with delete |
| - | Microsoft Teams, Dec 24 | Pass, one problem found | A Power Automate Workflows webhook took every card (planned, deployed, verification passed and failed). The card's button opened the App address, http://localhost:3000, which no desktop app answers. Fixed with "Open in the app" and "Open in the browser" links (below) |
| - | Evidence to Azure Blob, Dec 24 | Pass | Container SAS with create and write only: 15 files with the manifest after verification (TEST72), after a verified deploy and after a rollback (TEST74). Nothing readable was left in the settings or data files |
| - | Evidence to S3, Dec 24 | Not tried | The trial AWS account's organization blocks creating buckets (service control policy). Stays marked as not yet tried on a tenant |
| - | Plan waits for a limit and starts again, Dec 24 | Pass, one bug found and fixed | TEST73: a second 217-object plan within 10 minutes stopped itself at 79 count searches (the allowance learned from SailPoint) before SailPoint refused anything, started again by itself at the time shown and finished. Bug: "Plan again" showed "Not found" while the new plan waited, and a failed re-plan hid the deployment for good. Fixed: the earlier plan stays shown, marked "Being planned again" or "Planning again failed", and can't be approved or deployed meanwhile |
| - | Rollback waits for a limit and starts again, Dec 24 | Pass | TEST74 through Configuration Hub with the allowance set to 1 deploy per 10 minutes: the rollback waited ("Settings keep this app to 1 deploy per 10 minutes on acme-qa (ISC allows 5 per 10)"), started again by itself at the time shown and put Acme Access Profile back |
| - | "Plan again" on screen, Dec 24 | Pass | TEST70 planned again on the fixed build: the list and the page show "Being planned again" with the step, then the new plan |
| - | "Open in the app" links, Dec 24 | Pass after three fixes | The open app answers http://127.0.0.1:47613/open?id=... with "Opened in ISC Deployment Manager". A link opened before signing in shows the deployment once connected (TEST74). Found and fixed: the screen change was missing from the kit patch; a link to another deployment while one was open didn't switch the page; Windows kept the window behind others. Teams took the card with the new button (TEST70). The link page on a static host and the iscdm:// start of a closed app are not tried yet |
| - | First deployment of every new object, Dec 24 | Pass (plan only) | TEST75 and TEST77: all 272 new objects of acme-sb planned for acme-qa in about 2 minutes, 39 searches, no refusal. 147 blockers: people and entitlements the target does not have yet, 4 connector files, features switched off. New: the plan says "197 of 272 objects are ready now", groups the rest by what unlocks them and lists the objects; "Plan the ready objects now" ended, after two passes by itself, in a plan of 193 objects with no blockers and 79 objects kept as left for a later deployment |
| - | 70 new objects deployed, Dec 24 | SailPoint refused; handled | TEST76: 52 transforms, 13 forms, 5 connector rules. SailPoint's import ended FAILED: "CONNECTOR_RULE: Exception communicating with target service ... connector-rules/import status=400" (its preview had said 0 errors). The app showed "Deploy stopped part-way" with SailPoint's message; rollback with delete left nothing behind. Narrowed down with RULE1 to RULE4: "Acme After Operation Rule 2" and "Acme BuildMap Rule" import alone; sets with "Acme Delimited Rule" fail. Fixed the same evening with import in parts (next row), which also showed a second refused rule |
| - | Import in parts, Dec 24 | Pass | RULE5: the 5 new connector rules deployed together on the build with the fix. SailPoint failed the import; the app made 8 more import jobs (about 3 minutes), imported 3 rules and held back 2 by name with SailPoint's reason: "Acme Delimited Rule" and "Acme After Operation Rule 1". Status "Deployed and verified, 2 held back". Rolled back with delete. Why SailPoint refuses those two rules, it does not say |
| - | Link brings the app to the front, Dec 24 | Pass | Final build: with File Explorer in front, the link to TEST77 brought the app window forward and opened the deployment |
| - | Next wave, Dec 24 | Pass | TEST78 (plan only): "Plan these as the next deployment" on TEST77 opened a new deployment with exactly the 79 objects left for later; planned in about 2 minutes; 4 ready, 75 waiting, grouped by what they wait for |
| - | Stand-in for all missing owners, Dec 24 | Pass | TEST78 (plan only): one click replaced the 10 owners missing in the target with the signed-in person and planned again; no missing owner left, 10 stand-in cautions, blockers 169 to 144 (the rest wait for an aggregation). Recorded in the activity as "Owner chosen in the target" |
| - | Withdraw, Dec 24 | Pass | TEST70, TEST73, TEST75, TEST77 and TEST78 withdrawn from their pages; each shows "Withdrawn" with the person, time and reason. Found: a reason typed for one deployment was still in the box after a link switched the page to another. Fixed (the page clears what was typed when it switches) and checked on the rebuilt app: text typed in the box on TEST69 was gone after a link switched the page to TEST67 |
| - | Deploy held-back objects, Dec 24 | Pass, with two findings fixed | RULE6: 5 new connector rules deployed, 3 imported, 2 held back. "Deploy held-back objects" checked the sandbox and the target, imported each rule again in a job of its own, and SailPoint refused both again; they stayed held back and nothing else changed. Found: the page gave no sign the try had happened, and the rollback listed and counted 5 objects as deleted when 3 existed. Both fixed. Rolled back with delete; the 3 rules are gone |
| - | Held-back fixes on the rebuilt app, Dec 25 | Pass | RULE7: same 5 connector rules, 3 imported, 2 held back. After "Deploy held-back objects" each held-back rule shows "Tried again Today 03:09 AM: refused again" and the activity records "Held-back objects tried again (still refused)". The rollback form offered to delete "the 3 objects this deployment added" and listed the 3 that were written; the rollback recorded 3 deleted. Settings, Limits and links shows "Earlier plans kept in full" with 3. Trimming of earlier plans and the one-deployment-per-tenant rule are covered by tests, not yet tried on a tenant |
| - | Earlier plans trimmed, Dec 25 | Pass | RULE9 (plan only, one connector rule): planned, then "Plan again" four times. With 3 kept, the first plan's folder went from about 11 MB to 20 KB (plan, plan text and report left); plans 2 to 4 kept their copies; the current plan was untouched. Withdrawn |
| - | One deployment per tenant, Dec 25 | Pass | While RULE8 was being deployed, Deploy on RULE9 (approved) answered "Another deployment is being written to acme-qa right now. Wait for it to finish, then try again." Nothing of RULE9 was written |
| - | Sudden stop while deploying, Dec 25 | Pass, with two findings fixed | The app was closed about 40 seconds into the RULE8 deploy, while it was importing in parts. After the restart every file of the deployment was readable and no half-written file was left; a deployment whose activity file ended in a cut-short line (added by hand to RULE7, removed after) opened normally. Deploy on RULE8 then finished: 3 imported, 2 held back, verified. Found: after the restart RULE8 showed "Approved, not deployed" with no sign that a deploy had begun, and had rules already landed before the stop the later Deploy could have been refused. Fixed: the import is recorded before it is sent, the status is "Deploy stopped part-way", and Deploy takes what landed as its own. Also found: a link to RULE9 while RULE8 was deploying did not switch the page. Fixed. RULE8's 3 rules were removed with "Try the deletes again" (the delete box was missed on the rollback form) |
| - | Stop and restart on the rebuilt app, Dec 25 | Pass | RULE10: the app was closed about 80 seconds into the deploy, after part imports had begun. After the restart the deployment showed "Deploy stopped part-way" with Resume and Roll back. Resume finished it in 6 import jobs instead of 8 (rules that had landed before the stop were taken as its own): 3 imported, 2 held back, verified. Rolled back with delete, 3 deleted, nothing left. A link to RULE9 while RULE10 was deploying switched the page. The added sentence saying an import was under way is in the next build and not yet seen on screen |
| - | Deprecation notes, Dec 25 | Pass, after two fixes | DEP1 (plan only, the 96 sandbox workflows and one trigger subscription): the first run gave 1,208 lines, 783 of them wrong: steps using HTTP Request, Send Email, Get Identity and Get List of Identities were flagged because the workflow library lists version 1 of each as deprecated beside the current version. Fixed: only the version a step uses counts. Planned again: 64 lines; 59 workflows call the Beta, V3 or a yearly API (mostly /v3/accounts), 5 have steps on version 1 of an action that has a version 2. DEP2 (one workflow): the note shows on the plan as one information line with the steps and path, and blocks nothing. No deprecated call of the app's own was recorded for either tenant. Both withdrawn |
| - | Service desk integration: typed password and update, Dec 25 | Pass, after one fix | SD1: acme-test-service-desk and acme-test-source deployed as new; the password typed on the deploy screen was sent once, recorded only as "typed", and is in no file of the app. SD2: the description changed through a value per tenant. Found: the plan listed 4 changed fields (the source's id inside the settings counted twice, and an unset field the two tenants write differently) when 1 had changed. Fixed and planned again: 1 field. Deployed as a partial update of the description only; no secret box is shown for an update, the app's read-back check found the password still set, verification passed. SD2 rolled back (description restored), SD1 rolled back with delete (2 deleted, nothing left) |
| - | Jira ticket check, Dec 25 | Pass | A Jira Cloud site with an API token; "require approved" on, approved status "Done". Issue in Done: the plan showed "Jira: Done" with a link, the deploy was allowed and recorded "ticket checked: Done"; no note to the issue failed. Issue in another status: the plan showed its status, and Deploy was refused with "Change ticket ... is \"Open\" in Jira, not approved yet"; nothing was written. A ticket number that is not a Jira issue showed "Jira: not found". Deployed object rolled back with delete. The comments on the issue were not looked at from the app's side; recording each posted note was added after this run. ServiceNow: not tried (no developer instance available) |
| - | Source schedule, native change detection, trigger subscription, Dec 25 | Pass | FEAT2: acme-test-source with its native change detection and a weekly account aggregation schedule, and the switched-off subscription acme-test-subscription, created in acme-qa; verification passed; rollback with delete removed all four |
| - | Branding, Dec 25 | Fixed | FEAT1: creating the new branding acme-test was refused by SailPoint ("Required field productName was missing or empty") because the fields left alone on an update were also left out of a create. Nothing was written. A new branding is now created with those fields |
| - | Session setting, Dec 25 | Pass | SET1: one field of the Session settings (idle time) updated in acme-qa, verification passed, rolled back; the next compare showed the original difference again |
| - | Access request settings and a notification template, Dec 25 | Pass, with one finding fixed | SET2: one switch of the access request settings updated and rolled back. The template's description, changed through a value per tenant, was sent but SailPoint does not keep a description from a save, so the app reported an update that changed nothing. The description is now left out of templates (rules file, never_copy). SET3: one character added to a template subject, updated in acme-qa, rolled back; the next compare showed both tenants the same |
| - | Password instructions, Dec 25 | Not tried, one fix | acme-sb and acme-qa both answer "not in a state in which it can fulfill the request" because custom instructions are not switched on in either. Found from SailPoint's documentation: the text is in pageContent, and the app looked for another field name, so it would never have listed any. Fixed; still marked as not tried |
| - | Entitlement matching, Dec 25 | Pass | ENT1: acme-test-access, whose entitlement is on a source never aggregated in acme-qa, was blocked: "needs entitlement ..., which wasn't found in the target (aggregate its source first)". ENT2: acme-test-access-2, with one entitlement on a source both tenants have, was created in acme-qa although 30 entitlements there share the entitlement's name (the plan flags it for review); deleted by rollback |
| - | Source attribute sync, Dec 25 | Pass | FEAT3: acme-test-source and its attribute sync (one attribute) created in acme-qa, verification passed, both deleted by rollback |
| - | Workflow parameters, Dec 25 | Not tried | acme-sb has one stored parameter and acme-qa has none of that name, and the sandbox refuses new workflows with an HTTP action, so only the block for a missing parameter (TEST52) can be shown on these tenants |
| - | Network drop while planning, Dec 25 | Pass | The laptop lost name lookup for a moment as ENT1 was requested. The page showed "Signing in to ... failed: getaddrinfo ENOTFOUND ..." and nothing was sent; "Create plan" worked a minute later |
| - | Error pages in source test results, Dec 25 | Fixed | A source that was already failing answered with an HTML error page, which was shown tags and all in the plan. Connector errors are now reduced to their text |
| - | Branding on the rebuilt app, Dec 25 | Pass | BRAND1: the new branding acme-test was created in acme-qa, verification passed, and rollback with delete removed it |
| - | Link brings the window up, Dec 25 | Pass, with one limit | With a maximized browser in front, a link (http://127.0.0.1:47613/open?id=...) put the app's window on top of the browser and opened the deployment, three times out of three. Windows can leave the keyboard with the browser: the window is on top and one click in it takes the keyboard |
| - | Close warning, Dec 25 | Pass, with two findings fixed | CLOSE1: closing the window while a plan was running asked "A step is still running" with the deployment and the step; "Keep the app open" let the plan finish. During the deploy the question named the deploy and what closing does; "Close anyway" closed the app and the activity recorded who closed it. Found and fixed: the note replaced its own time with the step's name, and the question held the step up while it was on screen |
| - | Computer and account in the activity, Dec 25 | Pass | Every entry of CLOSE1 shows the signed-in person, then the computer name and the Windows account |
| - | Connector error page as text, Dec 25 | Pass | The source that was already failing now shows "502 Bad Gateway ..." without HTML tags |
| - | Read-only mode on the desktop app, Dec 25 | Pass | RO1 planned against acme-qa with read-only mode on: "Read-only" shows on the list and the plan, the plan leaves out source connection tests and the import preview and says so, and after approval there is no Deploy button, only the reason. Nothing was written |
| - | Who can open Deployments, Dec 25 | Pass | Saving a list that left out the signed-in admin, with "Tenant admins need to be listed too" on, was refused with the reason. With the same settings put in the file by hand, the signed-in tenant admin saw only "You don't have access to Deployments" |
| - | Settings file edited outside the app, Dec 25 | Pass | One value changed in the file by hand: the Deployments page showed the warning for everyone |
| - | Activity checksum chain, Dec 25 | Pass | One line of RO1's activity changed by hand: the page said where the record stops joining up; with the line put back the warning went |
| - | Evidence as a zip, problem report, Dec 25 | Pass | Both saved from the desktop app and opened as ordinary zip files. The problem report held no tenant, person or object names |
| - | Presets, demo data, Dec 25 | Pass, with three findings fixed | "Team with approvals" switched on only features already tried and left the others off. Demo data showed four sample deployments and "Leave the demo" brought the real ones back. Found and fixed: the count beside Advanced did not update; demo data could only be reached before a first deployment existed; the setup notice and New deployment showed while in the demo |
| - | Settings lock in the target tenant, Dec 25 | Tests only | Not yet run on a tenant |
| - | Test suite | Pass | 255 tests, including crash, sealing, large-plan search and plan-resume tests |

## Team server, installed from the published pre-release

A new Linux server with only Docker, the image from the release, HTTPS in front, following the README. Sandbox
acme-sb, target a second tenant (acme-partner). Every object written was a test object and was removed again.

| # | Check | Result | Notes |
|---|---|---|---|
| S1 | Image downloads without a sign-in, starts healthy, runs as a non-root user | Pass | |
| S2 | Sign-in, Getting started panel on a new install, connections from the environment | Pass | Both connections tested from the app |
| S3 | Compare two real tenants | Pass | About 1,000 objects against about 400, under a minute |
| S4 | Settings lock in the target tenant | Pass | Set, changed by a tenant admin, hand edit refused every action, removed |
| S5 | Warning for settings edited outside the app | Pass | |
| S6 | Owner missing in the target | Pass | Blocked with the reason; planned again with an owner chosen in the target |
| S7 | Approval by a second person; author cannot approve | Pass | |
| S8 | Governance group and role: deploy, verify, roll back | Pass | First real deploy of both types |
| S9 | Source, identity profile, lifecycle state: deploy, verify, roll back | Pass after fixes | Three rollback faults found and fixed, then run again |
| S10 | Identity attributes, plan only | Blocked correctly | One shared object; the plan named the sources it would need |
| S11 | Read-only mode | Pass | Plan made, deploy refused with the reason |
| S12 | Slack message on each step | Pass | The button opened the wrong address: fixed |
| S13 | Email with nobody to send to | Fixed | It was reported as sent; it now says there was nobody to send to |
| S14 | Upgrade to the next pre-release, same data volume | Pass | Settings, deployments and connections kept; people sign in again |
| S15 | Link opened while signed out returns to the page after sign-in | Pass | Fixed in this round |
| S16 | Evidence as a zip, problem report, change report, activity chain | Pass | |
| S17 | SoD policy | Not run | The sandbox refused to create one |
| S18 | 40 transforms in one deployment | Pass | Planned in under a minute, deployed and verified in 18 seconds |
| S19 | 150 roles in one deployment | Pass | Planned in about a minute, deployed one by one and verified in 35 seconds, no rate-limit wait |
| S20 | Change 30 roles already in the target, then roll back | Pass | 30 updated (description only), 30 restored |
| S21 | Compare straight after a deploy | Pass after fixes | Owner chosen in the target and empty fields no longer show as changes |
| S22 | Server restart | Pass | Both containers came back by themselves with all data |
| S23 | Second sign-in button (user name and password) | Pass with an open tenant session | First-time use in a new browser still to confirm |
| S24 | Email on each step | Pass | Received, with a link that opens the deployment |
| S25 | 100 access profiles on 200 entitlements, and 50 roles that use them, in one deployment | Pass | Planned in about a minute with nothing blocked, deployed in dependency order and verified in 57 seconds. The entitlements have to exist in the target first (loaded there by an aggregation) |
| S26 | Who can open Deployments, with a second person | Pass | With one person listed, a second signed-in person was told they don't have access and whom to ask |

## Version 1.2: own web server and screens

The same server as above, upgraded from version 1.1 with its data, following the README. In the first table nobody
is signed in; the second was run in a browser against simulated tenants before the release.

| # | Check | Result | Notes |
|---|---|---|---|
| N1 | Published image starts healthy, runs as a non-root user | Pass | Also started and asked by the release itself before it is published |
| N2 | Upgrade from version 1.1 with the same settings file and data volume | Pass | All 11 deployments still there; the sign-in client unchanged |
| N3 | Restart | Pass | Ready within seconds, data kept, no error in the log |
| N4 | Requests without a sign-in, over HTTPS | Pass | Refused; security headers present |
| N5 | A link opened signed out goes to the sign-in page and keeps the page asked for | Pass | |
| N6 | First button opens the tenant's single sign-on | Pass | |
| N7 | Second button opens the tenant's own user name and password page | Pass | In a browser with no open tenant session |
| N8 | Signed Windows edition on a Windows machine | Pass | Signature of node.exe valid; first start creates settings.env; only that computer can reach it |
| N9 | Upgrade to 1.2.0-rc.3 (the new screens), same data volume | Pass | Healthy in seconds; all 11 deployments still there; requests without a sign-in refused |
| N10 | New sign-in page on the server | Pass | Both buttons there, the tenant shown as reachable; the second opens SailPoint's user name and password page (the first was opened on rc.2, N6) |
| N11 | Signed in as a person who is not an admin | Pass | With user name and password. Settings can be read; saving is refused by the server |
| N12 | Compare the two real tenants from the new screens | Pass | 1,363 sandbox objects, under a minute |
| N13 | Plan with the real tenants: 5 base objects; 31 transforms; 150 roles; 100 access profiles with 50 roles; a change to 30 roles | Pass | 34 to 67 seconds each, nothing blocked, missing owners replaced by the remembered choice |
| N14 | Identity attributes, plan only | Blocked correctly | Named the 34 sources, 3 rules and the group it would need; withdrawn |
| N15 | The author approves their own plan, or deploys without an approval | Pass | Both refused, with the reason |
| N16 | Phone width with the real data | Pass | Deployments, a deployment, New deployment, Export and Settings: nothing wider than the screen |
| N17 | Evidence zip and change report of a 150-object deployment; a deployment that is not in the list | Pass | |
| N18 | Upgrade to 1.2.0-rc.5 while signed in | Pass | Everyone signed out, all deployments kept; after signing in the same deployment opened |
| N19 | Objects that share a type and name | Fault found and fixed | 15 names on the sandbox (lifecycle states, one workflow). They could be planned as one another; now they can't be chosen, and such a plan is blocked |
| N20 | 31 transforms, 150 roles, and 100 access profiles with 50 roles, approved together by a second person | Pass | Deployed and verified in 22, 32 and 52 seconds |
| N21 | Change 30 roles, then roll back | Pass | Deployed and verified in 31 seconds; all 30 restored in 18 seconds |
| N22 | Governance group, role, source, identity profile and lifecycle state together, right after N20 | Fault found and fixed | SailPoint refused the profile while identity tasks were in progress, and the deploy stopped part-way. Rolled back in 18 seconds, 4 objects deleted, none left. The deploy now waits and tries again (run against simulated tenants; not yet repeated on a tenant) |
| N23 | Upgrade to 1.2.0-rc.7 | Pass | All 17 deployments kept, healthy after 12 seconds |
| N24 | Plan the same governance group in two deployments | Pass | Said before planning; the later one is held in the list and on its page. Deploying the first, then planning the held one again: not yet run |
| N25 | GitHub: export five objects from the sandbox by workflow | Pass | Pull request opened; no secret value in the files |
| N26 | GitHub: plan the pull request against the target, from the files alone | Pass, after two fixes | 5 objects, the same as the app's own plan of them; SailPoint's import check has 0 errors. Fixed: a target on another API address couldn't be set; a new source written through its own API was reported missing by the import check |
| N27 | GitHub: review and merge | Pass | The approving review of the last commit was found and recorded |
| N28 | GitHub: deploy after the merge | Fault found and fixed | The deploy ran on another machine than the plan and couldn't open its sealed files. It stopped before writing anything |
| N29 | GitHub: a push to main without a pull request | Pass | Refused: nobody reviewed a plan for it |
| N30 | GitHub: review, merge, deploy, verify | Pass | 5 objects (group, source, identity profile, role, lifecycle state) created in 63 seconds from the files alone; compared afterwards, all as in the sandbox. Both GitHub accounts belong to one person, so this shows that the approval step works, not that a second person looked |
| N31 | GitHub: roll back | Pass, after one fix | All 5 deleted, none left. Fixed: the workflow wasn't allowed to look up the pull request |
| N32 | Sources written through their own API (partial updates) | Pass | New delimited file source, created and rolled back |
| N33 | Change 30 roles, then at once a group, role, source, identity profile and lifecycle state (N22 again) | Pass | SailPoint refused the profile while identity tasks were in progress; the deploy said so, waited and finished verified after 192 seconds |
| N34 | A held deployment after the first is deployed | Pass | Has to be planned again; the new plan says nothing is left to deploy |
| N35 | Upgrade to 1.2.0-rc.13 | Pass | All deployments kept, healthy after 12 seconds |
| N36 | "The sandbox only", then merge a pull request that was planned and approved before | Pass | The pipeline refused at its deploy step and named who set it; nothing written |
| N37 | "The Git pipeline only" | Pass | The app refused to plan, with the reason. The same pipeline run, started again, deployed the change and verified it |
| N38 | "Git only" with its feature off; then on, planning from the sandbox | Pass | Not saved, with the reason; then the plan was refused |
| N39 | Read-only mode (S11 again) | Pass | Deploy and rollback refused |
| N40 | Settings lock, then a value changed by hand in the settings file (S4 and S5 again) | Pass | The change was noticed and everything refused until an admin saved |
| N41 | 22 connector files on one source; SailPoint takes 20 in 10 minutes | Pass | 20 went up, the deploy waited 10 minutes and sent the last 2 by itself. The first try counted them as none; fixed |
| N42 | A changed source schedule, with a branding and a password policy | Pass | The first try was refused (405: a partial update only); fixed |
| N43 | Deploy through Configuration Hub on a tenant without the licence for scheduled actions | Pass | The first try failed. Now it says at once what is missing; the draft was made by hand as it says, and the deploy went on by itself and was verified |
| N44 | A new workflow with an HTTP action, then a change of it, then back | Pass | The tenant accepted all three, so nothing had to be held back |
| N45 | 12 connector rules; SailPoint takes 10 in 20 minutes | Pass | 10 were sent, the deploy waited 20 minutes and sent the last 2, also though another deployment was being written when its time came |
| N46 | Rolling back rules that still wait for approval in SailPoint | Pass | Each is named, with what to do in SailPoint |
| N47 | Delete a transform in the target, then roll back | Pass | Gone, then there again |
| N48 | A secret already set on a source, replaced from a variable | Pass | Only the password was sent |
| N49 | A freeze, then a change window | Pass | Both refused the deploy, with the reason |
| N50 | A deployment under a newer one | Pass | Its rollback is held and names the newer one |
| N51 | The check for outside changes | Fixed, to repeat | A new profile, its states and its source are known as the deployment's own. Other identity attributes were listed wrongly; fixed |
| N52 | A source the tenant refuses | Pass | SailPoint answered with an error and kept an empty source without a name; the app removed it. Two from before that fix were deleted by hand |
| N53 | Connector files on a source, then roll back with delete | Pass | The three files are off the source, the ones from before stay |
| N54 | Never deploy and never export with a star | Pass | Left out |

| Run against simulated tenants | Result |
|---|---|
| Sign in, compare, plan, approve as a second person, deploy, verify, roll back | Pass |
| The author sees no approve button | Pass |
| Change report, evidence zip and problem report downloaded | Pass |
| Settings saved by an admin, read-only for others | Pass |
| Server restarted with a page open: the page says so, and signing in returns to it | Pass |
| Every page at 1360, 768, 390 and 320 px: nothing wider than the screen, nothing overlapping, 44 px to touch | Pass |
| Every page in light and dark: contrast, labels and roles (axe, WCAG 2.2 A and AA) | Pass |
| Settings: 19 sections, one shown at a time; changes kept while switching; saved from another section | Pass |
| Both sign-in buttons; a link to a deployment through sign-in, and when already signed in | Pass |
| Someone who may only look: no Settings, Export or New deployment, also by typing the address | Pass |
| Approvals page: three ticked together, one planned again meanwhile and refused, the rest approved or rejected | Pass |
| Someone not listed: the no-access page | Pass |
| The tenant asks the app to slow down during a deploy: shown on the page, carried on, nothing sent twice | Pass |
| Nothing loaded from outside, no errors in the browser console | Pass |
| Every heading, button, label and column of the earlier screens still there (`test/parts.json`) | Pass |

Messages (S12, S24) use the same code as in version 1.1 and were not run again. Every case, with whether it was seen on a
real tenant, is in [TEST-CASES.md](TEST-CASES.md).

### Pipelines with the app, on two real tenants

Each change is one transform with a value of its own for each tenant. "Test" and "production" are two test tenants.

| # | Check | Result | Notes |
|---|---|---|---|
| P1 | GitLab: test, then production, each approved in the app | Pass | Each tenant got its own value; both verified |
| P2 | GitHub: the same | Pass | |
| P3 | Azure DevOps: the same | Pass after a fix | The first run ended after the test tenant without a word: a skipped stage kept production from starting |
| P4 | Jenkins: one tenant, approved in the app | Pass | Two tenants not yet run on real tenants; run against simulated ones |
| P5 | GitHub: roll back production only, and delete what it added | Pass | The test tenant kept its deployment; the app showed both |
| P6 | Azure DevOps: a change that brings its own new value in `policy.json` | Refused, as meant | Rules come from before the change. The pipeline says so since |
| P7 | The app is updated while a pipeline waits for its approval | Pass | Waited on, against a simulated app |
| P8 | Azure DevOps and GitLab: roll back production only, and delete what it added | Pass | The app showed both tenants |
| P9 | All three: roll back the test tenant afterwards | Pass | GitHub and GitLab deleted what was added, Azure DevOps put a changed object back |
| P10 | The app kept in a private repository, read with a key | Pass on GitHub, Azure DevOps and GitLab | Azure DevOps needed the address handed to each step; the file does since |

### From one tenant to another, objects of many kinds

| # | What | Result | Notes |
|---|---|---|---|
| D1 | Plan one object of each kind for a tenant that has none of them | Pass | It names what is missing: a source, its entitlements, the cluster, connector files. Missing files now make one line instead of 23 |
| D2 | A value per tenant for the cluster of a source | Pass | The value was used, but the plan didn't show it. It does since |
| D3 | Passwords from a file on the deploy screen | Pass | Two names, a `.properties` file |
| D4 | A deploy with more connector files than SailPoint allows in ten minutes | Failed, then fixed | It paused and started again by itself as meant, then stopped: it took the identity profile, not yet written, for one that had gone, and the details SailPoint gives each new source for somebody else's change |
| D5 | Time to read a tenant with 409 sources | Fixed | 23 to 33 seconds for SailPoint's export, over 3 minutes with the details of every source. A plan and a deploy read them for their own sources only since |

### Two partner tenants, one developed in and one deployed to (December 28)

Version 1.2.0-rc.55, from one tenant to the other and from Git, with the approvals switched off for the night. Every object was a test object,
and everything was rolled back.

| # | What | Result | Notes |
|---|---|---|---|
| E1 | 35 objects of most kinds, new to the target | Pass, after fixes | It paused at SailPoint's limit for uploads and went on by itself. The checks failed only for the provisioning policy SailPoint gives a new source. Rolled back completely |
| E2 | 701 objects chosen | Fixed | 200 access profiles need entitlements that come with an aggregation, and 100 roles need them. The plan names both groups at once now |
| E3 | 396 objects in one deployment | Pass | 6 minutes. The comparison afterwards named 5 as changed; three of them only had this tenant's own values. Fixed |
| E4 | 31 objects changed, then rolled back | Failed, then fixed | Transforms, groups, roles and workflows were as before. SailPoint had accepted the form and kept the deployment's text: the app writes it once more now |
| E5 | The earlier of two deployments of one object rolled back | Pass | Refused, with the name of the later one |
| E6 | Names with quotes, tags, other alphabets, 120 characters | Pass | SailPoint refuses such transforms. They were held back one by one with SailPoint's reason, the others were deployed |
| E7 | A name with a placeholder that has no value | Pass | Blocked, with where to enter it |
| E8 | A general SoD policy | Failed, then fixed | Its query was not sent |
| E9 | An event trigger subscription, a password policy and a branding: new, changed, put back | Pass, after fixes | An empty filter is refused by SailPoint and is left out now |
| E10 | A connector rule | Pass | It waits for an admin of the tenant. SailPoint refused the type BuildMap; the deployment said so and was rolled back |
| E11 | Additional owners and access model metadata of roles and access profiles | Fixed | They were compared but not written |
| E12 | Two transforms deleted, then rolled back | Pass | Both came back |
| E13 | Any deployment after five roles were deleted | Failed, then fixed | SailPoint's search counted them for more than half an hour, and every plan was blocked. SailPoint's own list decides now |
| E14 | Three sources, two groups, six workflows and a password policy, new | Pass, after the fix of E1 | Secrets that have to be entered are listed |
| E15 | Three lifecycle states of other identity profiles reported as deleted after a deployment | Failed, then fixed | They were there all the time: SailPoint's export had left them out. What an export lacks is asked for by its id now |

### Every object type: create, change every field, the same again, roll back (December 28)

Versions 1.2.0-rc.55 to rc.68, from Git to one partner tenant, with every approval on. "Fixed" means fixed and run again on the tenant,
unless it says otherwise.

| # | What | Result | Notes |
|---|---|---|---|
| F1 | 14 objects of 10 kinds, new: roles, access profile, SoD policies, lifecycle state, groups, form, workflow, trigger, password policy, branding | Pass | |
| F2 | The same objects, every field changed | Failed, then fixed | SailPoint refuses a changed SoD query, a changed transform type and a changed trigger: the plan says so now. A policy with two lists needs another call |
| F3 | The check after F2 | False alarms, fixed | SailPoint writes some fields its own way: tags in capitals, a request's comments, who made a workflow |
| F4 | The same again, nothing changed | Fixed, to be run again | A lifecycle state with a switched-off access profile looked changed, and so did connector files and logos already sent |
| F5 | Rolled back | Pass after fixes | A workflow stayed switched on, and the filter of a trigger stayed |
| F6 | Sources with schedule, classification, correlation, connector files and logo: new, every field changed | Failed, then fixed | Management group and manager correlation from a Git file were not written. The check after the deploy found it |
| F7 | A new connector for an existing source; the type of a rule | Refused in the plan since | SailPoint takes the first and does half of it |
| F8 | Access profiles with entitlements, and a role with a rule for who gets it | Written as planned; false alarm, fixed | SailPoint adds empty fields to the rule. The fix is to be run on the tenant |
| F9 | An entitlement the target doesn't have | Refused in the plan, as meant | |
| F10 | A service desk integration from a file written by hand | Stopped part-way three times, rolled back each time | A kind the tenant doesn't have, no cluster, too few settings. The plan checks the first two now |
| F11 | Azure DevOps: approvals in the app, or in the pipeline | Asked twice, then fixed | One approval per tenant, in the place chosen; the app shows who approved either way |
| F12 | 29 objects of 17 kinds in one deployment: new, the same again, every field changed, three deleted, all rolled back | Pass | "Nothing to deploy" the second time. A replaced logo and two replaced connector files can't be put back: the page says so |
| F13 | An application taken out of use: role, two access profiles, source with 250 accounts and 3 entitlements | Pass | Deleting the source alone was refused, with the names of what used it. The rollback created all four again |
| F14 | An identity profile without identities, deleted and rolled back | Pass | Back with its five lifecycle states |
| F15 | "Changed by somebody else" after F13 | False alarm, fixed | SailPoint's export lists some lifecycle states one time and not the next. Each profile is asked for its own list now |
| F16 | The list of deployments, left open for an hour | Out of date, fixed | It looks again by itself now |
| F17 | 1,270 objects of 6 kinds in one deployment, new: 300 each of transforms, governance groups, access profiles and roles, 40 workflows, 30 forms | Pass | Planned in 2 minutes, written and verified in 5. "Nothing to deploy" when planned again |
| F18 | The same 1,270, every one changed | Written, but 60 not listed: fixed | The comparison left out which transform another one refers to. A check of every field of real objects found no other |
| F19 | Those 60 changed again | Pass | Listed, written, verified |
| F20 | An entitlement among hundreds whose names begin the same | Pass after a fix | SailPoint's search finds longer names too; the app asks for exactly the name now |
| F21 | An application with 10,000 accounts and 453 entitlements taken out of use | Pass | SailPoint removed the source in under 3 minutes; the rollback created all four objects again |
| F22 | 1,270 planned deletes | Only 50 planned: fixed | All are planned now, or refused with the number |
| F23 | The server's backup, restored elsewhere | Pass | 183 deployments and all connections readable |
| F24 | 1,270 deletes in one deployment | 1,269 gone, one form left: fixed | Deleted in 4 minutes. SailPoint answered "done" for the form and kept it; the check after the deploy found it. The app deletes again now |
| F25 | Those 1,270 rolled back | Pass | All back in 4 minutes |
| F26 | A source with a create policy, without the transforms it uses, and with them | Pass | Blocked with both names; with them in the same plan deployed, verified, rolled back |
| F27 | A transform named with other capitals; a rule in the connection that is nowhere | Pass | Both blocked, with the right spelling and the place |
| F28 | A source and a workflow in both tenants, each with its own address and user name | Pass | The target kept its own; only the other fields were written. Asked for, the plan replaces them with high risk |
| F29 | Two people change the same workflow | Pass | The second was held, warned when planning from the old copy, and deployed only their own change. The first can't be rolled back before the second |
| F30 | An owner written with other capitals | Fixed | A source passed the plan and would have been refused during the deployment |
| F31 | One application whole: source, create policy, transforms, identity profile, lifecycle state, role, approvers, workflow, form | Fixed | Two files gave the source different ids, and SailPoint's check said it was missing. With one id deployed, verified, rolled back |
| F32 | A new source without a create policy, a name that differs by capitals, addresses of the sandbox and of a test system | Pass | Each told before the approval |
| F33 | Azure DevOps, GitLab and Jenkins at once, each to two tenants, approved in the app | Fixed | One met SailPoint's "Another import is in progress" and failed. They wait for each other now: six deployments at once, all verified |
| F34 | A rollback in a pipeline after a newer change of the same object | Pass | Stopped, with the object and how to go on |
| F35 | 3,000 objects of six types in one deployment | Pass | Planned in one minute, deployed and verified in 9 minutes. The same again: nothing to deploy |

### Capacity: objects from Git to one tenant

Transforms, roles, governance groups and workflows, all new, on a server with 2 processors and 8 GB of memory. The tenant held
409 sources and about 1,400 other objects.

| Objects | Plan | Deploy | Kept on disk |
|---|---|---|---|
| 100 | 46 s | 1 min 40 s | under 2 MB |
| 500 | 46 s | 2 min | 2.1 MB |
| 1,000 | 54 s | 2 min 25 s | 3.0 MB |
| 3,000 | 55 s | 4 min 30 s | 6.3 MB |
| 5,000 (4,600 there, 400 new) | 2 min | not deployed | |

The app used 90 to 145 MB of memory. What these runs found, all fixed since:

- Comparing 5,000 objects named 1,288 as changed that were not: an owner written with other capitals, the member counts of
  governance groups, and a trigger mode SailPoint fills in.
- A rollback of 3,000 objects took 7 minutes and left 500 roles: SailPoint refused after about 100 role deletes in ten minutes.
  Roles and access profiles are now deleted 50 at a time, and a rollback that has to wait goes on by itself.

### The night of December 29: special cases and faults (1.2.0-rc.93 to rc.98)

Two real tenants, a Linux server, a Windows server and two Windows computers with one shared folder. "Fixed" means that the fault was found here,
corrected, covered by an automated test, and run again on the tenants.

| # | What | Result | Notes |
|---|---|---|---|
| S1 | One field of a delimited file, a JDBC and a web services source changed, deployed, planned again, rolled back | Fixed | An older second copy in the Git file had taken the manager correlation away. Only what the plan lists is written now. After the rollback a new plan found no difference |
| S2 | A new Active Directory source with a small schema | Fixed | SailPoint refused half-way ("Unable to delete attributes"). It keeps seven standard attributes whatever uses them. They stay, that is said, and the next plan doesn't offer it again |
| S3 | A role, an access profile, a form and two workflows that call each other, all new, in one plan | Fixed | A workflow kept the sandbox's id of the other one. Verified after the correction |
| S4 | Whole set of 23 changed objects of 14 types; the same again; rolled back | Fixed | A lifecycle state's access profile was refused (HTTP 400): its id was sent with dashes SailPoint doesn't write there. The same again: nothing to deploy |
| S5 | A new identity profile with two lifecycle states, mappings and a transform | Pass | A free priority was chosen. Windows restarted the server in the middle; it was resumed and verified |
| S6 | A source on a custom SaaS connector of the company's own | Fixed | It was said to have no connector, because SailPoint adds the tag to the name; and its type was called a difference |
| S7 | Version 2 of a custom connector, and its rollback | Fixed | The version before is in use again. The same package was planned once more; it no longer is |
| S8 | Two computers approve, deploy, roll back and save settings at the same second | Pass | One goes through, the other is told why |
| S9 | A computer stopped in the middle of an import of 71 objects | Pass | Shown as stopped part-way; the other person resumed it, and everything was verified |
| S10 | Clocks ten minutes apart | Pass | Locks and approvals hold |
| S11 | The shared folder goes away during a deployment | Fixed | It is named on the page. The check after the deployment stopped with a message about a missing plan; it waits for the folder now |
| S12 | A tenant changed only through deployments; a change by hand | Pass, after a fix | A violation. Accepting needs a reason. "Bring back" was blocked when an added object had gone again: it is left out now |
| S13 | Parts of a source production keeps: create profile, correlation, schema | Pass | Planned |
| S14 | Two tenants compared; an earlier version planned, deployed and rolled back; PDF for the change board; good practice | Pass | |
| S15 | End dates of the tokens, their owners and time zones, on both tenants | Pass | |
| S16 | Two servers on one data folder; the backup on a new server | Pass | The second one stops with the reason. The backup came up with all its deployments |
| S17 | Security log over syslog | Fixed | What happened in the first five minutes was missing |
| S18 | A source matched to people by an attribute the target doesn't have | Pass | The first point of the plan |
| S19 | Identity attributes, planned only | Pass | 14 sources they name are missing in the target: blocked, each by name |
| S21 | Values per tenant inside lists: one entry, part of one, several in the place of one, a whole list | Pass | As written for the tenant |
| S22 | A number of 19 digits in a workflow | Not possible in SailPoint | It rounds it, also when it is written by hand. The plan warns now |
| S23 | A new identity profile rolled back while SailPoint works through its identities | Fixed | The delete was refused for longer than the app waited. It goes on by itself now, and the list says what is left |
| S24 | The shared folder away for 75 seconds in the middle of a deployment, again | Pass | Named on the page; it went on by itself 84 seconds later and was verified |
| S25 | A made-up secret in the body of a request: planned, deployed, exported | Fixed | Named in the plan and taken out of the file. A second one, written in a sentence as a header, was not taken out |
| S26 | Messages to a webhook of one's own; the same with a wrong address | Pass | Four messages arrived. With the wrong address the rollback went on and the page names the channel |
| S27 | A secret from a file on the deploy screen | Pass | 1 of 1 filled in, one name not used here; stored nowhere |
| S28 | "Record it in Git" for a workflow made by somebody else | Pass | One file, its secret taken out |
| S29 | A whole tenant exported while a source is deleted there | Fixed | The export stopped with HTTP 404. The source is left out now |
| S30 | Files that still hold a value of the sandbox | Fixed | The page said only that the engine hit an error. It names the files and what to do |
| S31 | Two servers deploy the same new workflow to one tenant in the same second | Fixed | One was deployed. SailPoint refused the other ("Names must be unique"), which then took the first one's workflow for its own; it no longer does |
| S32 | Update of the Windows server while the old program ends by itself at that moment | Fixed | The update stopped with "Cannot find a process", and the app stayed off. It goes on now, and after any failure the app that was there is started again |
| S33 | A pipeline script of one's own, written after the guide step by step | Pass, after a fix of the guide | Planned, the author's own approval refused, approved by another, deployed, verified, rolled back. The guide did not say that values per tenant are switched on in `policy.json`; it does now, and so does the message |
| S34 | 30 new sources in one deployment | Fixed | It took 20 seconds more for each than before, for a list that is read once now |
| S35 | The whole set once more, on both servers at the same time: 75 objects new, all changed, both rolled back; sources of four kinds; role, access profile, form and workflows; a connector version; a source on the company's own connector; 23 objects at once | Pass | After each deployment "the same again" had nothing to deploy, and after each rollback the earlier version had nothing to deploy either |
| S36 | 75 objects from one server while the other deploys as well: SailPoint asks for a pause of 3 seconds | Fixed | The deployment was paused for ten minutes, and went on by itself. The 3 seconds are enough now |
| S37 | A deployment of an identity profile while SailPoint works through its identities | Pass | It waited 21 minutes, went on by itself and was verified |
| S38 | Azure DevOps and Jenkins, each to two tenants, on the last version | Pass | Deployed and verified in both. Jenkins refuses a rollback by somebody who is not one of its deployers |
| S39 | Jenkins, both tenants deployed, then rolled back one after the other | Fixed | The second tenant was put back. For the first one the script found no deployment ("TICKET is not set"); it finds it now |
| S20 | Workflows of others after each deployment | Fixed | About 30 were listed as changed that nobody had touched |

### The last day before the release: December 30 (1.2.0-rc.105 to rc.110)

On both servers, on a laptop and in Jenkins, against the two partner tenants. The names are those of the deployments in the app.

**Large deployments, to the tenant that stands for production**

| Deployment | Objects | Result |
|---|---|---|
| R85-BIG, BIG5-1 | 5,000 new, of mixed types | Deployed, verified, rolled back |
| BIG3-1, BIG3-2 | 3,000 new, then 1,667 of them changed | Deployed, verified, rolled back |
| BIG-5 | 1,270 planned deletes | Deleted, verified, put back by the rollback |
| BIG105, 5,500 in one | 5,500 new | Refused as meant: the limit is 5,000, and the plan says so |
| BIG105-A and BIG105-B | The same 5,500 in two deployments: 5,000 and 500 | Both deployed, verified and rolled back. The rollback of the 5,000 took 23 minutes |
| DEL105-production | 1,500 planned deletes | Deleted, verified, put back by the rollback |

**Two people, tokens and special objects**

| No. | What was tried | Result | Note |
|---|---|---|---|
| D1 | JK-24: two approvals needed, given by two people, one after the other | Pass | The author's own approval is refused. After the deployment nobody can reject it any more |
| D2 | JK-25: one approves and one rejects within the same second | Pass | Both are recorded, the rejection counts, nothing is deployed |
| D3 | P2-9: an approver leaves the approving group after approving | Pass | The deploy is refused within seconds, with the name of the person. Somebody who comes back can approve again (fixed) |
| D4 | P2-10, P2-12: the approving group is emptied, after or before the approval | Fixed | The deploy is refused. A plan made with the group empty did not say that nobody can approve; it does now |
| D5 | TOK-3: the tenant's token ends before the deploy window opens | Pass | The plan is blocked and says both dates |
| D6 | OT-1: a launcher with its workflow, both new | Pass | Deployed, verified, rolled back |
| D7 | OT-1: a notification template in another language than the tenant has | Fixed | SailPoint saved it over the English one. The check after the deployment found it, the original is back (OT-R), and a plan with such a file is blocked now |
| D8 | OT-2: password instructions, one new and one changed | Pass | Deployed, verified, rolled back |
| D9 | OT-7: a branding changed | Pass | Deployed, verified, rolled back |
| D10 | CC-1, CC-2, CC7: custom connectors, more uploads than the five SailPoint allows in 20 minutes | Pass | The deployment waits, says until when, goes on by itself and is verified. It sent three emails; it sends one now, and the result |
| D11 | F3-1, F3-2, F3-5: two entitlements of one name on one source | Pass | Matched by value. With the name alone the plan stops and lists both |
| D12 | F3-8: rollback of an access profile whose entitlement has a namesake | Pass | The right one is back. The same plan again finds nothing to deploy |
| D13 | HT-1: a workflow with an HTTP action | Pass | These tenants still accept one: deployed, verified, rolled back |
| D14 | IA-1: a new identity attribute in the development tenant | Fixed | SailPoint's import refuses the list of attributes without a reason. Each attribute has a call of its own now |
| D15 | SailPoint lost the export it was making while 5,000 objects were being deleted | Fixed | The deployment waited 50 minutes without a word. It asks again after 10 minutes and says so in the log |
| D16 | The security log in Splunk and in Azure Log Analytics, the store behind Microsoft Sentinel | Pass | 11 records sent, 11 in each of the two, each once |
| D17 | LAP-9: a laptop frozen for five minutes, once while planning and once in the middle of 76 objects | Pass | It went on by itself. Closed while the rollback deleted the 76, the page said "Rollback stopped part-way" and a second rollback finished it |
| D18 | SX-1 to SX-6: a cluster, an attribute and a connector the tenant doesn't have | Pass | The plan names each. SailPoint refuses an unknown connector without a reason, so the plan says it before |
| D19 | RP-2: four changed objects and a new one; a role and a workflow rolled back alone | Pass | "Deployed and verified, 2 rolled back". The other three stay, the check of the configuration passes, the messages name all of them |
| D20 | RP-1: an access profile chosen that a role still uses; one that RP-2 changed later | Pass | Both refused before anything is written, with the names. Chosen together, access profile and role go |
| D21 | PR-1: eight objects of several developers under one request, one of them rolled back, with approvals on | Pass | The next tenant refuses to take the deployment on and says what to do. The rest was rolled back later |
| D22 | JK-30: values from a CSV file, a logo for each tenant and a custom connector, from Jenkins | Fixed | Verified in the first tenant. In the second one the logo was missing: a pipeline did not take the files along. The files are checked before anything is written now |
| D23 | JK-30: only some objects rolled back from Jenkins, twice | Fixed | The second run did not know of the first and named its source as still deployed. It looks in the tenant now |
| D24 | OT-10, OT-11: schedule, change detection, classification and branding, new and then changed | Pass | The unchanged source is left alone. Rolled back |
| D25 | CR-12: twelve connector rules whose requests of an earlier day still wait in SailPoint | Fixed | SailPoint says the name is in use. The app now says that a request waits, and where |
| D26 | IA-3: a new identity attribute with its source and identity profile, to the tenant that stands for production | Fixed | Created and rolled back. The check after it named two attributes as different: SailPoint lists the new profile in them itself. It isn't counted now |
| D27 | CC8A, CC8B: a sixth connector upload within 20 minutes, with the app's own count put aside | Fixed | SailPoint refused it and said when to try again. The app took the empty connector out, but did not use the time: it does now, and the message says why it waits |
| D28 | LM-1, LM-2: 30 connector files in four minutes, where SailPoint publishes 20 in ten | Pass | SailPoint took all of them: this limit is not enforced on this tenant |
| D29 | RW-1: 28 real workflows, 7 forms and 4 transforms from SailPoint's CoLab, as they come | Fixed | The plan names every source, form and value they lack. A form is found by its id now, one line stands for each placeholder, and a reference to the workflow's own data is no longer called a typed credential |
| D30 | RW-DB, FW-1 to FW-3: a source with real JDBC drivers of 1.4 and 4.8 MB | Fixed | The firewall in front of SailPoint refuses such a file at the newer address. The older one is tried now, then the file is held back by name. A new source whose file is refused counts as written, so the rollback takes it out |
| D31 | HR-2, HR-3, HR-4: a SaaS connector made with SailPoint's kit, its source, identity profile and hourly aggregation, in both tenants | Fixed | Created, uploaded, verified. The aggregation failed: see D32 |
| D32 | HR-2, HR-9: the hourly aggregation of that new source ended in an error, and the app had said the source can't be tested | Fixed | SailPoint links a source to a connector in its cloud only when the source is first made with nothing but its name, owner and connector. The app sent the settings in the same call. It makes the source in two steps now, waits for the link, and a source without it counts as failing |
| D33 | The same connector, with a source made on SailPoint's own page, to compare | Pass | Connection test passed. 6 groups and 12 people aggregated, one of them disabled, as the connector gives them |
| D34 | IDM-2: a Jira issue through a whole deployment, in the last tenant | Pass | Comments for planned, deployed and verified, the evidence file attached, and the issue closed as Done by itself |

### Real objects of a tenant instead of made-up ones: December 31 (1.2.0-rc.118 to rc.120)

Everything of acme-sb that is not a test object was planned against acme-qa: 377 objects.

| What | Result | Note |
|---|---|---|
| 56 roles and access profiles | Planned in 2 minutes 12 seconds | 10 roles said that who gets them can't be known. Their rules look at accounts, or keep a list of values. Fixed: the accounts are read and counted |
| A role whose rule fits 4 people and that 3 hold | Fixed | The plan said 4 lose it. Only who holds a role can lose it |
| 135 identity profiles, lifecycle states and transforms | Planned in 2 minutes 56 seconds | 13 people move to a state of another spelling; two roles catch new identities |
| A new profile on a source with 132 accounts | Fixed | Said 132 new identities. 125 people stay in their profile, 7 are new |
| 71 sources, each connection tested | Planned in 3 minutes 56 seconds | Twelve are tested at a time now, six before |
| 111 workflows and forms | Planned in 2 minutes 2 seconds | The ones that are off were listed as not countable. Fixed: no effect |
| All 377 in one plan | Planned in 5 minutes 34 seconds | 171 ready, 193 wait for a source, an owner, an entitlement or a file; the page groups them |
| 63 real objects deployed: 28 transforms, 5 forms, 30 workflows | Written in 72 seconds | The check failed: SailPoint had filled in a field in the approval step of 3 workflows. Fixed, checked again: verified |
| 10,000 people in one identity profile, a transform changed | Planned in 78 seconds | Two such plans at the same time: 58 seconds each, the same numbers |
| The rule of a real role changed, with 9,990 people | Exact | The plan: 9,690 lose it, 300 get it. After SailPoint processed them nobody of the 9,690 had it and nobody of the 300 was without it. Rolled back in 79 seconds |
| When that reached the people | Added to the page | SailPoint saves the role at once, and works out who has it once a day or after Apply Changes. The page did not say so |

### Connector rules, tokens and comparisons: the evening of December 31 (1.2.0-rc.127)

| What | Result | Notes |
|---|---|---|
| A rule of Active Directory, with the source that names it, from Git | Deployed and verified | Approved in the app and by a second admin in SailPoint |
| The rule runs for a real account | Only with TLS | IQService without TLS: skipped twice, and SailPoint showed no error. With TLS it ran. The plan says it now |
| The code of the rule changed, then rolled back | Exact | The new code ran after the deployment, the old code again after the rollback. No new approval was needed for the old one |
| A rule approved while the checks ran | Fixed | The check failed, and passed a minute later. The rules are read once more now |
| A rule that still waits for approval is rolled back | Exact | The app cancelled the request in SailPoint |
| A deployment and a rollback with a token past its end date | Stopped before anything was written | Only the answer of SailPoint was shown. Fixed: the token is named. After a later date was set, both went through |
| The hourly comparison | Made by itself on both servers | On one it waited for two deployments that were running |
| A comparison of a tenant with itself | Fixed | The sandbox was also the first tenant of the path. Ten workflows were said to differ, because of owners chosen before |
| Applications that only the sandbox has | Fixed | SailPoint refused the list without the header for experimental APIs, and they were left out without a word |
| An owner looked for by email | Fixed | SailPoint's search takes capitals in an email literally: one of two people was found |
| "19 people are affected" by a rule | Fixed | 19 people have an account on that source. Nobody changes when it is deployed |
| Pull request 10 in GitHub, both tenants | Deployed and verified | Approved in the app for that commit |

### Names per tenant, renaming, and who approves: the night before January 1 (1.2.0-rc.131 to rc.134)

| What | Result | Notes |
|---|---|---|
| 15 objects of 15 kinds, each under another name in production | Deployed and verified | The same again: nothing to do. Rolled back: all 15 deleted, and the tenant was read again |
| Governance group left behind by a rollback | Fixed | It was deleted before the source that uses it. Repeated with 13 objects: nothing left |
| A group and an access profile renamed in production, then nine kinds changed | Deployed and verified | Before: a false alarm, because SailPoint went on showing the old name of the owner. Compared by id now, for every kind |
| The records of 154 earlier deployments compared again with the new version | No new alarm | Every one that is left is a real finding of that time |
| A source with a schedule is renamed | Fixed | The plan took its schedule and settings for new ones |
| A source that feeds people is renamed | Deployed, verified and renamed back | With one more approval than usual |
| The technical name of a source in code | Found in both tenants | The plan stops at the sandbox's name and shows the one of production |
| A value per tenant on an object with another name | Deployed, verified, rolled back | |
| Names per tenant switched off after use, and on again | As meant | The plan warns about second copies; on again, it finds everything |
| The developer checks the technical points before anybody is asked | As meant | Approvers named one by one got no message: fixed |

## Still to run

| What | Why not yet |
|---|---|
| Default password policy | 7 security fields differ in acme-qa: not deployed by choice |
| Password instructions | Custom instructions are not switched on in acme-sb or acme-qa |
| Workflow parameters, deploy | No stored parameter of the same name in both tenants |
| ServiceNow ticket check | No developer instance available over the holidays |
| Sign-in provider, network | Not on a shared tenant |

## Removed from the tenants

- acme-qa: every test object, each by rollback with "also delete what this deployment added": acme-test-directory, acme-test-transform, acme-test-unused, the test workflow, acme-test-connector, acme-test-source, acme-test-password-policy, acme-test-service-desk (the second acme-test-source by "Try the deletes again"); the 11 transforms of TEST58 to TEST63; the leftover test workflow and launcher of TEST51 by its rollback; the TEST54 form, workflow and launcher by its rollback and "Try the deletes again". acme-qa has no test objects left.
