# Trying the new features on a partner tenant

Version 1.1.0 ships every new feature switched off and marked "Not yet tried on a tenant". This is the order to
try them in: steps that only read come first, then writes that are easy to undo, then the ones that touch
secrets. Use a sandbox and a partner or test tenant, never production.

Ground rules for every step:

- Sign in to the tenant with your username and password, not single sign-on, so you can always get back in.
- Use objects made for the test, named `acme-test-...`, in both tenants.
- Don't run several plans or deploys at once to see what SailPoint's rate limits do. The app keeps to the limits
  by itself; one deploy at a time is enough.
- After each step, open the change report and check its "How it is deployed" and "Secrets" sections.
- When a feature has passed, add its id to `features_tried.ids` in a copy of `rules/platform-rules.json` and put
  that copy in the data folder (see "What SailPoint's answers teach the app" in the README). It then stops being
  marked "Not yet tried on a tenant". The ids are in `src/extras.ts` and in the rules file's own note.

## Part 1: nothing is written

1. **Install and look.** Install 1.1.0. Under Settings, Features, every switch is off and marked "Not yet tried on
   a tenant". Plan and deploy one ordinary change you have deployed with 1.0.0 before (a transform) and check it
   works the same.
2. **The new blockers.** With every feature still off, plan (don't deploy):
   - an Active Directory source whose description you changed in the sandbox;
   - a workflow that uses a secret;
   - an event trigger subscription that uses HTTP basic authentication.

   Each plan is marked Needs fixing, with a line that says which feature is off. Withdraw them.
3. **Scopes.** Plan anything with the target's API client. If its scopes are narrower than "all", the plan's
   visibility check lists any new type it can't change. Compare with "Access needed" in the README.
4. **Values per tenant.** Switch on "Values per tenant". Add one, for example `LDAP_HOST` for
   `$.connectorAttributes.host` on sources, with a value for the sandbox and the target. Plan a test source that
   uses it. The plan's "Values for ..." table shows the target's value. Remove the target's value and plan again:
   Needs fixing. Withdraw both.
5. **Never deploy to a tenant.** Add a test workflow under "Never deploy to a tenant" for the target. Plan it with
   another object: the plan leaves it out and says so.
6. **Export to Git, no push.** Switch on "Export to Git", set the folder to an empty folder, push off. Prepare the
   files from the sandbox: secret fields are empty, values per tenant show as `%%NAME%%`. Save, and look at the
   files.
7. **Tenant settings, plan only.** Switch on "Session, lockout, password and public identity settings" and "Network
   allow list", and set this computer's address under Features. Plan the network settings: the plan shows each
   field before and after, and the address it checked. Don't deploy the network settings unless the target's
   allow list is off and you have a second way in. Withdraw.

## Part 2: writes that are easy to undo

8. **Export to Git with push.** Use a throwaway repository. Turn push on, prepare the files, confirm the remote
   shown, save. A new branch appears; the default branch is unchanged. A pull request (GitHub with its command
   line installed, or GitLab) or a link to open one is shown.
9. **A tenant setting.** Change one harmless field in the sandbox, for example a password instruction text or a
   branding name. Deploy it, check it in the target, roll back, check it is back.
10. **Planned delete.** Switch on "Delete in the target". Make `acme-test-unused` (a transform) in the target only.
    On New deployment, choose it under "Only in ...". The plan says it is not in use. The approver must type its
    name to approve. Deploy: it is gone. Roll back: it is back. Then make a transform that an identity profile
    uses and try to delete it: the plan refuses and names the profile.
11. **Connector file.** Switch on "Connector files". On a test JDBC source, attach the driver .jar. The plan shows
    its size and SHA-256 and "uploaded". Deploy. Plan again with the same file: "not uploaded".

## Part 3: secrets

12. **Secret safety check.** Switch on "Secret safety check". Under Settings, Secrets, run it for one test source
    in the sandbox (for example your Active Directory source). It makes a copy named `iscdm-check-...` with
    made-up secrets, never connects it, and deletes it. Check in ISC that no copy is left. The result shows which
    secrets survived. Until a connector type shows "Checked", its sources are written with partial updates only,
    which is the safer choice.
13. **Active Directory: the domain password.** Switch on "Sources: partial updates and secret checks".
    - Before: in the target, run Test Connection on the test Active Directory source. It passes.
    - In the sandbox, change only the description of that source. Plan: the source is written through its own
      API, and both the password and `domainSettings[...].password` are "Kept".
    - Deploy. The audit has no "secret-lost" line.
    - After: in the target, run Test Connection again. It must pass: that proves the domain password is still
      there. Also check the description changed.
    - Roll back, and run Test Connection once more. It must still pass.
14. **A new source with its secret typed at deploy.** Make `acme-test-ldap` in the sandbox only. Plan it: its
    password is "To enter". On the deploy screen, type the target's password. Deploy. The report shows the
    connection test after deploy; the source's schedule is applied only if that test passed. Nothing in the run
    folder holds the password (search the folder for it to be sure).
15. **Workflows.** Switch on "Workflows: switch off, keep secrets, restore". Use a test workflow that is on in the
    target and uses a secret (an HTTP step with basic authentication).
    - Change only a text in the sandbox. Deploy. The workflow is on again afterwards, and a test run still
      authenticates (the target's own secret was kept).
    - Add a step with a new secret in the sandbox. Plan: one high-risk line says it will stay off until the secret
      is entered. On the deploy screen, tick "Leave out": the workflow is unchanged. Deploy again without it: the
      workflow is updated and off. Enter the secret in SailPoint and switch it on.
16. **An event trigger subscription with HTTP basic authentication.** Switch on "Event trigger subscriptions".
    - Make a receiver you control that records the requests it gets (a small test endpoint inside your network,
      or a request bin service your security team allows). Give the sandbox and the target each a subscription
      named `acme-test-hook` to a test trigger (for example Identity Attributes Changed), pointing at the receiver,
      with HTTP basic authentication and different passwords in each tenant.
    - In the sandbox, change only the description. Plan: the subscription's password is "Kept". Deploy.
    - In the target, use the subscription's test action (Event Triggers, the subscription, Test) or cause the
      event once on a test identity. The receiver gets the request with the **target's** user name and password
      in its Authorization header. The description is the new one.
    - Roll back, send the test again: still the target's password.
17. **Service desk integration.** Switch on "Service desk integrations". Change only the description of a test
    integration in the sandbox. Deploy. In the target the integration still connects (its password was kept).
18. **Configuration Hub route.** Set Deploying to Configuration Hub. Plan the Active Directory source from step 13
    again: it is written through its own API after the Configuration Hub deploy, never through Configuration Hub.
    Set Deploying back.

## What was tested before release, and what only you can test

Tested before release, against the simulated tenants in this repository's tests (167 tests pass):

- Active Directory source: description deployed, both passwords kept through deploy and rollback; nothing masked
  or from the sandbox is ever sent; a write that loses a secret stops the deploy.
- New source with secrets from environment variables, sent and not saved anywhere.
- Firewall refusal of SQL in import files, and SQL sources routed to their own API.
- Secret safety check: copy made, checked and deleted on the sandbox; result applied to the connector type.
- Configuration Hub never used for a source with a secret in a list.
- Workflows: switched off and back on with the target's secret reference; new secret while on is high risk, can be
  left out, or deployed and left off.
- Event trigger subscriptions and service desk integrations: partial updates only, passwords never sent; with the
  feature off, a subscription with a secret is blocked and one without still imports.
- Deletes: refused while in use, typed name required, rollback creates the object again; other types refused with
  the reason.
- Values per tenant filled in, missing value blocks; network change refused when this address would be cut off,
  and refused without the confirmation; connector files uploaded once and again when changed.
- Export to Git: secrets blank, sandbox values refused, default branch refused, unconfirmed remote refused, new
  branch pushed to a local repository.

Only you can test, on a real tenant:

- That SailPoint keeps the domain password and other secrets through a partial update (step 13), and how each
  connector type behaves in the Secret safety check (step 12).
- That a workflow switched off and on keeps its triggers, and that its secret still authenticates (step 15).
- That an event trigger subscription still sends the target's credentials after a deploy (step 16).
- The exact paths, scopes and answers of the newer SailPoint APIs on your tenants (schedules, attribute sync,
  native change detection, machine classification, branding, password instructions, connector uploads), which
  the app tries in the order the rules file lists them.
- Git pushes to your own GitHub, GitLab, Azure DevOps or Bitbucket with your sign-in (step 8).
