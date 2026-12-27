#!/usr/bin/env node
/**
 * Builds a release for review and distribution:
 *
 *   release/isc-deployment-manager-<version>.tar.gz   the product (source, app launchers, docs)
 *   release/sbom.cdx.json                              CycloneDX software bill of materials (runtime packages)
 *   release/sbom-ui.cdx.json                           the same for the packages built into the screens
 *   release/npm-audit.json                             known-vulnerability check of runtime packages
 *   release/test-results.txt                           the full test run
 *   release/SHA256SUMS                                 SHA-256 of every file above
 *   release/SHA256SUMS.sig / .asc                      signature, when a signing key is set up (see below)
 *
 * Signing (optional): with cosign on the PATH and COSIGN_KEY set (a key file or KMS URI), the checksum file is
 * signed with `cosign sign-blob`. Otherwise, with gpg on the PATH and RELEASE_GPG_KEY set (a key id), it gets a
 * detached ASCII signature. Without either, the release is built unsigned and says so.
 *
 * Usage: npm run release            (runs the tests first; stops if any fail)
 */
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { join, relative } = require('node:path');

const root = join(__dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const out = join(root, 'release');
const name = `${pkg.name}-${pkg.version}`;
const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';

const run = (cmd, args, opts = {}) => {
  // npm is a .cmd script on Windows and needs a shell; pass it one command line (its arguments have no spaces).
  const viaShell = isWin && cmd === npm;
  const r = spawnSync(viaShell ? [cmd, ...args].join(' ') : cmd, viaShell ? [] : args,
    { cwd: root, encoding: 'utf8', shell: viaShell, maxBuffer: 64 * 1024 * 1024, ...opts });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}` };
};
const has = (cmd) => run(isWin ? 'where' : 'which', [cmd]).ok;
const say = (m) => process.stdout.write(`${m}\n`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// ci/steps.sh runs the built app, so it is there before the tests.
if (!run(npm, ['run', 'build']).ok) { say('The build failed.'); process.exit(1); }
say('Running the tests');
const tests = run(npm, ['test']);
writeFileSync(join(out, 'test-results.txt'), tests.out);
if (!tests.ok) {
  say(tests.out.split('\n').filter((l) => /^\s*(not ok|error:|# fail)/.test(l)).slice(0, 40).join('\n'));
  say('Tests failed: see release/test-results.txt. No release was built.');
  process.exit(1);
}

say('Building');
if (!run(npm, ['run', 'build']).ok) {
  say('The build failed.');
  process.exit(1);
}

say('Writing the software bill of materials');
const sbom = run(npm, ['sbom', '--sbom-format', 'cyclonedx', '--omit', 'dev']);
if (!sbom.ok) {
  say(`npm sbom failed (needs npm 10 or later): ${sbom.out.slice(0, 300)}`);
  process.exit(1);
}
writeFileSync(join(out, 'sbom.cdx.json'), sbom.out.slice(sbom.out.indexOf('{')));
const ui = { cwd: join(root, 'ui') };
const sbomUi = run(npm, ['sbom', '--sbom-format', 'cyclonedx', '--omit', 'dev', '--package-lock-only'], ui);
if (!sbomUi.ok) {
  say(`npm sbom failed for the screens: ${sbomUi.out.slice(0, 300)}`);
  process.exit(1);
}
writeFileSync(join(out, 'sbom-ui.cdx.json'), sbomUi.out.slice(sbomUi.out.indexOf('{')));

say('Checking runtime packages for known vulnerabilities');
const audits = {};
let vulns = 0;
for (const [part, opts] of [['engine and server', {}], ['screens', ui]]) {
  const audit = run(npm, ['audit', '--omit', 'dev', '--package-lock-only', '--json'], opts);
  try {
    audits[part] = JSON.parse(audit.out.slice(audit.out.indexOf('{')));
  } catch {
    audits[part] = null;
  }
  const meta = audits[part]?.metadata?.vulnerabilities;
  if (!meta) {
    say(`The vulnerability check gave no answer for the ${part}. No release was built.`);
    process.exit(1);
  }
  vulns += (meta.high ?? 0) + (meta.critical ?? 0);
}
writeFileSync(join(out, 'npm-audit.json'), `${JSON.stringify(audits, null, 2)}\n`);
if (vulns) {
  say(`${vulns} high or critical vulnerabilities in runtime packages: see release/npm-audit.json. No release was built.`);
  process.exit(1);
}

say('Packing the product');
const skip = new Set(['node_modules', 'build-test', 'release', '.git', '.angular', '.local', 'data']);
const files = [];
const walk = (dir) => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (skip.has(f) || f === '.env') continue;
    const rel = relative(root, p).split('\\').join('/');
    if (statSync(p).isDirectory()) walk(p);
    else files.push(rel);
  }
};
walk(root);
writeFileSync(join(out, 'files.txt'), files.sort().join('\n') + '\n');
// tar ships with Windows 10+, macOS and Linux.
execFileSync('tar', ['-czf', join(out, `${name}.tar.gz`), '-C', root, '-T', join(out, 'files.txt')], { stdio: 'inherit' });

say('Writing checksums');
const sums = readdirSync(out).filter((f) => f !== 'SHA256SUMS').sort()
  .map((f) => `${createHash('sha256').update(readFileSync(join(out, f))).digest('hex')}  ${f}`);
writeFileSync(join(out, 'SHA256SUMS'), sums.join('\n') + '\n');

let signed = 'unsigned (set COSIGN_KEY with cosign installed, or RELEASE_GPG_KEY with gpg installed, to sign)';
if (process.env.COSIGN_KEY && has('cosign')) {
  const r = run('cosign', ['sign-blob', '--yes', '--key', process.env.COSIGN_KEY, '--output-signature', join(out, 'SHA256SUMS.sig'), join(out, 'SHA256SUMS')]);
  signed = r.ok ? 'signed with cosign (SHA256SUMS.sig)' : `cosign failed: ${r.out.slice(0, 200)}`;
} else if (process.env.RELEASE_GPG_KEY && has('gpg')) {
  const r = run('gpg', ['--batch', '--yes', '--local-user', process.env.RELEASE_GPG_KEY, '--armor', '--detach-sign', '--output', join(out, 'SHA256SUMS.asc'), join(out, 'SHA256SUMS')]);
  signed = r.ok ? 'signed with gpg (SHA256SUMS.asc)' : `gpg failed: ${r.out.slice(0, 200)}`;
}

const passed = (tests.out.match(/(?:#|ℹ)\s*pass (\d+)/) || [])[1];
say(`\nRelease ${name} in release/: ${files.length} files, ${passed ? `${passed} tests passed` : 'tests passed'}, 0 high or critical vulnerabilities, ${signed}.`);
if (!existsSync(join(out, 'sbom.cdx.json'))) process.exit(1);
