/** Starts the web server with the deployment engine inside it. */
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp, Engine, EngineOptions } from './app';
import { readConfig } from './config';

// Activity entries name no computer here: it would be this server for everyone.
process.env.ISCDM_WEB = '1';

const engine = require('../index.js') as Engine & { startWatchScheduler(o: EngineOptions): () => void };

function versionOf(): string {
  try { return String(JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')).version); } catch { return 'unknown'; }
}

async function main(): Promise<void> {
  const config = readConfig();
  process.env.WEBSITE_URL = config.websiteUrl;
  if (!config.signIn) {
    // Without a sign-in client anyone who can reach the address sees the sample deployments, so nothing of a real
    // tenant may be within reach: saved connections are not read, and those in the environment are dropped.
    for (const k of Object.keys(process.env)) if (/^(ISC_|SMTP_|SLACK_|TEAMS_|WEBHOOK_|SN_|JIRA_|EVIDENCE_|AWS_)/.test(k)) delete process.env[k];
    process.env.ISCDM_UPDATE_CHECK = 'off';
    const runs = join(config.dataDir, 'demo', 'runs');
    if (!existsSync(runs) || !readdirSync(runs).length) {
      mkdirSync(runs, { recursive: true });
      await (require('../demo.js') as { makeDemoRuns(dir: string): Promise<void> }).makeDemoRuns(runs);
    }
  } else {
    mkdirSync(config.runsDir, { recursive: true });
    engine.startWatchScheduler({ runsDir: config.runsDir, dataDir: config.dataDir, policyPath: config.policyPath });
  }
  const server = createApp({ config, engine, version: versionOf() });
  server.on('error', (e: NodeJS.ErrnoException) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${config.port} is in use by another program. Set PORT to another number.` : `The server could not start: ${e.message}`);
    process.exit(1);
  });
  const ready = () => console.log(`ISC Deployment Manager ${versionOf()} is ready at ${config.websiteUrl}`
    + (config.signIn ? ` (sign-in: ${new URL(config.signIn.tenantUrl).host})` : ' with sample deployments only: no sign-in client is set (TENANT_URL, CLIENT_ID, CLIENT_SECRET)'));
  // HOST limits who can reach the server: 127.0.0.1 for a copy that runs on one person's computer.
  if (config.host) server.listen(config.port, config.host, ready);
  else server.listen(config.port, ready);
}

main().catch((e) => {
  console.error(`The server could not start: ${(e as Error).message}`);
  process.exit(1);
});
