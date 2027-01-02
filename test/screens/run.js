/**
 * The screens, in a real browser, against the real server and simulated tenants: signing in, roles, a deployment from
 * comparison to rollback, Settings, phone width, contrast and labels, and that nothing is loaded from outside.
 * Needs the app and the screens built (npm run build, npm run build:ui) and Chrome or Edge on the computer.
 * SHOTS=<folder> also saves pictures of the pages there.
 */
const { chromium } = require('playwright-core');
const { spawn } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { world } = require('./world.js');
const axe = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const shots = process.env.SHOTS;
let failed = 0;
let passed = 0;
function check(name, ok, detail = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `: ${detail}` : ''}`);
}

async function browser() {
  const own = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
  const args = ['--no-sandbox', '--no-proxy-server'];
  if (own) return chromium.launch({ executablePath: own, args });
  return chromium.launch({ channel: 'chrome', args }).catch(() => chromium.launch({ channel: 'msedge', args }));
}

/** Controls that are too small to touch, and controls that cover each other. Runs in the page. */
function layoutProblems() {
  const out = [];
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && e.checkVisibility(); };
  const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  if (wide > 0) out.push(`the page is ${wide} px wider than the screen: ${[...document.querySelectorAll('body *')].filter((e) => shown(e) && !e.closest('.scroll') && e.getBoundingClientRect().right > document.documentElement.clientWidth).slice(0, 4).map((e) => `${e.tagName.toLowerCase()}.${e.className}`).join(', ')}`);
  const hits = [];
  // Behind an open panel nothing can be pressed: only what is in the panel counts.
  for (const e of (document.querySelector('dialog:modal') ?? document).querySelectorAll('button, a[href], input, select, textarea, summary')) {
    if (!shown(e) || e.closest('.sr, .skip') || e.classList.contains('sr')) continue;
    // A link inside a sentence is read as text; a tick box counts with the label around it.
    const p = e.closest('p, dd, li > span, .panel-head, .crumbs');
    if (e.tagName === 'A' && !e.classList.contains('btn') && p) continue;
    const box = (e.matches('input[type=checkbox], input[type=radio]') ? e.closest('label') ?? e : e).getBoundingClientRect();
    if (box.height < 43.5 || box.width < 43.5) out.push(`${e.tagName.toLowerCase()} "${(e.textContent || e.getAttribute('aria-label') || e.id).trim().slice(0, 40)}" is ${Math.round(box.width)} by ${Math.round(box.height)} px`);
    hits.push([e, e.getBoundingClientRect()]);
  }
  for (let i = 0; i < hits.length; i++) for (let j = i + 1; j < hits.length; j++) {
    const [a, x] = hits[i]; const [b, y] = hits[j];
    if (a.contains(b) || b.contains(a) || a.closest('.savebar, .scroll') || b.closest('.savebar, .scroll')) continue;
    if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1) out.push(`"${a.textContent.trim().slice(0, 30)}" and "${b.textContent.trim().slice(0, 30)}" overlap`);
  }
  // Text cut off or spilling out of its own box, except where the box scrolls or shortens on purpose.
  for (const e of document.querySelectorAll('.btn, .badge, h1, h2, dd, dt, label, .tile-count, .counter')) {
    if (shown(e) && !e.closest('.scroll') && !e.classList.contains('sr') && e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).display !== 'inline') out.push(`"${e.textContent.trim().slice(0, 40)}" does not fit its box`);
  }
  // Something to the right of the screen that nobody can scroll to: its box cuts it off.
  for (const e of document.querySelectorAll('td, th, li, dd, p, pre, .badge')) {
    if (!shown(e) || e.closest('.sr') || e.getBoundingClientRect().right <= document.documentElement.clientWidth + 1) continue;
    let up = e.parentElement; while (up && !/auto|scroll/.test(getComputedStyle(up).overflowX)) up = up.parentElement;
    if (!up || up === document.documentElement || up === document.body) { out.push(`"${e.textContent.trim().slice(0, 40)}" is out of reach to the right`); break; }
  }
  return [...new Set(out)];
}

/** COVER=<file>: writes which functions of the screens this run used, from the browser's own record. */
const covered = [];
const seen = new Map();
async function takeCover(p) {
  if (!process.env.COVER || p.isClosed()) return;
  for (const script of await p.coverage.stopJSCoverage().catch(() => [])) {
    for (const f of script.functions) {
      const r = f.ranges[0];
      const key = `${script.url.split('/').pop()}:${r.startOffset}:${r.endOffset}`;
      const was = seen.get(key);
      seen.set(key, { count: (was?.count ?? 0) + r.count, name: f.functionName, text: was?.text ?? (script.source ?? '').slice(r.startOffset, r.startOffset + 400) });
    }
  }
  await p.coverage.startJSCoverage({ resetOnNavigation: false }).catch(() => undefined);
}
async function cover(p) {
  if (!process.env.COVER) return;
  await p.coverage.startJSCoverage({ resetOnNavigation: false });
  covered.push(p);
  // What a page did is forgotten when it goes elsewhere, so it is taken before each step that can leave it.
  for (const what of ['goto', 'reload', 'close', 'click', 'waitForURL']) { const real = p[what].bind(p); p[what] = async (...x) => { await takeCover(p); return real(...x); }; }
}
async function writeCover(file) {
  for (const p of covered) await takeCover(p);
  require('node:fs').writeFileSync(file, JSON.stringify([...seen.values()]));
}

async function main() {
  if (shots) mkdirSync(shots, { recursive: true });
  const w = await world();
  const b = await browser();
  const outside = new Set();
  const consoleErrors = [];
  const own = [new URL(w.url).host, new URL(w.signIn).host];

  const open = async (options = {}) => {
    const c = await b.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'light', acceptDownloads: true, ...options });
    const p = await c.newPage();
    await cover(p);
    p.setDefaultTimeout(30_000);
    p.on('request', (r) => { if (/^https?:/.test(r.url()) && !own.includes(new URL(r.url()).host)) outside.add(r.url()); });
    p.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/status of 40[01349]|ERR_CONNECTION_REFUSED/.test(m.text())) consoleErrors.push(m.text().slice(0, 300)); });
    p.on('pageerror', (e) => consoleErrors.push(e.message.slice(0, 300)));
    return p;
  };
  const settle = async (p) => { await takeCover(p); await p.waitForLoadState('networkidle').catch(() => undefined); await p.waitForSelector('.loading', { state: 'detached' }).catch(() => undefined); await p.waitForTimeout(150); };
  const signIn = async (who, options, to = '/') => {
    const p = await open(options);
    await p.goto(`${w.url}${to}`);
    await p.click('text=Sign in to SailPoint with SSO');
    await p.click(`#${who}`);
    await p.waitForURL(/#\/deployment/);
    await settle(p);
    return p;
  };
  const picture = async (p, name, full = true) => { if (shots) { await p.waitForTimeout(100); await p.screenshot({ path: join(shots, `${name}.png`), fullPage: full }); } };
  const accessible = async (p, name) => {
    await p.evaluate(axe);
    const r = await p.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }));
    check(`${name}: labels, contrast and keyboard`, r.violations.length === 0, r.violations.map((v) => `${v.id} (${v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} ${n.any[0]?.message ?? ''}`).join('; ')})`).join(' | '));
  };
  const size = async (p, name, width, height = 844) => {
    await p.setViewportSize({ width, height });
    await p.waitForTimeout(120);
    const x = await p.evaluate(layoutProblems);
    check(`${name}: fits at ${width} px, nothing overlaps, 44 px to touch`, x.length === 0, x.slice(0, 6).join(' | '));
  };
  const look = async (p, name, picName) => {
    await settle(p);
    await p.setViewportSize({ width: 1360, height: 900 });
    if (picName) await picture(p, picName);
    await accessible(p, `${name}, light`);
    await size(p, name, 1360, 900);
    await size(p, name, 768, 1024);
    await size(p, name, 390);
    if (picName) await picture(p, `${picName}-phone`);
    // A field or object name can be one word of 90 characters: it breaks into lines, nothing is pushed off the page.
    const wide = await p.evaluate(() => {
      const long = 'formElements[section].config.formElements[a-very-long-field-name].config.anotherVeryLongPart', W = document.documentElement.clientWidth, out = [];
      const walk = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT), nodes = [];
      while (walk.nextNode()) nodes.push(walk.currentNode);
      for (const t of nodes) {
        const e = t.parentElement;
        if (t.data.trim().length < 3 || !e.closest('p, li, dd, h1, h2, h3, span, strong, code') || e.closest('button, select, option, label, summary, pre, .badge, .btn, .log, .scroll, .table-wrap, th, svg') || !e.getClientRects().length) continue;
        const was = t.data; t.data = `${was} ${long}`;
        if (document.documentElement.scrollWidth > W + 1) out.push(was.trim().slice(0, 40));
        t.data = was;
      }
      return out;
    });
    check(`${name}: a very long name breaks into lines on a phone`, wide.length === 0, wide.slice(0, 5).join(' | '));
    await size(p, name, 320);
    await p.setViewportSize({ width: 1360, height: 900 });
    await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await accessible(p, `${name}, dark`);
    if (picName) await picture(p, `${picName}-dark`);
    await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  };
  const blue = (p) => p.locator('.btn-primary:visible').allInnerTexts();

  try {
    // ------------------------------------------------------------------ signing in
    const guest = await open();
    await guest.goto(w.url);
    await guest.waitForSelector('h2:has-text("Sign in")');
    const buttons = await guest.locator('.ways a').allInnerTexts();
    check('sign-in page has the two buttons', buttons.join('|') === 'Sign in to SailPoint with SSO|Sign in to SailPoint with user name and password', buttons.join('|'));
    await guest.goto(`${w.url}/#/sign-in?out=1`); await settle(guest);
    check('after signing out the page says that SailPoint is still signed in, and offers to end that too', /still signed in to SailPoint in this browser/.test(await guest.locator('main').innerText()) && await guest.locator('a:has-text("Sign out of SailPoint too")').isVisible());
    await look(guest, 'Signed out', 'signed-out');
    await guest.goto(`${w.url}/#/sign-in`); await settle(guest);
    check('sign-in page asks for no password', await guest.locator('input').count() === 0);
    await look(guest, 'Sign in', 'sign-in');
    await guest.click('text=Sign in to SailPoint with user name and password');
    check('the second button opens SailPoint\'s user name and password page', await guest.locator('h1').innerText() === 'User name and password' && guest.url().startsWith(w.signIn));
    await guest.click('#on');
    await guest.click('#alex-morgan');
    await guest.waitForURL(/#\/deployments/);
    check('signing in with user name and password opens Deployments', true);
    await guest.context().close();

    const admin = await signIn('alex-morgan');
    check('signing in with SSO opens Deployments', await admin.locator('h1').innerText().then((t) => t.startsWith('Deployments')));
    check('header has the links', (await admin.locator('.links a').allInnerTexts()).join('|') === 'Deployments|Approvals|New deployment|Compare|Export to Git|Settings', (await admin.locator('.links a').allInnerTexts()).join('|'));
    check('strip names the sandbox, green', await admin.locator('.strip.sandbox').innerText().then((t) => /sandbox/i.test(t) && t.includes('acme-sandbox')));
    await look(admin, 'Deployments, first time', 'list-first');

    // Also zoomed out, with a long name and something to approve.
    await admin.evaluate(() => { document.querySelector('.name').textContent = 'alexandria.montgomery-smith'; document.querySelector('.links a:nth-child(2)').insertAdjacentHTML('beforeend', '<span class="count">12</span>'); });
    for (const width of [2560, 1920, 1440, 1360, 1280, 1264, 1180, 1100, 1060]) {
      await admin.setViewportSize({ width, height: 900 });
      await admin.waitForTimeout(80);
      const h = await admin.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const w = r('.who'); return { row: Math.abs(w.top - r('.brand').top) < 4 && r('.bar').height < 70 && r('.links a:last-child').top === r('.links a').top, right: r('.bar-in').right - w.right }; });
      check(`header at ${width} px: one row, name and Sign out on the right`, h.row && h.right < 30, JSON.stringify(h));
    }
    await admin.setViewportSize({ width: 1360, height: 900 });
    await admin.reload();
    await settle(admin);

    // ------------------------------------------------------------------ settings, set through the screen's own route
    const setSettings = (change) => admin.evaluate(async (c) => {
      const me = await (await fetch('/api/auth/me')).json();
      const v = await (await fetch('/api/deployments/settings')).json();
      for (const [path, value] of Object.entries(c)) { const k = path.split('.'); const last = k.pop(); let o = v.settings; for (const x of k) o = o[x]; o[last] = value; }
      const r = await fetch('/api/deployments/settings', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ settings: v.settings, version: v.version }) });
      return r.ok ? '' : r.text();
    }, change);
    const saved = await setSettings({
      stages: [{ name: 'Test', target_prefix: 'ISC_DST' }, { name: 'Production', target_prefix: 'ISC_PRD', requires_previous: true }],
      'people.forbid_approver_as_deployer': true,
      'people.authors': { groups: [], users: ['alex.morgan', 'sam.rivera'] }, 'people.levels': { check: true, levels: [{ name: 'Approval', groups: [], users: ['jordan.lee', 'alex.morgan'], count: 1, when: 'always' }], other_levels: null },
      'people.deployers': { groups: [], users: ['alex.morgan'] }, 'people.viewers': { groups: [], users: ['casey.jones'] },
      'checks.verify_wait_seconds': 0, 'extras.features.git_export': true, 'extras.features.source_route': true, 'extras.features.owner_choice': true, 'extras.features.deletes': true,
    });
    check('settings saved', saved === '', saved);
    // ONLY=buttons: just that part, while working on it.
    if (process.env.ONLY === 'buttons') { await require('./buttons.js')({ admin, w, check, settle, look, setSettings, signIn, consoleErrors }); return; }

    // ------------------------------------------------------------------ a new deployment
    await admin.click('.links a:has-text("New deployment")');
    await admin.click('button:has-text("Compare")');
    // The list comes 25 to a page: each is found by its name, as a person would.
    const pick = async (name) => {
      await admin.getByLabel('Search by name or type').fill(name, { timeout: 60_000 });
      await admin.getByRole('checkbox', { name, exact: false }).first().check();
      await admin.getByLabel('Search by name or type').fill('');
    };
    for (const name of ['Display Name', 'Department Code', 'Acme HR', 'Finance Analyst', 'Ledger Read']) await pick(name);
    await admin.getByLabel('Change ticket').fill('CHG-1042');
    await admin.getByLabel('Title', { exact: true }).fill('Department codes and HR page size');
    await admin.waitForTimeout(600);
    check('"Your deployment" counts what is chosen', await admin.locator('.box .big strong').innerText() === '5');
    check('new deployment has one blue button', (await blue(admin)).join('|') === 'Make the plan', (await blue(admin)).join('|'));
    await admin.click('button:has-text("Show and change the checks")');
    await look(admin, 'New deployment', 'new');
    await admin.click('button:has-text("Make the plan")');
    await admin.waitForURL(/deployment\?id=/, { timeout: 60_000 });
    await admin.waitForSelector('h2:has-text("Needs attention")');
    const link = admin.url();

    // ------------------------------------------------------------------ reading the plan
    check('strip names the target, amber for test', await admin.locator('.strip.test').innerText().then((t) => t.includes('acme-qa')));
    check('the author cannot approve', await admin.locator('button:has-text("Approve")').count() === 0);
    check('step bar waits at the approval', await admin.locator('.steps .now b').innerText() === 'Approval');
    await look(admin, 'Plan', 'plan');
    for (const [tab, pic, heading] of [['What changes', 'changes', 'What changes in acme-qa'], ['Who is affected', 'people', 'People affected by each object'], ['Evidence', 'evidence', 'What happened']]) {
      await admin.click(`.tabs button:has-text("${tab}")`);
      check(`tab ${tab}`, await admin.waitForSelector(`h2:has-text("${heading}")`, { timeout: 5000 }).then(() => true, () => false));
      await look(admin, tab, pic);
    }

    // ------------------------------------------------------------------ the link in a message, through sign-in
    const second = await open();
    await second.goto(link);
    await second.click('text=Sign in to SailPoint with SSO');
    await second.click('#jordan-lee');
    await second.waitForURL(link);
    await settle(second);
    check('a link to a deployment survives sign-in', await second.locator('h1').innerText() === 'Department codes and HR page size');
    const again = await second.context().newPage();
    await again.goto(link);
    await settle(again);
    check('a link opens directly when already signed in', await again.locator('h1').innerText() === 'Department codes and HR page size');
    await again.close();
    check('an approver who is no author sees no New deployment', !(await second.locator('nav.links').innerText()).includes('New deployment'));
    check('approving is the one blue button', (await blue(second)).join('|') === 'Approve', (await blue(second)).join('|'));
    await picture(second, 'approve');
    await second.click('button:has-text("Send back for changes")');
    check('sending back asks what to change', await second.locator('[role=alert]').innerText().then((t) => t.includes('Say what has to be changed')));
    await second.click('button:has-text("Reject")');
    check('rejecting asks why', await second.waitForSelector('[role=alert]:has-text("Say why")', { timeout: 5000 }).then(() => true, () => false));
    await second.getByLabel('Comment').fill('Agreed with the HR team.');
    await second.click('.box button:has-text("Approve")');
    await second.waitForSelector('text=1 of 1');
    check('a second person approves', await second.locator('.steps .done').count() === 2);

    // ------------------------------------------------------------------ the same object in two deployments
    await admin.goto(`${w.url}/#/deployment-new`);
    await settle(admin);
    await pick('Display Name');
    check('choosing an object that is in another deployment is said before planning', await admin.waitForSelector('text=already in CHG-1042', { timeout: 8000 }).then(() => true, () => false));
    await admin.getByLabel('Change ticket').fill('CHG-1060');
    await admin.getByLabel('Title', { exact: true }).fill('Display name again');
    await admin.click('button:has-text("Make the plan")');
    await admin.waitForURL(/CHG-1060/, { timeout: 60_000 });
    await admin.waitForSelector('.callout:has-text("Held: another deployment")');
    check('the later deployment is held and names the first', (await admin.locator('.callout:has-text("Held:")').innerText()).includes('CHG-1042') && await admin.locator('button:has-text("Deploy to acme-qa")').count() === 0);
    await look(admin, 'Held deployment', 'held');
    await admin.goto(link);
    await settle(admin);
    check('the first one says who waits for it', await admin.locator('.callout:has-text("CHG-1060")').count() === 1);
    await admin.goto(`${w.url}/#/deployments`);
    await admin.waitForSelector('.table .badge:has-text("Held")');
    check('the list marks it as held', await admin.locator('.table .badge:text-is("Held")').count() === 1);
    await admin.goto(`${w.url}/#/deployment?id=CHG-1060-Test`);
    await admin.click('button:has-text("Withdraw")');
    await admin.click('button:has-text("Withdraw this deployment")');
    await admin.waitForSelector('.callout:has-text("Withdrawn")');

    // ------------------------------------------------------------------ several approvals on one page
    const planned = await admin.evaluate(async () => {
      const me = await (await fetch('/api/auth/me')).json();
      const out = [];
      for (const [ticket, keys] of [['CHG-1050', ['TRANSFORM::Cost Center 05']], ['CHG-1051', ['TRANSFORM::Cost Center 06', 'TRANSFORM::Cost Center 07']], ['CHG-1052', ['TRANSFORM::Cost Center 08']]]) {
        const j = await (await fetch('/api/deployments', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ ticket, title: `Cost centers ${ticket}`, keys, canaries: [], stage: 'Test' }) })).json();
        for (let i = 0; i < 200; i++) { const s = await (await fetch(`/api/deployments/jobs/${j.id}`)).json(); if (s.status !== 'running') { out.push(s.status); break; } await new Promise((r) => setTimeout(r, 100)); }
      }
      return out.join('|');
    });
    check('three more planned', planned === 'succeeded|succeeded|succeeded', planned);
    await second.goto(`${w.url}/#/deployments`);
    await second.reload();
    await settle(second);
    check('the header counts what waits for this person', await second.locator('nav.links .count').innerText().then((t) => t.startsWith('3')), await second.locator('nav.links').innerText());
    await second.click('nav.links a:has-text("Approvals")');
    await second.waitForSelector('.item >> nth=2');
    check('nothing is ticked to begin with', await second.locator('.item input:checked').count() === 0 && await second.locator('.btn-primary').isDisabled());
    // With two of three high risk, the button stays and says what it leaves out.
    const risky = async (route) => {
      const r = await route.fetch();
      await route.fulfill({ response: r, json: (await r.json()).map((a) => (a.ticket === 'CHG-1050' ? a : { ...a, risk: { ...a.risk, level: 'high' } })) });
    };
    await second.route('**/api/deployments/approvals', risky);
    await second.reload(); await settle(second);
    await second.click('button:has-text("Select all except high risk")');
    await second.waitForSelector('button:has-text("Clear them")');
    check('select all leaves out what is high risk, and says so', await second.locator('.item input:checked').count() === 1 && await second.locator('text=are not included').count() === 1);
    await look(second, 'Approvals, some high risk', 'approvals-high-risk');
    await second.unroute('**/api/deployments/approvals', risky);
    await second.reload(); await settle(second);
    await second.click('button:has-text("Select all")');
    await look(second, 'Approvals', 'approvals');
    await second.getByRole('checkbox', { name: 'Select CHG-1052' }).uncheck();
    await second.getByLabel('Comment').fill('Agreed for all.');
    // One of the two is planned again after the page was opened: that one must not be approved unread.
    const replanned = await admin.evaluate(async () => {
      const me = await (await fetch('/api/auth/me')).json();
      const list = await (await fetch('/api/deployments')).json();
      const id = list.find((d) => d.ticket === 'CHG-1051').id;
      const j = await (await fetch('/api/deployments', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ ticket: 'CHG-1051', title: 'Cost centers CHG-1051', keys: ['TRANSFORM::Cost Center 06'], canaries: [], stage: 'Test', replace: id }) })).json();
      for (let i = 0; i < 200; i++) { const s = await (await fetch(`/api/deployments/jobs/${j.id}`)).json(); if (s.status !== 'running') return s.status; await new Promise((r) => setTimeout(r, 100)); }
      return 'slow';
    });
    check('one planned again meanwhile', replanned === 'succeeded', replanned);
    await second.click('button:has-text("Approve 2 deployments")');
    await second.waitForSelector('.callout:has-text("Approved")');
    await second.waitForSelector('text=planned again after you opened the page');
    check('approved together, except the plan that had changed', await second.locator('.callout:has-text("Approved")').innerText().then((t) => t.includes('CHG-1050') && !t.includes('CHG-1051')) && await second.locator('.item').count() === 2);
    check('what was refused is no longer ticked, and the comment is gone', await second.locator('.item input:checked').count() === 0 && await second.getByLabel('Comment').inputValue() === '', `${await admin.locator('.objects .pick input:checked').count()} chosen`);
    // Somebody else approves a moment earlier: its row is gone, so the page itself has to say what became of this click.
    const without = async (route) => { const r = await route.fetch(); await route.fulfill({ response: r, json: (await r.json()).filter((x) => x.ticket !== 'CHG-1052') }); };
    const late = async (route) => { await second.route('**/api/deployments/approvals', without); await route.fulfill({ status: 409, json: { error: 'Already approved by kim.roe. No further approval is needed.' } }); };
    await second.getByRole('checkbox', { name: 'Select CHG-1052' }).check();
    await second.route('**/decision', late);
    await second.click('.box button:has-text("Approve 1 deployment")');
    const told = await second.waitForSelector('.callout[role=alert]:has-text("CHG-1052")', { timeout: 10_000 }).then((x) => x.innerText(), () => '');
    check('who approves a moment too late is told who was first, though the row is gone', /not recorded/.test(told) && /CHG-1052.*: Already approved by kim\.roe/s.test(told) && await second.locator('.item').count() === 1, told);
    await look(second, 'Approvals, approved by somebody else first', 'approvals-too-late');
    await second.unroute('**/decision', late); await second.unroute('**/api/deployments/approvals', without);
    await second.reload(); await settle(second);
    await second.getByRole('checkbox', { name: 'Select CHG-1052' }).check();
    await second.route('**/api/deployments/approvals', without);
    await second.click('button:has-text("Refresh")');
    const vanished = await second.waitForSelector('.callout[role=alert]', { timeout: 10_000 }).then((x) => x.innerText(), () => '');
    check('a ticked one that somebody else decided does not vanish without a word', /CHG-1052.*somebody else decided it/s.test(vanished), vanished);
    await second.unroute('**/api/deployments/approvals', without);
    await second.reload(); await settle(second);
    for (const t of ['CHG-1051', 'CHG-1052']) await second.getByRole('checkbox', { name: `Select ${t}` }).check();
    await second.click('.box button:has-text("Reject")');
    check('rejecting several asks why', (await second.locator('.box [role=alert]').innerText()).includes('Say why'));
    await second.getByLabel('Comment').fill('Not needed.');
    await second.click('.box button:has-text("Reject 2 deployments")');
    check('a rejection is asked once more', await second.locator('[role=alertdialog]').innerText().then((t) => /Reject 2 deployments\?/.test(t) && /CHG-1051/.test(t)));
    await second.click('button:has-text("Yes, reject")');
    await second.waitForSelector('.callout:has-text("Rejected")');
    await second.goto(`${w.url}/#/deployments`); await settle(second);
    check('the list says why it was rejected', (await second.locator('.table').first().innerText()).includes('jordan.lee: Not needed.'), (await second.locator('.table').first().innerText()).slice(0, 600));
    await second.goto(`${w.url}/#/approvals`); await settle(second);
    check('rejected together, and nothing waits any more', await second.locator('text=Nothing waits for you').count() === 1);
    await admin.goto(`${w.url}/#/approvals`);
    await settle(admin);
    check('the author has nothing to approve there', await admin.locator('.item').count() === 0);

    // ------------------------------------------------------------------ deploying, with the tenant asking to slow down once
    w.qa.delayMs = 120;
    w.qa.rateLimit.set('GET /sp-config/v1/import/*', { retryAfter: '5', times: 1 });
    await admin.goto(link);
    await admin.reload();
    await settle(admin);
    check('deploying is the one blue button', (await blue(admin)).join('|') === 'Deploy to acme-qa', (await blue(admin)).join('|'));
    await admin.click('.box button:has-text("Deploy to acme-qa")');
    await admin.waitForSelector('h2:has-text("Live log")');
    check('a running deploy says it is safe to close the page', await admin.locator('h2:has-text("Safe to close this page")').count() === 1);
    const slowed = await admin.waitForSelector('text=asked the app to slow down', { timeout: 15_000 }).then(() => true, () => false);
    check('a slow-down is shown on the page', slowed);
    if (slowed) { await picture(admin, 'deploying'); await size(admin, 'Deploying', 390); await admin.setViewportSize({ width: 1360, height: 900 }); }
    await second.goto(`${w.url}/#/deployments`);
    await second.waitForSelector('text=Recent deployments');
    check('the list says Deploying while it runs', (await second.locator('.table .badge').allInnerTexts()).includes('Deploying'), (await second.locator('.table .badge').allInnerTexts()).join('|'));
    await admin.waitForSelector('h2:has-text("Post-deployment verification")', { timeout: 120_000 });
    w.qa.delayMs = 0;
    await settle(admin);
    check('deployed and verified', await admin.locator('.pills').innerText().then((t) => t.includes('Deployed and verified')), await admin.locator('.pills').innerText());
    check('the step bar says the check passed', /Verify\s*Passed/.test(await admin.locator('.steps').innerText()), await admin.locator('.steps').innerText());
    check('the next stage is the one blue button', (await blue(admin)).join('|') === 'Deploy to Production', (await blue(admin)).join('|'));
    await look(admin, 'Deployed', 'deployed');
    // The same deployment with a check that failed and then rolled back: the page says which check, which field, and what was done.
    const theOne = new RegExp(`/api/deployments/${new URL(admin.url().replace('/#/', '/')).searchParams.get('id')}$`);
    const bad = (rolledBack) => async (route) => {
      const r = await route.fetch(); const d = await r.json();
      d.status = rolledBack ? 'Rolled back' : 'Post-deployment verification failed'; d.tone = 'bad';
      if (!rolledBack) d.why = '1 object does not match the plan: Source Acme HR (Management group, Connection settings / idle timeout).';
      d.verify = { ...d.verify, passed: false, why: '1 object does not match the plan: Source Acme HR (Management group, Connection settings / idle timeout).', configCheck: { missing: [], otherChanges: ['ROLE::Acme Reader'], mismatched: { 'SOURCE::Acme HR': ['managementWorkgroup', 'connectorAttributes.idleTimeout'] },
        values: { 'SOURCE::Acme HR': [{ path: 'managementWorkgroup', planned: 'Acme HR admins', now: 'nothing' }, { path: 'connectorAttributes.idleTimeout', planned: '30', now: '60' }] } } };
      if (rolledBack) {
        d.rolledBackAt = new Date().toISOString(); d.rolledBackBy = 'alex.morgan';
        d.rollback = { at: d.rolledBackAt, actor: 'alex.morgan', reason: 'The idle timeout was wrong', restored: ['SOURCE::Acme HR', 'WORKFLOW::Old joiner'], deleted: ['TRANSFORM::Cost Center 01'], deleteFailed: [], manualCleanup: [], lines: [
          { what: 'changed', text: '1 changed object was set back to its earlier version.', keys: ['SOURCE::Acme HR'] },
          { what: 'brought back', text: '1 deleted object was created again.', keys: ['WORKFLOW::Old joiner'] },
          { what: 'deleted', text: '1 object that this deployment had created was deleted.', keys: ['TRANSFORM::Cost Center 01'] }] };
      }
      await route.fulfill({ response: r, json: d });
    };
    const failing = bad(false), undone = bad(true);
    await admin.route(theOne, failing); await admin.reload(); await settle(admin);
    const checks = await admin.locator('section[aria-labelledby="verified"]').innerText();
    check('a failed check says which, the field in plain words with its own name, and both values', ['Deployed objects: failed', '1 object does not match the plan: Source Acme HR', 'Management group (managementWorkgroup)', 'Planned: Acme HR admins', 'In acme-qa: nothing', 'What you can do'].every((x) => checks.includes(x)), checks);
    await look(admin, 'Verification failed', 'check-failed');
    await admin.unroute(theOne, failing); await admin.route(theOne, undone); await admin.reload(); await settle(admin);
    const undoneText = await admin.locator('section[aria-labelledby="rolled"]').innerText();
    check('a rollback says what was set back, brought back and deleted', ['was set back to its earlier version', 'was created again', 'was deleted'].every((x) => undoneText.includes(x)), undoneText);
    await look(admin, 'Rolled back, in words', 'rolled-back-words');
    await admin.unroute(theOne, undone);
    const many = async (route) => {
      const r = await route.fetch(); const d = await r.json(), keys = Array.from({ length: 28 }, (_, i) => `WORKFLOW::Acme mail ${i + 1}`);
      d.points = [{ weight: 'break', from: 'caution', id: 'secrets:x:28', ref: '0a1b2c3d', key: keys[0], keys, each: keys.map((k) => `${k}: steps.HTTP Request.attributes.param_oauth.mapping.auth_client_secret`), text: '28 objects (WORKFLOW::Acme mail 1, WORKFLOW::Acme mail 2 and 26 more). Each of them has fields that hold secrets.' }];
      await route.fulfill({ response: r, json: d });
    };
    await admin.route(theOne, many); await admin.reload(); await settle(admin);
    await admin.evaluate(() => { for (const x of document.querySelectorAll('details')) if (x.querySelector('details')) x.open = true; });
    const where = admin.locator('details', { hasText: 'Show where, for all 28' }).last();
    check('one line for 28 objects, and where it stands in each of them only when it is opened', await where.locator('li').count() === 28 && !await where.locator('li').first().isVisible(), await where.innerText().catch(() => 'not there'));
    await where.locator('summary').click(); check('it opens with every object in it', await where.locator('li').last().isVisible());
    await look(admin, 'Where it stands in each object', 'where-in-each');
    await admin.unroute(theOne, many); await admin.reload(); await settle(admin);

    for (const [name, sig] of [['Change report', '<!do'], ['Evidence zip', 'PK'], ['Report a problem', 'PK']]) {
      const problem = name === 'Report a problem', button = problem ? admin.getByRole('button', { name: 'Save a file instead' }) : (name === 'Change report' ? admin.locator('.band') : admin.locator('.links').last()).getByRole('button', { name });
      if (problem) {
        await admin.locator('.links').last().getByRole('button', { name }).click();
        await admin.locator('app-report-problem textarea').fill('Deploy did nothing for Display Name. I expected it to start.');
        await admin.getByRole('button', { name: 'Show what would be posted' }).click();
        const link = admin.getByRole('link', { name: 'Open on GitHub' }); await link.waitFor();
        const to = new URL(await link.getAttribute('href'));
        check('a problem opens as an issue on GitHub, filled in and without names', to.origin === 'https://github.com' && to.pathname.endsWith('/issues/new') && /Deploy did nothing for \[name\]/.test(to.searchParams.get('body')) && !/Display Name|acme-/.test(to.search), to.searchParams.get('body'));
        await look(admin, 'Report a problem', 'report');
      }
      const [d] = await Promise.all([admin.waitForEvent('download'), button.click()]);
      const f = await d.path();
      if (name === 'Report a problem') check('it says what was saved, and that nothing was sent', /Saved on your computer: iscdm-problem-report.*Nothing was sent to anyone/s.test(await admin.locator('app-report-problem').innerText()));
      check(`${name} downloads whole`, statSync(f).size > 500 && readFileSync(f).subarray(0, sig.length).toString().toLowerCase() === sig.toLowerCase());
    }

    // ------------------------------------------------------------------ production, on the red strip
    await admin.click('button:has-text("Deploy to Production")');
    await admin.click('button:has-text("Plan Production")');
    await admin.waitForSelector('.strip.production', { timeout: 60_000 });
    check('strip names production, red', await admin.locator('.strip.production').innerText().then((t) => t.includes('acme-prod')));
    await settle(admin);
    await picture(admin, 'plan-production');
    await admin.click('button:has-text("Withdraw")');
    await admin.click('button:has-text("Withdraw this deployment")');
    await admin.waitForSelector('.callout:has-text("Withdrawn")');
    check('a plan can be withdrawn', true);

    // ------------------------------------------------------------------ rolling back
    await admin.goto(link);
    await settle(admin);
    await admin.click('button:has-text("Roll back")');
    await admin.getByLabel('Why roll back?').fill('Wrong page size.');
    await admin.getByRole('checkbox', { name: /Also delete/ }).check();
    await admin.click('button:has-text("Roll back now")');
    await admin.waitForSelector('h2:has-text("Rolled back")', { timeout: 60_000 });
    await settle(admin);
    check('rolled back, and the page says so', await admin.locator('.pills').innerText().then((t) => t.includes('Rolled back')));
    check('what was added is gone from the tenant', !Object.keys(w.qa.objects).some((k) => k.includes('Display Name')));
    await look(admin, 'Rolled back', 'rolled-back');

    // ------------------------------------------------------------------ the list with something on it, and a missing one
    await admin.goto(`${w.url}/#/deployments`);
    await look(admin, 'Deployments', 'list');
    check('list has the four counts', await admin.locator('.tile-count').count() === 4);
    check('it says who asked for each deployment', (await admin.locator('th', { hasText: 'Requested by' }).count()) === 1);
    await admin.click('.types button:has-text("Rolled back")');
    check('a chosen status says what it means', /its changes were undone/.test(await admin.locator('.means').innerText()));
    await admin.click('.types button:has-text("All statuses")');
    await admin.fill('.seek input', 'finance analyst');
    await admin.waitForSelector('.holds');
    check('an object name finds the deployments that hold it, with what was done and when', /Role Finance Analyst \(new\): deployed .*, rolled back/.test((await admin.locator('.holds').allInnerTexts()).join(' | ')), (await admin.locator('.holds').allInnerTexts()).join(' | '));
    await look(admin, 'Deployments, searched by object', 'list-found');
    await admin.fill('.seek input', 'jordan.lee');
    check('a person finds the deployments they asked for, approved or deployed', await admin.locator('a.open').count() > 0);
    await admin.fill('.seek input', '');
    await admin.goto(`${w.url}/#/deployment?id=chg-9999-nowhere`);
    await admin.waitForSelector('[role=alert]');
    check('a deployment made elsewhere says it is not in this app\'s list', /isn't in this app's list|not in this app's list/.test(await admin.locator('[role=alert]').innerText()), await admin.locator('[role=alert]').innerText());

    // ------------------------------------------------------------------ export
    await admin.goto(`${w.url}/#/deployment-export`);
    await settle(admin);
    check('export has one blue button', (await blue(admin)).join('|') === 'Prepare the files');
    await admin.click('button:has-text("Prepare the files")');
    await admin.waitForTimeout(300);
    await admin.click('.links a:has-text("Approvals")'); await settle(admin);
    await admin.click('.links a:has-text("Export to Git")');
    await admin.waitForSelector('h2:has-text("Ready to save")', { timeout: 60_000 });
    check('files prepared go on when the page is left, and are there on the way back', true);
    await admin.reload(); await settle(admin);
    await admin.waitForSelector('h2:has-text("Ready to save")', { timeout: 60_000 });
    check('also after the page is loaded again', true);
    // What was chosen and typed on New deployment is still there after a look at another page.
    await admin.click('.links a:has-text("New deployment")'); await settle(admin);
    await admin.fill('#n-ticket, input[placeholder^="CHG"]', 'CHG-DRAFT');
    await admin.locator('.objects .pick input').first().check();
    await admin.click('.links a:has-text("Approvals")'); await settle(admin);
    await admin.click('.links a:has-text("New deployment")'); await settle(admin);
    check('what was chosen and typed on New deployment stays while another page is looked at', await admin.locator('.objects .pick input:checked').count() === 1 && await admin.locator('#n-ticket, input[placeholder^="CHG"]').first().inputValue() === 'CHG-DRAFT');
    await admin.click('button:has-text("Start over")');
    await admin.waitForTimeout(300);
    check('Start over empties it', await admin.locator('.objects .pick input:checked').count() === 0 && await admin.locator('input[placeholder^="CHG"]').first().inputValue() === '');
    await admin.goto(`${w.url}/#/deployment-export`); await admin.waitForSelector('h2:has-text("Ready to save")', { timeout: 60_000 });
    check('without a Git folder the zip is the one blue button', (await blue(admin)).join('|') === 'Download as a zip', (await blue(admin)).join('|'));
    const [z] = await Promise.all([admin.waitForEvent('download'), admin.click('button:has-text("Download as a zip")')]);
    check('exported files download whole', readFileSync(await z.path()).subarray(0, 2).toString() === 'PK');
    await look(admin, 'Export to Git', 'export');

    // ------------------------------------------------------------------ to Git and back: a deployment from one commit
    check('git switched on', await setSettings({ 'extras.features.git_deploy': true, 'extras.features.secret_replace': true, 'extras.git.push': true, 'extras.git.branch': 'export/screens' }) === '');
    await admin.reload();
    await settle(admin);
    await admin.waitForSelector('h2:has-text("Ready to save")', { timeout: 60_000 });
    await admin.click('button:has-text("Prepare again")');
    await admin.waitForSelector('button:has-text("and push")', { timeout: 60_000 });
    await admin.waitForSelector('h2:has-text("Ready to save")', { timeout: 60_000 });
    check('pushing waits until the repository is confirmed', await admin.locator('button:has-text("and push")').isDisabled());
    await look(admin, 'Export to Git, push', 'export-push');
    await admin.locator('label.tick', { hasText: 'Push to' }).click();
    await admin.click('button:has-text("and push")');
    await admin.waitForSelector('text=Pushed to branch');
    w.git(w.repo, 'update-ref', 'refs/heads/main', w.git(w.repo, 'rev-parse', 'export/screens'));
    await admin.click('.links a:has-text("New deployment")');
    await admin.waitForSelector('#n-from');
    await admin.selectOption('#n-from', 'git');
    check('the branch from Settings is offered', await admin.inputValue('#n-ref') === 'main');
    await admin.click('button:has-text("Compare Git with")');
    await admin.waitForSelector('.panel-note:has-text("(main)")', { timeout: 60_000 });
    await admin.locator('.table label.pick input:not([disabled])').first().check();
    await admin.fill('#n-ref', 'another-branch');
    check('a list of another branch than the one typed is said, and is not planned', await admin.waitForSelector('text=This list is of main, not another-branch', { timeout: 5000 }).then(() => true, () => false));
    await admin.fill('#n-ref', 'main');
    await look(admin, 'New deployment from Git', 'new-git');
    await admin.getByLabel('Change ticket').fill('CHG-1070');
    await admin.getByLabel('Title', { exact: true }).fill('From the repository');
    await admin.click('button:has-text("Make the plan")');
    await admin.waitForURL(/CHG-1070/, { timeout: 60_000 });
    await admin.waitForSelector('.steps');
    check('the deployment names the commit it came from', (await admin.locator('.band-title p').innerText()).includes(w.git(w.repo, 'rev-parse', '--short=12', 'main')), await admin.locator('.band-title p').innerText());
    await look(admin, 'Deployment from Git', 'detail-git');
    await admin.click('button:has-text("Withdraw")');
    await admin.click('button:has-text("Withdraw this deployment")');
    await admin.waitForSelector('.callout:has-text("Withdrawn")');

    // ------------------------------------------------------------------ two tenants compared, and earlier versions of an object
    await admin.click('.links a:has-text("Compare")');
    await settle(admin);
    await admin.selectOption('.find select >> nth=0', 'ISC_SRC'); await admin.selectOption('.find select >> nth=1', 'ISC_DST');
    await admin.click('button:has-text("Compare"):visible >> nth=-1');
    await admin.waitForSelector('text=objects are the same', { timeout: 60_000 });
    check('two tenants compared list what differs', await admin.locator('.rows-list li').count() > 0);
    if (await admin.locator('.rows-list button[aria-expanded="false"]').count()) {
      await admin.locator('.rows-list button[aria-expanded="false"]').first().click();
      await admin.waitForSelector('.rows-list table tbody tr', { timeout: 5000 }).catch(() => undefined);
      check('one that differs opens with its fields side by side', await admin.locator('.rows-list table tbody tr').count() > 0);
    }
    const offered = await admin.locator('.find select >> nth=0').locator('option').allTextContents();
    check('each tenant is offered once', new Set(offered).size === offered.length, offered.join('|'));
    const sheet = admin.waitForEvent('download'); await admin.click('button:has-text("Download for Excel")');
    check('the comparison downloads as a file for Excel', /^compare-.*\.csv$/.test((await sheet).suggestedFilename()));
    await look(admin, 'Compare tenants', 'compare');
    const wrote = await admin.evaluate(async () => { const l = await (await fetch('/api/deployments')).json(); for (const d of l.filter((x) => x.deployedAt)) { const r = await (await fetch(`/api/deployments/${encodeURIComponent(d.id)}`)).json(); const k = [...Object.keys(r.plan?.modifies ?? {}), ...(r.plan?.adds ?? [])].find((x) => !/^(DELETE|CONNECTOR_FILE|BRANDING_LOGO|CUSTOM_CONNECTOR)::/.test(x)); if (k) return k; } return null; });
    if (wrote) {
      await admin.goto(`${w.url}/#/compare?object=${encodeURIComponent(wrote)}`); await admin.reload(); await settle(admin);
      check('the versions of a deployed object are listed', await admin.locator('section[aria-labelledby="back"] .rows-list li').count() > 0, wrote);
      const picks = admin.locator('section[aria-labelledby="back"] select');
      check('the kind and the name are chosen from lists of what the app has', await picks.last().locator('option').count() > 1 && await admin.locator('section[aria-labelledby="back"] input[type="text"]').count() === 0);
      await look(admin, 'Earlier versions', 'versions');
      // Planned from here the page opens before the plan is ready, and waits for it.
      await admin.goto(`${w.url}/#/deployments`); await settle(admin);
      const early = await admin.evaluate(async () => { const c = (await (await fetch('/api/auth/me')).json()).csrfToken; const l = await (await fetch('/api/deployments/scan')).json(); const key = (l.objects ?? []).find((x) => x.key.startsWith('TRANSFORM::')).key;
        const r = await (await fetch('/api/deployments', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': c }, body: JSON.stringify({ ticket: 'CHG-EARLY', title: 'Opened early', keys: [key], canaries: [] }) })).json(); location.hash = `#/deployment?id=${encodeURIComponent(r.deploymentId)}`; return r.deploymentId ?? JSON.stringify(r); });
      await admin.waitForSelector('h1:has-text("Opened early")', { timeout: 60_000 }).catch(() => undefined);
      check('a deployment opened before its plan is ready waits for it and then shows it', await admin.locator('h1:has-text("Opened early")').count() === 1 && await admin.locator('text=not in this app').count() === 0, early);
      await admin.goto(`${w.url}/#/compare?object=${encodeURIComponent(wrote)}`); await admin.reload(); await settle(admin);
      await admin.click('button:has-text("Type another name")');
      await admin.waitForSelector('section[aria-labelledby="back"] input[type="text"]', { timeout: 5000 }).catch(() => undefined);
      check('another name can be typed', await admin.locator('section[aria-labelledby="back"] input[type="text"]').count() === 1);
    } else check('the versions of a deployed object are listed', false, 'no deployment to look at');

    // ------------------------------------------------------------------ settings, one section at a time
    await admin.click('.links a:has-text("Settings")');
    await settle(admin);
    const names = (await admin.locator('.toc .sec').allTextContents()).map((t) => t.trim());
    check('settings has 23 sections in five groups', names.length === 23 && await admin.locator('.toc .grp').count() === 5, names.join('|'));
    check('one group of the menu is open at first', await admin.locator('.toc .grp[aria-expanded="true"]').count() === 1 && await admin.locator('.toc .sec:visible').count() === 4);
    await admin.locator('.toc .grp', { hasText: 'Setup' }).click();
    await admin.waitForTimeout(150);
    check('a group closes when its name is pressed again', await admin.locator('.toc .sec:visible').count() === 0);
    await look(admin, 'Settings, menu closed', 'settings-menu-closed');
    // Opens the group a section is in, then the section, as a person would.
    const go = async (name) => {
      const group = await admin.locator('.toc .subs', { has: admin.locator('.sec', { hasText: new RegExp(`^${name}( ?Unsaved)?$`) }) }).getAttribute('id');
      const head = admin.locator(`.toc .grp[aria-controls="${group}"]`);
      if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
      await admin.locator(`#${group} .sec`, { hasText: new RegExp(`^${name}( ?Unsaved)?$`) }).click();
    };
    await admin.fill('.toc .find input', 'region');
    await admin.fill('.toc .find input', 'azure blob');
    check('a setting is found by its name', await admin.locator('.toc .result').count() >= 1, await admin.locator('.toc').innerText());
    await look(admin, 'Settings, find', 'settings-find');
    await admin.locator('.toc .result', { hasText: 'Azure Blob Storage' }).first().click();
    await admin.waitForTimeout(120);
    check('choosing it opens its section and its group', await admin.locator('.shown section.panel:visible h2').innerText() === 'Evidence' && await admin.locator('.toc .grp[aria-expanded="true"]').innerText() === 'Connected tools' && await admin.inputValue('.toc .find input') === '');
    await admin.fill('.toc .find input', 'zzzz');
    check('nothing found is said', await admin.locator('.toc .none').isVisible());
    await admin.fill('.toc .find input', '');
    const visible = () => admin.locator('.shown section.panel:visible').count();
    for (const name of names) {
      await go(name);
      await admin.waitForTimeout(80);
      const heading = await admin.locator('.shown section.panel:visible h2').allInnerTexts();
      check(`settings, ${name}: shown alone`, heading.length === 1 && heading[0] === name, heading.join('|'));
      if (name === 'People and approvals') {
        const pick = (t) => admin.locator('.choices label', { hasText: t });
        const featuresBefore = await admin.locator('#s-features input:checked').count();
        await pick('No approval').click();
        await admin.waitForTimeout(150);
        check('approval strictness fills in the rules', await admin.locator('#p-levels option:checked').innerText() === 'None', await admin.locator('#p-levels option:checked').innerText());
        await pick('Strict').click();
        await admin.waitForTimeout(150);
        check('strict asks for two levels and a ticket, and changes no feature', await admin.locator('#p-levels option:checked').innerText() === '2 levels' && await pick('Strict').locator('input').isChecked() && await admin.locator('#s-features input:checked').count() === featuresBefore);
        await pick('Someone other than the author').click(); // one thing that differs from how it is saved
        await admin.waitForTimeout(150);
        await admin.click('.change-list summary');
        const text = await admin.locator('.change-list').innerText();
        check('unsaved changes are listed in words, with the old and new value', /A change ticket is needed|Full configuration check after deploy/.test(text) && /Off/.test(text) && /On/.test(text), text);
        await look(admin, 'Settings, unsaved list', 'settings-unsaved');
        await admin.click('.change-list summary');
      }
      if (name === 'Features') check('a feature that is off is marked in red, one that is on in green', await admin.locator('#s-features .badge.bad:has-text("Off")').count() > 0 && await admin.locator('#s-features .check:has(input:checked) .badge.bad').count() === 0);
      if (name === 'Values per tenant' || name === 'Git') check(`settings, ${name}: says so when its feature is off, and only then`, await admin.locator('.shown .callout.bad.off').count() === (name === 'Git' ? 0 : 1));
      if (name === 'Values per tenant') {
        await admin.click('#s-env .panel-head button:has-text("Value")');
        await admin.click('#s-env .help summary');
        check('replacing whatever is there needs a place first', await admin.locator('.value-form .check input').nth(1).isDisabled());
      }
      if (name === 'Deploy windows') { await admin.click('button:has-text("Change window")'); await admin.click('button:has-text("Freeze")'); }
      if (name === 'Drift and daily summary') await admin.fill('#s-at', '08:00');
      if (name === 'Change tickets') await admin.selectOption('#t-sys', 'jira');
      await look(admin, `Settings, ${name}`, name === 'People and approvals' ? 'settings' : name === 'Connections' ? 'settings-connections' : `settings-${names.indexOf(name)}`);
    }
    await admin.click('.savebar button:has-text("Discard")');
    await go('Checks');
    await admin.fill('#c-wait', '90');
    await go('Limits and links');
    await admin.fill('#l-max', '321');
    check('unsaved changes are counted', await admin.locator('.savebar .badge').innerText() === '2 unsaved changes', await admin.locator('.savebar').innerText());
    await go('Checks');
    check('what was typed is still there after switching sections', await admin.inputValue('#c-wait') === '90');
    const asked = new Promise((r) => admin.once('dialog', async (d) => { await d.dismiss(); r(true); }));
    await admin.locator('.links a', { hasText: 'Deployments' }).click();
    check('leaving with unsaved changes asks first, and stays', await Promise.race([asked, admin.waitForTimeout(3000).then(() => false)]) && admin.url().includes('deployment-settings'));
    await go('Evidence');
    await admin.click('.band button:has-text("Save settings")');
    await admin.waitForSelector('text=Saved:');
    await admin.reload();
    await settle(admin);
    check('saved from another section, and kept', await admin.inputValue('#c-wait') === '90' && await admin.inputValue('#l-max') === '321' && await visible() === 1);
    check('a link opens one section', admin.url().endsWith('#evidence') && await admin.locator('h2:visible').first().innerText() === 'Evidence', admin.url());

    // ------------------------------------------------------------------ people with fewer rights
    const viewer = await signIn('casey-jones');
    check('a viewer sees only Deployments in the header', (await viewer.locator('.links a').allInnerTexts()).join('|') === 'Deployments', (await viewer.locator('.links a').allInnerTexts()).join('|'));
    check('and no button for changes made outside the app', !(await viewer.getByRole('button', { name: /^(Check now|Accept as is)$/ }).count()));
    check('a viewer has no New deployment button', await viewer.locator('text=New deployment').count() === 0);
    await viewer.goto(`${w.url}/#/deployment-settings`);
    await viewer.waitForSelector('[role=alert]');
    check('a viewer who types the Settings address is refused', await viewer.locator('.shown').count() === 0);
    await viewer.goto(link);
    await settle(viewer);
    check('a viewer can read a deployment and change nothing', await viewer.locator('button:has-text("Approve"), button:has-text("Withdraw"), button:has-text("Plan again"), .btn-primary').count() === 0);
    const settings = await setSettings({ 'people.viewers': { groups: [], users: ['jordan.lee'] }, 'people.open_listed_only': true });
    check('people list saved', settings === '', settings);
    const stranger = await signIn('casey-jones');
    check('someone not listed gets the no-access page', await stranger.locator('h1:visible').innerText() === "You don't have access to Deployments", await stranger.locator('h1:visible').innerText());
    check('and no pages in the header', await stranger.locator('.links a').count() === 0);
    await look(stranger, 'No access', 'no-access');
    await stranger.click('.page button:has-text("Sign out")');
    await stranger.waitForURL(/sign-in/);
    check('signing out goes to the sign-in page', await stranger.locator('.ways').count() === 1);
    check('after signing out, the page says how to use another account', /SailPoint/.test(await stranger.locator('.still a').innerText()));

    // ------------------------------------------------------------------ the server starts again
    await admin.goto(link);
    await settle(admin);
    await w.stop();
    await w.start();
    await admin.click('button:has-text("Change report") >> nth=0');
    await admin.waitForSelector('text=You have been signed out');
    await admin.click('text=Sign in again');
    await admin.click('#alex-morgan');
    await admin.waitForURL(link);
    check('after a server restart, signing in again returns to the same page', true);

    // ------------------------------------------------------------------ one credential, many places
    {
      const { item } = require('../../build-test/src/testing/fakeTenant.js');
      const said = await setSettings({ 'extras.features.credential_replace': true });
      check('the credentials page can be switched on', said === '', said);
      const url = 'https://acme.desk.example/api';
      const H = (n) => ({ actionId: 'sp:http', type: 'action', versionNumber: 2, attributes: { authenticationType: 'CustomAuthorization', headerAuthName: 'Authorization', headerAuthValue: `$.secrets.${n}`, method: 'post', url } });
      w.prd.ext.parameters.push({ id: 'desk', name: 'Desk token', type: '1.3', publicFields: { headerName: 'Authorization' } });
      w.prd.add(item('WORKFLOW', 'Desk used', { id: 'w-used', name: 'Desk used', enabled: true, definition: { steps: { Send: { actionId: 'sp:http', versionNumber: 3, attributes: { url, param_header: { paramID: 'desk' } } } } } }, 'w-used'));
      w.prd.add(item('WORKFLOW', 'Desk one', { id: 'w-one', name: 'Desk one', enabled: true, definition: { steps: { Send: H(1) } } }, 'w-one'));
      w.prd.add(item('WORKFLOW', 'Desk off', { id: 'w-off', name: 'Desk off', enabled: false, definition: { steps: { Send: H(2) } } }, 'w-off'));
      await admin.goto(`${w.url}/#/deployments`); await admin.reload(); await settle(admin);
      await admin.click('.links a:has-text("Credentials")'); await settle(admin);
      await look(admin, 'Credentials', 'credentials');
      const picker = admin.locator('select').first();
      const named = await picker.locator('option').evaluateAll((all) => all.map((x) => x.value));
      check('a credential can be replaced in every connected tenant, the source included', named.includes('sandbox') && named.length > 1);
      await picker.selectOption(named.filter((x) => x !== 'sandbox' && x !== 'sign-in tenant').pop());
      await admin.fill('input[placeholder="acme.service-now.com"]', 'acme.desk');
      await admin.click('button:has-text("Find every place")');
      await admin.waitForSelector('text=Where it is used', { timeout: 30_000 });
      check('what is switched off is left for a person to tick', await admin.locator('td input[type=checkbox]:checked').count() === 2 && await admin.locator('td input[type=checkbox]').count() === 3);
      await look(admin, 'Credentials, found', 'credentials-found');
      await admin.fill('input[placeholder="CHG0031075"]', 'CHG-CRED'); await admin.fill('input[placeholder="ServiceNow API token"]', 'Desk token');
      await admin.click('button:has-text("Ask for approval of 2 places")');
      await admin.waitForSelector('.badge:text-is("Waiting for approval")');
      check('the one who asked is told that somebody else approves', /somebody else has to approve/.test(await admin.locator('main').innerText()));
      const sam = await signIn('jordan-lee');
      await sam.goto(`${w.url}/#/approvals`); await settle(sam);
      await sam.click('a:has-text("Open Credentials")'); await sam.click('a:has-text("CHG-CRED")'); await sam.waitForSelector('text=3. Approve');
      await sam.click('button:has-text("Approve")'); await sam.waitForSelector('.badge:text-is("Approved")');
      check('who approved can not replace it', /somebody else has to replace it/.test(await sam.locator('main').innerText()));
      await admin.click('button:has-text("Refresh")'); await admin.waitForSelector('text=4. Type the new one');
      const boxes = admin.locator('input[type=password]');
      await boxes.nth(0).fill('one'); await boxes.nth(1).fill('two'); await admin.click('button:has-text("Replace in the first place")');
      check('two different ones are refused', /not the same/.test(await admin.locator('.callout.bad').innerText()));
      for (const [button, end] of [['Replace in the first place', 'Partly replaced'], ['Replace in 1 place', 'Replaced']]) {
        await boxes.nth(0).fill('made-up-value'); await boxes.nth(1).fill('made-up-value');
        await admin.click(`button:has-text("${button}")`);
        await admin.waitForSelector(`.badge:text-is("${end}")`, { timeout: 30_000 });
      }
      check('replaced once in the parameter, and the step reads from a parameter now', w.prd.ext.parameters[w.prd.ext.parameters.length - 1].secret?.headerValue === 'made-up-value' && !!w.prd.objects['WORKFLOW::Desk one'].object.definition.steps.Send.attributes.param_header);
      await look(admin, 'Credentials, replaced', 'credentials-replaced');
      await admin.click('button:has-text("Undo: use the old secret again")'); await admin.waitForSelector('text=It uses the old secret again', { timeout: 30_000 });
      check('put back as it was', w.prd.objects['WORKFLOW::Desk one'].object.definition.steps.Send.attributes.headerAuthValue === '$.secrets.1');
      await admin.click('a:has-text("All requests")'); await settle(admin);
      await admin.click('button:has-text("Check for secrets anyone can read")'); await admin.waitForSelector('h2:has-text("Secrets anyone can read")');
      check('no secret anyone can read is said plainly', /None\. No workflow step/.test(await admin.locator('main').innerText()));
    }

    // ------------------------------------------------------------------ a pipeline's deployment, approved here
    {
      const { readdirSync } = require('node:fs');
      const said = await setSettings({ 'extras.features.pipeline_records': true, 'extras.pipeline_people': [{ pipeline: 'sam.git', person: 'sam.rivera' }] });
      check('pipeline deployments can be switched on', said === '', said);
      await admin.goto(`${w.url}/#/deployment-settings#pipelines`); await admin.reload(); await settle(admin);
      await admin.waitForSelector('#s-pipelines >> text=No pipeline yet');
      await admin.fill('#pl-name', 'GitLab acme'); await admin.locator('#s-pipelines .row', { hasText: 'Approve its deployments' }).locator('input').check();
      await admin.click('button:has-text("Make a key")'); await admin.waitForSelector('text=shown only this once');
      const key = (await admin.locator('#s-pipelines .callout code').first().innerText()).trim();
      await admin.locator('#s-pipelines .callout code').first().evaluate((e) => { e.textContent = 'iscdm_made-up'; });
      await look(admin, 'Settings, Pipelines, a new key', 'settings-pipelines-key');
      await admin.click('button:has-text("I have saved it")');
      check('the key is shown once', !(await admin.content()).includes(key) && !readFileSync(join(w.data, 'pipeline-keys.json'), 'utf8').includes(key));
      await look(admin, 'Settings, Pipelines', 'settings-pipelines');

      const from = readdirSync(join(w.data, 'runs')).map((d) => join(w.data, 'runs', d, 'plan.json')).find((f) => existsSync(f) && !JSON.parse(readFileSync(f, 'utf8')).blockers?.length);
      const plan = { ...JSON.parse(readFileSync(from, 'utf8')), ticket: 'GL-1', title: 'Cost centres from Git', author: 'sam.git', created: new Date().toISOString() }; delete plan.replanning; delete plan.approvalRequirements;
      const tell = (files, more = {}) => fetch(`${w.url}/api/pipeline/deployments`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ticket: 'GL-1', tool: 'GitLab', url: 'https://gitlab.example/acme/-/pipelines/7', approveIn: 'app', writers: [['sam.git', 'sam@acme.example']], files: { 'plan.json': plan, ...files }, ...more }) });
      const sent = await tell({});
      check('a pipeline hands in its deployment', sent.status === 200, await sent.text());
      await admin.click('.links a:has-text("Deployments")'); await settle(admin);
      const row = admin.locator('tr', { hasText: 'Cost centres from Git' });
      check('it is in the list with the name of the tool', await row.locator('.badge:text-is("GitLab")').isVisible() && /in GitLab acme/.test(await row.innerText()));
      await admin.selectOption('select:has(option:text-is("Made by a pipeline"))', 'pipeline');
      check('the list can show pipelines only', await admin.locator('section[aria-labelledby=recent] tbody tr').count() === 1);
      const [zip] = await Promise.all([admin.waitForEvent('download'), admin.click('section[aria-labelledby=recent] button:has-text("Export evidence")')]);
      check('the evidence of what is shown is one file', /^evidence-.*-1-deployments\.zip$/.test(zip.suggestedFilename()) && statSync(await zip.path()).size > 1000, zip.suggestedFilename());
      await look(admin, 'Deployments, made by a pipeline', 'dashboard-pipeline');
      await admin.click('a:has-text("GL-1")'); await admin.waitForSelector('text=Made by GitLab');
      await admin.click('button:has-text("Technical details")');
      check('it is approved here and run there', await admin.locator('a:has-text("Open the run in GitLab")').isVisible() && /GitLab runs this deployment/.test(await admin.locator('#deploy').innerText()) && !(await admin.locator('button:has-text("Plan again")').count()));
      await look(admin, 'A deployment of a pipeline', 'deployment-pipeline');
      const sam = await signIn('jordan-lee');
      await sam.goto(`${w.url}/#/approvals`); await sam.reload(); await settle(sam);
      const card = sam.locator('article', { hasText: 'Cost centres from Git' });
      check('it waits on the Approvals page', await card.locator('.badge:text-is("GitLab")').isVisible());
      await card.locator('input[type=checkbox]').check();
      await sam.locator('aside button:has-text("Approve")').click(); await sam.click('button:has-text("Yes, approve for Production")'); await sam.waitForSelector('text=Approved:');
      await sam.click('button:has-text("Refresh")');
      check('refreshed by hand, the message about the last decision is gone', await sam.waitForSelector('text=Approved:', { state: 'detached', timeout: 10000 }).then(() => true, () => false));
      const q = new URLSearchParams({ deployer: 'sam.git', planned: plan.created, bundle: plan.bundleHash });
      const yes = await (await fetch(`${w.url}/api/pipeline/deployments/GL-1/approvals?${q}`, { headers: { Authorization: `Bearer ${key}` } })).json();
      check('the pipeline gets the approval', yes.state === 'approved' && yes.approvals[0].approver === 'jordan.lee', JSON.stringify(yes).slice(0, 300));
      await admin.goto(`${w.url}/#/deployment-settings#pipelines`); await admin.reload(); await settle(admin);
      await admin.click('#s-pipelines button:has-text("Remove") >> nth=0'); await admin.click('button:has-text("Remove the key")'); await admin.waitForSelector('#s-pipelines >> text=No pipeline yet');
      check('a removed key opens nothing', (await tell({})).status === 401);
    }

    // The first page of the Windows edition, before anything is chosen.
    {
      const dir = mkdtempSync(join(tmpdir(), 'first-')), port = 40000 + Math.floor(Math.random() * 9000);
      const first = spawn(process.execPath, [join(__dirname, '..', '..', 'dist', 'server', 'main.js')], { stdio: 'ignore', env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), WEBSITE_URL: `http://localhost:${port}`, ISCDM_ALONE: '1',
        ISCDM_DATA: dir, ISCDM_RUNS: join(dir, 'runs'), ISCDM_POLICY: join(dir, 'policy.json'), ISCDM_FOLDER_FILE: join(dir, 'team.txt'), ISCDM_PUBLIC: join(__dirname, '..', '..', 'ui', 'dist') } });
      try {
        const p = await (await admin.context().browser().newContext({ viewport: { width: 1360, height: 900 } })).newPage();
        for (let i = 0; i < 50; i++) { if (await p.goto(`http://localhost:${port}/`).then(() => true, () => false)) break; await p.waitForTimeout(200); }
        await p.click('summary:has-text("Compare all three")');
        check('the first page compares the three ways to run the app, and the table fits on a computer', await p.locator('.compare tbody tr').count() >= 10 && await p.locator('.compare .scroll').evaluate((x) => x.scrollWidth <= x.clientWidth + 1));
        await look(p, 'First start', 'first-start');
      } finally { first.kill(); rmSync(dir, { recursive: true, force: true }); }
    }

    // An upgrade replaces the files of the pages: a page left open loads the app again instead of doing nothing.
    const before = consoleErrors.length;
    await admin.goto(`${w.url}/#/deployments`);
    await admin.reload();
    await settle(admin);
    let gone = 0;
    await admin.route('**/chunk-*.js', (r) => (gone++ ? r.continue() : r.fulfill({ status: 404, body: '' })));
    await admin.click('.links a:has-text("Export to Git")');
    const opened = await admin.waitForSelector('h1:has-text("Export to Git")', { timeout: 15_000 }).then(() => true, () => false);
    check('after an upgrade, a link on a page left open still opens its page', opened && gone > 0, `${opened} ${gone}`);
    await admin.unroute('**/chunk-*.js');
    consoleErrors.length = before;

    if (await setSettings({ 'people.viewers': { groups: [], users: [] }, 'people.open_listed_only': false }) === '') await require('./buttons.js')({ admin, w, check, settle, look, setSettings, signIn, consoleErrors });

    check('nothing is loaded from outside', outside.size === 0, [...outside].join(' '));
    check('no errors in the browser console', consoleErrors.length === 0, [...new Set(consoleErrors)].slice(0, 5).join(' | '));
  } catch (e) {
    check('the run finished', false, e.stack);
    if (shots) for (const c of b.contexts()) for (const p of c.pages()) await p.screenshot({ path: join(shots, `stopped-${b.contexts().indexOf(c)}.png`), fullPage: true }).catch(() => undefined);
  } finally {
    if (process.env.COVER) await writeCover(process.env.COVER);
    await b.close();
    await w.close();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  }
}

main();
