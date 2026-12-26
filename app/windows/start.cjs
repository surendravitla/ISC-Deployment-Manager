// Starts ISC Deployment Manager on this computer and opens it in the browser.
//
// This is the same team server that runs in the container image, started by the node.exe in this folder
// (Node.js as its project publishes it, with the OpenJS Foundation's signature). Nothing is installed.
// Settings are read from settings.env beside this file; deployments and settings made in the app are kept in
// a folder under your own profile, so a newer copy of this folder finds them again.
'use strict';
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const here = __dirname;
const app = path.join(here, 'app');
const settingsFile = path.join(here, 'settings.env');

function stop(lines) {
  console.error('\n' + lines.join('\n') + '\n');
  process.exit(1);
}

function readEnvFile(file) {
  const out = {};
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    if (at < 1) continue;
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim().replace(/^"(.*)"$/, '$1');
  }
  return out;
}

if (!fs.existsSync(path.join(app, 'dist', 'web-api.js'))) stop(['The app folder is missing. Unzip the whole zip and start again.']);
if (!fs.existsSync(settingsFile)) {
  fs.copyFileSync(path.join(here, 'settings.example.env'), settingsFile);
  stop([
    'First start: settings.env was created in this folder.',
    'Open it in Notepad, fill in TENANT_URL, CLIENT_ID and CLIENT_SECRET (START-HERE.txt says where they come from),',
    'save it, and start again.',
  ]);
}

const env = { ...readEnvFile(settingsFile), ...process.env };
const missing = ['TENANT_URL', 'CLIENT_ID', 'CLIENT_SECRET'].filter((k) => !env[k]);
if (missing.length) stop([`settings.env has no value for: ${missing.join(', ')}.`, 'Fill them in (START-HERE.txt says where they come from) and start again.']);

const port = env.PORT || '3000';
const address = `http://localhost:${port}`;
const data = env.ISCDM_DATA || path.join(process.env.LOCALAPPDATA || os.homedir(), 'isc-deployment-manager-server');
fs.mkdirSync(path.join(data, 'runs'), { recursive: true });

// Session secrets: made once and kept with the data, as the container does.
const secretsFile = path.join(data, '.app-secrets');
if (!fs.existsSync(secretsFile)) {
  fs.writeFileSync(secretsFile, `JWT_SECRET=${randomBytes(48).toString('base64')}\nSESSION_SECRET=${randomBytes(48).toString('base64')}\n`, { mode: 0o600 });
}
const secrets = readEnvFile(secretsFile);

const child = spawn(process.execPath, [path.join(app, 'dist', 'web-api.js')], {
  cwd: app,
  stdio: 'inherit',
  env: {
    ...env,
    NODE_ENV: 'production',
    PORT: port,
    // Only this computer can reach it.
    HOST: env.HOST || '127.0.0.1',
    REDIRECT_URI: env.REDIRECT_URI || `${address}/api/oauth/callback`,
    WEBSITE_URL: env.WEBSITE_URL || address,
    ISCDM_DATA: data,
    ISCDM_RUNS: path.join(data, 'runs'),
    ISCDM_POLICY: path.join(data, 'policy.json'),
    JWT_SECRET: env.JWT_SECRET || secrets.JWT_SECRET,
    SESSION_SECRET: env.SESSION_SECRET || secrets.SESSION_SECRET,
  },
});

console.log(`ISC Deployment Manager is starting at ${address}`);
console.log(`Deployments and settings are kept in ${data}`);
console.log('Keep this window open while you use it. Close it to stop.');
setTimeout(() => {
  if (process.platform === 'win32' && env.ISCDM_OPEN_BROWSER !== 'no') spawn('cmd', ['/c', 'start', '', address], { stdio: 'ignore', detached: true }).unref();
}, 2500);
child.on('exit', (code) => process.exit(code == null ? 1 : code));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill());
