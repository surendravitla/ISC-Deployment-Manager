// Starts ISC Deployment Manager on this computer and opens it in the browser.
//
// This is the same team server that runs in the container image, started by the node.exe in this folder
// (Node.js as its project publishes it, with the OpenJS Foundation's signature). Nothing is installed.
// The first page that opens connects your tenant. Everything is kept in a folder under your own profile, so a newer copy of
// this folder finds it again. A settings.env beside this file, if there is one, is read as well (another port or folder).
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const here = __dirname;
const app = path.join(here, 'app');
const server = path.join(app, 'dist', 'server', 'main.js');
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

if (!fs.existsSync(server)) stop(['The app folder is missing. Unzip the whole zip and start again.']);

const env = { ...(fs.existsSync(settingsFile) ? readEnvFile(settingsFile) : {}), ...process.env };
const NEEDED = ['TENANT_URL', 'CLIENT_ID', 'CLIENT_SECRET'];
const missing = NEEDED.filter((k) => !env[k]);
if (missing.length && missing.length < NEEDED.length) {
  stop([`settings.env has no value for: ${missing.join(', ')}.`, 'Fill them in, or delete all three lines and connect your tenant on the page that opens.']);
}

const port = env.PORT || '3000';
const address = `http://localhost:${port}`;
const own = path.join(process.env.LOCALAPPDATA || os.homedir(), 'isc-deployment-manager-server');
fs.mkdirSync(own, { recursive: true });
// Which folder to use is chosen on the first page: this person's own, or one a team shares.
const folderFile = path.join(own, 'team-folder.txt');
const chosen = () => { try { return fs.readFileSync(folderFile, 'utf8').trim(); } catch { return ''; } };
// The app ends with this when another folder was chosen, and is started again in it.
const START_AGAIN = 75;

let child;
function start() {
  const data = env.ISCDM_DATA || chosen() || own;
  try { fs.mkdirSync(path.join(data, 'runs'), { recursive: true }); } catch (e) {
    stop([`The folder ${data} can't be reached (${e.code}).`, 'Connect this computer to the network the folder is on and start again.',
      `To work without it, delete this file and start again: ${folderFile}`]);
  }
  child = spawn(process.execPath, [server], {
    cwd: app,
    stdio: 'inherit',
    env: {
      ...env,
      NODE_ENV: 'production',
      PORT: port,
      // "Just me": nobody else could approve, so no approval is asked for until Settings say otherwise.
      ISCDM_ALONE: env.ISCDM_DATA || chosen() ? '' : '1',
      // Only this computer can reach it.
      HOST: env.HOST || '127.0.0.1',
      REDIRECT_URI: env.REDIRECT_URI || `${address}/api/oauth/callback`,
      WEBSITE_URL: env.WEBSITE_URL || address,
      ISCDM_DATA: data,
      ISCDM_RUNS: path.join(data, 'runs'),
      ISCDM_POLICY: path.join(data, 'policy.json'),
      ...(env.ISCDM_DATA ? {} : { ISCDM_FOLDER_FILE: folderFile }),
    },
  });
  console.log(`Deployments and settings are kept in ${data}`);
  child.on('exit', (code) => (code === START_AGAIN ? start() : process.exit(code == null ? 1 : code)));
}
start();

console.log(`ISC Deployment Manager is starting at ${address}`);
console.log('Keep this window open while you use it. Close it to stop.');
// The browser opens as soon as the app answers (at most a minute from now).
let tries = 0;
const wait = setInterval(() => {
  if (++tries > 120) return clearInterval(wait);
  http.get(`http://127.0.0.1:${port}/api/config`, (r) => {
    r.resume();
    if (r.statusCode !== 200 || tries > 120) return;
    tries = 1000;
    clearInterval(wait);
    if (process.platform === 'win32' && env.ISCDM_OPEN_BROWSER !== 'no') spawn('cmd', ['/c', 'start', '', address], { stdio: 'ignore', detached: true }).unref();
  }).on('error', () => undefined);
}, 500);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill());
