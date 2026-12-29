/** Behind a company proxy every call goes through it: SailPoint's and those to chat, tickets, evidence stores and the app. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { AddressInfo, connect } from 'node:net';
import { test } from 'node:test';
import { applyNetwork } from '../src/gate';
import { web } from '../src/web';

const listen = async (s: { listen: (p: number, h: string, f: () => void) => unknown; address: () => unknown }): Promise<number> => {
  await new Promise<void>((r) => { s.listen(0, '127.0.0.1', r); });
  return (s.address() as AddressInfo).port;
};

test('with a proxy in Settings, chat, tickets and evidence stores are reached through it; cleared, directly again', async () => {
  const names = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy', 'GIT_SSL_CAINFO'];
  const was = names.map((k) => [k, process.env[k]] as const);
  for (const k of names) delete process.env[k];
  const got: { method?: string; type?: string; body: string }[] = [], asked: string[] = [];
  const target = createServer((q, r) => {
    let body = '';
    q.on('data', (c) => { body += c; }).on('end', () => {
      got.push({ method: q.method, type: q.headers['content-type'], body });
      if (q.url === '/moved') { r.writeHead(302, { location: 'http://elsewhere.acme.example/' }).end(); return; }
      if (q.url === '/none') { r.writeHead(204).end(); return; }
      r.writeHead(q.url === '/no' ? 403 : 200, { 'content-type': 'application/json' }).end('{"ok":1}');
    });
  });
  const to = await listen(target);
  const proxy = createServer((_q, r) => { r.writeHead(501).end(); });
  proxy.on('connect', (q, s, head) => {
    asked.push(q.url ?? '');
    const t = connect(to, '127.0.0.1', () => { s.write('HTTP/1.1 200 OK\r\n\r\n'); t.write(head); t.pipe(s); s.pipe(t); });
    t.on('error', () => s.destroy()); s.on('error', () => t.destroy());
  });
  const port = await listen(proxy);
  try {
    applyNetwork({ proxy: `http://127.0.0.1:${port}` });
    // The name exists nowhere, so only the proxy can reach it. What answers there speaks no TLS: the tunnel is what counts.
    await assert.rejects(web('https://chat.acme.example/hook', { method: 'POST', body: '{}' }));
    assert.deepEqual(asked, ['chat.acme.example:443']);

    process.env.http_proxy = `http://127.0.0.1:${port}`; process.env.no_proxy = '127.0.0.1';
    const at = `http://127.0.0.1:${to}`;
    assert.deepEqual(await (await web(`${at}/`, { method: 'PUT', body: Buffer.from('abc') })).json(), { ok: 1 });
    assert.deepEqual(got[0], { method: 'PUT', type: undefined, body: 'abc' }, 'nothing added that a signature would not know');
    const no = await web(`${at}/no`, { headers: { Accept: 'application/json' } });
    assert.deepEqual([no.ok, no.status, await no.text()], [false, 403, '{"ok":1}']);
    assert.equal((await web(`${at}/none`)).status, 204);
    await assert.rejects(web(`${at}/moved`, { redirect: 'error' }), /not followed/);
    delete process.env.http_proxy; delete process.env.no_proxy;

    applyNetwork({});
    assert.equal(process.env.HTTPS_PROXY, undefined, 'cleared in Settings, it is not used any more');
    assert.equal((await web(`${at}/`)).status, 200);
    process.env.HTTPS_PROXY = 'http://started.acme.example:1';
    applyNetwork({ proxy: `http://127.0.0.1:${port}` }); applyNetwork({ proxy: '' });
    assert.equal(process.env.HTTPS_PROXY, 'http://started.acme.example:1', 'what the server was started with comes back');
  } finally {
    for (const [k, v] of was) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    target.close(); proxy.close(); target.closeAllConnections(); proxy.closeAllConnections();
  }
});

test('a proxy that does not lead to SailPoint is not saved: nobody could sign in to put it right', async () => {
  const { proxyProblem } = await import('../src/engine');
  const { IscClient } = await import('../src/client');
  const c = new IscClient({ name: 'acme', baseUrl: 'https://acme.api.example', clientId: 'x', clientSecret: 'y' });
  const refuses = createServer((_q, r) => { r.writeHead(501).end(); });
  refuses.on('connect', (_q, s) => { s.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
  const net = (proxy: string, no_proxy = '') => ({ proxy, no_proxy, ca_file: '' });
  try {
    const at = `http://127.0.0.1:${await listen(refuses)}`;
    assert.match(String(await proxyProblem(net(at), c)), /gets HTTP 403 for acme\.api\.example/);
    assert.match(String(await proxyProblem(net('http://127.0.0.1:9'), c)), /doesn't reach acme\.api\.example through the proxy http:\/\/127\.0\.0\.1:9 .*Check the address and the port/);
    assert.equal(await proxyProblem(net('http://127.0.0.1:9', 'localhost, .api.example'), c), null, 'this address skips the proxy');
  } finally { refuses.close(); refuses.closeAllConnections(); }
  // One that leads there.
  const tenant = createServer((_q, r) => { r.writeHead(200).end('{}'); }), way = createServer((q, r) => { r.writeHead(/oauth\/info$/.test(q.url ?? '') ? 200 : 404).end('{}'); });
  try {
    const plain = new IscClient({ name: 'acme', baseUrl: `http://127.0.0.1:${await listen(tenant)}`, clientId: 'x', clientSecret: 'y' });
    assert.equal(await proxyProblem(net(`http://127.0.0.1:${await listen(way)}`), plain), null);
  } finally { for (const s of [tenant, way]) { s.close(); s.closeAllConnections(); } }
});
