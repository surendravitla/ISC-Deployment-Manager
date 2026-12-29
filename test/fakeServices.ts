/** Simulated ServiceNow, Jira, Slack, Teams and generic webhook endpoints that record what they receive. */
import { AddressInfo } from 'node:net';
import { Server, createServer } from 'node:http';

export interface Received {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: any;
}

export class FakeServices {
  received: Received[] = [];
  snApproval = 'requested';
  jiraStatus = 'In Review';
  snState = '-1';
  snStuck = false;
  private server?: Server;
  baseUrl = '';

  async start(): Promise<string> {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const raw = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url ?? '/', 'http://x');
      const body = raw && /json/.test(String(req.headers['content-type'] ?? 'json')) ? JSON.parse(raw) : raw || null;
      this.received.push({ method: req.method ?? '', path: url.pathname, headers: req.headers, body });
      const send = (status: number, b: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(b));
      };
      if (url.pathname === '/api/now/table/change_request' && req.method === 'GET') {
        const q = url.searchParams.get('sysparm_query') ?? '';
        return send(200, { result: q === 'number=CHG1' ? [{ sys_id: 'abc123', number: 'CHG1', approval: this.snApproval, state: '-1' }] : [] });
      }
      if (url.pathname === '/api/now/table/change_request/abc123' && req.method === 'PATCH') {
        if (body.state && !this.snStuck) this.snState = body.state;
        return send(200, { result: { state: this.snState } });
      }
      if (url.pathname === '/api/now/attachment/file' && req.method === 'POST') return send(201, { result: { sys_id: 'f1' } });
      if (url.pathname === '/rest/api/2/issue/CHG1/attachments' && req.method === 'POST') return send(200, [{ id: '1' }]);
      if (url.pathname === '/rest/api/2/issue/CHG1/transitions') return req.method === 'GET' ? send(200, { transitions: [{ id: '31', name: 'Finish', to: { name: 'Done' } }] }) : send(204, {});
      if (url.pathname === '/rest/api/2/issue/CHG1' && req.method === 'GET') return send(200, { key: 'CHG1', fields: { status: { name: this.jiraStatus } } });
      if (url.pathname.startsWith('/rest/api/2/issue/') && req.method === 'GET') return send(404, {});
      if (url.pathname === '/rest/api/2/issue/CHG1/comment' && req.method === 'POST') return send(201, { id: '1' });
      if (['/slack', '/teams', '/hook'].includes(url.pathname)) return send(200, { ok: true });
      if (url.pathname === '/broken') return send(500, { error: 'down' });
      return send(404, { error: 'no route' });
    });
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', r));
    this.baseUrl = `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
    return this.baseUrl;
  }

  at(path: string): Received[] {
    return this.received.filter((r) => r.path === path);
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}
