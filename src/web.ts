/** Calls to anything but SailPoint: chat, tickets, evidence stores and the app itself. They go through the company's proxy when one is set. */
import axios from 'axios';

const NO_BODY = new Set([101, 204, 205, 304]);
const viaProxy = (): boolean => ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'].some((k) => !!process.env[k]);

/** Like fetch. Node's own fetch knows no proxy, so behind one the call is made the way SailPoint's are. */
export async function web(url: string | URL, init: { method?: string; headers?: Record<string, string>; body?: string | Buffer | Uint8Array; redirect?: 'error' | 'follow'; signal?: AbortSignal } = {}): Promise<Response> {
  // A service that doesn't answer must not hold up a deployment.
  const signal = init.signal ?? AbortSignal.timeout((init.body?.length ?? 0) > 100_000 ? 300_000 : 30_000);
  if (!viaProxy()) return fetch(url, { ...init, signal } as RequestInit);
  const headers: Record<string, string | false> = { ...init.headers };
  if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['Content-Type'] = false;
  const r = await axios.request<ArrayBuffer>({
    url: String(url), method: init.method ?? 'GET', headers: headers as Record<string, string>, data: init.body, signal, responseType: 'arraybuffer',
    validateStatus: () => true, transformRequest: [(d) => d], maxBodyLength: Infinity, maxContentLength: Infinity, ...(init.redirect === 'error' ? { maxRedirects: 0 } : {}),
  });
  if (init.redirect === 'error' && r.status >= 300 && r.status < 400) throw new Error('the answer sends to another address, which is not followed');
  return new Response(NO_BODY.has(r.status) ? null : r.data, { status: r.status });
}
