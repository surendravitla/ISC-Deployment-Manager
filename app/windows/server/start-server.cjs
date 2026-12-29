// Runs ISC Deployment Manager as a server on Windows. The scheduled task made by Install-Server.ps1 starts it with Windows,
// as LOCAL SERVICE, with node.exe of this folder. Its settings are in server.env in the data folder, its log in logs\server.log.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const data = process.argv[2];
if (!data) { console.error('Usage: node start-server.cjs <data folder>'); process.exit(1); }
const app = path.join(__dirname, '..', 'app');
const log = path.join(data, 'logs', 'server.log');
fs.mkdirSync(path.dirname(log), { recursive: true });

// The log starts again at 10 MB. The one before is kept.
const keep = (text) => {
  try {
    if (fs.existsSync(log) && fs.statSync(log).size > 10 * 1024 * 1024) fs.renameSync(log, `${log}.1`);
    fs.appendFileSync(log, text);
  } catch { /* the app goes on without a log */ }
};
for (const stream of [process.stdout, process.stderr]) {
  stream.write = (chunk, encoding, done) => {
    const text = String(chunk);
    keep(text.trim() ? `${new Date().toISOString()} ${text}` : text);
    const after = typeof encoding === 'function' ? encoding : done;
    if (after) after();
    return true;
  };
}

for (const raw of fs.readFileSync(path.join(data, 'server.env'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
  const line = raw.trim(), at = line.indexOf('=');
  if (line && !line.startsWith('#') && at > 0) process.env[line.slice(0, at).trim()] = line.slice(at + 1).trim();
}
Object.assign(process.env, {
  NODE_ENV: 'production', ISCDM_DATA: data, ISCDM_RUNS: path.join(data, 'runs'), ISCDM_POLICY: path.join(data, 'policy.json'),
});
fs.mkdirSync(path.join(data, 'runs'), { recursive: true });
process.chdir(app);
process.on('uncaughtException', (e) => { console.error(e && e.stack ? e.stack : String(e)); process.exit(1); });
require(path.join(app, 'dist', 'server', 'main.js'));
