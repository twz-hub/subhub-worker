import { AppSignal, isPrivateHost, PublicError } from './util';

export const MAX_BODY = 8 * 1024 * 1024;
export const INBOUND_BODY_TIMEOUT_MS = 30_000;

function isDnsAddress(value: unknown, type: 'A' | 'AAAA'): value is string {
  const address = typeof value === 'string' ? value.trim() : '';
  if (type === 'A') {
    const parts = address.split('.');
    return parts.length === 4 && parts.every(part => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
  }
  if (!address.includes(':')) return false;
  try {
    const normalized = new URL(`http://[${address}]/`).hostname;
    return normalized.startsWith('[') && normalized.endsWith(']');
  } catch { return false; }
}

export async function readLimited(body: ReadableStream<Uint8Array> | null, limit = MAX_BODY, timeoutMs = 0): Promise<string> {
  if (!body) return '';
  const reader = body.getReader(), decoder = new TextDecoder();
  let size = 0, text = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | undefined;
  const timeout = timeoutMs > 0 ? new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      // Cancel the source without waiting for an untrusted underlying cancel hook.
      void reader.cancel().catch(() => {});
      reject(new AppSignal('REQUEST_BODY_TIMEOUT'));
    }, timeoutMs);
  }) : undefined;
  try {
    for (;;) {
      pendingRead = reader.read();
      const chunk = await (timeout ? Promise.race([pendingRead, timeout]) : pendingRead);
      pendingRead = undefined;
      // A cancellation triggered by the deadline can settle the pending read
      // before the timeout promise wins the race. Preserve the timeout error
      // instead of treating the synthetic `done` result as a valid body.
      if (timedOut) throw new AppSignal('REQUEST_BODY_TIMEOUT');
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) { await reader.cancel(); throw new PublicError(`响应超过 ${limit / 1024 / 1024} MiB 限制`); }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    if (timer) clearTimeout(timer);
    // Cancellation settles an outstanding read; release the lock only after
    // doing so because ReadableStream forbids releasing it while reads pend.
    if (timedOut && pendingRead) await pendingRead.catch(() => {});
    reader.releaseLock();
  }
}
export function publicURL(input: string, httpsOnly = false): URL {
  let url: URL;
  try { url = new URL(input); } catch { throw new PublicError('请输入有效的订阅地址'); }
  if (!(httpsOnly ? ['https:'] : ['http:', 'https:']).includes(url.protocol) || url.username || url.password || isPrivateHost(url.hostname)) {
    throw new PublicError(httpsOnly ? '请输入公网 HTTPS 地址，不支持本机和内网接口' : '仅支持公网 HTTP/HTTPS 地址');
  }
  if (url.href.length > 8192) throw new PublicError('地址过长');
  return url;
}

async function assertPublicAddress(url: URL): Promise<void> {
  if (isPrivateHost(url.hostname)) throw new PublicError('仅允许访问公网订阅地址');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host.includes(':') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return;
  // Resolve through Cloudflare DoH and fail closed if any answer is special-use/private.
  const answers = await Promise.all((['A', 'AAAA'] as const).map(async type => {
    const query = new URL('https://cloudflare-dns.com/dns-query');
    query.searchParams.set('name', url.hostname);
    query.searchParams.set('type', type);
    let response: Response;
    try {
      response = await fetch(query, { headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000) });
    } catch { throw new PublicError('无法验证订阅服务器的公网地址'); }
    if (!response.ok) throw new PublicError('无法验证订阅服务器的公网地址');
    let data: any;
    try { data = await response.json(); } catch { throw new PublicError('订阅服务器 DNS 响应无效'); }
    if (data.Status !== 0) throw new PublicError('订阅服务器无法解析到公网地址');
    const dnsAnswers = data.Answer === undefined ? [] : data.Answer;
    if (!Array.isArray(dnsAnswers)) throw new PublicError('订阅服务器 DNS 响应无效');
    return dnsAnswers
      .filter((answer: any) => answer?.type === (type === 'A' ? 1 : 28))
      .map((answer: any) => answer.data)
      .map((address: unknown) => {
        if (!isDnsAddress(address, type)) throw new PublicError('订阅服务器 DNS 响应无效');
        return address;
      });
  }));
  const records = answers.flat();
  if (!records.length) throw new PublicError('订阅服务器无法解析到公网地址');
  if (records.some(isPrivateHost)) throw new PublicError('订阅服务器解析到了内网或保留地址');
}

export async function fetchSubscription(input: string, options: { headers?: HeadersInit; httpsOnly?: boolean; redirects?: boolean; timeout?: number } = {}) {
  let url = publicURL(input, options.httpsOnly);
  let forwardedHeaders = new Headers(options.headers);
  const signal = AbortSignal.timeout(options.timeout || 20000);
  for (let hops = 0; hops < 6; hops++) {
    await assertPublicAddress(url);
    let response: Response;
    try {
      const headers = new Headers(forwardedHeaders);
      headers.set('User-Agent', 'clash-verge/v2.0.0 SubHub-Worker');
      response = await fetch(url, { headers, redirect: 'manual', signal });
    } catch { throw new PublicError('无法连接远程服务或请求超时'); }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      if (options.redirects === false) throw new PublicError('接口发生重定向，请使用最终 HTTPS 地址');
      const location = response.headers.get('Location');
      if (!location) throw new PublicError('远程服务重定向缺少地址');
      const redirected = publicURL(new URL(location, url).href, options.httpsOnly);
      if (url.protocol === 'https:' && redirected.protocol !== 'https:') {
        throw new PublicError('远程服务不允许从 HTTPS 降级到 HTTP');
      }
      if (redirected.origin !== url.origin) {
        // Caller-supplied credentials and custom headers are scoped to the
        // original origin; do not forward them to a redirect destination.
        forwardedHeaders = new Headers();
      }
      url = redirected;
      continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new PublicError(`远程服务返回 HTTP ${response.status}`); }
    if (Number(response.headers.get('Content-Length')) > MAX_BODY) { await response.body?.cancel(); throw new PublicError('远程响应超过 8 MiB 限制'); }
    return { text: await readLimited(response.body), headers: response.headers };
  }
  throw new PublicError('远程服务重定向次数过多');
}

export function parseTraffic(header: string | null): Record<string, number> | null {
  const result: Record<string, number> = {};
  for (const part of (header || '').split(';')) {
    const [rawKey, rawValue, ...extra] = part.trim().split('=');
    const key = rawKey.trim(), raw = rawValue?.trim() || '';
    if (extra.length || !/^\d+$/.test(raw)) continue;
    const value = Number(raw);
    if (['upload', 'download', 'total', 'expire'].includes(key) && Number.isSafeInteger(value) && value >= 0) result[key] = value;
  }
  return Object.keys(result).length ? result : null;
}
