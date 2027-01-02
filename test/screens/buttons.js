/**
 * The buttons and options the main walk through the screens doesn't reach: every one is pressed here, and what it should
 * have changed is checked on the page, in the settings or in the simulated tenant.
 */
const { join } = require('node:path');
const { mkdirSync, readFileSync, writeFileSync, readdirSync } = require('node:fs');
const { RILEY } = require('./world.js');
const { item } = require('../../build-test/src/testing/fakeTenant.js');

module.exports = async function buttons({ admin, w, check, settle, look, setSettings, signIn, consoleErrors }) {
  const { qa, sbx } = w;
  admin.on('dialog', (d) => { d.accept().catch(() => undefined); });
  /** Waits a moment for something on the page to become so. */
  const soon = async (f) => { for (let i = 0; i < 40; i++) { if (await f().catch(() => false)) return true; await admin.waitForTimeout(100); } return false; };
  const settings = () => admin.evaluate(async () => (await (await fetch('/api/deployments/settings')).json()).settings);
  const page = async (hash) => { await admin.goto(`${w.url}/#/${hash}`); await settle(admin); };
  const go = async (id) => { await page('deployments'); await page(`deployment-settings#${id}`); await admin.waitForSelector(`#s-${id}:visible`); };
  const saveAll = async () => { await admin.click('.band button:has-text("Save settings")'); await admin.waitForSelector('text=Saved:'); };
  const approver = await signIn('jordan-lee');
  const idOf = (p) => new URL(p.url().replace('/#/', '/')).searchParams.get('id');
  /** Chooses objects on New deployment and makes the plan. */
  const newPlan = async (ticket, names, more) => {
    await page('deployments'); await page('deployment-new');
    await compare();
    const again = admin.locator('button:has-text("Start over")'); if (await again.count()) await again.click();
    for (const n of names) {
      await admin.getByLabel('Search by name or type').fill(n);
      const box = admin.locator('label.pick', { has: admin.locator(`:text-is("${n}")`) }).locator('input').first();
      await box.waitFor({ state: 'attached' });
      await box.check();
    }
    await admin.getByLabel('Search by name or type').fill('');
    await admin.getByLabel('Change ticket').fill(ticket);
    await admin.getByLabel('Title', { exact: true }).fill(`Buttons ${ticket}`);
    if (more) await more();
    await admin.click('button:has-text("Make the plan")');
    await planned();
    return idOf(admin);
  };
  const compare = async () => {
    const at = () => admin.evaluate(async () => (await (await fetch('/api/deployments/scan')).json())?.at ?? '');
    const was = await at();
    await admin.click('button:has-text("Compare")');
    for (let i = 0; i < 300 && await at() === was; i++) await admin.waitForTimeout(200);
    await admin.waitForSelector('button:has-text("Compare"):not([disabled])', { timeout: 60_000 });
    await settle(admin);
  };
  /** Presses something that plans the deployment again, and waits for the new plan. */
  const replan = async (id, press) => {
    const made = async () => (await plan(id)).plan?.created;
    const was = await made();
    await press();
    for (let i = 0; i < 300; i++) { const now = await made(); if (now && now !== was) break; await admin.waitForTimeout(200); }
    await idle();
    await admin.reload(); await settle(admin);
  };
  /** Opens everything on the page of a plan that starts folded. */
  const unfold = () => admin.evaluate(() => { document.querySelectorAll('details.fold').forEach((x) => { x.open = true; }); });
  const planned = async () => { await admin.waitForURL(/deployment\?id=/, { timeout: 60_000 }); await admin.waitForSelector('h2:has-text("Needs attention")', { timeout: 60_000 }); await idle(); };
  const idle = async () => { await admin.waitForTimeout(400); await admin.waitForSelector('.running, .busy, .spin', { state: 'detached', timeout: 60_000 }).catch(() => undefined); await settle(admin); };
  // What the developer does first, where the plan has technical points.
const sent = (id) => admin.evaluate(async (i) => { const me = await (await fetch('/api/auth/me')).json(), d = await (await fetch(`/api/deployments/${i}`)).json(); if (!d.approval?.check?.mine) return; const r = await fetch(`/api/deployments/${i}/checked`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ notes: Object.fromEntries(d.points.filter((x) => x.weight === 'break').map((x) => [x.ref, 'Read and fine.'])) }) }); if (!r.ok) throw new Error(await r.text()); }, id);
  const approve = async (id, before) => {
    await sent(id);
    await approver.goto(`${w.url}/#/deployments`); await approver.goto(`${w.url}/#/deployment?id=${id}`); await settle(approver);
    if (before) await before(approver);
    await approver.click('button:has-text("Approve")');
    await approver.waitForSelector('button:has-text("Approve")', { state: 'detached' });
    await admin.reload(); await settle(admin);
  };
  const doneDeploying = async () => { await admin.waitForSelector('button:has-text("Roll back"):not([disabled])', { timeout: 60_000 }); await idle(); };
  const plan = (id) => admin.evaluate(async (i) => (await fetch(`/api/deployments/${i}`)).json(), id);
  const step = async (name, f) => { if (process.env.STEP && !name.includes(process.env.STEP)) return; try { await f(); } catch (e) { await admin.screenshot({ path: `${process.env.SHOTS ?? '/tmp'}/stopped-${name.replace(/\W+/g, '-')}.png`, fullPage: true }).catch(() => undefined); check(name, false, `${e.message.split('\n').slice(0, 4).join(' ')} at ${(e.stack.match(/buttons\.js:\d+/g) ?? []).join(' ')}`); } };

  // ------------------------------------------------------------------ the header
  await step('header', async () => {
    const theme = () => admin.evaluate(() => document.documentElement.getAttribute('data-theme'));
    const before = await theme();
    await admin.click('.theme');
    const after = await theme();
    await admin.reload(); await settle(admin);
    check('the light and dark button switches, and is remembered', before !== after && await theme() === after, `${before} ${after} ${await theme()}`);
    await admin.click('.theme');
    const n = consoleErrors.length;
    await admin.route('**/api/**', (r) => r.abort());
    await admin.reload();
    await admin.waitForSelector("text=The app's server can't be reached");
    await admin.unroute('**/api/**');
    await admin.click('.notice button:has-text("Try again")');
    await admin.waitForSelector('.links a');
    consoleErrors.length = n;
    check('with the server away the page says so, and Try again brings it back', true);
  });

  // ------------------------------------------------------------------ settings
  await step('settings, connections', async () => {
    await go('connections');
    const mail = admin.locator('.conn', { has: admin.locator('#cf-SMTP_HOST') });
    await admin.fill('#cf-SMTP_HOST', 'smtp.acme.example');
    await admin.fill('#cf-SMTP_PASSWORD', 'typed-once');
    await mail.locator('button:has-text("Save")').click();
    await mail.locator('.secret-set').waitFor();
    check('a connection saves, and its secret is only shown as set', !(await admin.content()).includes('typed-once') && await admin.inputValue('#cf-SMTP_HOST') === 'smtp.acme.example');
    await mail.locator('button:has-text("Replace")').click();
    check('Replace opens an empty box', await admin.inputValue('#cf-SMTP_PASSWORD') === '');
    await mail.locator('button:has-text("Cancel")').click();
    check('Cancel leaves it set', await soon(() => mail.locator('.secret-set').isVisible()));
    await mail.locator('button:has-text("Remove")').click();
    await mail.locator('.secret-set').waitFor({ state: 'detached' });
    check('Remove takes it out', await admin.locator('#cf-SMTP_PASSWORD').isVisible());
    await admin.fill('#cf-SMTP_HOST', '');
    await mail.locator('button:has-text("Save")').click();
    await mail.locator('.conn-note').waitFor();
    const target = admin.locator('.conn', { has: admin.locator('h3:has-text("SailPoint target")') });
    await target.locator('button:has-text("Test connection")').click();
    await target.locator('.conn-note').waitFor();
    check('Test connection answers', !(await target.locator('.conn-note').getAttribute('class')).includes('bad-text'), await target.locator('.conn-note').innerText());
  });
  await step('settings, every add and tick', async () => {
    await go('checks');
    await admin.locator('.lock input').nth(2).check();
    await page('deployment-settings#when'); await admin.click('button:has-text("Change window")');
    await admin.locator('#s-when input[type=time], #s-when input[type=text]').nth(0).fill('00:00'); await admin.locator('#s-when input[type=time], #s-when input[type=text]').nth(1).fill('23:59');
    const days = admin.locator('#s-when .check input');
    for (let i = 0; i < 7; i++) await days.nth(i).check();
    await page('deployment-settings#env');
    await admin.click('.shown button:has-text("Open Features")');
    check('Open Features goes there', await soon(() => admin.locator('#s-features').isVisible()));
    for (const f of ['Values per tenant', 'Connector files', 'Secret safety check', 'Deprecation notes on the plan']) await admin.locator('#s-features .row', { hasText: f }).locator('input').first().check();
    await page('deployment-settings#env');
    check('with its feature on, the red notice is gone', await admin.locator('.shown .callout.bad.off').count() === 0);
    await admin.click('#s-env .panel-head button:has-text("Value")');
    await admin.getByLabel('Placeholder', { exact: true }).fill('page_size');
    await admin.getByLabel('Types or objects').fill('SOURCE::Acme HR');
    await admin.getByLabel('Where in it (empty: anywhere)').fill('$.connectorAttributes.pageSize');
    await admin.locator('.value-form').getByLabel('Sandbox', { exact: true }).fill('500');
    await admin.locator('.value-form').getByLabel('Test', { exact: true }).fill('250');
    await admin.click('#s-env button:has-text("Done")');
    await admin.click('#s-env .card button:has-text("Object")');
    await admin.getByLabel('Object', { exact: true }).fill('TRANSFORM::Cost Center 30');
    await admin.getByLabel('Never deploy to').last().fill('Test');
    await page('deployment-settings#secrets');
    await admin.click('#s-secrets button:has-text("Environment variable")');
    const env = admin.locator('#s-secrets tbody').first().locator('tr').last().locator('input, select');
    for (const [i, v] of ['SOURCE::Acme HR', 'connectorAttributes.password', 'Test', 'HR_PASSWORD'].entries()) { const e = env.nth(i); if (await e.evaluate((x) => x.tagName) === 'SELECT') await e.selectOption(v); else await e.fill(v); }
    await page('deployment-settings#storage');
    await admin.fill('#f-from', '2020-01-01'); await admin.fill('#f-to', '2020-12-31'); await admin.selectOption('#f-what', { label: 'Rollback copies and deployment records' });
    await admin.click('#free-space button:has-text("Preview")');
    await admin.waitForSelector('#free-space .conn-note:has-text("nothing to delete in this range")');
    check('free up space: says when there is nothing to delete, and offers no deletion', await admin.locator('#free-space button:has-text("Delete now")').count() === 0);
    await admin.selectOption('#f-copies', { label: '1 day' }); await admin.selectOption('#f-whole', { label: '2 years' }); await admin.check('#f-live-daily'); await saveAll();
    check('the automatic clean-up is kept with its ages', (await settings()).evidence.keep_copies_days === 1 && (await settings()).evidence.keep_deployments_days === 730 && (await settings()).evidence.clean_live === true);
    await page('deployments'); await page('deployment-settings#storage');
    check('and shown again', await admin.isChecked('#f-live-daily') && await admin.locator('#f-copies option:checked').innerText() === '1 day');
    if (process.env.SHOTS) await admin.screenshot({ path: `${process.env.SHOTS}/free-space.png`, fullPage: true });
    await admin.selectOption('#f-copies', { label: 'Never delete' }); await admin.selectOption('#f-whole', { label: 'Never delete' }); await saveAll();
    check('switched off, nothing is deleted by itself', !(await settings()).evidence?.keep_copies_days);
    await page('deployment-settings#notify');
    await admin.locator('#s-notify .events input').first().click();
    await page('deployment-settings#schedules');
    await admin.fill('#s-at', '08:00');
    await admin.locator('#s-schedules .check input').first().click();
    await page('deployment-settings#stages');
    await admin.click('#s-stages button:has-text("Stage")');
    check('a stage can be added and removed', await soon(async () => await admin.locator('#s-stages tbody tr').count() === 3));
    await admin.locator('#s-stages button[aria-label="Remove this stage"]').last().click();
    await page('deployment-settings#evidence');
    mkdirSync(join(w.data, 'evidence'), { recursive: true });
    await admin.fill('#e-folder', 'https://acme.sharepoint.example/evidence');
    await admin.click('.band button:has-text("Save settings")');
    await admin.waitForSelector('text=Not saved');
    check('a web link as evidence folder is refused on the page', (await admin.locator('.callout.bad ul').innerText()).includes("can't be used here"));
    await admin.fill('#e-folder', join(w.data, 'evidence'));
    await saveAll();
    const s = await settings();
    check('all of it is saved as it was typed', s.locked_checks.length === 1 && s.change_windows[0].days.length === 7 && s.extras.features.tenant_values && s.extras.never_deploy[0].key === 'TRANSFORM::Cost Center 30'
      && s.extras.secret_env[0].env === 'HR_PASSWORD' && s.extras.tenant_values[0].values.Test === '250' && s.extras.tenant_values[0].name === 'PAGE_SIZE' && s.digest.at === '08:00' && s.stages.length === 2 && s.evidence.folder.endsWith('evidence'),
    JSON.stringify([s.locked_checks, s.change_windows, s.extras.never_deploy, s.extras.secret_env, s.extras.tenant_values, s.digest, s.stages.length, s.evidence]));
    await look(admin, 'Settings, filled in', 'settings-filled');
    await go('env');
    await admin.click('#s-env button[aria-label="Edit PAGE_SIZE"]');
    check('a value can be opened again', await admin.getByLabel('Placeholder', { exact: true }).inputValue() === 'PAGE_SIZE');
    await admin.click('#s-env button:has-text("Done")');
    // Values per application: found, from a file, typed, and every file that can be downloaded.
    await admin.click('#s-env button:has-text("Find values")');
    check('values are looked for in every tenant', await soon(() => admin.locator('#s-env >> text=Save the settings to keep them').isVisible()));
    await admin.setInputFiles('#s-env input[type=file]', [{ name: 'values.csv', mimeType: 'text/csv', buffer: Buffer.from('Object,Field,Kind,Sandbox,Test\nSOURCE::Acme HR,connectorAttributes.url,value,https://hr-test.acme.example,\nSOURCE::Acme HR,connectorAttributes.username,value,svc_test,svc_qa\nSOURCE::Acme HR,connectorAttributes.password,secret,,\n') },
      { name: 'Test.target.properties', mimeType: 'text/plain', buffer: Buffer.from('%%ACME_HR_USERNAME%%=svc_file\n%%HR_PASSWORD%%=Hunter2\n') }, { name: 'moon.target.properties', mimeType: 'text/plain', buffer: Buffer.from('ACME_HR_URL=https://hr-moon.acme.example') }]);
    check('files fill the table', await soon(async () => (await admin.getByLabel('Acme HR, username, Test', { exact: true }).inputValue({ timeout: 1000 })) === 'svc_file'));
    await admin.waitForSelector('.whose');
    const said = await admin.locator('app-value-table').innerText();
    check('a password in a file is named and not shown, and the app asks whose file it is', /HR_PASSWORD looks like a password/.test(said) && /Which tenant is it/.test(said) && /"moon" is/.test(said) && !said.includes('Hunter2'));
    await look(admin, 'Settings, whose file is it', 'settings-ask');
    await admin.locator('.whose select').selectOption('Test'); await admin.click('.whose button:has-text("Read the file")');
    check('the answer is used', await soon(async () => (await admin.getByLabel('Acme HR, url, Test', { exact: true }).inputValue({ timeout: 1000 })) === 'https://hr-moon.acme.example'));
    await admin.setInputFiles('#s-env input[type=file]', [{ name: 'MOON.properties', mimeType: 'text/plain', buffer: Buffer.from('ACME_HR_URL=https://again.acme.example') }]);
    check('and the same word is not asked again', await soon(async () => (await admin.getByLabel('Acme HR, url, Test', { exact: true }).inputValue({ timeout: 1000 })) === 'https://again.acme.example') && await admin.locator('.whose').count() === 0);
    await look(admin, 'Settings, values per application', 'settings-values');
    for (const name of ['Download Excel', 'Names of the secrets']) { const [d] = await Promise.all([admin.waitForEvent('download'), admin.click(`#s-env button:has-text("${name}")`)]); check(`${name}: a file`, /^(values\.xlsx|secrets-to-fill-in\.json)$/.test(d.suggestedFilename())); }
    await admin.click('#formats summary');
    for (const [name, file] of [['Excel template', 'values-template.xlsx'], ['CSV template', 'values-template.csv'], ['Properties template', '.target.properties'], ['Secrets template', 'secrets-template.json'], ["with today's values", '.target.properties']]) {
      const [d] = await Promise.all([admin.waitForEvent('download'), admin.locator(`#formats button:has-text("${name}")`).first().click()]);
      check(`${name}: a file`, d.suggestedFilename().endsWith(file), d.suggestedFilename());
    }
    await look(admin, 'Settings, file formats', 'settings-formats');
    await admin.locator('.missing select').first().selectOption('block');
    await admin.fill('app-value-table .find input', 'nothing like this');
    check('a search without a match says so', await soon(() => admin.locator('app-value-table >> text=Nothing matches').isVisible()));
    await admin.fill('app-value-table .find input', '');
    await admin.click('.band button:has-text("Discard")');
  });
  await step('settings, secret safety check', async () => {
    await go('secrets');
    await admin.locator('#s-secrets input[list], #s-secrets .safety input, #s-secrets input[placeholder*="ource"]').last().fill('Acme HR');
    await admin.click('button:has-text("Run the check")');
    await admin.waitForSelector('button:has-text("Run the check"):not([disabled])', { timeout: 60_000 });
    check('the Secret safety check runs and says what it found', await soon(async () => /Delimited File|Checked|Failed/.test(await admin.locator('#s-secrets table').last().innerText())), (await admin.locator('#s-secrets').innerText()).slice(-400));
  });
  await step('settings, platform', async () => {
    const asked = [];
    await admin.route('**/api/deployments/platform', async (r) => {
      if (r.request().method() === 'POST') asked.push(r.request().postDataJSON().action);
      await r.fulfill({ json: { rulesVersion: 'x', canChange: true, tenants: [{ tenant: 'acme-qa', editedOutside: true, features: [{ feature: 'workflow-http-action', status: 'off', plain: 'SailPoint has switched off HTTP actions.', count: 1, lastSeen: '2026-01-01', next: 'Ask SailPoint.' }],
        limits: [{ call: 'POST /transforms/v1', keptTo: '5 in 5 minutes', lasting: true, refusalDays: ['2026-01-01'] }], notices: [{ id: 'n1', plain: 'A notice.', next: 'Nothing to do.', count: 2, lastSeen: '2026-01-01' }] }] } });
    });
    await go('platform');
    await admin.waitForSelector('button:has-text("Mark fixed")');
    await look(admin, 'Settings, platform notes', 'settings-platform');
    for (const b of ['Mark fixed', 'Restore allowance', 'Dismiss']) { await admin.click(`button:has-text("${b}")`); await admin.waitForTimeout(200); }
    check('platform notes: each button sends its own request', asked.join() === 'mark-fixed,restore-limit,dismiss', asked.join());
    await admin.unroute('**/api/deployments/platform');
  });

  // ------------------------------------------------------------------ New deployment
  await step('new deployment', async () => {
    await page('deployment-new');
    await admin.click('button:has-text("Compare")');
    // The list of the last comparison is still there for a moment.
    await admin.waitForTimeout(500); await admin.waitForSelector('.panel-note.busy', { state: 'detached', timeout: 60_000 });
    await admin.waitForSelector('button:has-text("Select all"):not([disabled])', { timeout: 60_000 });
    await admin.getByLabel('Search by name or type').fill('Cost Center 1');
    await admin.click('button:has-text("Select all shown")');
    const chosen = () => admin.locator('.box .big strong').innerText();
    check('Select all shown takes only what is shown', await soon(async () => await chosen() === '10'), await chosen());
    await admin.click('button:has-text("Clear all shown")');
    check('Clear all shown empties it', await soon(async () => await admin.locator('.box .big strong').count() === 0 || await chosen() === '0'));
    // Long lists: a page at a time, a type at a time, and a search over all of it.
    await admin.getByLabel('Search by name or type').fill('');
    const extra = Array.from({ length: 60 }, (_, n) => ({ key: `CONNECTOR_RULE::Acme only there ${n + 1}`, type: 'CONNECTOR_RULE', name: `Acme only there ${n + 1}`, deletable: true, reason: '' }));
    await admin.route('**/api/deployments/scan*', async (r) => {
      if (r.request().method() !== 'GET') return r.continue();
      const res = await r.fetch(), b = await res.json();
      const more = Array.from({ length: 70 }, (_, n) => ({ key: `ROLE::Acme many ${n + 1}`, type: 'ROLE', name: `Acme many ${n + 1}`, status: 'new', changedFields: 0 }));
      await r.fulfill({ response: res, json: { ...b, objects: [...b.objects, ...more], targetOnly: [...(b.targetOnly ?? []), ...extra], onlyInTarget: (b.onlyInTarget ?? 0) + 60 } });
    });
    await page('deployments'); await page('deployment-new');
    const objs = admin.getByRole('region', { name: 'Objects', exact: true }), rowsIn = (l) => l.locator('tbody tr').count();
    check('25 objects are on a page', await soon(async () => await rowsIn(objs) === 25), await rowsIn(objs));
    const nav = admin.getByRole('navigation', { name: 'Pages: objects' }), first = await objs.locator('tbody tr').first().innerText();
    await nav.getByRole('button', { name: 'Next' }).click();
    check('Next shows other objects', await soon(async () => (await nav.innerText()).includes('26 to 50') && await objs.locator('tbody tr').first().innerText() !== first));
    await nav.getByRole('button', { name: 'Last' }).click();
    check('Last is the end', await soon(async () => await nav.getByRole('button', { name: 'Next' }).isDisabled()));
    await nav.getByRole('button', { name: 'Previous' }).click(); await nav.getByRole('button', { name: 'First' }).click();
    check('First is the start', await soon(async () => (await nav.innerText()).includes('1 to 25')));
    const types = admin.getByRole('group', { name: 'Show only: objects' });
    await types.getByRole('button', { name: /^Role/ }).click();
    check('a type shows only that type', await soon(async () => (await objs.locator('tbody td.quiet').allInnerTexts()).every((t) => t === 'Role') && await types.getByRole('button', { name: /^Role/ }).getAttribute('aria-pressed') === 'true'));
    await admin.click('button:has-text("Select all 7")');
    check('Select all takes every page of what is listed', await soon(async () => Number(await chosen()) >= 70), await chosen());
    await admin.click('button:has-text("Clear all 7")');
    await types.getByRole('button', { name: /^All types/ }).click();
    const only = admin.locator('summary', { hasText: 'Only in' }); await only.click();
    const there = admin.getByRole('region', { name: /^Only in/ });
    check('the objects only in the target come 25 to a page', await rowsIn(there) === 25, await rowsIn(there));
    await admin.getByRole('group', { name: /^Show only: only in/ }).getByRole('button', { name: /^Connector rule/ }).click();
    check('and by type', await soon(async () => (await there.locator('tbody td').allInnerTexts()).every((t) => t === 'Connector rule')));
    await admin.screenshot({ path: '/tmp/lists.png', fullPage: true });
    await admin.getByLabel('Search these by name or type').fill('only there 60');
    check('and by name, wherever it is', await soon(async () => await rowsIn(there) === 1), await rowsIn(there));
    await admin.setViewportSize({ width: 320, height: 800 });
    check('and it fits a phone', await admin.evaluate(() => document.documentElement.scrollWidth <= 320));
    await admin.setViewportSize({ width: 1280, height: 900 });
    await admin.unroute('**/api/deployments/scan*');
    await page('deployments'); await page('deployment-new');
    sbx.add(item('TRANSFORM', 'Acme Base', { type: 'lower' })); sbx.add(item('TRANSFORM', 'Acme Uses Base', { type: 'reference', attributes: { id: 'Acme Base' } }));
    await compare();
    await admin.getByLabel('Search by name or type').fill('');
    await admin.getByLabel('Search by name or type').fill('Acme HR');
    await admin.getByLabel('Search by name or type').fill('Acme HR'); await admin.getByRole('checkbox', { name: 'Acme HR' }).first().check(); await admin.getByLabel('Search by name or type').fill('');
    await admin.locator('input[type=file]').first().setInputFiles({ name: 'driver.jar', mimeType: 'application/octet-stream', buffer: Buffer.from('jar') });
    await admin.waitForSelector('text=driver.jar');
    await admin.click('button[aria-label="Remove driver.jar"]');
    check('an attached file can be taken off again', await soon(async () => await admin.locator('button[aria-label="Remove driver.jar"]').count() === 0));
    if (await admin.locator('button[aria-expanded="false"]:has-text("Show and change the checks")').count()) await admin.click('button:has-text("Show and change the checks")');
    const locked = await admin.getByLabel('Separation of duties', { exact: false }).first().isDisabled();
    check('a check the admin locked can\'t be changed by the author', locked);
    const wait = admin.locator('input[type=number][max="3600"]');
    const was = await wait.inputValue();
    await wait.fill('60'); await wait.blur();
    await admin.click("button:has-text(\"Use the admin's defaults\")");
    check('the admin\'s defaults come back', await soon(async () => await wait.inputValue() === was), await wait.inputValue());
    await admin.click('button:has-text("Save as a template")');
    await admin.getByLabel('Template name').fill('HR only');
    await admin.click('.actions button:text-is("Save")');
    await admin.waitForTimeout(400);
    await page('deployments'); await page('deployment-new');
    await admin.waitForSelector('option:has-text("HR only")', { state: 'attached' });
    await admin.locator('select:has(option:has-text("HR only"))').selectOption({ label: await admin.locator('option:has-text("HR only")').innerText() });
    await admin.waitForTimeout(300);
    check('a saved template fills the page', await chosen() === '1', await chosen());
    await admin.click('button:has-text("Delete the template")');
    check('and can be deleted there', await soon(async () => await admin.locator('option:has-text("HR only")').count() === 0));
    await admin.locator('label.pick', { hasText: 'Acme HR' }).locator('input').uncheck();
    await admin.getByLabel('Search by name or type').fill('Acme Uses Base');
    await admin.getByLabel('Search by name or type').fill('Acme Uses Base'); await admin.locator('label.pick', { hasText: 'Acme Uses Base' }).locator('input').check(); await admin.getByLabel('Search by name or type').fill('');
    await admin.click('.needs button:has-text("Add all")');
    check('what a chosen object needs is offered, and added', await soon(async () => await chosen() === '2'), await chosen());
  });

  // ------------------------------------------------------------------ owners
  let first;
  await step('owners', async () => {
    for (const n of ['Dana Cole', 'Ari Wolf']) {
      sbx.add(item('GOVERNANCE_GROUP', `Group of ${n}`, { name: `Group of ${n}`, description: 'x', owner: { type: 'IDENTITY', id: 'nobody', name: n } }));
    }
    qa.tokenClaims = { authorities: ['ORG_ADMIN'], identity_id: RILEY };
    first = await newPlan('BTN-1', ['Group of Dana Cole', 'Group of Ari Wolf']);
    await admin.click('button:has-text("Choose owner in") >> nth=0');
    await admin.fill('input[name=ownerQuery]', 'Kim');
    await admin.click('form button:has-text("Search")');
    await admin.waitForSelector('button[aria-label^="Use Kim"]');
    await look(admin, 'Choosing an owner', 'owner');
    await admin.locator('input[name=rememberOwner]').check();
    await replan(first, () => admin.click('button[aria-label^="Use Kim"]'));
    let p = await plan(first);
    check('the chosen owner is on the new plan', p.plan.ownerChoices.some((c) => c.to === 'Kim Park'), JSON.stringify(p.plan.ownerChoices));
    await admin.click('button:has-text("Choose owner in") >> nth=0');
    await admin.waitForSelector('button:has-text("Use as stand-in")');
    await replan(first, () => admin.click('button:has-text("Use as stand-in")'));
    p = await plan(first);
    check('a stand-in is marked as one', p.plan.ownerChoices.some((c) => c.standIn), JSON.stringify(p.plan.ownerChoices));
    for (const n of ['Blake Hunt', 'Cleo Park']) sbx.add(item('GOVERNANCE_GROUP', `Group of ${n}`, { name: `Group of ${n}`, description: 'x', owner: { type: 'IDENTITY', id: 'nobody', name: n } }));
    const second = await newPlan('BTN-2', ['Group of Blake Hunt', 'Group of Cleo Park']);
    await replan(second, () => admin.click('button:has-text("Use a stand-in for all")'));
    check('one stand-in for all missing owners', (await plan(second)).plan.ownerChoices.filter((c) => c.standIn).length === 2);
    await go('owners');
    await admin.waitForSelector('button:has-text("Forget")');
    await admin.click('button:has-text("Forget")');
    await admin.waitForSelector('text=Nothing remembered yet');
    check('a remembered owner can be forgotten', true);
  });

  // ------------------------------------------------------------------ a plan's own page
  await step('plan page', async () => {
    await page(`deployment?id=${first}`);
    const tabs = admin.locator('[role=tab]');
    await tabs.first().focus();
    await admin.keyboard.press('ArrowRight');
    check('arrow keys move between the tabs', await soon(async () => await tabs.nth(1).getAttribute('aria-selected') === 'true'));
    await admin.click('button:has-text("Activity for this deployment")');
    check('Activity opens the evidence tab', await soon(() => admin.locator('[role=tab][aria-selected=true]').innerText().then((t) => /Evidence/.test(t))));
    await admin.click('button:has-text("Copy evidence now")');
    await admin.waitForTimeout(800);
    check('Copy evidence now writes the files', readdirSync(join(w.data, 'evidence')).includes(first), readdirSync(join(w.data, 'evidence')).join());
    await admin.click('.linklike:has-text("Save as a template")');
    await admin.getByLabel('Template name').fill('From a plan');
    await admin.click('.actions button:text-is("Save")');
    await admin.waitForTimeout(400);
    check('a plan can be saved as a template', (await admin.evaluate(async () => JSON.stringify(await (await fetch('/api/deployments/templates')).json()))).includes('From a plan'));
    const created = (await plan(first)).plan.created;
    await replan(first, () => admin.locator('button:text-is("Plan again")').first().click());
    check('Plan again makes a new plan', (await plan(first)).plan.created !== created);
    await admin.locator('button:has-text("Change and plan again")').first().click();
    await admin.waitForURL(/deployment-new/);
    await settle(admin);
    check('Change and plan again opens it filled in, with its ticket fixed', await admin.getByLabel('Change ticket').inputValue() === 'BTN-1' && await admin.getByLabel('Change ticket').getAttribute('readonly') !== null);
  });

  // ------------------------------------------------------------------ a first deployment in waves
  await step('waves', async () => {
    sbx.add(item('ROLE', 'Needs Nobody', { name: 'Needs Nobody', description: 'x', enabled: true, requestable: false, owner: { type: 'IDENTITY', id: 'n', name: 'Uma Gone' }, accessProfiles: [{ type: 'ACCESS_PROFILE', id: 'z', name: 'Not Anywhere' }], entitlements: [] }));
    sbx.add(item('ROLE', 'Needs Nobody Too', { name: 'Needs Nobody Too', description: 'x', enabled: true, requestable: false, owner: { type: 'IDENTITY', id: 'n', name: 'Uma Gone' }, accessProfiles: [{ type: 'ACCESS_PROFILE', id: 'z', name: 'Not Anywhere' }], entitlements: [] }));
    const id = await newPlan('BTN-3', ['Needs Nobody Too', 'Needs Nobody', 'Cost Center 25']);
    await replan(id, () => admin.click('button:has-text("Plan the 1 ready")'));
    const p = await plan(idOf(admin));
    check('only the ready objects are planned, the rest is kept for later', p.plan.requested.join() === 'TRANSFORM::Cost Center 25' && p.leftForLater.length === 2, JSON.stringify([p.plan.requested, p.leftForLater]));
    await approve(id);
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await doneDeploying();
    await admin.click('button:has-text("Plan these as the next deployment")');
    await admin.waitForURL(/deployment-new/); await settle(admin);
    check('the ones left over start the next deployment', (await admin.locator('.box').first().innerText()).includes('2'), await admin.locator('.box').first().innerText());
  });

  // ------------------------------------------------------------------ several at once, one of them refused
  await step('several', async () => {
    const one = await newPlan('BTN-S1', ['Cost Center 27']); await sent(one);
    const two = await newPlan('BTN-S2', ['Cost Center 28']); await sent(two);
    await approver.goto(`${w.url}/#/approvals`); await approver.reload(); await settle(approver);
    for (const t of ['BTN-S1', 'BTN-S2']) await approver.locator('.item', { hasText: t }).locator('input[type=checkbox]').check();
    await approver.route(`**/deployments/${two}/decision`, (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'It was planned again meanwhile.' }) }));
    await approver.locator('aside button:has-text("Approve")').first().click();
    const sure = approver.locator('button:has-text("Yes, approve for Production")'); if (await sure.count()) await sure.click();
    check('the one that went through is named at the top, and the one that did not as well, with the reason', await soon(async () => { const t = await approver.locator('main').innerText(); return /Your decision on this one was not recorded:\s*BTN-S2: It was planned again meanwhile\./.test(t) && /Approved: BTN-S1/.test(t); }), (await approver.locator('main').innerText()).slice(0, 900));
    await approver.unroute(`**/deployments/${two}/decision`);
    await approver.click('button:has-text("Refresh")');
    check('refreshed, both messages are gone and the open one still waits', await soon(async () => { const t = await approver.locator('main').innerText(); return !/was not recorded|Approved: BTN-S1/.test(t) && /BTN-S2/.test(t); }));
    for (const id of [one, two]) await admin.evaluate(async (x) => { const me = await (await fetch('/api/auth/me')).json(); await fetch(`/api/deployments/${x}/withdraw`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: '{"reason":"test"}' }); }, id);
  });
  // ------------------------------------------------------------------ deletes
  await step('delete', async () => {
    const id = await newPlan('BTN-4', ['Cost Center 26'], async () => {
      const more = admin.locator('summary', { hasText: 'Only in' });
      if (await more.count()) await more.first().click();
      await admin.getByRole('checkbox', { name: 'Old Email Format', exact: false }).check();
    });
    await sent(id);
    await approver.goto(`${w.url}/#/approvals`); await settle(approver);
    const mine = approver.locator('.item', { hasText: 'BTN-4' });
    check('on Approvals a delete has a button to open it, and no box to tick', await mine.locator('input[type=checkbox]').count() === 0 && (await mine.innerText()).includes('Open it to see what is deleted'));
    await approver.setViewportSize({ width: 320, height: 800 });
    check('and it fits a phone', await approver.evaluate(() => document.documentElement.scrollWidth <= 320) && (await mine.getByRole('link', { name: /Open to approve/ }).boundingBox()).height >= 44);
    await approver.setViewportSize({ width: 1360, height: 900 });
    await mine.getByRole('link', { name: /Open to approve/ }).click();
    await approver.waitForURL(/deployment\?id=/); await settle(approver);
    check('the button says that approving deletes', await approver.locator('button:has-text("Approve and delete 1 object")').count() === 1 && (await approver.locator('.names').innerText()).includes('Old Email Format'));
    await approve(id);
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await doneDeploying();
    check('the object is deleted in the target', !('TRANSFORM::Old Email Format' in qa.objects));
    // The delete of what it added fails once, and is tried again from the page.
    const added = qa.objects['TRANSFORM::Cost Center 26'];
    qa.answers.set(`DELETE /transforms/v1/${added.self.id}`, { status: 400, body: { messages: [{ text: 'in use' }] }, times: 1 });
    await admin.click('button:has-text("Roll back") >> nth=0');
    await admin.getByLabel('Why roll back?').fill('test');
    await admin.locator('label:has-text("Also delete the") input').check();
    await admin.click('button:has-text("Roll back now")');
    await admin.waitForSelector('button:has-text("Try the deletes again")', { timeout: 60_000 });
    check('a rollback brings the deleted object back', 'TRANSFORM::Old Email Format' in qa.objects);
    await admin.click('button:has-text("Try the deletes again")');
    await admin.click('button:has-text("Delete now")');
    await admin.waitForTimeout(1500); await idle();
    check('Try the deletes again removes what was left', !('TRANSFORM::Cost Center 26' in qa.objects));
  });

  // ------------------------------------------------------------------ many objects: every long list in pages
  await step('many objects', async () => {
    const names = Array.from({ length: 60 }, (_, i) => `Acme Many ${String(i).padStart(2, '0')}`);
    const owner = { type: 'IDENTITY', id: RILEY, name: 'Riley Stone' };
    for (const n of names) sbx.add(item('ROLE', n, { name: n, description: 'many', enabled: false, requestable: false, owner }));
    for (const n of names.slice(0, 12)) sbx.add(item('WORKFLOW', `${n} flow`, { name: `${n} flow`, enabled: false, owner, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'End', steps: { End: { actionId: 'sp:operator-success', type: 'success' } } } }));
    const keys = [...names.map((n) => `ROLE::${n}`), ...names.slice(0, 12).map((n) => `WORKFLOW::${n} flow`)];
    await page('deployments');
    const made = await admin.evaluate(async (k) => {
      const me = await (await fetch('/api/auth/me')).json();
      return await (await fetch('/api/deployments', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ ticket: 'BTN-M', title: 'Many', keys: k, canaries: [], includeDependencies: false }) })).json();
    }, keys);
    check('a large deployment is planned', !!made.id, JSON.stringify(made).slice(0, 300));
    let job = made;
    for (let i = 0; i < 300 && job.status === 'running'; i++) { await admin.waitForTimeout(200); job = await plan(`jobs/${made.id}`); }
    check('and the plan is made', job.status === 'succeeded', String(job.error).slice(0, 400));
    await page(`deployment?id=${made.deploymentId}`); await idle();
    const height = () => admin.evaluate(() => document.documentElement.scrollHeight);
    await unfold();
    check('workflows of a large deployment are in pages', await soon(() => admin.locator('nav[aria-label="Pages: workflows"]').first().isVisible()), (await admin.locator('main').innerText()).slice(0, 600));
    await admin.click('[role=tab]:has-text("Who is affected")');
    check('so are roles that people gain or lose', await soon(async () => { await unfold(); return admin.locator('nav[aria-label="Pages: roles and access profiles"]').isVisible(); }));
    await look(admin, 'Many objects, who is affected', 'many-affected');
    await admin.click('[role=tab]:has-text("Evidence")');
    check('and what was checked', await soon(() => admin.locator('nav[aria-label="Pages: checked objects"]').isVisible()));
    await admin.click('[role=tab]:has-text("Plan")');
    await approve(made.deploymentId);
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await doneDeploying();
    // Two of them only: found by name, named everywhere afterwards, and the rest stays.
    const main = () => admin.locator('main').innerText();
    await admin.click('button:has-text("Roll back") >> nth=0');
    await admin.click('label:has-text("Only some objects")');
    check('the objects to choose from are in pages', await soon(() => admin.locator('nav[aria-label="Pages: objects"]').isVisible()));
    await admin.getByLabel('Find an object').fill('many 07');
    await admin.locator('.pick label:has-text("Acme Many 07") input').first().check();
    await admin.getByLabel('Find an object').fill('many 08');
    await admin.locator('.pick li:has(strong:text-is("Acme Many 08")) input').check();
    await admin.getByLabel('Why roll back?').fill('Wrong description');
    check('the button and the text say what goes', await soon(async () => /This deletes Acme Many 07, Acme Many 08 in/.test(await main())) && await admin.locator('button.btn-danger:has-text("Roll back 2 objects")').isEnabled(), (await main()).slice(-1500));
    await look(admin, 'Rolling back only some objects', 'some-choose');
    await admin.click('button.btn-danger:has-text("Roll back 2 objects")');
    check('they are gone, and the page names them and what stays', await soon(async () => /Objects rolled back on their own[\s\S]*Acme Many 0[78]/.test(await main()) && /Still deployed \(70\)/.test(await main())), (await main()).slice(0, 900));
    check('the others are still there', !('ROLE::Acme Many 08' in qa.objects) && 'ROLE::Acme Many 09' in qa.objects && keys.filter((k) => k in qa.objects).length === 70);
    check('the status says so', /2 rolled back/.test(await main()));
    await look(admin, 'Some objects rolled back', 'some-done');
    await doneDeploying();
    await admin.click('button:has-text("Roll back") >> nth=0');
    check('what a rollback deletes is in pages too', await soon(() => admin.locator('nav[aria-label="Pages: added objects"]').isVisible()));
    await admin.getByLabel('Why roll back?').fill('test');
    check('with new objects only there is nothing to tick, and the button says what it deletes', await admin.locator('label:has-text("Also delete the")').count() === 0 && /Rolling back deletes the 70 objects/.test(await admin.locator('main').innerText()));
    await admin.click('button.btn-danger:has-text("Roll back and delete 70 objects")');
    await admin.waitForSelector('[aria-labelledby=rolled] summary:has-text("Show the 70 names")', { timeout: 60_000 });
    await admin.click('[aria-labelledby=rolled] summary:has-text("Show the 70 names")');
    check('70 names are a number, and there a page at a time on request', await admin.locator('[aria-labelledby=rolled] app-names li').count() === 25 && await height() < 9000, `${await admin.locator('[aria-labelledby=rolled] app-names li').count()} shown, ${await height()} px`);
    await look(admin, 'Many objects, rolled back', 'many-rolled-back');
    check('all of them are gone', !keys.some((k) => k in qa.objects));
  });

  // ------------------------------------------------------------------ the people of a plan, by name
  await step('people by name', async () => {
    for (let n = 1; n <= 30; n++) qa.addIdentity(`named-${String(n).padStart(2, '0')}`, `Acme Namer ${n}`, 'Employees', { name: `Acme Namer ${n}`, dept: 'Naming' });
    for (let n = 1; n <= 30; n++) qa.identities[`named-${String(n).padStart(2, '0')}`].attributes = { department: 'Naming' };
    const naming = (name, value) => sbx.add(item('ROLE', name, { name, enabled: true, requestable: false, owner: { type: 'IDENTITY', id: RILEY, name: 'Riley Stone' }, accessProfiles: [], membership: { type: 'STANDARD', criteria: { operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.department' }, stringValue: value, children: [] } } }));
    qa.identities['named-30'].attributes = { department: 'Naming Two' };
    naming('Acme Naming', 'Naming'); naming('Acme Second', 'Naming Two');
    await newPlan('BTN-N1', ['Acme Naming', 'Acme Second']);
    await admin.click('[role=tab]:has-text("Who is affected")');
    const row = admin.locator('section[aria-labelledby=reach] .hits > li', { hasText: 'Acme Naming' }).first(), text = await row.innerText();
    check('one line for what happens and to how many, and the names only when somebody asks', /29 people get it/.test(text) && !/Acme Namer/.test(text), text);
    const box = admin.locator('app-people-panel dialog'), rows = box.locator('tbody tr');
    check('the list is not on the page before somebody asks', await box.count() === 0);
    await look(admin, 'Whom each object touches', 'whom-each-object');
    await row.locator('button.show-people').first().click();
    await rows.first().waitFor();
    check('all of them in the panel, 20 on a page', await rows.count() === 20 && /1 to 20 of 29/.test(await box.innerText()), await box.innerText());
    await look(admin, 'People by name', 'people-by-name');
    await box.locator('button:has-text("Next")').click();
    check('the rest on the next page', await soon(async () => await rows.count() === 9));
    await box.locator('input[type=search]').fill('Namer 17');
    check('one of them is found by name', await soon(async () => await rows.count() === 1));
    const [file] = await Promise.all([admin.waitForEvent('download'), box.locator('button:has-text("Download as CSV")').click()]);
    const lines = readFileSync(await file.path(), 'utf8').trim().split('\r\n');
    check('the file holds everybody, whatever is searched', lines.length === 30 && /Name.*User name.*Email/.test(lines[0]) && lines.some((l) => l.includes('Acme Namer 29')), `${lines.length} ${lines[0]}`);
    await box.locator('summary:has-text("Check it in SailPoint")').click();
    check('with the search for SailPoint', await soon(async () => /attributes\.department/.test(await box.locator('pre').innerText())), await box.locator('.scroll').innerText());
    await box.locator('select').selectOption({ label: 'Acme Second (Role)' });
    check('another object is picked without closing', await soon(async () => await rows.count() === 1 && /Acme Namer 30/.test(await rows.first().innerText())));
    await admin.keyboard.press('Escape');
    check('Escape closes it', await soon(async () => await box.count() === 0));
    await admin.click('button:has-text("Show who gains access")');
    await rows.first().waitFor();
    check('the number at the top opens all objects together', /1 to 20 of 30/.test(await box.innerText()) && /All objects \(2\)/.test(await box.innerText()), await box.innerText());
    const size = admin.viewportSize();
    await admin.setViewportSize({ width: 390, height: 844 });
    check('it fills a phone and does not push the page wider', await box.evaluate((e) => Math.round(e.getBoundingClientRect().width) === 390 && document.documentElement.scrollWidth <= 390));
    await look(admin, 'People by name on a phone', 'people-by-name-narrow');
    await admin.setViewportSize(size);
    await box.locator('button[aria-label=Close]').click();
    check('the cross closes it', await soon(async () => await box.count() === 0));
    await admin.click('button:has-text("Show who gains access")');
    await rows.first().waitFor();
    await admin.mouse.click(40, 300);
    check('and a press beside it', await soon(async () => await box.count() === 0));
    for (let n = 1; n <= 30; n++) delete qa.identities[`named-${String(n).padStart(2, '0')}`];
  });

  // ------------------------------------------------------------------ a plan with nothing in it says so once
  await step('nothing to deploy', async () => {
    const same = () => item('TRANSFORM', 'Acme Same', { name: 'Acme Same', type: 'static', attributes: { value: 'x' } });
    sbx.add(same()); qa.add(same());
    const job = await admin.evaluate(async () => { const me = await (await fetch('/api/auth/me')).json(); return await (await fetch('/api/deployments', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ ticket: 'BTN-SAME', title: 'Nothing new', keys: ['TRANSFORM::Acme Same'], canaries: [], includeDependencies: false }) })).json(); });
    await page(`deployment?id=${job.runId}`);
    await planned();
    const text = await admin.locator('main').innerText();
    check('nothing to deploy is said once, and nothing is to fix or to approve', (text.match(/Nothing to deploy/g) ?? []).length === 1 && !/needs fixing|to fix|can be left out|Not sent for approval/.test(text), text.slice(0, 900));
    await look(admin, 'A plan with nothing to deploy', 'plan-nothing');
  });

  // ------------------------------------------------------------------ secrets on the deploy screen, held-back and paused deploys
  await step('typed secret', async () => {
    sbx.add(item('SOURCE', 'Acme Ledger', { name: 'Acme Ledger', connectorName: 'JDBC', owner: { type: 'IDENTITY', id: RILEY, name: 'Riley Stone' }, connectorAttributes: { url: 'x', password: 'sandbox-pw', encrypted: 'password' } }));
    const id = await newPlan('BTN-5', ['Acme Ledger']);
    await approve(id);
    await admin.locator('input[type=password]').fill('typed-secret');
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await doneDeploying();
    check('a secret typed at deploy reaches the new source, and is kept nowhere', qa.objects['SOURCE::Acme Ledger']?.object.connectorAttributes.password === 'typed-secret' && !JSON.stringify(await plan(id)).includes('typed-secret'));
    // One that Settings reads from a variable nobody set: asked for here, also from a file with the secrets of many applications.
    await setSettings({ 'extras.secret_env': [{ key: 'SOURCE::Acme Stock', field: 'connectorAttributes.password', tenant: 'Test', env: 'ISCDM_SECRET_STOCK' }] });
    sbx.add(item('SOURCE', 'Acme Stock', { name: 'Acme Stock', connectorName: 'JDBC', owner: { type: 'IDENTITY', id: RILEY, name: 'Riley Stone' }, connectorAttributes: { url: 'x', password: 'sandbox-pw', encrypted: 'password' } }));
    const stock = await newPlan('BTN-5S', ['Acme Stock']);
    await approve(stock);
    check('a secret whose variable is not set is asked for on the deploy screen', await soon(async () => /connectorAttributes.password\s*Needed/.test(await admin.locator('#deploy').innerText())), await admin.locator('#deploy').innerText());
    await admin.setInputFiles('#deploy input[type=file]', { name: 'secrets.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ISCDM_SECRET_STOCK: 'from-a-file', ISCDM_SECRET_OTHER: 'x' })) });
    await admin.waitForSelector('text=1 of 1 filled in from secrets.json');
    check('a name the plan has no use for is said', /Not used here: ISCDM_SECRET_OTHER\./.test(await admin.locator('#deploy').innerText()));
    await admin.setInputFiles('#deploy input[type=file]', { name: 'secrets.csv', mimeType: 'text/csv', buffer: Buffer.from('Name,Value\nISCDM_SECRET_STOCK,"from,a ""file"""\n') });
    await admin.waitForSelector('text=1 of 1 filled in from secrets.csv');
    check('a CSV file is read, with commas and quotes in a value', await admin.locator('#deploy input[type=password]').inputValue() === 'from,a "file"');
    await admin.setInputFiles('#deploy input[type=file]', { name: 'secrets.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ISCDM_SECRET_STOCK: 'from-a-file' })) });
    await admin.waitForSelector('text=1 of 1 filled in from secrets.json');
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await doneDeploying();
    check('and the file gives it to the new source, and is kept nowhere', qa.objects['SOURCE::Acme Stock']?.object.connectorAttributes.password === 'from-a-file' && !JSON.stringify(await plan(stock)).includes('from-a-file'));
    // One name in two places is one box, and what was typed stays when the tenant is busy.
    await setSettings({ 'extras.secret_env': ['iqPassword', 'password'].map((f) => ({ key: 'SOURCE::Acme Twice', field: f === 'password' ? 'connectorAttributes.password' : 'connectorAttributes.iqPassword', tenant: 'Test', env: 'ISCDM_SECRET_TWICE' })) });
    sbx.add(item('SOURCE', 'Acme Twice', { name: 'Acme Twice', connectorName: 'JDBC', owner: { type: 'IDENTITY', id: RILEY, name: 'Riley Stone' }, connectorAttributes: { url: 'x', password: 'sandbox-pw', iqPassword: 'sandbox-pw', encrypted: 'password,iqPassword' } }));
    const twice = await newPlan('BTN-5T', ['Acme Twice']);
    await approve(twice);
    check('a secret used in two places has one box', await soon(async () => await admin.locator('#deploy input[type=password]').count() === 1), await admin.locator('#deploy').innerText());
    await admin.setViewportSize({ width: 390, height: 844 });
    const word = await admin.locator('#deploy .needed').evaluate((e) => ({ lines: e.getClientRects().length, wide: e.getBoundingClientRect().height < 40, room: parseFloat(getComputedStyle(e).marginLeft) }));
    check('on a phone "Needed" stands apart and stays in one piece', word.lines === 1 && word.wide && word.room >= 4, JSON.stringify(word));
    check('a box on a phone does not make it zoom', await admin.locator('#deploy input[type=password]').evaluate((e) => parseFloat(getComputedStyle(e).fontSize)) >= 16);
    await admin.setViewportSize({ width: 1440, height: 900 });
    await admin.locator('#deploy input[type=password]').fill('typed-once');
    await admin.route('**/deploy', (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Deployment X is being written' }) }), { times: 1 });
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await admin.waitForSelector('text=Deployment X is being written');
    check('what was typed stays when the tenant is busy', await admin.locator('#deploy input[type=password]').inputValue() === 'typed-once');
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await admin.waitForSelector('#deploy:has-text("What you typed was sent and is not kept here")');
    check('while it runs the boxes are gone and the page says so', await admin.locator('#deploy input[type=password]').count() === 0);
    await doneDeploying();
    const tw = qa.objects['SOURCE::Acme Twice']?.object.connectorAttributes ?? {};
    check('typed once, it reaches both places', tw.password === 'typed-once' && tw.iqPassword === 'typed-once', JSON.stringify(tw));
    await setSettings({ 'extras.secret_env': [] });
  });
  await step('left out and held back', async () => {
    await setSettings({ 'extras.features.workflow_route': true });
    const wf = (id, secret, body) => item('WORKFLOW', 'Acme Notify', { name: 'Acme Notify', enabled: true, owner: { type: 'IDENTITY', id: RILEY, name: 'Riley Stone' }, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } },
      definition: { start: 'Call', steps: { Call: { actionId: 'sp:http', attributes: { body, ...(secret ? { basicAuthPassword: secret } : {}) } }, End: { type: 'success' } } } }, id);
    sbx.add(wf('SBX-WF', '$.secrets.sbx-1', 'new')); qa.add(wf('QA-WF', null, 'old'));
    const id = await newPlan('BTN-6', ['Acme Notify', 'Cost Center 27']);
    await approve(id);
    await admin.locator('label:has-text("Leave out Acme Notify") input').check();
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await doneDeploying();
    check('a workflow left out at deploy stays as it was', qa.objects['WORKFLOW::Acme Notify'].object.definition.steps.Call.attributes.body === 'old');
    await admin.click('button:has-text("Deploy held-back objects")');
    await admin.waitForTimeout(2000); await idle();
    check('Deploy held-back objects deploys it afterwards, by the same rules', qa.objects['WORKFLOW::Acme Notify'].object.definition.steps.Call.attributes.body === 'new' && !JSON.stringify(qa.writes).includes('sbx-1'),
      JSON.stringify(qa.objects['WORKFLOW::Acme Notify'].object));
    sbx.objects['WORKFLOW::Acme Notify'].object.definition.steps.Call.attributes.body = 'newer'; delete qa.objects['WORKFLOW::Acme Notify'].object.definition.steps.Call.attributes.basicAuthPassword;
    qa.objects['WORKFLOW::Acme Notify'].object.enabled = true;
    await newPlan('BTN-7', ['Acme Notify', 'Cost Center 28']);
    const seven = idOf(admin);
    await replan(seven, () => admin.click('button:has-text("Plan again without it")'));
    check('Plan again without it leaves it out', (await plan(seven)).plan.requested.join() === 'TRANSFORM::Cost Center 28', JSON.stringify((await plan(seven)).plan.requested));
  });
  await step("the target's own addresses", async () => {
    for (const [t, word] of [[sbx, 'dev'], [qa, 'qa']]) Object.assign(t.objects['WORKFLOW::Acme Notify'].object.definition.steps.Call.attributes, { body: word, url: `https://hooks-${word}.acme.example/x` });
    const url = () => plan(idOf(admin)).then((d) => (d.plan.modifies['WORKFLOW::Acme Notify'] ?? []).some((c) => c.path.endsWith('.url')));
    await newPlan('BTN-OWN', ['Acme Notify']);
    const own = idOf(admin);
    await unfold();
    check('the target keeps its own address, and the page says so', !(await url()) && await admin.locator('text=keeps its own addresses and accounts').isVisible());
    await look(admin, 'Plan, own addresses kept', 'own-addresses');
    await replan(own, () => admin.click('button:has-text("Plan again with the sandbox\'s")'));
    await unfold();
    check('asked for, the sandbox address is planned', await url() && (await plan(own)).plan.risk.level === 'high' && await admin.locator("text=addresses and accounts replace the ones").isVisible());
    await replan(own, () => admin.click('button:has-text("Plan again and keep them")'));
    check('and back', !(await url()));
  });
  await step('roll back some', async () => {
    const owner = { type: 'IDENTITY', id: RILEY, name: 'Riley Stone' };
    sbx.add(item('ACCESS_PROFILE', 'Acme Part Access', { name: 'Acme Part Access', description: 'x', enabled: false, requestable: false, entitlements: [], owner, source: { type: 'SOURCE', id: 'SBX-HR', name: 'Acme HR' } }));
    const ap = sbx.objects['ACCESS_PROFILE::Acme Part Access'].self.id;
    sbx.add(item('ROLE', 'Acme Part Role', { name: 'Acme Part Role', description: 'x', enabled: false, requestable: false, owner, entitlements: [], accessProfiles: [{ type: 'ACCESS_PROFILE', id: ap, name: 'Acme Part Access' }] }));
    sbx.add(item('TRANSFORM', 'Acme Part Text', { type: 'static', attributes: { value: 'a' } }));
    const id = await newPlan('BTN-P', ['Acme Part Access', 'Acme Part Role', 'Acme Part Text']);
    await approve(id);
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await doneDeploying();
    await admin.click('button:has-text("Roll back") >> nth=0');
    await admin.click('label:has-text("Only some objects")');
    await admin.locator('.pick li:has(strong:text-is("Acme Part Access")) input').check();
    await admin.getByLabel('Why roll back?').fill('test');
    const main = () => admin.locator('main').innerText();
    check('one that stays uses it: said by name, and the button waits', await soon(async () => /Acme Part Access[^.]*can't be deleted while Acme Part Role uses it/.test(await main())) && await admin.locator('button.btn-danger:has-text("Roll back 1 object")').isDisabled(), (await main()).slice(-1200));
    await look(admin, 'An object that another one needs', 'some-needed');
    await admin.click('button:has-text("Roll these back too")');
    await admin.click('button.btn-danger:has-text("Roll back 2 objects")');
    check('both go, the third stays', await soon(async () => /Still deployed \(1\)/.test(await main())) && !('ROLE::Acme Part Role' in qa.objects) && !('ACCESS_PROFILE::Acme Part Access' in qa.objects) && 'TRANSFORM::Acme Part Text' in qa.objects);
  });
  await step('rule approval', async () => {
    const rule = (id, script) => item('CONNECTOR_RULE', 'Acme After Create', { name: 'Acme After Create', type: 'ConnectorAfterCreate', sourceCode: { version: '1.0', script } }, id);
    sbx.add(rule('SBX-RULE', 'return 2;')); qa.add(rule('QA-RULE', 'return 1;'));
    qa.ext.ruleDrafts.set('QA-RULE', { status: 'PENDING_APPROVAL', body: {} });
    const id = await newPlan('BTN-R', ['Acme After Create']);
    await approve(id);
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await doneDeploying(); await admin.reload(); await settle(admin);
    const text = () => admin.locator('main').innerText();
    check('a rule SailPoint holds for approval is said on the deployment', /not live yet/.test(await text()) && /waits for approval/.test(await text()), (await text()).slice(0, 900));
    await look(admin, 'A rule waiting for approval in SailPoint', 'rule-approval');
    const drafts = [...qa.ext.ruleDrafts.entries()];
    qa.ext.ruleDrafts.clear();
    await admin.click('button:has-text("Check again")');
    check('Check again sees that it is live', await soon(async () => !/not live yet/.test(await text())));
    // The same, rolled back while SailPoint still holds the request: nothing to delete, and the page says what is open.
    const live = Object.entries(qa.objects).filter(([k]) => k.startsWith('CONNECTOR_RULE::') && drafts.some(([, d]) => k.endsWith(`::${d.body.name}`)));
    for (const [k] of live) delete qa.objects[k];
    for (const [k, d] of drafts) qa.ext.ruleDrafts.set(k, d);
    await admin.click('button:has-text("Roll back") >> nth=0');
    await admin.getByLabel('Why roll back?').fill('test');
    check('nothing is offered for deleting that is not there', await admin.locator('label:has-text("Also delete the")').count() === 0);
    await admin.click('button:has-text("Roll back now")');
    check('a rollback of a rule that never was live says so', await soon(async () => /was never live, so there was nothing to remove/.test(await text()) && !/Couldn't delete/.test(await text())), (await text()).slice(0, 900));
    await look(admin, 'Rolled back, a request still open in SailPoint', 'rule-rolled-back');
    for (const [, d] of drafts) d.status = 'APPROVAL_REJECTED';
    await idle();
    await admin.click('button:has-text("Check again")');
    check('Check again clears it once the request is rejected', await soon(async () => /Rolled back\s*Complete/.test(await text())));
  });
  await step('waits', async () => {
    sbx.add(item('GOVERNANCE_GROUP', 'Acme Wait', { name: 'Acme Wait', description: 'x', owner: { type: 'IDENTITY', id: RILEY, name: 'Riley Stone' } }));
    const id = await newPlan('BTN-8W', ['Acme Wait']);
    await approve(id);
    qa.rateLimit.set('POST /workgroups/v1', { retryAfter: '900', times: 1 });
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await admin.waitForSelector('.callout.info:has-text("Waiting for SailPoint")', { timeout: 60_000 });
    check('a deploy SailPoint makes wait says that it goes on by itself, when, and why', await soon(async () => /It continues by itself at \d+ \w+, \d+:\d\d [AP]M \w+\. You don't need to do anything[\s\S]*SailPoint refused this[\s\S]*shares this allowance/.test(await admin.locator('.callout.info:has-text("Waiting for SailPoint")').innerText())));
    check('and is not shown as failed', await admin.locator('.callout.info:has-text("Waiting for SailPoint")').count() === 1);
    await look(admin, 'A deploy that waits', 'waits');
    await admin.click('button:has-text("Roll back now")');
    await admin.waitForTimeout(400);
    if (await admin.getByLabel('Why roll back?').isVisible().catch(() => false)) {
      await admin.getByLabel('Why roll back?').fill('test');
      await admin.locator('button.btn-danger:has-text("Roll back")').click();
    }
    await admin.waitForSelector('text=/Rolled back/', { timeout: 60_000 });
  });
  await step('paused', async () => {
    sbx.add(item('GOVERNANCE_GROUP', 'Acme One', { name: 'Acme One', description: 'x', owner: { type: 'IDENTITY', id: RILEY, name: 'Riley Stone' } }));
    sbx.add(item('GOVERNANCE_GROUP', 'Acme Two', { name: 'Acme Two', description: 'x', owner: { type: 'IDENTITY', id: RILEY, name: 'Riley Stone' } }));
    const id = await newPlan('BTN-8', ['Acme One', 'Acme Two']);
    await approve(id);
    await setSettings({ 'limits.resume_after_wait': false });
    qa.failWrites.add('Acme Two');
    await admin.click('button:has-text("Deploy to") >> nth=0');
    await admin.waitForSelector('button:has-text("Resume")', { timeout: 90_000 });
    await look(admin, 'A paused deploy', 'paused');
    qa.failWrites.clear();
    await admin.click('button:has-text("Roll back now")');
    await admin.waitForTimeout(400);
    if (await admin.getByLabel('Why roll back?').isVisible().catch(() => false)) {
      await admin.getByLabel('Why roll back?').fill('test');
      const also = admin.locator('label:has-text("Also delete the") input');
      if (await also.count()) await also.check();
      await admin.locator('button.btn-danger:has-text("Roll back")').click();
    }
    await admin.waitForSelector('text=/Rolled back/', { timeout: 60_000 });
    check('a paused deploy can be rolled back from its notice', true);
  });

  // ------------------------------------------------------------------ pages left open
  await step('left open', async () => {
    sbx.add(item('GOVERNANCE_GROUP', 'Acme Three', { name: 'Acme Three', description: 'x', owner: { type: 'IDENTITY', id: RILEY, name: 'Riley Stone' } }));
    const id = await newPlan('BTN-9', ['Acme Three']);
    await sent(id); await page('deployments'); await page(`deployment?id=${id}`);
    const back = (p) => p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
    const open = await admin.context().newPage(); await open.goto(`${w.url}/#/deployments`); await settle(open);
    const list = await approver.context().newPage(); await list.goto(`${w.url}/#/approvals`); await settle(list);
    const row = () => open.locator('tr', { hasText: 'BTN-9' }).first().innerText();
    check('the list says that it waits for approval', /Waiting for approval/.test(await row()), await row());
    check('and it is on Approvals', /BTN-9/.test(await list.locator('main').innerText()));
    await approver.goto(`${w.url}/#/deployments`); await approver.goto(`${w.url}/#/deployment?id=${id}`); await settle(approver);
    await approver.click('button:has-text("Approve")'); await approver.waitForSelector('button:has-text("Approve")', { state: 'detached' });
    await back(open); await back(list); await back(admin);
    check('a list left open shows the approval by itself', await soon(async () => /Approved, not deployed/.test(await row())), await row());
    check('Approvals left open no longer lists it', await soon(async () => !/BTN-9/.test(await list.locator('main').innerText())));
    check('the deployment left open can be deployed', await soon(async () => admin.locator('button:has-text("Deploy to")').first().isEnabled()));
    await open.close(); await list.close();
  });

  // ------------------------------------------------------------------ changes made outside the app
  await step('drift', async () => {
    const checkNow = async () => { await admin.locator('button:has-text("Check now")').first().click(); await admin.waitForTimeout(800); await admin.waitForSelector('button:has-text("Check now"):not([disabled])', { timeout: 60_000 }); };
    await setSettings({ 'drift.only_deployments': ['Test'] });
    await page('deployments'); await admin.reload(); await settle(admin);
    await checkNow();
    qa.objects['TRANSFORM::Email Lower Case'].object.attributes = { note: 'first change by hand' };
    await checkNow();
    check('a tenant changed only through deployments counts a change by hand as a violation', await soon(async () => /1 violation\b/.test(await admin.locator('main').innerText())), (await admin.locator('main').innerText()).slice(0, 1500));
    check('and has no way to accept it without a word', await admin.locator('button:has-text("Accept as is")').count() === 0);
    await admin.locator('.linklike[aria-expanded]').first().click();
    const reason = admin.getByLabel(/reason for accepting/), accept = admin.getByRole('button', { name: 'Accept with this reason' });
    check('a reason is needed first', await accept.isDisabled());
    await look(admin, 'A tenant changed only through deployments', 'violation');
    await reason.fill('Agreed with the owner, CHG9'); await accept.click();
    await admin.waitForSelector('button:has-text("Accept with this reason")', { state: 'detached' });
    check('with a reason it is accepted', await soon(async () => /Accepted by alex\.morgan/.test(await admin.locator('main').innerText())));
    await setSettings({ 'drift.only_deployments': [] });
    await page('deployments'); await admin.reload(); await settle(admin);
    const row = admin.locator('button:has-text("Check now")').first();
    await row.click(); await admin.waitForTimeout(800); await admin.waitForSelector('button:has-text("Check now"):not([disabled])', { timeout: 60_000 });
    qa.objects['TRANSFORM::Email Lower Case'].object.attributes = { note: 'changed by hand' };
    await admin.locator('button:has-text("Check now")').first().click(); await admin.waitForTimeout(800); await admin.waitForSelector('button:has-text("Check now"):not([disabled])', { timeout: 60_000 });
    await admin.waitForSelector('button:has-text("Accept as is")');
    await admin.locator('.linklike[aria-expanded]').first().click();
    check('a change made outside the app is found and listed', await soon(async () => (await admin.locator('main').innerText()).includes('Email Lower Case')), (await admin.locator('main').innerText()).slice(0, 1500));
    await look(admin, 'Changes outside the app', 'drift');
    const attention = admin.locator('main .linklike:not([aria-expanded])', { hasText: /change|see|show/i });
    if (await attention.count()) await attention.first().click();
    await admin.click('button:has-text("Accept as is")');
    await admin.waitForSelector('button:has-text("Accept as is")', { state: 'detached' });
    check('accepting makes it the new starting point', true);
    await admin.locator('.panel', { has: admin.locator('#drift') }).getByRole('button', { name: 'History' }).click();
    const past = admin.locator('app-outside-history'); await past.locator('tbody tr').first().waitFor();
    check('the history says what was found, that nobody is named for it, and that it was accepted', /Email Lower Case[\s\S]*names nobody[\s\S]*Accepted by/.test(await past.innerText()), await past.innerText());
    const [csv] = await Promise.all([admin.waitForEvent('download'), past.getByRole('button', { name: /Download for Excel/ }).click()]);
    check('and downloads for Excel', /^\ufeffTenant,Stage,Type,Object,Change/.test(readFileSync(await csv.path(), 'utf8')));
    await look(admin, 'History of changes outside the app', 'outside-history');
  });

  // ------------------------------------------------------------------ names per tenant
  await step('names', async () => {
    qa.add(item('TRANSFORM', 'Area 01', { type: 'static', attributes: { value: 'old' } }));
    sbx.add(item('WORKFLOW', 'Cost Center news', { name: 'Cost Center news', enabled: false, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'End', steps: { End: { type: 'success' }, Say: { type: 'action', attributes: { text: 'Cost Center 01' } } } } }));
    await page('deployment-new'); await compare();
    await go('names');
    const box = admin.locator('#s-names');
    check('names are off until somebody switches them on', !await box.getByLabel('Use names per tenant').isChecked());
    await box.getByLabel('Use names per tenant').check();
    await box.locator('button:has-text("Add a name")').first().click();
    const selects = box.locator('.card select');
    check('a new name is for one kind', await selects.inputValue() === 'SOURCE');
    await selects.selectOption('TRANSFORM');
    await box.getByLabel('Name in the sandbox').fill('Cost Center *');
    const there = box.locator('.card input[placeholder="*-Prod"]').first();
    await there.fill('Area');
    check('a name that can not work says why', await soon(async () => /needs a \* too/.test(await box.innerText())));
    await there.fill('Area *');
    check('it says how many objects match, and how many are there already', await soon(async () => /Matches 30 objects/.test(await box.innerText()) && /1 of these names is in acme-qa already/.test(await box.innerText())), await box.innerText());
    await look(admin, 'Settings, Names per tenant', 'settings-names');
    await saveAll();
    const id = await newPlan('NAMES1', ['Cost Center 01', 'Cost Center 02', 'Cost Center news'], async () => {
      await admin.getByLabel('Search by name or type').fill('Cost Center 02');
      check('the object to choose says what it is called there', await soon(async () => /In acme-qa: Area 02/.test(await admin.locator('main').innerText())), (await admin.locator('main').innerText()).slice(0, 900));
      await admin.getByLabel('Search by name or type').fill('');
    });
    const p = await plan(id), names = admin.locator('#names');
    check('an object that is there already stops the plan until somebody links it', /TRANSFORM::Area 01 already exists in/.test((p.plan.blockers || []).join()), JSON.stringify(p.plan.blockers));
    check('the plan names both', /Cost Center 02\s+becomes\s+Area 02|Cost Center 02[\s\S]{0,20}Area 02/.test(await names.innerText()), await names.innerText());
    await look(admin, 'A plan with other names', 'plan-names');
    await names.getByRole('button', { name: 'Link it' }).click();
    await names.getByRole('button', { name: 'Change it' }).click();
    await replan(id, () => names.getByRole('button', { name: 'Plan again with these answers' }).click());
    const q = await plan(id);
    check('answered, it can be approved, and the text is changed', !(q.plan.blockers || []).length && q.plan.nameQuestions.every((x) => x.answer === 'yes') && q.plan.substitutions.some((x) => x.to === 'Area 01'), JSON.stringify([q.plan.blockers, q.plan.nameQuestions]));
    check('the one who approves sees the answers open, above what will be written', await admin.evaluate(() => { const n = document.getElementById('names'), o = document.getElementById('order'); return n.open && n.getBoundingClientRect().top < o.getBoundingClientRect().top && /2 to confirm/.test(n.innerText); }));
    const top = await admin.locator('details', { has: admin.locator('#checks') }).first().innerText();
    check('and what the approval confirms is in the list at the top', /Transform Area 01 already exists in/.test(top) && /1 text changes to the name used in/.test(top), top.slice(0, 700));
    check('the plan says what the author chose', /chose "(Link it|Change it)"\. It counts once somebody else approves/.test(await admin.locator('#names').innerText()));
    check('nothing is made twice', q.plan.adds.join() === 'TRANSFORM::Area 02,WORKFLOW::Cost Center news' && Object.keys(q.plan.modifies).join() === 'TRANSFORM::Area 01', JSON.stringify([q.plan.adds, Object.keys(q.plan.modifies)]));
  });

  // ------------------------------------------------------------------ who is asked, in which order
  await step('uid', async () => {
    const before = (await settings()).people.viewers;
    w.qa.addIdentity('uid-person', 'jules.moore', 'Employees', { name: 'jules.moore', displayName: 'Jules Moore' }); w.qa.identities['uid-person'].attributes = { uid: '471100' };
    await setSettings({ 'people.viewers': { groups: before.groups, users: [...before.users, '471100', 'no.such', 'Jules Moore'] } });
    await page('deployments'); await admin.reload(); await page('deployment-settings#people');
    const said = admin.locator('.unknown-person'), found = async (p) => (await p.locator('main').innerText()).replace(/\s+/g, ' '), field = admin.getByLabel('Who can view the Deployments page people'), all = async () => (await said.allInnerTexts()).join();
    check('a name nobody has is said, and the others were written as the user name', await soon(async () => /display name or uid no\.such/.test(await all()) && !/471100|Jules/.test(await all()) && /jules\.moore/.test(await field.inputValue())), [await all(), await field.inputValue()]);
    await admin.locator('#s-people').screenshot({ path: `${process.env.SHOTS ?? '/tmp/shots'}/uid.png` });
    await setSettings({ 'people.viewers': { groups: before.groups, users: before.users } });
    w.qa.addIdentity('uid-two', 'jules.m', 'Employees', { name: 'jules.m', displayName: 'Jules Moore' });
    await admin.reload(); await page('deployment-settings#people');
    await field.fill([...before.users, '471100'].join(', ')); await admin.getByRole('button', { name: 'Save' }).first().click();
    check('saving says who was found', await soon(async () => /471100 was found in SailPoint and saved as jules\.moore\./.test(await found(admin))), (await found(admin)).slice(0, 600));
    await field.fill([...before.users, 'Jules Moore'].join(', ')); await admin.getByRole('button', { name: 'Save' }).first().click();
    check('a display name of two people asks which one', await soon(async () => /Jules Moore fits 2 people\. Choose one:/.test(await all())), await all());
    await admin.getByRole('button', { name: 'jules.m', exact: true }).click();
    check('the one who is chosen takes its place', await soon(async () => /jules\.m$/.test(await field.inputValue()) && !/Jules Moore/.test(await field.inputValue())), await field.inputValue());
    await setSettings({ 'people.viewers': before });
  });
  await step('levels', async () => {
    const s0 = await settings(), ref = (type, name, id) => ({ type, name, id }), owner = ref('IDENTITY', 'Riley Stone', RILEY), { prd } = w, shots = process.env.SHOTS ?? '/tmp/shots';
    await setSettings({ 'notifications.time_zone': 'America/New_York' });
    await page('deployments'); await admin.reload(); await page('deployment-settings#people');
    const pick = async (n) => admin.getByLabel('Levels of approval', { exact: false }).first().selectOption({ label: `${n} level${n === 1 ? '' : 's'}` });
    const panel = (n) => admin.locator('#s-people').screenshot({ path: `${shots}/levels-${n}.png` });
    const how = (t) => admin.locator('.choices label', { hasText: t }), chosen = async () => (await admin.locator('.choices label:has(input:checked) strong').innerText()).trim();
    check('the choice and the levels are one thing: a mix of its own is Custom', await chosen() === 'Custom', await chosen());
    await how('A second person approves').click();
    check('a second person is one level', await soon(async () => await admin.locator('#p-levels option:checked').innerText() === '1 level' && await chosen() === 'A second person approves'));
    await admin.getByLabel('Level 1 name').fill('Technical review');
    await admin.getByLabel('Level 1 people').fill('jordan.lee');
    check('one person at a level is said', await soon(async () => (await admin.locator('.alone.warn-text').count()) === 1));
    await panel(1);
    await pick(2);
    check('a level added by hand shows as Custom', await chosen() === 'Custom', await chosen());
    check('a second level comes with a name, for riskier changes', await admin.getByLabel('Level 2 name').inputValue() === 'Manager approval' && await admin.getByLabel('Level 2 when').inputValue() === 'risk');
    await how('Strict').click();
    check('strict is two levels, a ticket, and only this copy deploys', await soon(async () => await chosen() === 'Strict, for audited companies' && await admin.locator('#p-levels option:checked').innerText() === '2 levels' && await admin.locator('.row', { hasText: 'Only this copy of the app may deploy' }).getByRole('checkbox').isChecked() && await admin.locator('.row', { hasText: 'A change ticket is required' }).getByRole('checkbox').isChecked()));
    check('under Strict the second level applies to every change, also one with a low risk', await soon(async () => await admin.getByLabel('Level 2 when').inputValue() === 'always'));
    await admin.getByLabel('Level 2 when').selectOption('risk');
    check('only for riskier changes is not Strict any more', await soon(async () => await chosen() === 'Custom'));
    await how('Strict').click();
    check('which tenant is Production is said', /For Production: acme-prod\./.test(await admin.locator('#s-people').innerText()));
    await admin.getByLabel('Level 1 people').fill('jordan.lee, sam.rivera');
    await admin.getByLabel('Level 2 people').fill('casey.jones, riley.stone');
    await panel(2);
    await pick(3);
    await admin.getByLabel('Level 3 people').fill('sam.rivera, mei.chen');
    await admin.getByLabel('Level 3 approvals').fill('2');
    await admin.getByLabel('Level 3 when').selectOption('production');
    await admin.click('.band button:has-text("Save settings")');
    check('a level that can never be finished is not saved, with who is missing and why', await soon(async () => /For Production: Level 3, "Level 3", needs 2 approvals, and can be left with 1: sam\.rivera is also an author, and nobody approves their own change\. sam\.rivera can have approved "Technical review" already/.test(await admin.locator('.callout.bad').innerText())), await admin.locator('body').innerText());
    await admin.locator('.callout.bad').screenshot({ path: `${shots}/levels-refused.png` });
    await admin.getByLabel('Level 3 people').fill('mei.chen, noor.haddad');
    await panel(3);
    await admin.getByLabel('Level 3 name').fill('Manager approval');
    await admin.click('.band button:has-text("Save settings")');
    check('two levels with one name are refused', await soon(async () => /two levels have the same name/.test(await admin.locator('body').innerText())));
    await how('A second person approves').click();
    check('back to one level takes the others away', await soon(async () => await admin.locator('#p-levels option:checked').innerText() === '1 level' && !(await admin.locator('.row', { hasText: 'Only this copy of the app may deploy' }).getByRole('checkbox').isChecked())));
    await pick(2);
    await admin.getByLabel('Level 2 people').fill('casey.jones, riley.stone');
    check('without Strict the manager can be asked for riskier changes only', await admin.getByLabel('Level 2 when').inputValue() === 'risk');
    await admin.locator('.row', { hasText: 'Other targets have their own levels' }).getByRole('checkbox').check();
    await admin.getByLabel('Other targets, level 1 people').fill('jordan.lee');
    await look(admin, 'Settings, levels of approval', 'settings-levels');
    await saveAll();
    const l = (await settings()).people.levels;
    check('the levels are saved', l.check && l.levels.map((x) => `${x.name}|${x.users}|${x.count}|${x.when}`).join(';') === 'Technical review|jordan.lee,sam.rivera|1|always;Manager approval|casey.jones,riley.stone|1|risk' && l.other_levels.length === 1, JSON.stringify(l));

    // One deployment for everything below: a role for three people, a changed access profile and a new group nobody is in yet.
    const byRule = { type: 'STANDARD', criteria: { operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.department' }, stringValue: 'Finance' } };
    const hr = (t) => ref('SOURCE', 'Acme HR', t.objects['SOURCE::Acme HR'].self.id), ap = (t, d) => item('ACCESS_PROFILE', 'Acme Ledger Approve', { name: 'Acme Ledger Approve', description: d, enabled: true, requestable: true, owner, source: hr(t), entitlements: [ref('ENTITLEMENT', 'Ledger Read', `${t.name}-e1`)] });
    const mine = sbx.add(ap(sbx, 'Approve entries in the ledger')); for (const t of [qa, prd]) t.add(ap(t, 'Ledger'));
    for (const x of Object.values(prd.identities)) if (['Kim Park'].includes(x.name)) x.attributes.email = `${x.name.toLowerCase().replace(' ', '.')}@acme.example`;
    sbx.groups['Acme Finance Approvers'] = { id: 'wg-fin', members: [{ id: 'm1', name: 'Kim Park', email: 'kim.park@acme.example' }, { id: 'm2', name: 'Noor Haddad', email: 'noor.haddad@acme.example' }] };
    sbx.add(item('GOVERNANCE_GROUP', 'Acme Finance Approvers', { name: 'Acme Finance Approvers', description: 'Approves requests of Finance', owner }));
    sbx.add(item('ROLE', 'Acme Finance Reviewer', { name: 'Acme Finance Reviewer', description: 'Reviews the ledger', enabled: true, requestable: false, owner, membership: byRule, accessProfiles: [ref('ACCESS_PROFILE', 'Acme Ledger Approve', mine.self.id)], entitlements: [] }));
    await setSettings({ stages: s0.stages?.length ? s0.stages.map((x) => ({ ...x, requires_previous: false })) : (await admin.evaluate(async () => (await (await fetch('/api/deployments/settings')).json()).settings.stages)).map((x) => ({ ...x, requires_previous: false })) });
    const stagePlan = (stage, ticket) => admin.evaluate(async ([st, t]) => {
      const me = await (await fetch('/api/auth/me')).json();
      const j = await (await fetch('/api/deployments', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ ticket: t, title: 'Finance roles for the new team', keys: ['ROLE::Acme Finance Reviewer', 'ACCESS_PROFILE::Acme Ledger Approve', 'GOVERNANCE_GROUP::Acme Finance Approvers'], canaries: [], stage: st }) })).json();
      if (!j.id) return JSON.stringify(j);
      for (let i = 0; i < 300; i++) { const s = await (await fetch(`/api/deployments/jobs/${j.id}`)).json(); if (s.status !== 'running') return s.status === 'succeeded' ? j.deploymentId : JSON.stringify(s); await new Promise((r) => setTimeout(r, 100)); }
      return 'slow';
    }, [stage, ticket]);

    // On the way to Test: one approval, and what follows is said in plain words.
    const first = await stagePlan('Test', 'CHG-2041');
    await page('deployments'); await page(`deployment?id=${first}`); await admin.waitForSelector('h2:has-text("Check before you send it")');
    const test = await admin.locator('main').innerText();
    check('what follows Test is said as what follows', /After this: Production \(acme-prod\), once this deployment is verified\./.test(test) && !/hasn't been deployed/.test(test), test.slice(-900));
    check('Test has no PRODUCTION label and its own level', !(await admin.locator('.badge.production').count()) && !/Manager approval/.test(await admin.locator('.steps').innerText()));
    for (const t of ['Plan again', 'Change report']) check(`"${t}" is there once`, (await admin.locator(`button:visible:text-is("${t}"), button:visible:has-text("${t}")`).filter({ hasNotText: 'Change and' }).count()) === 1);

    const id = await stagePlan('Production', 'CHG-2042');
    const found = async (p) => (await p.locator('main').innerText()).replace(/\s+/g, ' ');
    await page('deployments'); await page(`deployment?id=${id}`); await admin.waitForSelector('h2:has-text("Check before you send it")');
    const bar = async (p) => (await p.locator('.steps li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    check('the check is a step of its own and says who it waits for', (await bar(admin)).some((t) => /Developer check Waiting for Alex Morgan/.test(t)) && (await bar(admin)).some((t) => /Manager approval/.test(t)), JSON.stringify(await bar(admin)));
    const send = admin.locator('button:has-text("send for approval")');
    check('it can not be sent without the notes', await send.isDisabled());
    check('a found point says what was looked up, when and with which answer', /Found: ?Acme Finance Approvers starts empty in acme-prod, because SailPoint doesn't copy the members of a group\. 1 of its 2 members is not in acme-prod yet: Noor Haddad\. Until members are added[\s\S]*Looked up in acme-prod .*(EST|EDT|UTC|GMT)/.test(await found(admin)), (await found(admin)).slice(900, 2400));
    await admin.locator('details.proof summary').first().click();
    check('how it was checked is one click away: the request and the answer', /POST \/\S+ on acme-prod, answer 200/.test(await admin.locator('details.proof').first().innerText()) && /Noor Haddad \(noor\.haddad@acme\.example\): not found/.test(await admin.locator('details.proof').first().innerText()), await admin.locator('details.proof').first().innerText());
    await admin.click('button:has-text("as a step after the deployment")');
check('the step has a person, the developer at first', await soon(async () => await admin.getByLabel('Who does this step?').inputValue() === 'alex.morgan'));
    check('who is added is filled in from the sandbox', await soon(async () => await admin.getByLabel('Who is added?').inputValue() === 'kim.park@acme.example, noor.haddad@acme.example'));
    check('people get access and nobody looks at them afterwards: test identities are recommended', /Recommended: The access of 3 people changes, and no test identities are chosen\./.test(await found(admin)));
    check('the note is told what it has to answer', /Your note has to answer this: Say how this person is created in acme-prod, and when the members are added\./.test(await found(admin)));
    check('the fact stands beside the note, whatever the note says', /When this deploys: The group has 0 members\./.test(await found(admin)));
    check('the planned time belongs to the request: above the button', await admin.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /send for approval/.test(x.innerText)), i = document.querySelector('input[type=datetime-local]'); return i.getBoundingClientRect().top < b.getBoundingClientRect().top; }));
    await admin.getByLabel('Your note for the approvers').first().fill('Noor is created by the HR load tonight. I add both right after deploying, on the same day.');
    await admin.getByLabel('Planned for').first().fill('2027-01-05T20:00'); await admin.getByLabel('Planned for').first().dispatchEvent('change'); await settle(admin);
    for (const f of await admin.getByLabel('Your note for the approvers').all()) if (!(await f.inputValue())) await f.fill('Agreed with the Finance team.');
    check('now it can be sent', await soon(() => send.isEnabled()));
    await look(admin, 'The developer checks first', 'plan-check');
    await approver.goto(`${w.url}/#/approvals`); await settle(approver);
    check('nobody is asked before that', !/CHG-2042/.test(await approver.locator('main').innerText()));
    await send.click();
    check('sent, it waits for the technical review', await soon(async () => /Waiting for Technical review/.test(await admin.locator('main').innerText())));
    check('the step bar says who is next', (await bar(admin)).some((t) => /Technical review Waiting for Jordan Lee or Sam Rivera/.test(t)), JSON.stringify(await bar(admin)));
    await approver.goto(`${w.url}/#/deployments`); await approver.goto(`${w.url}/#/deployment?id=${id}`); await settle(approver);
    check('a colleague gets the whole plan, with the notes', await approver.locator('#checks').isVisible() && /You are the first to approve/.test(await approver.locator('main').innerText()) && /Alex Morgan: "Noor is created by the HR load tonight\./.test(await approver.locator('main').innerText()));
    await approver.locator('textarea').first().fill('Rules and names are right. Tested in the sandbox.');
    await approver.click('button:text-is("Approve")');
    check('approving for Production is asked once more', /Approve CHG-2042 for Production \(acme-prod\)\?/.test(await approver.locator('[role=alertdialog]').innerText()));
    await approver.click('button:has-text("Go back")');
    check('and can be taken back', await soon(async () => await approver.locator('button:text-is("Approve")').isVisible() && !(await approver.locator('[role=alertdialog]').count())));
    await approver.click('button:text-is("Approve")'); await approver.click('button:has-text("Yes, approve for Production")');
    await approver.waitForSelector('button:text-is("Approve")', { state: 'detached' });
    // The message the manager gets, made from this very deployment.
    const { Run } = require('../../build-test/src/run.js'), L = require('../../build-test/src/lifecycle.js'), I = require('../../build-test/src/integrations.js'), { loadPolicy } = require('../../build-test/src/policy.js');
    const run = new Run(join(w.data, 'runs', id)), pol = loadPolicy(join(w.data, 'policy.json')); pol.notifications.email = { to: ['casey.jones@acme.example'], approver_group: false }; pol.app_url = 'https://deploy.acme.example'; pol.notifications.events = ['planned']; pol.notifications.time_zone = 'America/New_York';
    process.env.ISCDM_EMAIL_TRANSPORT = 'json'; process.env.ISCDM_WEB = '1';
    await L.askForApproval(run, pol, null, run.load('plan.json'));
    delete process.env.ISCDM_EMAIL_TRANSPORT; delete process.env.ISCDM_WEB;
    const mail = I.sentEmails.at(-1);
    check('the email of the manager: Production, the objects by name, who gets what, the risk and the note', /^PRODUCTION/.test(mail.text) && /Alex Morgan wants to add the governance group Acme Finance Approvers and the role Acme Finance Reviewer and change the access profile Acme Ledger Approve in acme-prod/.test(mail.text)
      && /3 people get the role Acme Finance Reviewer, with Acme Ledger Approve/.test(mail.text) && /Alex Morgan: "Noor is created by the HR load tonight\./.test(mail.text) && /Approved by Jordan Lee/.test(mail.text) && !/Risk: +Low/.test(mail.text), mail.text);
    check('its only link opens the page and decides nothing', (mail.html.match(/href="[^"]*"/g) ?? []).join() === `href="https://deploy.acme.example/#/deployment?id=${id}"`, (mail.html.match(/href="[^"]*"/g) ?? []).join());
    writeFileSync(`${process.env.SHOTS ?? '/tmp/shots'}/mail.html`, mail.html);
    const paper = await admin.context().newPage(); await paper.setViewportSize({ width: 680, height: 900 }); await paper.setContent(mail.html); await paper.screenshot({ path: `${process.env.SHOTS ?? '/tmp/shots'}/picture-1-email.png`, fullPage: true }); await paper.close();

    // Named only as the manager, and in no other list: the page opens and the menu has Approvals.
    await setSettings({ 'people.viewers': { groups: [], users: ['sam.rivera'] } });
    const boss = await signIn('casey-jones');
    check('a manager named nowhere else gets to Approvals from the menu', (await boss.locator('nav.links').innerText()).includes('Approvals'), await boss.locator('body').innerText());
    await boss.goto(`${w.url}/#/approvals`); await settle(boss);
    const card = await boss.locator('.item', { hasText: 'CHG-2042' }).innerText();
    check('the card of a manager is plain, with what the colleague said and what could break', /Alex Morgan wants to add/.test(card) && /Technical review: Approved by Jordan Lee\. "Rules and names are right/.test(card) && /Found:.*starts empty in acme-prod/s.test(card) && /PRODUCTION/.test(card) && !/Risk low/.test(card), card);
    await look(boss, 'Approvals, as a manager', 'approvals-manager');
    await boss.goto(`${w.url}/#/deployment?id=${id}`); await settle(boss);
    const short = await boss.locator('main').innerText();
    check('so is the plan: the risk the developer saw, and no technical lists', !(await boss.locator('#checks').count()) && !(await boss.locator('[role=tab]').count()) && /Needs attention \(\d\)/.test(short) && /starts empty in acme-prod/.test(short) && /When this deploys: The group has 0 members/.test(short) && /Why you are asked/.test(short) && short.length < 4500, short);
    await boss.locator('details.who summary').first().click();
    check('the names are one click away', /Kim Park/.test(await boss.locator('details.who').first().innerText()));
    await boss.locator('details.who summary').first().click();
    await look(boss, 'A plan, as a manager', 'plan-manager');
    await boss.setViewportSize({ width: 390, height: 844 });
    check('and it fits a phone', await boss.evaluate(() => document.documentElement.scrollWidth <= 390));
    check('what is asked for stands above the buttons', await boss.evaluate(() => document.getElementById('short').getBoundingClientRect().top < document.getElementById('approval').getBoundingClientRect().top && !document.querySelector('.steps')));
    check('the menu of a manager has two pages', (await boss.locator('nav.links a').count()) === 2, await boss.locator('nav.links').innerText());
    await boss.screenshot({ path: `${process.env.SHOTS ?? '/tmp/shots'}/picture-1-phone.png`, fullPage: true });
    await look(boss, 'A plan, as a manager, phone', 'plan-manager-phone');
    await boss.setViewportSize({ width: 1360, height: 900 });
    await boss.click('button:has-text("Technical details")');
    check('one click away is the whole plan', await soon(() => boss.locator('#checks').isVisible()));
    check('there is no box to tick before Approve works', await boss.locator('button:text-is("Approve")').isEnabled() && !(await boss.getByLabel('I read the points that need attention').count()));
    await boss.click('button:text-is("Approve")'); await boss.click('button:has-text("Yes, approve for Production")'); await boss.waitForSelector('button:text-is("Approve")', { state: 'detached' });
    await boss.context().close();
    await page('deployments'); await page(`deployment?id=${id}`);
    check('both approved, it can be deployed', await soon(() => admin.locator('button:has-text("Deploy to")').first().isEnabled()));
    check('when it goes live and who starts it is said', /Planned for 5 Jan 2027, 8:00 PM EST, by Alex Morgan/.test(mail.text), mail.text);
    check('the email says why this person is asked', /Why you are asked: Manager approval is needed, because the access of 3 people changes and the risk is medium\./.test(mail.text.replace(/\s+/g, ' ')), mail.text);
    check('until when the approval counts is said', /Until \d+ \w+/.test(await admin.locator('section[aria-labelledby=approval]').innerText()), await admin.locator('section[aria-labelledby=approval]').innerText());
    check('well before the planned time: said at the button', /You would start this .* before the planned time, 5 Jan 2027, 8:00 PM/.test(await admin.locator('#deploy').innerText()), await admin.locator('#deploy').innerText());
    const noor = Object.values(prd.identities).find((x) => x.name === 'Noor Haddad'); if (noor) noor.attributes.email = 'noor.haddad@acme.example';
    await admin.locator('button:has-text("Deploy to")').first().click(); await doneDeploying();
    check('what was checked before the deployment stands before what was checked after it', await soon(() => admin.evaluate(() => { const t = (x) => document.getElementById(x)?.getBoundingClientRect().top, v = [...document.querySelectorAll('h2')].find((h) => /Post-deployment verification/.test(h.textContent)); return !!v && t('again-h') < v.getBoundingClientRect().top; })));
    check('where the times come from is said, with the page', /The times come from SailPoint's documentation: Managing Roles/.test(await found(admin)) && await admin.locator('a[href="https://documentation.sailpoint.com/saas/help/access/roles.html"]').count() > 0);
    check('what changed since the plan is shown', await soon(async () => /Checked again right before the deployment/.test(await found(admin)) && /Changed: ?Acme Finance Approvers starts empty in acme-prod[\s\S]*All 2 members/.test(await found(admin))), (await found(admin)).slice(0, 2500));
    check('the step is there after the deployment, and it is not finished before it', await soon(() => admin.locator('#after-h').isVisible()) && /Deployed, 1 step still to do/.test(await found(admin)), (await found(admin)).slice(0, 700));
    await page('deployments'); check('the list shows the open step', /CHG-2042[\s\S]{0,400}1 step still to do/.test(await admin.locator('main').innerText())); await page(`deployment?id=${id}`);
    await look(admin, 'After the deployment, with a step to do', 'plan-after');
    await admin.click('button:has-text("Show the members in acme-sandbox")');
    check('the members are looked up in the tenant of this deployment', await soon(async () => { const t = (await admin.locator('#after-h').locator('xpath=ancestor::section').innerText()).replace(/\s+/g, ' '); return /Kim Park Noor Haddad For reference/.test(t); }), await admin.locator('#after-h').locator('xpath=ancestor::section').innerText());
    prd.groups['Acme Finance Approvers'] = { id: 'wg-fin-prd', members: [{ id: 'p1', name: 'Kim Park', email: 'kim.park@acme.example' }] };
    await admin.click('button:has-text("Mark as done")');
    check('a tick without members is not believed', await soon(async () => /Marked done by Alex Morgan, .* but it isn't: Still missing in Acme Finance Approvers: Noor Haddad\. 1 of 2 are there, found by email address/.test(await found(admin))) && /Deployed, 1 step still to do/.test(await found(admin)), (await found(admin)).slice(0, 2500));
    await admin.locator('#after-h').locator('xpath=ancestor::section').screenshot({ path: `${shots}/step-not-done.png` });
    prd.groups['Acme Finance Approvers'] = { id: prd.groups['Acme Finance Approvers']?.id ?? 'wg-fin-prd', members: [{ id: 'p1', name: 'Kim Park', email: 'kim.park@acme.example' }, { id: 'p2', name: 'Noor Haddad', email: 'noor.haddad@acme.example' }] };
    await admin.click('button:has-text("Mark as done")');
    check('who did it is said, and the deployment is finished', await soon(async () => /Done by Alex Morgan/.test(await admin.locator('main').innerText()) && /Deployed and verified/.test(await admin.locator('main').innerText())));
    // New since the plan: somebody made a group of nearly the same name in the target. A member who is gone as well stops nothing.
    delete sbx.objects['GOVERNANCE_GROUP::Acme Finance Approvers']; sbx.groups['Acme Ledger Owners'] = { id: 'wg-own', members: sbx.groups['Acme Finance Approvers'].members };
    sbx.add(item('GOVERNANCE_GROUP', 'Acme Ledger Owners', { name: 'Acme Ledger Owners', description: 'Owns the ledger', owner }));
    if (noor) delete noor.attributes.email;
    await setSettings({ 'people.levels': { check: true, levels: [{ name: 'Approval', groups: [], users: ['jordan.lee'], count: 1, when: 'always' }], other_levels: null } });
    const third = await admin.evaluate(async () => {
      const me = await (await fetch('/api/auth/me')).json(), h = { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken };
      const j = await (await fetch('/api/deployments', { method: 'POST', headers: h, body: JSON.stringify({ ticket: 'CHG-2050', title: 'Owners of the ledger', keys: ['GOVERNANCE_GROUP::Acme Ledger Owners'], canaries: [], stage: 'Production' }) })).json();
      for (let i = 0; i < 300; i++) { const s = await (await fetch(`/api/deployments/jobs/${j.id}`)).json(); if (s.status !== 'running') break; await new Promise((r) => setTimeout(r, 100)); }
      const d = await (await fetch(`/api/deployments/${j.deploymentId}`)).json(), notes = Object.fromEntries(d.points.filter((x) => x.weight === 'break').map((x) => [x.ref, 'I add both right after deploying.']));
      await fetch(`/api/deployments/${j.deploymentId}/checked`, { method: 'POST', headers: h, body: JSON.stringify({ seen: d.plan.created, notes, steps: Object.keys(notes) }) });
      return j.deploymentId;
    });
    await approver.goto(`${w.url}/#/deployments`); await approver.goto(`${w.url}/#/deployment?id=${third}`); await settle(approver);
    await approver.click('button:text-is("Approve")'); await approver.click('button:has-text("Yes, approve for Production")'); await approver.waitForSelector('button:text-is("Approve")', { state: 'detached' });
    const kim = Object.values(prd.identities).filter((x) => x.name === 'Kim Park'); for (const x of kim) delete x.attributes.email;
    prd.add(item('GOVERNANCE_GROUP', 'acme ledger owners', { name: 'acme ledger owners', description: 'Made by hand', owner }));
    const wrote = prd.writes.length;
    await page('deployments'); await page(`deployment?id=${third}`);
    await admin.locator('button:has-text("Deploy to")').first().click();
    check('something new since the plan: nothing is written, and the plan goes back', await soon(async () => /New: ?[^\n]*acme ledger owners/i.test(await found(admin)) && !/Worse:/.test(await found(admin)) && /Nothing was written\. Plan again/.test(await found(admin)) && /Changes requested/.test(await found(admin))) && prd.writes.length === wrote, (await found(admin)).slice(0, 2500));
    await look(admin, 'Stopped right before the deployment', 'plan-stopped');
    await setSettings({ 'people.levels': s0.people.levels, 'people.require_ticket': s0.people.require_ticket, 'people.forbid_approver_as_deployer': s0.people.forbid_approver_as_deployer, 'people.viewers': s0.people.viewers, stages: s0.stages, 'notifications.time_zone': s0.notifications?.time_zone ?? '' });
  });

  // ------------------------------------------------------------------ strict rules: a second admin
  await step('second-admin', async () => {
    const s0 = await settings(), shots = process.env.SHOTS ?? '/tmp/shots';
    const lv = (name, users, when = 'always') => ({ name, groups: [], users, count: 1, when });
    check('strict rules are saved', !(await setSettings({ 'people.levels': { check: true, levels: [lv('Technical review', ['jordan.lee', 'sam.rivera']), lv('Manager approval', ['casey.jones', 'riley.stone'])], other_levels: null }, 'people.require_ticket': true, 'people.forbid_approver_as_deployer': true, 'checks.config_check_after_deploy': true, 'people.lock_in_tenant': true })));
    await page('deployments'); await admin.reload(); await page('deployment-settings#people');
    check('the page shows Strict', await soon(async () => (await admin.locator('.choices label:has(input:checked) strong').innerText()) === 'Strict, for audited companies'));
    await admin.locator('.choices label', { hasText: 'No approval' }).click();
    await admin.click('.band button:has-text("Save settings")');
    check('one admin alone changes nothing: it waits', await soon(async () => /Your change of the approval rules waits for a second admin/.test(await admin.locator('#rules-wait').innerText()) && !(await admin.locator('#rules-wait button:has-text("Confirm")').count())), await admin.locator('body').innerText());
    check('and the rules are as they were', (await settings()).people.levels.levels.length === 2);
    const second = await signIn('riley-stone');
    await second.goto(`${w.url}/#/deployment-settings`); await settle(second);
    check('the second admin reads what would change', /Alex Morgan|alex\.morgan/.test(await second.locator('#rules-wait').innerText()) && /Levels of approval\s+Today: 2 levels, one after the other\s+After the change: No approval is needed/.test(await second.locator('#rules-wait').innerText()) && /jordan\.lee or sam\.rivera approves every change\./.test(await second.locator('#rules-wait').innerText()) && /casey\.jones or riley\.stone approves every change\./.test(await second.locator('#rules-wait').innerText()), await second.locator('#rules-wait').innerText());
    await look(second, 'Settings, a change of the rules waits', 'settings-second-admin');
    await second.locator('#rules-wait').screenshot({ path: `${shots}/second-admin.png` });
    await second.click('#rules-wait button:has-text("Confirm the change")');
    check('confirmed, it counts', await soon(async () => /Confirmed\. New deployments use these rules/.test(await second.locator('main').innerText())) && (await settings()).people.levels.levels.length === 0);
    await second.context().close();
    await setSettings({ 'people.levels': s0.people.levels, 'people.require_ticket': s0.people.require_ticket, 'people.forbid_approver_as_deployer': s0.people.forbid_approver_as_deployer, 'checks.config_check_after_deploy': s0.checks.config_check_after_deploy, 'people.lock_in_tenant': false });
    await page('deployments'); await admin.reload(); await settle(admin);
  });

  await step('rename', async () => {
    const s0 = await settings();
    await setSettings({ 'extras.features.rename_objects': true });
    await page('deployments'); await admin.reload(); await settle(admin);
    await page('deployment-new'); await compare();
    await admin.getByRole('link', { name: 'Rename an object' }).click();
    await admin.waitForSelector('h1:has-text("Rename an object")'); await settle(admin);
    await admin.locator('main').getByLabel('Tenant').selectOption({ index: 0 });
    await admin.getByRole('button', { name: 'Make the plan' }).click();
    check('without an object it says what is missing', await soon(async () => /Choose the object first/.test(await admin.locator('main').innerText())));
    await admin.locator('main').getByLabel('Object', { exact: true }).fill('zzzz');
    check('nothing found is said', await soon(async () => /Nothing that can be renamed is called that/.test(await admin.locator('main').innerText())));
    await admin.getByLabel('Object', { exact: true }).fill('Acme');
    await admin.locator('main ul.lines button').first().waitFor();
    await look(admin, 'Rename an object, the list', 'rename');
    const name = (await admin.locator('main ul.lines button').first().innerText()).trim();
    await admin.locator('main ul.lines button').first().click();
    await admin.getByLabel('New name').fill(`${name} renamed`);
    await admin.getByLabel('Change ticket').fill('REN1');
    await admin.getByRole('button', { name: 'Make the plan' }).click();
    await planned();
    const text = await admin.locator('main').innerText();
    check('the plan says both names and what follows', text.includes(`${name} renamed`) && /Changed with it/i.test(text) && /Gives the old name back everywhere/.test(text), text.slice(0, 600));
    await look(admin, 'A plan that renames an object', 'plan-rename');
    await admin.getByRole('button', { name: 'Change and plan again' }).first().click();
    await admin.waitForSelector('h1:has-text("Rename an object")');
    check('changing it opens the same page, filled in', await soon(async () => await admin.getByLabel('New name').inputValue() === `${name} renamed`));
    void s0;
  });
  await approver.context().close();
};
