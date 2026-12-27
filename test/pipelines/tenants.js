// Two simulated tenants on fixed ports, for the pipeline tools' own tests. GET /objects on the third port lists what the target holds.
const { createServer } = require('node:http');
const { FakeTenant, item } = require('../../build-test/src/testing/fakeTenant');

(async () => {
  const sbx = new FakeTenant('acme-sb'); const prd = new FakeTenant('acme'); const second = new FakeTenant('acme-prod');
  sbx.add(item('TRANSFORM', 'Acme Sandbox', { name: 'Acme Sandbox', type: 'upper' }));
  await sbx.start(); await prd.start(); await second.start();
  createServer((q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(q.url === '/objects' ? Object.keys(prd.objects) : q.url === '/second' ? Object.keys(second.objects) : { src: sbx.baseUrl, dst: prd.baseUrl, prd: second.baseUrl })); }).listen(18090, '127.0.0.1');
})();
