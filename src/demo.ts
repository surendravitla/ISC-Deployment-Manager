/**
 * Demo deployments against two simulated tenants, for trying the app without ISC:
 * one waiting for approval, one approved, one deployed and verified, one rolled back.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IscClient, setPollSeconds } from './client';
import * as pipeline from './pipeline';
import { loadPolicy } from './policy';
import { Run } from './run';
import { isSealedName } from './sealed';
import { exportConfig, select } from './spconfig';
import { FakeTenant, item } from './testing/fakeTenant';

const profileCfg = (kind: string) => ({
  attributeTransforms: [{
    identityAttributeName: 'displayName',
    transformDefinition: { type: kind, attributes: { attributeName: 'name', sourceName: 'Acme HR' } },
  }],
});

export async function makeDemoRuns(outDir: string): Promise<void> {
  setPollSeconds(0);
  const sbx = new FakeTenant('acme-sb');
  const prd = new FakeTenant('acme');
  for (const t of [sbx, prd]) {
    t.tokenClaims = { authorities: ['ORG_ADMIN'] };
    t.answersLists = true;
  }
  sbx.add(item('SOURCE', 'Acme HR', { connectorAttributes: { pageSize: 500 } }));
  sbx.add(item('TRANSFORM', 'New Email Format', { type: 'lower' }));
  sbx.add(item('IDENTITY_PROFILE', 'Employees', { identityAttributeConfig: profileCfg('upper') }));
  sbx.add(item('LIFECYCLE_STATE', 'Contractor Active', { enabled: true, accessProfileIds: ['ap1'], identityProfileRef: { type: 'IDENTITY_PROFILE', name: 'Employees' } }));
  sbx.add(item('ACCESS_PROFILE', 'Finance Reports', { requestable: true }));
  prd.add(item('SOURCE', 'Acme HR', { connectorAttributes: { pageSize: 100 } }));
  prd.add(item('SOURCE', 'ServiceNow', {}));
  prd.add(item('IDENTITY_PROFILE', 'Employees', { identityAttributeConfig: profileCfg('lower') }));
  prd.add(item('LIFECYCLE_STATE', 'Contractor Active', { enabled: false, accessProfileIds: [], identityProfileRef: { type: 'IDENTITY_PROFILE', name: 'Employees' } }));
  prd.brokenSources.add('ServiceNow');
  ['Acme User 1', 'Acme User 2', 'Acme User 3', 'Acme User 4', 'Acme User 5'].forEach((n, i) => prd.addIdentity(`u${i + 1}`, n, 'Employees', { name: n }));

  await sbx.start();
  await prd.start();
  try {
    const src = new IscClient({ name: 'acme-sb', baseUrl: sbx.baseUrl, clientId: 'demo', clientSecret: 'demo' });
    const dst = new IscClient({ name: 'acme', baseUrl: prd.baseUrl, clientId: 'demo', clientSecret: 'demo' });
    const work = mkdtempSync(join(tmpdir(), 'iscdm-demo-'));
    const policy = loadPolicy(null);
    const canaries = ['u1', 'u2', 'u3', 'u4', 'u5'];

    const deploy = async (ticket: string, title: string, author: string, keys: string[]): Promise<Run> => {
      const bundle = select(await exportConfig(src), keys);
      const run = new Run(join(work, ticket));
      await pipeline.plan(run, bundle, dst, { ticket, title, author, canaryIds: canaries });
      return run;
    };

    const r1 = await deploy('CHG0012280', 'Finance access profiles', 'mei.chen', ['ACCESS_PROFILE::Finance Reports']);
    pipeline.approve(r1, 'acme.approver');
    await pipeline.apply(r1, dst, policy, 'acme.deployer');
    await pipeline.verify(r1, dst, policy, 'acme.deployer', 0);

    const r2 = await deploy('CHG0012298', 'Contractor lifecycle state', 'acme.author', ['LIFECYCLE_STATE::Contractor Active']);
    pipeline.approve(r2, 'acme.author2');
    prd.breakOnDeploy = 'Acme HR';
    await pipeline.apply(r2, dst, policy, 'acme.deployer');
    await pipeline.verify(r2, dst, policy, 'acme.deployer', 0);
    await pipeline.rollback(r2, dst, 'acme.deployer', 'Acme HR stopped connecting');
    prd.brokenSources.delete('Acme HR');

    const r3 = await deploy('CHG0012311', 'Acme HR page size', 'acme.author2', ['SOURCE::Acme HR']);
    pipeline.approve(r3, 'mei.chen', 'approve', 'Fine for the weekend window');

    await deploy('CHG0012345', 'Acme HR display name and email mapping', 'acme.author', ['IDENTITY_PROFILE::Employees', 'TRANSFORM::New Email Format']);

    mkdirSync(outDir, { recursive: true });
    for (const d of readdirSync(work)) {
      if (!existsSync(join(work, d, 'plan.json'))) continue; // the work folder's own key and records stay behind
      cpSync(join(work, d), join(outDir, d), { recursive: true });
      // Raw exports are sealed with their data folder's key: seal the copies with the key of the folder they are in now.
      const from = new Run(join(work, d));
      const to = new Run(join(outDir, d));
      for (const f of readdirSync(from.dir)) if (isSealedName(f)) to.save(f, from.load(f));
    }
    rmSync(work, { recursive: true, force: true });
    if (!existsSync(join(outDir, 'README.txt'))) writeFileSync(join(outDir, 'README.txt'), 'Demo deployments made by `iscdm demo` against simulated tenants.\n');
  } finally {
    await sbx.stop();
    await prd.stop();
  }
}
