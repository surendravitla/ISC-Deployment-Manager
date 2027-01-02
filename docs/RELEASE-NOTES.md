# ISC Deployment Manager

Moves configuration between SailPoint Identity Security Cloud tenants with a plan, approvals, impact checks,
verification, rollback and evidence. See README.md for setup and docs/SECURITY-REVIEW.md for the security review.

Each release contains:

- the team server as a container image, `ghcr.io/surendravitla/isc-deployment-manager:<version>`;
- `ISC-Deployment-Manager-windows-signed.zip`, the same server for one Windows computer, started by an unchanged,
  signed `node.exe`;
- the source (`.tar.gz`), two CycloneDX bills of materials (`sbom.cdx.json` for the engine and server, `sbom-ui.cdx.json`
  for the screens), the runtime vulnerability check (`npm-audit.json`), the test run (`test-results.txt`) and
  `SHA256SUMS.txt`.

Check a download:

    sha256sum -c SHA256SUMS.txt --ignore-missing (Windows: Get-FileHash <file> -Algorithm SHA256)
    gh attestation verify <file> --repo <owner>/<repo>

## Version 1.2.0

The app is now a product of its own: its own web server and its own screens around the same deployment engine.
Settings, deployments, saved connections and the sign-in client of version 1.1 carry on unchanged.

- **Simple for the people who approve.** The email, the Approvals page and the plan say in a few plain sentences what is asked for, who is affected and how high the risk is. The technical part is one click away,
  and the developer checks it before anybody is asked to approve.
- **One to three levels of approval**, each with its people, its number of approvals and when it applies: always, for Production only, or only for riskier changes. Other targets can have their own. The plan says which apply and why. In a pipeline the review of the pull request is the first level.
- **No other approvals.** Deletes, connector rules, connector files, exceptions, names and identity profiles ask for none of their own. "Risky-change approvals" and "Connector files need their own approval" are gone from Settings. Rules of an older version become levels: look through them and save.
- **People by any name.** In Settings, a person can be added by user name, email address, display name or uid. The app looks them up in SailPoint when you save, and writes the user name.
- **Nobody approves their own change.** The switch for that is gone.
- **Needs attention: found, or can't be checked.** A point says what was read, where, when and what came back, with the request and the answer, or why only SailPoint can know it. Nothing is shown on a guess any more. Each needs a note from the developer, on the page or, in a pipeline, in a commit message. A pipeline without the note stops before the approval.
- **What several objects wait for is said once**, with the names of all of them: a source, a cluster or a file that is missing in the target. The approver reads sources that fail and passwords that are not copied the same way.
- **Who is affected counts every role** that people get or lose, also one outside the deployment that follows a changed value. A profile and its transforms that change the same people name them once.
- **A plan with nothing to deploy** says only that.
- **A rollback goes on when SailPoint refuses one object**, for example because its earlier owner has left. Everything else goes back, and the page names that object with the reason. When a rollback stops, the page says what SailPoint answered.
- **The earlier versions of an object** are looked up without holding up everybody else who uses the app.
- **Emails name the objects, the people who get or lose access, the source tenant, when it is deployed and how long the approval is valid**, with a red label for Production. People are shown with their full names.
- **Reminders** go out when nobody answers an approval for 24 hours. An approval is valid for 7 days for Production and 30 days for other targets.
- **A planned day** can be set for a deployment. The approver reads it, and who starts it.
- **One time zone** on all pages and in all messages: the company's, from Settings.
- **Steps after the deployment**: "add the members to the new group" can be planned with the check, with a person who is reminded. The deployment is finished when it is done.
- **Checked again right before the deployment.** The same checks run once more before anything is written. What was solved or changed is shown and kept as evidence. Something new, or worse than in the plan, stops the deployment and sends the plan back; its developer and its approvers get the difference. Members of a group never stop it, because they never come along.
- **Steps the app can see are not taken on trust.** Everybody the step names has to be in the group before "add the members" counts as done, and the page says who is missing.
- **Levels that can't be finished are not saved** for Production, with the level and the reason.
- **One choice for approvals**: No approval, A second person approves, Strict or Custom. Strict is at least two levels that apply to every change for Production, a change ticket and only this copy of the app, and a change of the approval rules then needs a second admin. Every change of these rules is named in the next change reports.
- **Levels in pipelines**: level 1 is the review of the pull request, and README says for each tool where levels 2 and 3 are approved and by whom.
- **No false alarm after a rename.** SailPoint goes on showing the old name of a renamed owner, source, role or person for a while. The plan, the verification, drift and the rollback compare such references by their id.
- **Objects can have another name in each tenant.** `Workday-NonProd` in the sandbox is `Workday-Prod` in production: once the name is given in Settings, everything that names the object follows,
  and after the first deployment the app knows the two by their ids, whoever renames one. What only a person can know is asked, and an answer needs somebody other than the author. Off at first.
- **Technical names of sources in code.** Code that names a source as `HR [source-1798759537125]` is wrong in another tenant. The plan shows the name the target has.
- **Rename an object in a tenant**, with every text there that still has the old name, as a deployment with its approval and rollback. Off at first.
- **The sandbox's own address becomes the target's** in workflows, emails and forms, without a value per tenant.
- **A role stays on or off as it is in the target**, with the same choices as a workflow, and the plan says when a new one is created switched off.
- **Fixed: objects left behind by a rollback.** A governance group was deleted before the source that uses it, and a source whose create profile reads its own values counted as used by itself. SailPoint refused both.
- **Good practice: workflows that call an API SailPoint is switching off.**
- **A deploy window until 23:59 is open to the end of the day.** Before, it was closed for the last minute.
- **Applications are deployed.** The ones people find in the Request Center, with their owner, source and access profiles: compared, planned, deployed, checked, rolled back and kept in Git like the other objects.
  Switch them on under Settings, Features, Applications. SailPoint calls this API experimental.
- **Comparisons are made again by themselves.** Every hour (Settings, Deploying), the last comparison with the sandbox, with Git and of two tenants is made again. The page says when, and keeps what you have chosen.
- **Connector rules, from the plan to the rollback.** The plan names the sources that run a changed rule and for which accounts it runs. It says when a change of the same rule still waits for approval, and when a script of
  Active Directory would be skipped because IQService has no TLS. A rollback cancels a request that nobody approved yet.
- **An account is not a person who is affected.** A change of a source or its rule changes nobody when it is deployed. The plan and the messages say that, when it applies, and how many people have an account there.
- **An access token that reached its end date is named as the reason.** Before, the deployment stopped with the answer of SailPoint alone.
- **Two tenants, or three.** When the sandbox is also the first tenant of the deployment path, the app compares with the next one instead of with itself.
- **People are found by their email** whatever its capitals, and by a name with a hyphen.
- **SaaS connectors from their source.** Attach the source folder of a connector as a .zip, or keep it in Git, and the app builds it and uploads it as a new version. Its packages are checked
  against the checksums in `package-lock.json`, and nothing of the connector is run. A finished .zip works as before.
- **A new source on a connector in the cloud works at once.** SailPoint links a source to such a connector only when it is created in two steps; the app does that, waits for the link,
  and says when a source isn't linked.
- **A connector whose file names it differently.** SailPoint lists a connector of your own under the name inside its `connector-spec.json`. A source now finds its connector by the connector's id, also when it was uploaded under another name.
- **Roles with rules on accounts.** The plan reads the accounts of the sources such a rule names and counts who gets or loses the role. Nothing
  of the accounts is kept but the number and up to ten names.
- **Machine accounts.** Account subtypes and mappings of a source are deployed beside its classification.
- **People affected by each object.** The plan has a line for every object, whatever its kind: how many people, and how. For identity profiles and transforms also what the new lifecycle state does to people, and which
  roles they get or lose because their values change. The approval message names the objects that are created, changed and deleted, and has the same numbers in short.
- **Free up space.** Under Settings, Where deployments are kept, an admin can delete old rollback copies, finished deployments and temporary files. A preview shows what will be deleted and
  how much space it frees. Deployments that can still be rolled back are kept unless the admin includes them.
- **One command.** `iscdm deploy` plans, asks, deploys and checks from a terminal or a script, without a server. The README says what it doesn't have.
- **Only some objects can be rolled back.** The others stay deployed, and can be rolled back later. A new object that another one still uses is named before
  anything happens. The page, the report, the ticket and every message name the objects that went back, and those that stay.
- **The key of the data folder can be changed.** One start with the new key and the old one, and the saved credentials and copies of tenants are encrypted with the new one.
  The README says where the key is and who can read it.
- **SailPoint's APIs are watched.** Settings, SailPoint platform lists each one the app uses and says which are experimental or ending. A daily look tells the admins
  when one stops answering. A weekly check in the repository compares the list with what SailPoint publishes, and prepares the change where a call has a newer version:
  somebody reads it, tries it on a test tenant and merges it. A call that moved goes to its new address by itself.
- **Times in the reader's own time zone.** The pages use the browser's; messages use that of the person who deploys, or a fixed one (Settings, Notifications).
- **A deployment that waits for a limit is said once.** It goes on by itself, and the next message is the result. The limit is named in plain words.
- **New identity attributes.** SailPoint's import refuses the whole list as soon as one of them is new, and gives no reason. Each one is created and changed with its own call now.
  What only the target has stays, and a rollback deletes the ones the deployment created.
- **An extra approval for a stage alone is asked for.** Settings accepted a rule with nothing but a stage, and it never applied.
- **An export that SailPoint loses.** While a tenant is very busy, an export can stay "in progress" for good. After 10 minutes the app asks again and uses the first that ends.
  A pipeline's log says what it is waiting for.
- **Notification templates are kept in English only.** SailPoint takes one of another language and saves it over the English one. The plan refuses it.
- **A source from Git that the plan calls unchanged is left alone.** Before, it was sent all the same, and SailPoint refused it when its file didn't say the type.
- **A plan starts with what matters.** The page opens with what has to be fixed and what could break something in the target, the worst first. Smaller points,
  checks that ran, values and secrets are there with one click. Approvals, the change report, the PDF for the board and the plan in a pipeline's log keep the same order.
- **Parts of a source production looks after by itself.** Create profile, other provisioning policies, correlation, account schema, delete threshold,
  schedules, attribute sync and native change detection: with a part switched on (Settings, Values per tenant), a source keeps the target's own.
- **A source refused without a reason.** SailPoint answers "SOURCE_IMPORT_FAILED" and nothing else. The app looks at the owner, the virtual appliance cluster and the
  correlation, and names what is wrong. A correlation by an attribute the target lacks is said in the plan already.
- **Two entitlements of one name on one source.** The one with the same attribute and value is used. When the target has none, the plan stops.
- **Rolling back beside a namesake.** An access profile whose entitlement shares its name with another one of the source, or an owner with a namesake, stopped a rollback. It is put back by its id now.
- **Identity attributes** are imported before the identity profiles that fill them, by an import of their own.
- **Missing identity attributes come with their identity profile** (Settings, Features, off at first). Only the ones the target lacks are added to its own.
- **What calls a workflow by its id,** another workflow, a form or an event trigger, calls the target's, also when both are new or call each other.
- **Values per tenant in lists.** A list can stand in the place of one entry of a list; its entries go in there.
- **Ids inside a workflow.** An id in a trigger's filter or in a step becomes the target's own, also when its object isn't in the deployment. One the target
  lacks blocks the plan with its name.
- **Tenants changed only through deployments** (Settings, Drift and daily summary). A change by hand is then a violation: the admins are always told, and accepting it needs a reason.
- **Bring back, or record in Git.** What was changed by hand is planned back to how it was, with the usual approvals, or its files are prepared for Git.
- **Export to Git shows real changes only.** Another order of fields or lists is no change, unchanged files are not written, and the code of cloud rules is a readable file as well.
- **A copy of whole tenants in Git at set times,** each on a branch of its own, with a commit only when something changed.
- **New Active Directory sources** with a smaller account schema than SailPoint gives them were refused half-way ("Unable to delete attributes").
  They are written completely now. A few attributes SailPoint never lets go (displayName, manager, sn and others) stay, the deployment says so,
  and the next plan doesn't offer to remove them again.
- **A number of more than 15 digits in a workflow** is rounded by SailPoint, whoever writes it. The plan says so, and what it becomes: write it as text.
- **Custom SaaS connectors.** The same package is not sent twice, and a rollback is said to have put the earlier version in use. A package that
  went up before and is not in use any more is put in use again without sending it.
- **The security log** starts when it is connected. What was done in the first five minutes was missing.
- **Bring back** after changes by hand was blocked when one of the added objects had gone again meanwhile. It is left out now.
- **After a deployment**, workflows nobody touched could be listed as changed by somebody else, and a source on a connector of the company's own as
  not as planned (Type). Both were false.
- **Access profiles of a lifecycle state** were refused (HTTP 400) when the sandbox wrote the id of an access profile in another way than the
  target. Every id is sent now as the target writes it.
- **The shared folder of a team goes away** during a deployment, a check or a rollback: the step waits for it, up to 30 minutes, and goes on by
  itself. Before, a check could stop with a message about a missing plan.
- **Rolling back a new identity profile.** SailPoint refuses to delete one while it works through its identities, which can take hours. The app
  tries again by itself every ten minutes for about three hours, also for the profile's source, and says what is still there. Before, it gave up
  after two minutes and the list only said "Rolled back".
- **A line that breaks at the wrong moment.** SailPoint can do what it was asked and its answer get lost. A new workflow could then stay switched off,
  or a launcher stay behind after a rollback. Whatever was begun is finished now when the deployment goes on. A connection test that never reached
  SailPoint is sent again before the source counts as failing.
- **Only what the plan lists is written to a source**, also when the plan lists nothing of it. The order of its servers is compared as well.
- **Putting a source back** also restores a setting that was empty, or that was a text and became a list.
- **A description taken out of a workflow** is taken out in the target too.
- **Export to Git** takes out a credential written as in a header (Authorization: Bearer ...) from any text. When files can't be saved, the page says which and why.
- **An export of a whole tenant** goes on when somebody deletes a source while it is being read. **A rollback asks first** when an object was renamed after
  the deployment, as it does for a deleted one.
- **Two apps, or a person and the app, make the same object at the same moment.** The second one no longer takes it for its own, so a rollback leaves it alone.
- **An update of the Windows server that goes wrong** starts the app that was there again. Before, it could stay stopped until somebody installed again.
- **Many new sources** are made faster: the tenant's list of connectors, which takes some 20 seconds, is read once and not for each source.
- **A shared folder that goes away in the middle of a step.** Windows goes on answering for a network folder from its memory for a while. A deployment
  that wrote just then stopped with "plan.json not found". It waits for the folder now and goes on.
- **A rule that asks for a group of its own** ("transforms need the QA group"): whether the approver is still in that group is asked again when the
  deployment starts, and never from a list that was read some minutes before.
- **Deployment path:** "Only changes verified in the stage before" can be switched off for a stage.
- **Planning hundreds of deletes** no longer holds the pages of everybody else up.
- **Behind a proxy** a click could be answered with "502" when the app closed a connection the proxy was just using.
- **Jenkins:** rolling back the first of two tenants found no deployment. Take the new `Jenkinsfile`.
- **"Slow down" for a few seconds.** SailPoint counts all calls of a client over ten seconds. The app took such an answer for a limit of the one call that
  met it, and paused a deployment for ten minutes. It waits those seconds now and goes on.
- **A tenant that works through its identities** takes no identity profile for a while. A deployment waits for it up to about two and a half hours.
- **A pipeline is told where in `policy.json`** a feature is switched on, and a server that may not write to its data folder says so.
- **Damaged files.** Settings, keys or a deployment whose file is damaged are named, and the other deployments still open. A file in Git with a text where
  SailPoint has a list, or with an empty workflow step, is named with the field.
- **A source changed by hand in Git** could lose settings the plan never showed, such as its manager correlation: the file holds two copies of a
  source, and an older second copy was written along. Only what the plan lists is written now.
- **Retiring an application.** Its role, access profiles and source can be deleted in one planned, approved deployment, in the
  right order (Settings, Features, "Retire sources, roles and profiles", off until switched on). The plan says who and what is
  affected. The verification fails when something that was to be deleted is still there. A rollback creates the objects again
  and lists what no copy holds: accounts, entitlements, passwords, uploaded files and who had the access.
- **Pages left open stay up to date.** The list of deployments, Approvals and an open deployment look again every 20 seconds and
  when somebody comes back to them. That doesn't count as using the app, so a sign-in still ends after 8 hours without use.
- **Lifecycle states are always complete.** SailPoint's export leaves some out and lists them again later. Every identity profile is
  now asked for its own list, so such a state is no longer shown as changed by somebody else, as new or as missing.
- **Names in large tenants.** SailPoint's search for a name also finds every longer name that holds it. The app now asks for exactly
  the name, so an entitlement called "Users" is found among hundreds like "VPN Users", and the people counted for a role, access
  profile, source or identity profile are only those of that one.
- **Many deletes at once.** Hundreds of roles and access profiles are deleted 50 at a time after one look at the tenant, and what
  nobody has is one caution instead of hundreds.
- **Changes that were missed.** The comparison left out every field called `id` or `status`, and the order of lists, because those differ
  between tenants by themselves. Inside a transform, a workflow, a form and an identity profile's mappings they are what somebody
  wrote: another transform in a reference, another event that starts a workflow, the parts of a joined text in another order, or
  the steps of an approval in another order are now found, planned and verified.
- **One caution for many objects.** The same words about four objects or more are said once, with how many and some of the names.
- **More than 50 planned deletes.** Only the first 50 were taken into a plan, without a word. All of them are planned now, up to the
  most objects a deployment may have, and too many are refused with the number.
- **A deploy that runs is not shown as paused.** The page said "Deploy paused part-way" beside a deploy that was still going on.
- **Only what the plan lists is written.** An object the plan calls unchanged was sent to SailPoint again with the others. It is left
  out now, so nothing is written that nobody approved.
- **A delete is checked.** SailPoint now and then answers a delete with "done" and keeps the object. The app asks for it afterwards
  and deletes it again, in a deployment and in a rollback. A rollback also says how many objects it has put back so far.
- **The Windows edition connects its tenant on a page.** The first start opens "Connect your tenant": it shows the redirect address with
  a button to copy it, asks for the tenant, the client ID and the secret, checks them with SailPoint and keeps the secret encrypted.
  There is no file to edit any more.
  It first asks "Just me" or "My team". A team enters one shared network folder: the first person connects the tenant, the others only
  sign in, and everybody sees each other's plans and approves from their own computer.
- **Features of a source are written.** A changed list of what a source's connector may do was planned and never written. What SailPoint
  fixes when a source is made (whether it is authoritative, for example) is told now, not planned.
- **Several people, one object.** A plan says when it would take back what a colleague deployed, with the deployment, the person and the
  fields, for example when a branch lacks their change. A rollback from a pipeline or the command line now stops, as in the app,
  when somebody changed one of its objects since.
- **More that a deployment needs is checked.** A transform that reads from a source the target doesn't have is refused, also inside a
  source's create policy or an identity profile. A rule a transform runs is told when the target doesn't show it, and so is a new
  source that can create accounts and has no create policy.
- **Production keeps its own addresses and accounts.** When a source, workflow, trigger or service desk integration is in the target
  already and the sandbox has another address, user name or host there, the target's own stays, and the plan lists both. Until now
  the sandbox's was planned over it, as any other change. An author can ask for the sandbox's instead; the plan is then high risk
  and names each one. A value per tenant still comes first, and files in Git are deployed as written, with a caution.
- **Rules in a source's connection are checked.** A connector rule named there (buildMapRule, or the before and after rule of a web
  service operation) has to be in the target or in the same deployment. Until now a missing one was noticed only by the aggregation.
- **Names have to match.** An object that names another with different capitals or spaces is refused, with the right spelling. A new
  object whose name differs only that way from one in the target is told, as it would stand beside it.
- **The people a source names are looked for when planning.** An owner written with other capitals passed the plan and was refused in the
  middle of the deployment. It is found now whatever the capitals; one that is missing, or a name several people have, blocks the plan.
- **Addresses inside code and texts.** The plan says when the code of a rule, the body of a call or the text of a mail brings other
  addresses than the target has there, or what looks like the address of a test system. Values per tenant also find the client of an
  SAP system, files on a share, buckets, queues and channels.
- **Files with different ids for one object.** Files exported at different times, or written by hand, can give the same source two ids.
  SailPoint's import check then said that it was missing, though it was in the same deployment. The name decides now.
- **Several pipelines at once.** SailPoint takes one import at a time on a tenant. A deployment that met another one failed; it waits now,
  for an hour at most, and then looks at the tenant again before it writes. Where an attempt stops with nothing written, the app says why
  beside "Approved, not deployed", for a pipeline's deployment as well.
- **Names SailPoint refuses.** SailPoint's import takes no transform whose name has quotes, an ampersand, a slash, accents or more than 50
  characters, and gives no reason. The plan says so before, and the deployment finds and holds back those objects in a fraction of the
  time. What needs such an object is held back with it, also when it names it only inside a create policy or another transform.
  Something written that uses an object held back is a failed check now, with both names.
- **Jenkins, approved later than the pipeline waits.** The build ended after 60 minutes, and the plan had to be made and approved again. It stays open now:
  approve in the app, then press "Go on" in the build.
- **Pipelines with no approval asked for.** With `APPROVE_IN` set to `app` and 0 approvals in both the app and policy.json, the pipeline stopped. It deploys now.
- **A change whose pipeline failed was left out.** On GitLab, Jenkins and Azure DevOps the next pipeline planned only its own push, and the
  change of the failed one never reached the tenant. It comes along now, also when something was rolled back in between. GitLab says so in the log when it finds no earlier pipeline to count from.
- **A pipeline with one tenant.** It always used the connection `ISC_DST`, also when `policy.json` names another one. It uses the one from policy.json now.
- **Rules merged on their own.** When changes were merged as one commit, without a merge commit, rules in policy.json that were merged
  before still didn't count until something else was deployed. They count at once now. A change still can't bring looser rules for itself.
- **An owner who isn't in the target** was named twice in a pipeline's log, and a note was asked for that could not help. It is said once now.
- **Missing connection settings.** The message names all of them at once and says where to enter them.
- **Laptops with a shared folder.** When one laptop lost its network at a bad moment, a deployment on another could fail with "HTTP 409". It waits up to
  30 seconds now and goes on.
- **No false approval emails.** With 0 approvals in Settings, a new plan still sent "Approval needed" by email, Slack and Teams. Nobody is asked now.
- **Clearer messages.** The emails after a deploy, a check and a rollback are shorter: "CHG0001 was rolled back. Its changes are no longer in acme-prod (production)."
  An object that was left out is no longer said to have been refused by SailPoint.
- **Rollback of lifecycle states.** SailPoint gives a state an identity state of its own when it is changed. A rollback called that "not fully restored", and
  the next rollback took it for a change of somebody else.
- **Several approvers at the same moment.** Exactly as many approvals as needed are recorded, with name, time and comment. Whoever presses Approve later
  reads "Already approved by Avery Acme. No further approval is needed." and may still deploy. Before, each of them was recorded and then kept from deploying.
  An approval, a rejection, a withdrawal and the start of a deploy now go one after the other. Two approvals of a credential request can't overwrite each other.
- **Governance groups as approvers, authors or deployers.** Settings says which tenant the groups are read from, and refuses a group that doesn't exist there:
  nobody could approve or deploy then. If people sign in with another tenant, where the same person has another id, the app finds them by user name.
- **More approvals asked for than people may give.** A deployment that needs 2 approvals when only one person may approve waited without a word. It now says so,
  and where an admin changes it. An approver added after a plan was made counts for that plan.
- **Approved a moment too late.** On the Approvals page the second of two approvers saw nothing: the reason stood in a row that was gone. The page now says that
  the decision was not recorded and who approved first, also when a selected deployment is decided by somebody else.
- **Several approvals, step by step.** The page and the message say how many of the approvals are given. After the first of two, the message no longer tells the
  deployer to press Deploy. The next approver no longer waits until the messages about the one before have been sent.
- **A server on Windows, without Docker.** `server\Install-Server.cmd` in the Windows download installs the app as a server on Windows Server: it starts with
  Windows, answers HTTPS with your certificate, and is updated or removed the same way. No IIS or other program is needed.
- **"Just me" on a Windows computer.** It asked for the approval of a second person who isn't there, so one person could never deploy. No approval is asked for
  now until Settings say otherwise. The first page compares the three ways to run the app: alone, a team with a shared folder, a server.
- **Only this copy of the app may deploy.** The settings lock is now kept in every tenant of the deployment path. A copy that somebody starts on their own
  computer is refused there and says where to plan the change instead; it can't take the lock over.
- **Settings when working alone.** Roles and approval rules are not shown to one person on their own computer.
- **Rolling back new objects.** When a deployment only created objects, there is no box to tick: the page says that rolling back deletes them, and the button
  says how many.
- **Signing out.** The page now says that you are still signed in to SailPoint in this browser, with a button to end that too.
- **What the app does not move** (segments, campaign filters, password sync groups) is named when you compare, so that somebody
  creates it in SailPoint. A description longer than SailPoint takes is said in the plan.
- **Governance groups with members.** A group whose members don't exist in the target blocked the plan, and a group with other members in the sandbox stayed
  "changed" for ever. Members belong to each tenant: the group is deployed, and the target keeps its own members.
- **A team folder that goes away** is never made again as an empty folder, also when Windows still remembers it for some seconds.
- **Company proxy.** Only calls to SailPoint went through the proxy from Settings. Slack, Teams, a webhook, ServiceNow, Jira, the evidence
  stores and a pipeline's messages to the app do now too, Git trusts the extra certificate, and a proxy that is cleared in Settings is no longer used until
  the next start. An address that doesn't lead to SailPoint is not saved, because nobody could sign in to correct it.
- **Changes outside the app.** A workflow that starts from a form was reported as changed by somebody else after "Event triggers" was switched on, though nobody had
  touched it.
- **A rollback that was cut off** is shown as such ("Rollback stopped part-way") and is finished by rolling back again, also from another
  computer. Before, the deployment still read "Deployed and verified", and its own deletions were taken for somebody else's changes.
- **A team's shared folder that can't be reached.** The app says which folder is away and goes on when it is back. Before, it showed an empty
  list and began a new folder in its place. A refused rollback of a pipeline stands in the activity too.
- **Power cuts and lost lines.** Tried with hundreds of random cases: a deployment or rollback cut off anywhere ends as planned when it is
  started again. New is that an object SailPoint made before the cut is finished (a workflow switched on, a source with its schemas), that
  a second cut is no problem either, and that starting a finished deployment again writes nothing.
- **What is left of the sandbox is found.** The plan names every object that still has the address of the sandbox tenant in it, in a
  transform, a rule or a form as well, and a rule with a password in its code.
- **New screens.** A strip at the top of every page names the tenant it is about: green for the sandbox, amber for a test
  tenant, red for production. Deployments shows what waits, what is deploying, the deployment path and what needs
  attention. A deployment shows where it stands (Plan, Approve, Deploy, Verify, Close) and has its plan, its changes, the
  people affected and its evidence on four tabs. Every page works at phone width and with a keyboard, in light and dark.
- **Emails, Slack and Teams messages say what happened and what to do.** One sentence says which deployment, which tenant and what
  happened, the next line what the reader does now, a small table has the facts (what changed, who asked, who did it, why), and a
  button opens it. A deploy sends one message once it is checked, not one for the deploy and one for the checks, when both results
  of the checks are switched on under Settings, Notifications. A webhook still gets every event, with the same fields and more.
- **Deployments shows who asked for each one, and its search finds more.** By change number, title, tenant, status, whoever asked,
  approved, deployed or rolled back, and by the name of an object: each deployment that holds it is listed with what it did and when.
- **A credential can be replaced in every connected tenant,** the sandbox and each stage included. It was the first target only.
- **A comparison is faster and clearer.** Details of a source that is only in the target are no longer read, which took minutes on a big
  tenant. While it runs, and after the deployment path changed to other tenants, the old list isn't shown.
- **Fixed: a new identity profile whose priority is taken in the target** was refused ("Value of priority should be unique"). It gets the
  next free priority, and the plan says so, also when somebody takes it between the plan and the deployment. **Fixed: a new workflow whose owner SailPoint knows by another name** was refused; the owner is
  sent by its id alone then.
- **Work goes on when its page is left.** Preparing files for Git, a comparison, a plan, a search for a credential or for values and
  the checks started on a page are found again on the way back, also after the page is loaded again. What was chosen and typed on New
  deployment stays too, until the plan is made.
- **Every status says what it means,** and who has to do something: point at it, or choose it. A connector rule that SailPoint holds for
  its own approval is named in the list.
- **A read that SailPoint fails inside is tried again,** up to three times with a pause. Something that is written never is. A plan reads the
  schedules and other details of its own sources only, also when all of them are new to the target.
- **A rollback asks before it undoes somebody else's work.** When an object was changed in the tenant after the deployment, the app names it and
  waits until the person says that this change goes too.
- **The checks can be run again** after a deployment whose checks failed or were interrupted. A target that SailPoint finishes a moment later
  doesn't need a new deployment for it.
- **An answer lost on the way is found out.** If the connection breaks right after SailPoint created an object, the app looks whether
  it is there, counts it as this deployment's own and goes on; a rollback removes it. If the tenant can't be asked, the deploy pauses.
- **Approvals say how many are still missing,** and a higher number set later counts for plans approved before. Everybody who wrote a change,
  also before a colleague planned it again and for an earlier stage, is kept from approving it.
- **Export to Git takes any connected tenant** and names it, not only the one that was signed in to. It runs in the background.
- **What waits, waits together.** If an object can't be deployed yet, those that need it are named with it and left for the next deployment.
- **Freeze periods have a time zone and can be for one stage.** The same start and end is the whole day.
- **A comparison counts values the way a plan does.** Values per tenant, replaced text and a free priority of an identity profile
  are no differences any more.
- **Fixed: ids of the sandbox in the target.** Access profiles of a lifecycle state, segments, the form a request asks for and a workflow
  that approves it are named by id alone. They become the target's own, found by name, and the plan is blocked when it has none.
- **Fixed: fields of a role or an access profile that weren't written:** additional owners and access model metadata. **A general SoD policy**
  keeps its query. A role that uses an access profile that is already in the target is written without that profile in the deployment.
- **A rollback checks itself once more.** SailPoint can accept a write and keep the old value: the app writes it again, and says so if
  it still differs.
- **Fixed: a tenant that couldn't be deployed to after roles were deleted there.** SailPoint's search goes on counting them for a while, and the
  plan took that for objects it can't see. SailPoint's own list decides now.
- **A planned delete needs one approval,** also when Settings ask for none. The plan says when a new
  governance group gets no members and when the schedule of an SoD policy has to be set by hand.
- **An object SailPoint leaves out of an export isn't taken for deleted.** Its export can lack a lifecycle state that is there. The app asks
  for it by its id before it says that somebody deleted it, before a deploy stops because of it, and before a state is planned as new.
- **Fixed: a next stage the rules don't have** was planned for the first tenant instead. The pipeline stops now and says which stages there are:
  a stage is added to `policy.json` first, and deployed to from the change after it.
- **Approvers acknowledge only what they have to weigh.** How sources and triggers are written, waiting for SailPoint's rate limits and
  "SailPoint may refuse HTTP actions" are notes on the deployment now. "First use in this tenant" and "Not yet tried on a tenant" are gone from
  plans and Settings. What was run on a real tenant is listed in [TEST-RESULTS.md](TEST-RESULTS.md).
- **Fixed: a page wider than a phone** when a field name was long. Everything breaks into lines now, and text keeps its size.
- **Fixed: a new query on an existing SoD policy stopped the deploy part-way.** SailPoint refuses that change on every one of its APIs, so the plan
  says it now and names the two ways out.
- **Fixed: a workflow that a deployment switched on stayed on after the rollback.** It is on or off as the tenant had it now.
- **Fixed: some changes to a source file in Git were shown in the plan and not written.** A field, a setting or a list that the source didn't have
  before, such as the manager correlation. Whatever the plan shows is written now, and a rollback puts back a field that the deployment emptied.
- A rollback takes away a filter that the deployment gave an event trigger subscription.
- A rollback puts sources back before the identity profiles that use them.
- **Fixed: a change of an SoD policy with two lists and its owner together ended in an error inside SailPoint** and stopped the deploy part-way.
- The password policies of an existing source: SailPoint takes them only when a source is created. The rest is deployed, and the plan says what to choose by hand.
- Tags of an SoD policy are compared as SailPoint keeps them, in capitals.
- **Fixed: changes that SailPoint never makes stopped a deploy part-way.** The type of a transform, the trigger of an event trigger subscription, and
  switching on an access profile that has no entitlements: the plan says it now, with the way out. The same for another connector on an existing source,
  which SailPoint takes without a word and only half applies.
- A plan made while another deployment adds objects to the same tenant reads them again, where it asked to check the sign-in before.
- Approval comments set to "no" on a role or access profile are no difference to not set.
- Who made or last changed an SoD policy is no difference any more, and a rollback doesn't ask to set it by hand.
- **A pipeline's deployment shows as "Deploying" and "Rolling back" in the app** while the pipeline works, with who approved it there. Before, it stayed at
  "Approved, not deployed" until it was done.
- **Fixed: asked twice in Azure DevOps.** With `APPROVE_IN` set to `app`, the Approvals check of the environment
  "production" asked again. That check and the approval stages are left out then. `APPROVE_IN` and `DEPLOY` are set in the file now.
- Azure DevOps: one approval for each tenant is enough. The check on "production" is optional now; before, deploying and rolling back stopped without it.
- A connector file or logo the target already has is no longer listed as a change; the plan says it isn't sent again.
- A connector file changed in a commit is sent to the target by a pipeline also when the target has a file of that name,
  and so is one attached by hand. Before, it was left as it was.
- A new service desk integration of a kind the target doesn't list, or without the cluster SailPoint wants, is stopped in the
  plan. Before, the deploy stopped part-way.
- When the check after a deploy finds a field that isn't as planned, the message, the page and the report name it in plain
  words with SailPoint's own name next to it, for example "Management group (managementWorkgroup)". The page also
  shows what the plan had and what the tenant has. Values that may be secret are never shown.
- A service desk integration is no longer called different after a deploy because its sources have other ids in the target.
- Rules for who gets a role are no longer called different after a deploy because SailPoint adds empty fields to them.
- Emails, Slack and Teams messages, the statuses and the rollback part of the page are written again in full sentences. A rollback
  says separately which objects were set back, which deleted ones were brought back, and which created ones were deleted.
- The post-deployment verification lists its checks one by one, each passed, failed or not checked. A failed one names the object, the field,
  what was planned and what the tenant has, and says what to do. The status "Post-deployment verification failed" says in the list, on
  the page and in the message what failed, and a deployment that stopped shows what SailPoint answered.
- The plan names fields that differ but are never copied because they belong to each tenant, such as the product name of a branding.
- A lifecycle state that SailPoint's export leaves out is read from its identity profile. Before, the plan asked to plan again, which
  didn't always help.
- An object that a deployment has just created and that SailPoint's export doesn't list yet is asked for by its id before the check calls
  it missing.
- A rollback deletes a lifecycle state before the access profiles it uses; SailPoint refuses the other way round.
- A rollback empties the fields of a source that were empty before, such as its management group.
- An access profile whose entitlement has a name that other sources use too is no longer marked for review: its own source says which
  one is meant. An entitlement that its source doesn't have is stopped in the plan.
- **Send back for changes.** Besides approving and rejecting, an approver can send a deployment back and say what to change. Its
  status is "Changes requested", the reason stands in the list and on the page, and the author changes it and plans it again.
- The page of a rejected deployment no longer offers to approve it: it says who rejected it, why, and that it has to be planned again.
- Whoever requested a deployment gets the emails about it, also when their address is not in the list. Settings, Notifications
  switches that off.
- Approving planned deletes no longer asks to type the names. The page lists what is deleted and the button says it: "Approve and
  delete 3 objects". Such a deployment is still approved by itself, not together with others.
- Approvals: "Select all" no longer disappears when only one deployment is not high risk. It says what it leaves out.
- A deployment that is approved in the pipeline says so: "Waiting for approval in Azure DevOps".
- **The subscription SailPoint keeps for each workflow that an event starts is no longer listed as an object of its own.** It comes and goes with the
  workflow. On a tenant with many workflows most event trigger subscriptions were of this kind.
- The check after a deploy no longer lists what another deployment of the app wrote meanwhile as changed by somebody.
- Access profiles that are switched off, which SailPoint's export leaves out of a lifecycle state, are no difference any more, in a plan or in the check
  after a deploy.
- Whether SailPoint still has to refresh identities is no difference of an identity profile.
- **"Nothing to deploy" is a status of its own** and no longer "Needs fixing". A rollback of a deploy that stopped lists only what it wrote.
- **Fixed: differences SailPoint makes itself.** The provisioning policy and the lifecycle states it adds to new sources and identity profiles
  no longer fail the checks or stop a deployment, and connector files of a tenant without an upload history are known.
- **Files from other programs are read.** JSON with a byte-order mark, tables separated by tabs. An empty file is named as such.
- **Two stages can't use the same connection,** and a stage can't have a name the app uses itself.
- **A short commit id is explained:** Git needs all 40 characters of it.
- **Everything lines up.** The buttons for each type are an even grid on every page, and lists, search fields and tables share the same edges.
- **Long lists stay short.** Objects to choose, objects only in the target, files to export, deployments, changes of a plan
  and places of a credential come 25 to a page, with a search and a button for each type.
- **"Report a problem" can open an issue on GitHub.** The person types what happened, reads what would be posted, with names,
  addresses and secrets taken out, and posts it from their own GitHub account. The app sends nothing. The file is still there,
  and an admin can switch the GitHub button off (Settings, Deploying).
- **Fixed: one tenant under two names.** A pipeline that calls the tenant `acme.identitynow.com` and the app that calls it `acme`
  now know it is the same: two deployments of one object are held as they should be, and "Never deploy to a tenant" counts for both.
- **Fixed: a comparison of another branch** stayed on New deployment while the page named the branch from Settings, and a plan
  used the older one. The page says so now, and doesn't plan until Git is read again.
- **Less disk space.** The sealed copies of a tenant kept for a rollback are packed, also those of earlier deployments (in the background
  after the upgrade). Settings shows how much space is used and by what. The page warns below 2 GB free, and below 200 MB nothing new
  is planned or deployed; a rollback still is. An earlier version of the app can't read packed files: keep a backup before upgrading.
- **Thousands of objects in one deployment**, tried with 3,000 on a tenant with 409 sources: about a minute to plan and five to deploy.
  A step reads the schedules and other details of its own sources only, which saves minutes each time. Roles and access profiles are
  deleted 50 at a time. A rollback SailPoint makes wait goes on by itself, and long lists on a deployment come in pages.
- **What was deployed is read back and compared with the plan by default.** An admin can switch it off for new deployments
  (Settings, Checks). Settings saved earlier stay as they are.
- **Fixed: changes that were none.** An owner written with other capitals, the member counts of a governance group and a trigger
  mode SailPoint fills in no longer count as a difference.
- **Fixed: a paused deploy that stopped when it went on**, because SailPoint gives each new source details of its own, or because
  an identity profile of the same deployment had not been written yet.
- **The plan shows every value it replaces**, also in fields only a source itself holds, such as its cluster.
- **Fast with a long history.** A list of 1,000 deployments that wait took more than 20 seconds; it takes a fifth of a second.
- **Values from Excel, for many applications.** The downloaded file shows what the sandbox has in every line (the column was empty),
  and a second sheet lists each value that repeats, such as one client id in 200 workflow steps: fill it in there once. On the page
  the same is one button. Settings of how a connector works are no longer listed as if they differed between tenants.
- **Changes made outside the app** no longer list a pipeline's deployment that called the tenant by its full address, an object the
  app itself deleted, or anything deployed since the last check. The page says what counts, and when a check is old.
- **A history of changes made outside the app**, for governance and audits: what was added, changed or deleted in which tenant, between
  which checks, by whom where SailPoint's own audit names somebody, and how it ended. It is kept a year unless an admin sets another time (7 days to 7 years), and downloads for Excel.
- **A secret named in Git and not set on the server** is asked for on the deploy screen, also from a file. The app said so before
  and had no box for it.
- **A feature used for the first time in a tenant** is pointed out to the approver until a deployment with it was verified there,
  and no longer on every approval after that. Settings, Features shows where each was verified.
- **An undone credential change** says "Undone, old secret in use" instead of "Put back".
- **Approvals on one page.** Everything waiting for an approver, with its risk, what changes and who is affected; several
  can be approved or rejected together. Each is still checked and recorded on its own.
- **The same object in two deployments.** The one planned first goes first; the later one is held, with a warning from
  before it is planned until the first is deployed or withdrawn. A rollback waits for a newer deployment of the same objects.
- **A running deploy shows what it has written,** with a live log. When a tenant asks the app to slow down, the page says
  so and for how long. The page can be closed; the work goes on.
- **Settings shows one section at a time.** Unsaved changes are kept while moving between sections, and the app asks
  before leaving with some. New section: where deployments are kept.
- **Deploy from Git.** A deployment can take its objects from one commit of a repository instead of the sandbox, on the
  server or in a pipeline that plans on a pull request, takes its review as the approval and deploys on merge. Switched
  off until tried on a tenant.
- **Every option has a test.** [TEST-CASES.md](TEST-CASES.md) lists 135 cases: every page, tab, option and feature, its
  automated test, and whether it was seen on a real tenant. Writing them found the faults below.
- **Fixed: a sign-in provider change would have written the other tenant's addresses.** Everything about the identity
  provider now stays the target's own; only whether single sign-on is on is deployed. The feature was, and is, off.
- **Fixed: an empty network allow list would have opened the target.** It is refused where the target has a list.
- **Fixed: a workflow was blocked when the person who made it isn't in the target.** That is history, not a setting.
- **Shorter plans.** A person, entitlement or cluster that is missing is said once, with the reason, not three times.
- **Fixed: a new workflow started from outside stopped the whole deployment.** SailPoint switches it on only once its
  trigger has credentials in that tenant. It is now created switched off, the plan says what to do, and the rest goes on.
- **Fixed: the full configuration check** called the first object of its kind in a tenant missing, and a workflow left
  off on purpose a difference.
- **Fixed: a rollback said a field was put back when it was not.** SailPoint can answer that an empty field was saved and
  keep the old text. The app now reads such a field back and empties it in another way; after every rollback it compares
  what it changed with how it was before and names what still differs. A deployment that empties a field is checked too.
- **Fixed: the plan of a source listed changes that would not happen:** settings a file in Git does not mention, and the
  cluster where the tenant's export leaves it out. What was written was right.
- **Values for hundreds of applications.** Settings, Values per tenant has a table of every source's and workflow's
  address, account and secret, with a column for each tenant. The app finds the fields and fills in what is there. Excel,
  CSV and `<tenant>.target.properties` files can be uploaded, with a template of each. Usual names for a tenant (prod, uat,
  test, sandbox) are understood, and the app asks where one isn't clear. In Git, `config/values.csv` and the properties
  files do the same for a pipeline. Not yet tried on a tenant.
- **Secrets for many applications at once:** each is found by a name of its own per tenant; the deployer can choose one file
  with all of them, which is used for that deploy and not kept; a pipeline can pass them in one variable.
- **A new object without its own values or password** is said on the plan, and blocks the last stage of a deployment path.
  An author can ask for an exception with a reason, which needs one more approver.
- **Pipeline deployments in the app.** GitHub, GitLab, Azure DevOps and Jenkins can send their deployments to the app, where
  they are listed with the app's own. Where you choose it, they are also approved there: the pipeline waits for the approval
  and then deploys by itself. The app has no access to a pipeline. Off until you switch it on, and not yet tried on a tenant.
- **Evidence of many deployments** in one file, with a list of who asked, approved and deployed.
- **Everyone or only the people listed.** While nobody is listed under "Who can open Deployments", a server tells its
  admins that everyone who can sign in to the tenant can open the app, and whether they could approve too.
- **Replace a credential.** One token or password that many workflows and sources use: the page finds every place in one
  tenant by its address or account, somebody else approves, and the new one is typed once. A value in Parameter Storage is
  replaced once for all its workflows. A secret inside a workflow step is moved to Parameter Storage, because SailPoint
  keeps what is written into a step from outside as readable text; the move can be put back. Where a tenant has no
  Parameter Storage the app lists the steps with a link to each, and checks what is left. The page also lists workflow
  steps that hold a secret anyone can read. The new value is in no file, log or report. Not yet tried on a tenant.
- **Pipelines take every approval a policy asks for.** GitLab, Azure DevOps and Jenkins recorded one approver only, so a
  change that needed two could not be deployed there. An exception for missing values works in all four tools too: a line
  "Exception: the reason" in the commit or merge message.
- **Pipelines keep to the rules the plan was made with** in every later job. On Azure DevOps the deploy job had no copy of
  `policy.json` and ran without its deployment windows and freezes.
- **GitLab: starting by hand uses GitLab's run inputs.** New GitLab projects don't let anybody set pipeline variables, so a
  rollback could not be started.
- **Fixed: a deploy that imported objects and stopped at a later step** noted the imported ones as never written. A rollback
  left them in the tenant and called itself done. It counts them now, and the error names them.
- **"Report a problem" says what it did:** a file was saved on your computer, nothing was sent, and what to do with it. Names
  of objects, people, stages and every connected tenant are now taken out of its error messages as well.
- **A new source without a virtual appliance cluster** is said on the plan: SailPoint refuses its password.
- **Fixed: objects listed under "Never deploy to a tenant"** were left out without a word on the plan. It names them now.
- **Fixed: with the deploy method "SailPoint import API only", an object that import can't take** (a workflow, a role) was
  approved, called deployed and never written. The plan refuses it now.
- **Fixed: a rollback left settings on a source that the deployment had added.** They are taken off again.
- **Fixed: on Azure DevOps a client id kept as a secret variable** was not passed on, and the plan stopped.
- **Fixed: a pipeline could not put back a workflow that shows a form.** It looked for the form in the sandbox, which a
  pipeline that deploys from Git does not have.
- **Fixed: planning a later stage again was refused,** so an owner missing in that tenant could not be replaced there.
- **Fixed: a file of a type whose feature is off** stopped the plan with SailPoint's own error. The plan now names the
  feature. A plan that can't be made says why on the pull request, and a logo that did not change is not sent again.
- **Clearer after a deploy and a rollback:** a source that failed its connection test before and still does is named, and
  an object that is back except for a secret is called not fully put back.
- **Fixed: a good deployment from Git could be called failed by the full configuration check.** Ids that differ in every
  tenant, and what SailPoint fills in by itself (where a form is used, the name of a correlation), are no difference any
  more. A comparison shows the name of what an id points to. The command line now names the objects and fields that differ.
- **GitLab, Azure DevOps and Jenkins do what GitHub does:** they deploy from files in Git by merge, roll back, wait for
  SailPoint's allowance, and refuse an approval by anyone who wrote part of the change. All run the same steps
  (`ci/steps.sh`). On Azure DevOps the approval had no key to open the plan with; fixed.
- **Fixed: the full configuration check** called connector files and logos missing, and settings a new source comes with
  a change by somebody else.
- **Fixed: every save in Settings was also noted in the settings history as a change made outside the app** and as
  accepted. Lines of that kind written by 1.2.0 release candidates at the moment of a save can be ignored.
- **Fixed: after a rollback of an identity profile or source,** its states, change detection and classification were
  reported as deleted outside the app.
- **Fixed: fields that belong to a tenant** inside the sign-in provider and access request settings (certificate, sign-in
  addresses, fallback approver) were shown as staying as they are, but copied from the sandbox. They stay the target's now,
  and no longer show as a change or block a plan.
- **Fixed: a sign-in provider or network change couldn't be rolled back,** because the rollback asked for the deploy's
  confirmation.
- **Fixed: owners matched by alias, and entitlements matched by value,** took part in the deploy but not in the plan, so
  the plan blocked what they were for. Matches are now made when planning and shown for approval.
- **Fixed: "Plan again without it"** made a second deployment, held behind the first. It corrects the same one.
- **Fixed: held-back workflows and sources** are deployed by the same rules as in the deploy: own secrets kept, switched off first.
- **Held-back objects deployed later** are checked like the rest of the deployment, and a rollback no longer takes them for a change of somebody else.
- **A secret that is still to be entered** in a workflow is listed as such and no longer fails the check after the deploy.
- **Fixed: a connector rule written or edited in Git** was refused by SailPoint's import for having no signature. Rules from
  Git are written through SailPoint's own call for them.
- **Fixed: a source that always looked changed** after its first deploy, because SailPoint adds settings of its own to a new
  source. Settings only the target has are named as staying, and are no change.
- **A rollback also removes** native change detection and a machine classification that the deployment added.
- **Use another account.** Signing out of the app leaves you signed in to SailPoint, so the next sign-in used the same account
  without asking. The sign-in page now says so and has a button that signs out of SailPoint.
- **Fixed: schemas, provisioning policies and correlation of a source** were left behind when the source was written with
  partial updates. SailPoint keeps each behind a call of its own; they are now written with the source, and rolled back with it.
- **Fixed: a new source that an identity profile uses in the sandbox** could be refused. What SailPoint fills in for a profile
  is no longer sent.
- **A new source SailPoint refuses in one piece** is made first and given its settings after. If one is refused, the message
  names it and the unfinished source is removed.
- **Rolling back a deploy that stopped part-way** deletes only what it wrote. An object of the same name that it never got to
  is left alone and not listed as deleted.
- **Connector rules waiting for approval in SailPoint.** SailPoint now holds a rule made or changed through its API until an
  admin approves it. The deployment says so, asks again when you press Check again, and isn't called deployed, or carried on to
  the next stage, until the rule is live. A refusal is shown with who and why.
- **Fixed: a logo or connector file** was not sent again after its branding or source had been deleted and made anew.
- **Fixed: schedules, machine classifications and password policies from Git** looked changed after they were deployed.
- **A deploy that waits for a limit goes on where it stopped.** Each connector file counts by itself, so a file that went up is
  not sent again, and the deployment says how far it is. Resuming no longer takes files, deletes or a connector rule that
  waits for approval in SailPoint for something that disappeared.
  A deploy whose time has come while something else is written to the tenant goes on after that, instead of staying paused.
- **Source schedules** are changed the way SailPoint takes it (it refuses a replacement). Every call the app makes is now
  compared with SailPoint's own SDK before a release.
- **Configuration Hub on a tenant without the licence for scheduled actions:** the deploy says so at once and goes on with a
  draft prepared by hand, instead of failing.
- **Approvals:** a deployment that deletes something has an Open to approve button instead of a box that can't be ticked.
- **Never export and Never deploy** take a * for any text, such as TRANSFORM::Test*. Before, it was accepted and did nothing.
- **Rolling back connector files:** with "Also delete", files a deployment put on a source are taken off it again, and a later plan sends them again. A file
  that replaced one of the same name can't be put back; the rollback says so. Before, nothing was said.
- A deploy stopped because the target changed since the plan names the fields that changed.
- No reminder that a deploy is paused while it goes on by itself at a time already set.
- **Changes made outside the app:** settings SailPoint adds to a source by itself, a new source's own change detection and classification, and
  connector files this app sent are no longer listed as changes, and no longer stop a deploy.
- **Many people behind one address,** as in an office, no longer share one allowance of requests to the app: people who are signed in are counted one by
  one.
- **What the app says is what is so.** Every status and result was checked against what is really in the tenant, and these were wrong or unclear:
  - Rolling back a connector rule SailPoint still holds said it couldn't delete it, once per rule. The rule never was live: the page says that in one
    line, with what to do, and Check again clears it once the request is rejected.
  - Rolling back a changed connector rule said it was put back while SailPoint still held the change, or held the earlier version for an approval of its
    own. The page now says which version is live and what is open.
  - A rollback said "Everything put back" though a replaced secret, logo, connector file or connector version can't be put back. Each is named now, with
    what to do.
  - Objects a deployment added, left there because the rollback wasn't asked to delete them, were shown as if a delete had failed.
  - A planned delete was counted as something new on Deployments, in the report and in messages.
  - With the full configuration check on, a rule that waits for SailPoint's approval failed the verification, and could roll the deployment back.
  - A waiting rollback said that nothing was changed. A held-back object said that everything else was deployed, also when it wasn't yet.
  - A connector file of the same name was called the same file, though the app hadn't sent it and can't know.
- **Messages name objects in words,** such as Transform Email Lower instead of TRANSFORM::Email Lower: on the pages, by email and in chat. Files, the change
  report and the command line keep the exact form. The message about outside changes says that SailPoint can have made them too.
- **Fixed: a source SailPoint refused left an empty one behind.** SailPoint can answer a new source with an error and keep a source without a name or
  owner. The app now removes it right away, only if it wasn't there before its own call, or says its id if SailPoint won't delete it.
- **Configuration Hub:** a rollback that waits for a draft says so on the page, as a deploy does. The app frees a place among the tenant's 10 uploads by
  removing the oldest of its own, and an upload nothing came of is removed.
- Times in waiting messages name their time zone.
- **SailPoint's limits, all twelve in view.** Settings, SailPoint platform lists every call SailPoint limits per tenant, as published
  on December 15, 2026, with what is used of it now. A plan that needs more than fits says how long it will wait. Imports with
  connector rules count against their own limit, and an older address of a call counts with the current one.
- **Fixed: a plan with nothing wrong could need fixing.** What a deployment leaves as the target has it, such as fields only the
  target has or a list that holds a secret, counted as a warning and blocked the approval. It is information now, under
  Pre-deploy checks. A warning that does block is shown in full, and the list and the page give one status.
- **A new source with a secret on a cluster that doesn't work** is blocked in the plan: SailPoint refuses its secrets.
- **Virtual appliance clusters:** a plan says when the cluster of a new source has no working appliance, and lists the working
  ones first when the source's own cluster isn't in the tenant.
- **A new branding with a sender address the tenant has not verified** is created without that address, and says so.
- **Tenant changes** no longer list the states SailPoint adds to an identity profile the app deployed.
- **Lifecycle states go by their identity profile as well**, as in "Employees / Active". Most profiles have a state called
  Active, and until now a plan with one of those was refused. The name alone still works in a pipeline when only one profile has it.
- **Fixed: tenant changes** (drift) reported every object of a kind that a newly switched-on feature had started to read. A
  newly watched kind starts from how it is now, and the list says how many more there are than it shows.
- **Fixed: a password policy** always looked changed, because it lists the ids of the sources that use it. Which sources use it
  stays as set in the target.
- **Evidence settings** say where the storage keys go, with a button to Connections.
- **Fixed:** a schedule a deployment added is deleted by its rollback; a notification template keeps its own name; its
  delete can be approved on the command line; admins who aren't authors see the remembered owners; "Plan again" keeps a
  finished connector from Git; remembering one owner no longer remembers the others.
- **A saved template can be deleted** on New deployment.
- **A placeholder written wrongly blocks the plan.** Small letters, a space or a dash in the name, a missing percent sign, an unknown
  word after the colon, a placeholder inside a value, or one in the name of an object: the plan names the object, the field and what
  is wrong. Before, only a correctly written one without a value was noticed, and the others would have reached the tenant as text.
- **A ServiceNow integration from Git finds its source also in the list of catalog items.** Files written at different times can
  name one source by two ids. That list, which is kept by the id, now gets the right one too; SailPoint refused it before.
- **What happened names who got a message.** Under "Notified" stands each way it was sent, the addresses of an email, and the reason when
  one could not be sent. Before, a message that failed looked like one that arrived.
- **A refused change names the field.** SailPoint often answers "its content is semantically invalid" and no more. The app then sends the
  fields one at a time and says which one was refused and with which value. A rollback puts back the others.
- **Fixed: an empty custom SaaS connector left behind.** SailPoint checks the .zip of a new connector only after the connector was made.
  When it refuses the file, the empty connector is deleted again.
- **Sources on SaaS connectors.** A custom SaaS connector has another id in every tenant. A source that uses one is now made with the
  connector of that name in the target, never with the sandbox's id. The plan says when the target lacks the connector, or when SailPoint
  lists it as not licensed there. SailPoint's own cloud cluster is no longer asked for as if it were a virtual appliance cluster.
- **Versions of a custom SaaS connector.** After an upload the app makes sure that the new version is the one in use, which an upload alone
  doesn't always do. A rollback makes the version before it the one in use again.
- **Workflows stay on or off as they are in the target.** A deployment that changes a workflow no longer switches it on or off on the way.
  The plan says where the tenants differ, and New deployment has the choice: stay as there, on or off as here, or leave all of them off.
- **A team on laptops: clocks and sleep.** Whether a step was left behind is judged by the clock of the shared folder, never by that of
  another laptop. A laptop that slept while another one took over writes nothing more, to the tenant or to the records.
- **Data of a newer version is refused.** An older version doesn't start on data a newer one has written, and says where the copy from
  before that update is. The first start of a newer version makes that copy.
- **Two laptops, one shared folder.** After an update, update every computer that uses the folder. Version 1.1 doesn't know this check.
- **Who a change affects.** The plan counts the people a changed role, access profile or identity profile touches, and shows for up to 40 people
  chosen at random which values and lifecycle state would change.
- **Approvals of somebody who has left.** Approvers are looked up again when the deploy starts. The approval of a person who is
  no longer active doesn't count any more, and the deploy waits for another.
- **Renamed objects.** A new object that looks like an existing one with another name, other capitals or other accents gets a caution, so a rename
  doesn't end in two objects.
- **Fields this version doesn't know** are passed on to SailPoint. The deployment says which of them SailPoint didn't take.
- **Secrets in plain text.** A plan warns when a value in Git looks like a password, key or token that somebody typed instead of a placeholder.
- **Removed from Git.** A plan from Git lists objects that were in the repository and no longer are. They stay in the tenant until somebody plans a delete.
- **Your own checks after a deploy.** Settings has a list of web addresses and SailPoint searches with the result they should have. Each is tried three
  times. When one fails, the deployment fails, and is rolled back if automatic rollback is on.
- **Deploy rights by kind of object.** Settings can limit who may deploy which kinds of objects, for example roles for one group and sources for another.
- **Tickets.** The evidence can be attached to the ServiceNow or Jira ticket, and the ticket closed, when a deployment has been verified.
- **Backup before every deploy** and **how long to keep** copies and finished deployments are settings now. What a rollback needs is never deleted.
- **A full disk is said as such,** and leaves no half-written file.
- **Evidence from a laptop** says that its records are not tamper-proof, because whoever owns the computer can change files there.
- **When a token ends.** Settings, Connections shows for every SailPoint connection the token or client in use, its owner, when it ends and when it
  was last used. Admins are told 30, 14, 7 and 1 days before, in the app, by message and in the log of a pipeline. A plan is blocked when the token
  ends before the deploy window does. A connection that SailPoint refuses in the middle of a deploy or a rollback says what to do, and the step goes on afterwards.
- **The sign-in page says what is wrong** when the secret of its client was changed, or when the address of the app is missing among its redirect addresses.
- **An own web address for the tenant.** The app doesn't guess the API address from it any more. The server takes it as `API_URL`.
- **A lost answer never makes two objects.** When the connection breaks while SailPoint creates something, the request isn't sent a second time.
  The deploy stops, looks in the tenant when it goes on, and takes over what is there.
- **Numbers with 16 digits and more** reach the target unchanged. They were rounded before.
- **Line ends of Windows** in a rule or a workflow are no change. The export to Git adds a `.gitattributes` file, so Git doesn't change them.
- **Secrets inside a longer text,** such as the body of a request to sign in somewhere, are found, not shown on any page or report, and taken out of an export to Git.
- **Two servers on one data folder** are refused with the reason. Laptops that share a folder on purpose take turns, as before.
- **Approvers are checked again** when the deploy starts, also whether they are still among the approvers.
- **Owners** are matched by alias, then by email address, then by employee number, when that is switched on. Several people of one name block the plan until somebody chooses.
- **An identity profile that fills an identity attribute the target lacks** is blocked, with the name of the attribute.
- **Identity profiles can need more care:** one approval more than usual, and only in a deploy window (Settings, People and approvals).
- **Custom SaaS connectors.** The plan names the sources that use the connector, and your own tags on it stay where they are.
- **Compare.** A new page compares any two connected tenants, with a file for Excel, and lists the earlier versions of one object. An earlier version can
  be planned again like any other change.
- **Change request for the board.** Each deployment has a PDF with what changes, who is affected, the risk, the checks, the way back and the approvals.
- **Good practice.** Nine checks a reviewer would make, and rules for names, each switched on by itself under Settings. They give cautions and stop nothing.
- **Security log.** Who planned, approved, deployed and changed settings can be sent to Splunk, Microsoft Sentinel or a syslog server. The records are chained,
  so one that is missing or changed shows.
- **Values per tenant do more.** A value can stand inside longer text, be a number, true or false or a whole list, be meant
  for one object only, or replace whatever the sandbox has at a place. A workflow secret already entered in the target can
  be given as a value too. The Settings page shows an example of each.
- **More kept in Git.** Connector files, finished custom connectors and a logo per tenant deploy from the repository, a
  connector rule's code has a file of its own, and chosen objects can be kept out of every export. `iscdm build` writes
  what one tenant would get, without contacting it.
- **Settings menu.** Its groups open and close, one at a time, and "Find a setting" looks through all sections by name.
- **Fixed: a web link as evidence folder** was accepted, and the copy went to a folder of that name on the server while the
  app reported success. It is refused now, with what to use instead.
- **Deployments from one place only.** Settings, Git can limit deployments to the sandbox, to Git or to the pipeline.
  A pipeline follows the same setting: the app leaves a marker for it in the target tenant.
- **Fixed: the header on one row** at every zoom level, also with a long name.
- **Fixed: a new identity profile together with its new source,** with "Sources: partial updates" on, was reported by the
  import check as pointing to nothing.
- **Fixed: pipelines with separate machines for plan and deploy** couldn't open the plan's sealed files. The templates now
  give every job the same key.
- **Fixed: identity profiles shown as changed** right after a deploy, when the only difference was the id of the same source.
- **Simpler settings.** The three presets are now one question, "How strict should approvals be?", under People and
  approvals. It changes the approval rules only and no longer switches features or the deploy route. Features are in
  groups, in plainer words, and Settings lists each unsaved change with its old and new value.
- **Secrets by name.** Files in Git hold `${secret:NAME}`; the deploy reads the value from `ISCDM_SECRET_NAME` and stops
  before writing anything when it isn't set. Replacing a secret the target already has is a choice of its own, switched off.
- **Export to Git** can push to a repository set under Connections, with no working copy on the server. Its files now hold
  all a deploy needs. Export again before deploying from files an earlier version wrote.
- **What is switched off stands out.** A page or a settings section whose feature is off says so in light red and opens
  the switch, and each feature is marked On in green or Off in red.
- **Sign-in.** Two buttons, single sign-on or user name and password, both on SailPoint's own pages. SailPoint's tokens
  stay on the server, and the browser holds a session number that scripts can't read. A link to a deployment opens it
  after signing in. Being signed out while a page is open is said on the page, without losing what was typed.
- **People who may only look** see the deployments and nothing else: no Settings, Export to Git or New deployment.
- **Export to Git** can be downloaded as a zip, and marks each file new, changed or the same against the Git folder.
- **Smaller and simpler to install.** The first start from the source takes a few minutes, with Node.js alone.
- **Signed Windows edition.** Each release starts the zip on a Windows machine and checks the signature there.
- **Node.js 22.** The image, the Windows edition and the pipeline templates use it; Node.js 20 no longer gets fixes.
- **Fixed: objects that share a name.** Lifecycle states of the same name in several identity profiles were taken for one
  another, so a plan could compare with, or change, the state of the wrong profile. They can no longer be chosen, and a
  plan that holds one is blocked with the reason.
- **Fixed: a new identity profile right after a large deploy.** SailPoint refuses it while it works through identities. The
  deploy now waits and tries again. If a profile is held back, its lifecycle states are held back with it and the rest
  is deployed; before, the deploy stopped part-way.
- **Fixed: ids in exported files.** Ids inside a form's fields were left out of the files, which broke the form. Only ids of
  tenant objects are left out now.
- **A page left open during an upgrade** loads the new version at the next click instead of doing nothing.
- **Fixed: "left for a later deployment"** was not kept with a plan made on the team server.

Changed:

- There is no separate desktop program any more; the signed Windows edition takes its place. The README says how to
  carry on with a desktop app's data. The "Open in the app" links and their page went with it.
- The sample deployments are gone. Until signing in is set up, the app shows how to do that.
- `JWT_SECRET` and `SESSION_SECRET` are no longer used.

This version's own web server and screens have been run on two real tenants; see [TEST-RESULTS.md](TEST-RESULTS.md).
Not yet tried on a tenant: Git as the source inside the app, and secrets from variables. The Windows zip has not been used with a tenant from a person's own computer. See
[SUPPORTED.md](../SUPPORTED.md) and the list under version 1.1.0 below.

## Version 1.1.0

### Fixed after the first install from a published release

Found by installing the pre-release on a new server from the README alone and running it against two tenants.

- Team server: "Try the deletes again" after a rollback did nothing (the server had no address for it).
- Team server: the button in an email, Slack or Teams message opened the desktop app's address on the reader's own
  computer. It now opens the server's address (`WEBSITE_URL`), with no setting needed.
- Team server: a link opened Home, both after signing in and for someone already signed in. It now opens the
  page the link asked for.
- Rollback: a lifecycle state added by a deployment could not be deleted ("the export does not say which identity
  profile it belongs to"). It is now found through its identity profile.
- Rollback: an identity profile made moments ago was refused while SailPoint was still processing it, and its
  source was refused as still in use straight after the profile was deleted. Both deletes are tried again for a
  short while.
- A deployment that was still writing showed as "Deploy stopped part-way" in the list. It shows "Deploying".
- Email: with no addresses and no approver group, the activity said the email was sent. It now says there was
  nobody to send to.
- Team server: a second sign-in button, "Sign in with a user name and password", for tenants that send everyone
  to single sign-on.
- Compare: objects deployed with an owner chosen in the target showed as changed straight afterwards, and a field
  left out on one side and empty on the other counted as a difference. Neither does now.
- Clean install on a new Windows computer, from the README alone: the quick start now signs in before the demo
  (the desktop app shows Deployments only once connected), describes the first screen, and says where the app
  keeps its data and what uninstalling leaves. A release has one checksum file, and a pre-release shows its
  full version in the installer.
- New download for Windows, `ISC-Deployment-Manager-windows-signed.zip`: the team server started on one
  computer by an unchanged, signed `node.exe` and used in the browser, for computers that refuse unsigned
  programs. Not yet tried on a Windows computer. The team server is the main product; the desktop app is
  optional and not code-signed.
- Someone who may not open Deployments no longer sees its Settings, Export and Report a problem buttons.
- A link to a deployment that isn't in this app's list said "Not found". It now says where the deployment may be.
- The empty Deployments page told people to run a command. It now points to New deployment.
- README: installing the team server from the published image, the sign-in client's scope and grant types, HTTPS,
  upgrading, and signing in where the tenant sends everyone to single sign-on.
- The release workflow can be started by hand, the container image builds, and the kit patch applies on Windows
  checkouts.

### Not yet tried on a real tenant

Everything in this list is built and covered by the automated tests against simulated tenants, but has not been
run on a real tenant or a real service. Each is switched off until an admin switches it on, where it has a switch.

| Area | Not yet tried |
|---|---|
| Object types deployed | Identity attributes and SoD policies have been planned on a real tenant but deployed only against simulated tenants (roles, identity profiles, governance groups and lifecycle states have now been deployed and rolled back on one). Cloud rules are found and reported, never installed |
| Object types | Password instructions (needs custom instructions switched on in both tenants); workflow parameters on deploy (needs a stored parameter of the same name in both tenants); machine identity classification; sign-in provider and network settings |
| Access to the app | The newer-release notice |
| Services | ServiceNow change tickets, evidence to Amazon S3 |
| Teams | Several computers sharing one data folder; roles from real governance groups with different people |
| Installing | The signed edition for Windows (`...-windows-signed.zip`) on a Windows computer; the Windows desktop app on a fresh computer and its upgrade with data (the team server has been installed and upgraded on a new server); the `iscdm://` link |
| Platforms | macOS and Linux desktop builds are experimental: they are built by the release workflow and have not been run. Windows is the tested platform |
| Size | Tenants with thousands of objects and identities: the largest real plan so far had 272 new objects, and the largest compare about 1,000 objects |

What has been run on a real tenant pair is listed, step by step, in [TEST-RESULTS.md](TEST-RESULTS.md).


New, and switched off until an admin switches each on under Settings › Features. The list above
says which were not yet tried on a tenant.

- Sources with secrets: partial updates only, secrets never sent, read back after every write, entries in lists
  matched by an identifying field; new secrets typed on the deploy screen or read from an environment variable.
- The Secret safety check, run by an admin on the sandbox, decides per connector type whether SailPoint's import
  may be used for sources.
- Workflows with secrets: switched off for the update and back on, the target's own secret references kept,
  parameters found by name, launchers for new interactive workflows.
- Event trigger subscriptions and service desk integrations: partial updates only, secrets never sent.
- Tenant settings field by field, with the network allow list and sign-in provider checks.
- Source schedules, attribute sync, native change detection and machine classification.
- Connector files and custom connector packages, attached by hand, with their checksums in the plan.
- Planned deletes of transforms, connector rules, workflows, forms, notification templates and password
  instructions.
- Values per tenant, Never deploy to a tenant, and Export to Git.
- Choose owners in the target: when a sandbox owner isn't in the target, the plan offers a search of the target's
  people, or the person the app signs in as as a stand-in owner. Admins can remember the choice for a tenant
  (listed under Settings › Owners in each tenant). The plan is approved again with the new owner.
- Each plan shows its deploy order and how each object is written.
- A source written through its own API is checked for its virtual appliance cluster at plan time (exports can
  leave the cluster out), and values per tenant are filled in on the copy that is written, so a cluster name can be
  given a value for each tenant.
- Planning a deployment again keeps the connector files attached to the earlier plan.
- When SailPoint refuses a source update, the message names the fields that were sent.
- A custom SaaS connector the target doesn't have is created there before its version is uploaded, and a rollback that deletes what was added removes it. The plan says which will happen.
- A rules file loaded into the data folder now also changes the paths and request headers of every call, not only how answers are read.
- An edited rules file in the data folder is read again on the next call; the app no longer needs a restart.
- Password instructions are read one page at a time (SailPoint has no list call for them), with the page ids in the rules file, and send the experimental header SailPoint asks for.
- A rollback that deletes what was added now finds added password instructions, branding and service desk integrations through their own APIs. Before, they were missing from the export and reported as already gone.
- A rollback deletes an added service desk integration before the source it manages. Before, the source delete was refused as still in use.
- After a rollback, "Try the deletes again" removes what is still left of the objects the deployment added, for example once whatever used them is gone. Only objects that deployment added, and only after a deployer confirms.
- When an entitlement matched by source, attribute and value isn't found, the plan says which value it looked for.
- A new interactive workflow's trigger filter is pointed at the new workflow. Before, it still named the sandbox workflow, so its launcher could not start it.
- A workflow step that shows a form names it by id. The plan now finds that form: it blocks when the target lacks it and it isn't in the deployment, and the deploy uses the target's id for it.
- A new workflow is all or nothing: when a later step fails (pointing its trigger, its launcher, switching it on), the workflow and its launcher are deleted again. Before, they stayed in the target and the deployment said nothing was written.
- Launchers the deploy creates are recorded, and a rollback that deletes what was added removes them first.
- A deploy that failed part-way can be rolled back, including deleting what it added.
- When a rollback deletes a workflow the deployment added, launchers that start it are deleted first, recorded or not.
- Updating an existing workflow points its trigger at the target's own workflow, not the sandbox one.
- A workflow is switched off before it is deleted (rollback, Try the deletes again, planned deletes): SailPoint refuses to delete one that is on.
- A source's attribute sync with no attributes is nothing set: it is no longer listed as a change or written (SailPoint refuses to save one).
- A rollback counts a source's settings (schedules, attribute sync, change detection, classification) as deleted with their source, instead of listing them to delete by hand.
- Export to Git: a very short sandbox value (such as a one-character delimiter) is only reported where a field of its own object types equals it, not inside every text that happens to contain it.
- Aggregation bookmarks (any ...DeltaToken setting) are left out of Git files and never sent in a source update, whatever the connector names them.
- The desktop app renews the signed-in person's token before a deployment action when it has expired. Before, the Deployments pages said "Sign in first" about 12 minutes after connecting.
- A deploy stopped by the app closing or the computer switching off can be continued with Deploy. Before, Deploy refused, taking the deploy's own writes for changes made by someone else, and an object created without an answer wasn't in its record.
- Raw tenant exports (bundle, rollback point, comparison, drift baselines) are encrypted on disk with the data folder's key, and files from older versions are encrypted at the next start. Evidence copies are readable with credentials blanked. A credential typed into a workflow step is a plan caution of its own; a step referring to another step's output is no longer listed as a secret to set again.
- Large plans: owners and entitlements are looked up 40 to a search instead of one each, and impact counts stop at "Most searches in one plan" (Settings, 60 by default) and list what wasn't counted. Found on a real tenant, which refused a 217-object plan after 81 searches.
- A plan stopped by a rate limit says so on the New deployment page (it showed "Not found") and starts again by itself. Any step starts again by itself at most 3 times in a row.
- A deploy, rollback or delete that waits for a rate limit starts again by itself at the time shown, while the app is open (Settings › Limits and links, "Start again by itself after a wait", on by default). The page follows it when it starts.
- The waiting message goes away once the step starts again. Before, it stayed on the page while the deploy ran.
- When Settings keep the app to a lower allowance than SailPoint's, the waiting message says so and gives SailPoint's number too. Before, it called the lower number SailPoint's.
- "How it is deployed" shows the route the deploy really takes: with Configuration Hub, one upload and one deploy for the whole bundle, then what goes through its own API. Before, it showed the steps of the default route whatever the setting.
- Verification counts a source the deploy created or changed that can't connect afterwards. Before, only a source that worked before the deploy was counted, so a new source that failed its connection test still showed "Deployed and verified". A new source whose secrets were left to enter in SailPoint is listed as waiting for them instead.
- Planning a deployment again keeps it in the list and on its page while the new plan runs, waits for a rate limit or fails. The earlier plan is shown, marked "Being planned again" or "Planning again failed", and can't be approved or deployed. Before, the deployment showed "Not found" until the new plan was done, and for good if it failed. A plan waiting for a rate limit now shows the wait on the deployment's page.
- Messages can carry "Open in the app" and "Open in the browser" buttons (Settings › Limits and links). "Open in the app" opens the desktop app at the deployment; with the optional link page (docs/open.html on a static host such as GitHub Pages) it also starts a closed app. A localhost web address no longer goes into messages, where it only opened on one computer.
- First deployment to a tenant: a plan that needs fixing sorts its blockers by what unlocks them (people and entitlements that exist after an aggregation, connector files to attach, features switched off, other objects) and says how many objects are ready now. "Plan the ready objects now" plans those alone under the same ticket; "Use a stand-in for all missing owners" does in one step what the owner picker does one owner at a time. Each group lists its objects. The objects taken out are kept with the deployment as "left for a later deployment", by what they wait for, with a button to plan them as the next one.
- When SailPoint fails an import because it refuses one object, the rest still go in. The app reads what did land, imports the remainder again in halves until the refused objects stand alone (at most 16 more import jobs), and holds those back with SailPoint's reason; "Deploy held-back objects" imports them again later. Before, one refused connector rule failed the whole deploy. If nothing at all went in, the deploy fails with nothing to roll back.
- A link that switches the page from one deployment to another clears what was typed or opened for the first one (secrets typed for a deploy, the comment, the rollback and withdraw boxes, the owner search). Before, a withdraw reason typed for one deployment was still in the box on the next.
- "Deploy held-back objects" says what happened when SailPoint refuses the objects again: each one shows "Tried again" with the time, and the activity reads "Held-back objects tried again (still refused)". Before, the page looked the same as before the click and the activity said the objects were deployed.
- A rollback with "also delete what this deployment added" lists and counts only objects the deploy wrote. Before, objects still held back (never written) were listed and counted as deleted.
- Two deployments are never written to the same tenant at once. A deploy, rollback, held-back deploy or delete started while another is writing to that tenant is refused with a message to wait. Before, only steps of the same deployment were kept apart.
- Files of a deployment are written under another name first and then renamed, so the app or the computer stopping part-way never leaves half a file. An activity line cut short the same way is left out instead of making the deployment unreadable.
- Settings > Limits and links, "Earlier plans kept in full" (3 by default): each "Plan again" keeps the plan before it with its copies of both tenants. Older plans than this number keep their plan, approvals and report and lose the copies, which take most of the disk space.
- The app stopping while an import is under way (closed, or the computer switched off) no longer leaves the deployment showing "Approved, not deployed". It shows "Deploy stopped part-way"; Deploy carries on, taking the objects that already reached the target as its own, and a rollback removes them. Before, a later Deploy could be refused because those objects "exist now", with nothing recorded to roll back.
- A link to another deployment opens it even while a step of the deployment on screen is running. The step carries on; the page stops following it. Before, the page stayed where it was until the step ended.
- New, switched off until tried on a tenant: deprecation notes on the plan (Settings > Features). Lists workflow steps and triggers the target's workflow library marks as deprecated, SailPoint API paths being retired that workflows, rules or other objects call, and retired calls the app made itself. Information only; it never stops a deployment. Patterns and dates are in the rules file.
- The app now reads SailPoint's documented `X-Deprecated: true` response header (before, only `Deprecation` and `Sunset`), and records when a tenant answers only on an older path.
- A local copy of the rules file made before an update now gets the paths and sections the update added from the bundled file; what the local copy sets is kept. Before, the local copy replaced the bundled file whole, so a feature added by an update could find no path for its calls.
- A plan to update a service desk integration no longer lists changes that aren't real: the ids of its sources inside its settings are compared with the target's ids, and a group of fields that is unset on both tenants but written differently (null on one, its fields all null on the other) counts as the same. The update no longer writes such a field either.
- Deprecation notes: only the version of a workflow action a step uses counts (the workflow library lists old versions of current actions as deprecated), a far-off placeholder date is not shown as a date, and the notes are one line per object and kind, naming the steps.
- Change tickets: a deploy the ticket stops (not approved, not found, or the ticket system not reachable) is now recorded in the activity with the reason, and each note posted to the ticket is recorded too. Before, only a failed note was recorded.
- Experimental API header added for password policies, launchers, parameters, machine classification, notification templates, branding, access request settings and service desk integrations.
- Settings > People and approvals, "Who can open Deployments": empty means anyone signed in, as before. With people or governance groups listed, only they, anyone named in another role, and admins can open Deployments; others are refused on every screen and request. "Tenant admins need to be listed too" keeps out SailPoint tenant admins who aren't listed. Settings that would shut out the admin saving them are refused.
- Every activity entry and settings change made in the desktop app or on the command line also records the computer and the account signed in to it, shown beside the person in the activity. The web server leaves it out.
- A settings file that can't be read stops the app with a message naming the file and the copy from before the last save, instead of a general error. A deployment whose plan file is damaged no longer hides the list of the others; opening it says which file is damaged.
- New: presets under Settings > Features (Simple, Team with approvals, Regulated). A preset fills in the approval rules and a set of features for review before saving; none switches on a feature still marked "Not yet tried on a tenant". The single switches are under Advanced.
- New: a Getting started panel on the Deployments page, with the steps from connecting the tenants to a first plan, each ticked off when done.
- New: "Try with demo data" (desktop app; taken out again in version 1.2): four sample deployments from made-up tenants, kept apart from real data.
- New: "Export evidence (zip)" on a deployment: every file with the manifest of SHA-256 hashes, credentials blanked.
- New: "Report a problem": a file to attach to an issue, with versions, which settings are set, counts and error messages; names, addresses, ids and quoted text are taken out.
- New: a notice when a newer release exists (version number read from GitHub at most twice a day; Settings > Deploy switches it off). Inactive until the rules file names the repository.
- A deployment's page shows when its rollback point was taken and what a rollback can't undo (an uploaded connector file).
- The desktop app says it is single-user; the README recommends the team server for teams and has a quick start, a least-privilege guide, editions, and how to back up.
- Release workflow: one SHA256SUMS.txt for every release file, and the team server published as a container image with a build record.
- New: read-only mode (Settings > Deploy). Plan, impact and drift only: deploy, roll back and deletes are refused for everyone and the screens show "Read-only", so connections with read rights are enough. Plans made in this mode leave out source connection tests and SailPoint's import preview, and say so.
- New: the activity entries of a deployment are chained (each carries the SHA-256 of the one before). A line changed, removed or added outside the app is reported on the deployment's page. Records from earlier versions are left as they are.
- New page [SUPPORTED.md](../SUPPORTED.md): each object type and feature with its status (tested, planned only, untested, not built).
- New: "Only this copy of the app may deploy" (Settings > People and approvals, off until a SailPoint tenant admin switches it on). The fingerprint of the saved settings is kept in the target tenant in a transform of the app's own; a settings file changed outside the app then stops planning, approving and deploying until it is put back or a tenant admin saves again. Only a tenant admin can change locked settings or remove the lock. The transform is left out of compares, plans and drift checks.
- A settings file edited outside the app is noticed: the Deployments page shows a warning to everyone until an admin checks Settings and saves, and the settings history records when it was noticed and who accepted it. The README says what this can and can't protect, and how to keep the rules where users can't edit them.
- An activity entry's time, event and person can no longer be replaced by a detail of the same name.
- A workflow in the repository (test.yml) builds and tests every push and pull request on Linux and Windows.
- Closing the desktop app while a step is running now asks first ("Keep the app open" or "Close anyway"), naming the deployment and the step. If it is closed anyway, the deployment's activity records "App closed while a step was running" with the person signed in, the step, who started it and the computer.
- A link to a deployment now puts the app's window on top of whatever is in front (it stays on top for up to 8 seconds or until it has the keyboard). Windows does not let a program take the keyboard from the one in use, so a click in the window may still be needed. Each link is noted in links.log in the data folder.
- A new branding is created with its product name and the other fields that an update leaves alone. Before, SailPoint refused the create ("Required field productName was missing or empty").
- Notification templates: the description is no longer compared or sent, because SailPoint does not keep it from a save (rules file, never_copy). A local rules copy gets new never_copy entries from the bundled file.
- Password instructions are read from the field SailPoint documents (pageContent). Not tried on a tenant: it needs custom instructions switched on in both tenants.
- A source's connection error that is an HTML error page is shown as its text.
- Run on a tenant on Dec 25 and no longer marked "Not yet tried" on that laptop: tenant settings (Session), access request settings, notification templates, entitlement matching, source schedules, attribute sync, native change detection and trigger subscriptions. The file in the repository still lists none as tried.

Changed: while these features are off, a plan that would deploy a workflow that uses a secret, a source with a
secret inside a list, or an event trigger subscription with HTTP basic or bearer authentication is stopped with a
blocker. Version 1.0.0 could lose the secret in these cases.
