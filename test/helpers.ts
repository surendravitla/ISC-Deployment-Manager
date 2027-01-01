import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli';
import { useCheckAgainAfter } from '../src/sanity';
import { useLinkWait } from '../src/connectors';
import { setPollSeconds } from '../src/client';
import { FakeTenant, item } from '../src/testing/fakeTenant';

export const profileCfg = (kind: string) => ({
  attributeTransforms: [{
    identityAttributeName: 'displayName',
    transformDefinition: { type: kind, attributes: { attributeName: 'name', sourceName: 'HR', sourceId: 'SBX-HR' } },
  }],
});

export interface Env {
  sbx: FakeTenant;
  prd: FakeTenant;
  dir: string;
  stop: () => Promise<void>;
}

/** Two simulated tenants on local HTTP, env vars pointing at them, and a fresh working folder. */
export async function setup(): Promise<Env> {
  setPollSeconds(0); useCheckAgainAfter(0); useLinkWait(0);
  const sbx = new FakeTenant('acme-sb');
  const prd = new FakeTenant('acme');
  sbx.add(item('SOURCE', 'HR', { connectorAttributes: { pageSize: 500 } }, 'SBX-HR'));
  sbx.add(item('TRANSFORM', 'Email Lower', { type: 'lower' }));
  sbx.add(item('IDENTITY_PROFILE', 'Employees', { identityAttributeConfig: profileCfg('upper') }));
  sbx.add(item('TRANSFORM', 'New Transform', { type: 'upper' }));
  prd.add(item('SOURCE', 'HR', { connectorAttributes: { pageSize: 100 } }, 'PRD-HR'));
  prd.add(item('SOURCE', 'AD', {}));
  prd.add(item('TRANSFORM', 'Email Lower', { type: 'lower' }));
  prd.add(item('IDENTITY_PROFILE', 'Employees', { identityAttributeConfig: profileCfg('lower') }));
  prd.addIdentity('u1', 'Acme User 1', 'Employees', { name: 'Acme User 1' });
  prd.addIdentity('u2', 'Acme User 2', 'Employees', { name: 'Acme User 2' });
  await sbx.start();
  await prd.start();
  for (const [pfx, t] of [['ISC_SRC', sbx], ['ISC_DST', prd]] as const) {
    process.env[`${pfx}_TENANT`] = t.name;
    process.env[`${pfx}_BASE_URL`] = t.baseUrl;
    process.env[`${pfx}_CLIENT_ID`] = 'x';
    process.env[`${pfx}_CLIENT_SECRET`] = 'y';
  }
  delete process.env.ISCDM_POLICY;
  const dir = mkdtempSync(join(tmpdir(), 'iscdm-test-'));
  process.chdir(dir);
  // One approval, as a team has it that set nothing else. Tests of the levels write their own.
  writeFileSync('policy.json', '{}');
  writeFileSync('canaries.txt', 'u1\nu2\n');
  writeFileSync('select.txt', 'SOURCE::HR\nIDENTITY_PROFILE::Employees\nTRANSFORM::*\n');
  return { sbx, prd, dir, stop: async () => { await sbx.stop(); await prd.stop(); } };
}

/** Runs the CLI quietly; returns its exit code. */
export const cli = (...argv: string[]): Promise<number> => main(argv, () => undefined, () => undefined);

export async function planCHG1(policy?: object): Promise<void> {
  if (policy) writeFileSync('policy.json', JSON.stringify(policy));
  if ((await cli('export', '--out', 'bundle.json', '--select', 'select.txt')) !== 0) throw new Error('export failed');
  const code = await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG1', '--ticket', 'CHG1', '--title', 'Acme HR mapping',
    '--author', 'test-author', '--canaries', 'canaries.txt');
  if (code !== 0) throw new Error(`plan failed with ${code}`);
}
