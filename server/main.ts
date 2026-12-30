/** Starts the web server with the deployment engine inside it. */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp, Engine, EngineOptions } from './app';
import { createServer } from 'node:http';
import type { Server as SecureServer } from 'node:https';
import { certificateOf, loopback, readConfig, signInClientOf } from './config';

/** The start script (app/windows/start.cjs) starts the app again when it ends with this. */
const START_AGAIN = 75;

// Activity entries name no computer here: it would be this server for everyone.
process.env.ISCDM_WEB = '1';

const { loadSecretBundles } = require('../secretvars.js') as { loadSecretBundles(): number };
const engine = require('../index.js') as Engine & {
  startWatchScheduler(o: EngineOptions): () => void;
  rememberHome(dir: string): void;
  openData(dir: string, version: string): string | null;
  changeKey(dataDir: string): { files: number; left: string[] } | null;
  onlyServer(dataDir: string, lost: (why: string) => void, o?: { say?: (s: string) => void }): Promise<() => void>;
  readSignInClient(dataDir: string): { tenantUrl: string; clientId: string; clientSecret: string } | null;
  teamFolderProblem(folder: string): string | null;
  saveSignInClient(dataDir: string, v: { tenantUrl: string; clientId: string; clientSecret: string }): void;
};

function versionOf(): string {
  try { return String(JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')).version); } catch { return 'unknown'; }
}

async function main(): Promise<void> {
  loadSecretBundles();
  const config = readConfig();
  process.env.WEBSITE_URL = config.websiteUrl;
  // Only the copy that a person starts on their own computer can be for one person.
  if (!config.setUpHere) delete process.env.ISCDM_ALONE;
  mkdirSync(config.runsDir, { recursive: true });
  // A laptop only listens to itself, and may share its folder with others. A team server behind a proxy says what it is.
  if (!loopback(config.host ?? '') || process.env.ISCDM_SERVER === '1') {
    const leave = await engine.onlyServer(config.dataDir, (why) => { console.error(why); process.exit(1); }, { say: console.log });
    for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => { leave(); process.exit(0); });
  }
  const copy = engine.openData(config.dataDir, versionOf());
  if (copy) console.log(`Settings and connections from before this update were copied to ${join(config.dataDir, copy)}`);
  engine.rememberHome(config.dataDir);
  const newKey = engine.changeKey(config.dataDir);
  if (newKey) {
    console.log(`The key was changed: ${newKey.files} file${newKey.files === 1 ? ' is' : 's are'} encrypted with the new one. ISCDM_SECRETS_KEY_OLD and the file connections.key.replaced are no longer needed, except to read a backup made before today.`);
    if (newKey.left.length) console.warn(`Neither key opens ${newKey.left.length === 1 ? 'this file' : `these ${newKey.left.length} files`}, so nothing was changed there: ${newKey.left.slice(0, 5).join(', ')}${newKey.left.length > 5 ? ' and more' : ''}`);
  }
  if (config.setUpHere) {
    const kept = engine.readSignInClient(config.dataDir);
    if (kept) config.signIn = signInClientOf(config.websiteUrl, kept);
  }
  let watching = false;
  const watch = () => { if (!watching) engine.startWatchScheduler({ runsDir: config.runsDir, dataDir: config.dataDir, policyPath: config.policyPath }); watching = true; };
  if (config.signIn) watch();
  const server = createApp({ config, engine, version: versionOf(), onSignInClient: (v) => { engine.saveSignInClient(config.dataDir, v); watch(); },
    onFolder: (folder) => {
      const why = folder ? engine.teamFolderProblem(folder) : null;
      if (why) return why;
      writeFileSync(config.folderFile!, folder);
      // The start script starts the app again, in that folder.
      setTimeout(() => process.exit(START_AGAIN), 500);
      return null;
    } });
  server.on('error', (e: NodeJS.ErrnoException) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${config.port} is in use by another program. Set PORT to another number.` : `The server could not start: ${e.message}`);
    process.exit(1);
  });
  const ready = () => console.log(`ISC Deployment Manager ${versionOf()} is ready at ${config.websiteUrl}`
    + (config.signIn ? ` (sign-in: ${new URL(config.signIn.tenantUrl).host})` : config.setUpHere ? '. The page that opens connects your tenant' : '. Signing in is not set up yet: set TENANT_URL, CLIENT_ID and CLIENT_SECRET'));
  if (config.certificate) {
    // A renewed certificate is taken over within a few minutes, without a restart.
    const files = [config.certificate.pfx, config.certificate.cert, config.certificate.key].filter((x): x is string => !!x);
    const stamp = () => files.map((f) => { try { return statSync(f).mtimeMs; } catch { return 0; } }).join('|');
    let seen = stamp();
    setInterval(() => {
      const now = stamp();
      if (now === seen) return;
      seen = now;
      try { (server as unknown as SecureServer).setSecureContext(certificateOf(config.certificate!)); console.log('The new certificate is in use.'); } catch (e) { console.error(`The old certificate stays in use. ${(e as Error).message}`); }
    }, 5 * 60_000).unref();
    if (config.redirectPort) {
      createServer((req, res) => { res.writeHead(301, { Location: `${config.websiteUrl}${/^\/[^/\\]/.test(req.url ?? '') ? req.url : '/'}`, 'Content-Length': 0 }); res.end(); })
        .on('error', (e) => console.error(`Port ${config.redirectPort} only sends people on to ${config.websiteUrl}, and could not be opened: ${e.message}`))
        .listen(config.redirectPort, config.host);
    }
  }
  // HOST limits who can reach the server: 127.0.0.1 for a copy that runs on one person's computer.
  if (config.host) server.listen(config.port, config.host, ready);
  else server.listen(config.port, ready);
}

/** Why it can't start, in words: a folder that belongs to somebody else is the usual reason in a container. */
export function whyNot(e: NodeJS.ErrnoException): string {
  if (['EACCES', 'EPERM'].includes(e.code ?? '') && e.path) {
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    return `The program may not write to ${e.path}.${uid !== null ? ` It runs as user ${uid}: give it the folder, for example with "chown -R ${uid} <folder>" on the computer that holds it.` : ' Give the account it runs as the right to change that folder.'}`;
  }
  if (e.code === 'EROFS') return `${e.path} can only be read. The app needs a folder it can write to.`;
  if (e.code === 'ENOSPC') return 'The disk is full. Make room, then start it again.';
  return e.message;
}

main().catch((e) => {
  console.error(`The server could not start: ${whyNot(e as NodeJS.ErrnoException)}`);
  process.exit(1);
});
