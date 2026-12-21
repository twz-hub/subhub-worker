import { AppSignal, isPrivateHost, PublicError } from './util';
import { assertRemoteHttpEnabled, requireRemoteHttpEgress, type RemoteHttpEgress, type RemoteHttpPolicy } from './outbound-policy';

export const MAX_BODY = 8 * 1024 * 1024;
export const INBOUND_BODY_TIMEOUT_MS = 30_000;
export const MAX_DNS_BODY = 64 * 1024;
export const MAX_DNS_ANSWERS = 64;
const REMOTE_TIMEOUT_MS = 20_000;
const MAX_REMOTE_TIMEOUT_MS = 60_000;
const TRANSIENT_UPSTREAM_STATUSES = new Set([502, 503, 504]);

export class InvalidUtf8Error extends PublicError {
  constructor() { super('响应包含无效 UTF-8'); }
}

async function waitBeforeRetry(signal: AbortSignal, remaining: () => number): Promise<void> {
  const delay = Math.min(100, remaining());
  if (signal.aborted || delay <= 0) throw new PublicError('无法连接远程服务或请求超时');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, delay);
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new PublicError('无法连接远程服务或请求超时')); };
    signal.addEventListener('abort', abort, { once: true });
  });
  if (signal.aborted) throw new PublicError('无法连接远程服务或请求超时');
}

// DNS, redirects and response streaming share one budget. A fetch() timeout
// alone does not protect against a response that sends headers and never ends.
async function withDeadline<T>(timeoutMs: number,
  action: (signal: AbortSignal, remaining: () => number) => Promise<T>, parent?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const expires = Date.now() + timeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort!: () => void;
  const expired = new Promise<never>((_resolve, reject) => {
    abort = () => {
      controller.abort();
      reject(new PublicError('无法连接远程服务或请求超时'));
    };
    timer = setTimeout(abort, timeoutMs);
    if (parent?.aborted) abort();
    else parent?.addEventListener('abort', abort, { once: true });
  });
  try {
    if (controller.signal.aborted) return await expired;
    return await Promise.race([action(controller.signal, () => Math.max(1, expires - Date.now())), expired]);
  } finally {
    if (timer) clearTimeout(timer);
    parent?.removeEventListener('abort', abort);
    controller.abort();
  }
}

function cancelBody(body: ReadableStream<Uint8Array> | null): void {
  // A remote source may have an underlying cancel hook that never resolves.
  if (body) void body.cancel().catch(() => {});
}

async function checkedFetch(url: URL, options: RequestInit, signal: AbortSignal,
  transport: RemoteHttpEgress): Promise<Response> {
  const response = await transport.fetch(url, { ...options, signal });
  if (signal.aborted) {
    cancelBody(response.body);
    throw new PublicError('无法连接远程服务或请求超时');
  }
  return response;
}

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

export async function readLimitedData(body: ReadableStream<Uint8Array> | null, limit = MAX_BODY, timeoutMs = 0, signal?: AbortSignal, strictUtf8 = true): Promise<{ text: string; bytes: Uint8Array }> {
  if (!body) return { text: '', bytes: new Uint8Array() };
  const reader = body.getReader(), decoder = new TextDecoder('utf-8', { fatal: strictUtf8 });
  const decode = (chunk?: Uint8Array, stream = false) => {
    try { return decoder.decode(chunk, { stream }); }
    catch { throw new InvalidUtf8Error(); }
  };
  let size = 0, text = '';
  const chunks: Uint8Array[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let interrupted: AppSignal | undefined;
  let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | undefined;
  let abort: (() => void) | undefined;
  const timeout = timeoutMs > 0 || signal ? new Promise<never>((_resolve, reject) => {
    const interrupt = (code: 'REQUEST_BODY_TIMEOUT' | 'REQUEST_CANCELLED') => {
      if (interrupted) return;
      interrupted = new AppSignal(code);
      // Cancel the source without waiting for an untrusted underlying cancel hook.
      void reader.cancel().catch(() => {});
      reject(interrupted);
    };
    abort = () => interrupt('REQUEST_CANCELLED');
    if (timeoutMs > 0) timer = setTimeout(() => interrupt('REQUEST_BODY_TIMEOUT'), timeoutMs);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  }) : undefined;
  try {
    for (;;) {
      pendingRead = reader.read();
      const chunk = await (timeout ? Promise.race([pendingRead, timeout]) : pendingRead);
      pendingRead = undefined;
      // Cancellation may settle the pending read before the control promise
      // wins the race. Preserve its reason instead of accepting a partial body.
      if (interrupted) throw interrupted;
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) { void reader.cancel().catch(() => {}); throw new PublicError(`响应超过 ${limit / 1024 / 1024} MiB 限制`); }
      chunks.push(chunk.value);
      text += decode(chunk.value, true);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return { text: text + decode(), bytes };
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) signal?.removeEventListener('abort', abort);
    // Cancellation settles an outstanding read; release the lock only after
    // doing so because ReadableStream forbids releasing it while reads pend.
    if (interrupted && pendingRead) await pendingRead.catch(() => {});
    reader.releaseLock();
  }
}
export async function readLimited(body: ReadableStream<Uint8Array> | null, limit = MAX_BODY, timeoutMs = 0, signal?: AbortSignal): Promise<string> {
  return (await readLimitedData(body, limit, timeoutMs, signal)).text;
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

async function assertPublicAddress(url: URL, signal: AbortSignal, remaining: () => number): Promise<void> {
  if (isPrivateHost(url.hostname)) throw new PublicError('仅允许访问公网订阅地址');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host.includes(':') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return;
  // Resolve through Cloudflare DoH and fail closed if any answer is special-use/private.
  const answers = await Promise.all((['A', 'AAAA'] as const).map(async type => {
    const query = new URL('https://cloudflare-dns.com/dns-query');
    query.searchParams.set('name', url.hostname);
    query.searchParams.set('type', type);
    return withDeadline(Math.min(5000, remaining()), async (dnsSignal, dnsRemaining) => {
      let response: Response;
      // Workers only supports manual/follow redirect modes. A 3xx resolver
      // response is rejected below rather than followed to another endpoint.
      try { response = await checkedFetch(query, { headers: { Accept: 'application/dns-json' }, redirect: 'manual' }, dnsSignal, globalThis); }
      catch { throw new PublicError('无法验证订阅服务器的公网地址'); }
      if (!response.ok) { cancelBody(response.body); throw new PublicError('无法验证订阅服务器的公网地址'); }
      if (Number(response.headers.get('Content-Length')) > MAX_DNS_BODY) {
        cancelBody(response.body);
        throw new PublicError('订阅服务器 DNS 响应无效');
      }
      let data: any;
      try { data = JSON.parse(await readLimited(response.body, MAX_DNS_BODY, dnsRemaining(), dnsSignal)); }
      catch { throw new PublicError('订阅服务器 DNS 响应无效'); }
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Number.isInteger(data.Status)) {
        throw new PublicError('订阅服务器 DNS 响应无效');
      }
      if (data.Status !== 0) throw new PublicError('订阅服务器无法解析到公网地址');
      const dnsAnswers = data.Answer === undefined ? [] : data.Answer;
      if (!Array.isArray(dnsAnswers) || dnsAnswers.length > MAX_DNS_ANSWERS) throw new PublicError('订阅服务器 DNS 响应无效');
      return dnsAnswers
        .filter((answer: any) => answer?.type === (type === 'A' ? 1 : 28))
        .map((answer: any) => answer.data)
        .map((address: unknown) => {
          if (!isDnsAddress(address, type)) throw new PublicError('订阅服务器 DNS 响应无效');
          // Apply the same canonical whitespace handling to screening as to
          // validation; otherwise a padded private literal evades the check.
          return address.trim();
        });
    }, signal);
  }));
  const records = answers.flat();
  if (!records.length) throw new PublicError('订阅服务器无法解析到公网地址');
  if (records.some(isPrivateHost)) throw new PublicError('订阅服务器解析到了内网或保留地址');
}

export async function fetchSubscription(env: RemoteHttpPolicy, input: string, options: { headers?: HeadersInit; httpsOnly?: boolean; redirects?: boolean; timeout?: number; allowPartialUtf8?: boolean } = {}) {
  assertRemoteHttpEnabled(env);
  // The selected deployment transport owns the connection boundary. DNS
  // prechecks do not pin the address used by a later hostname connection.
  const egress = requireRemoteHttpEgress(env);
  let forwardedHeaders = new Headers(options.headers);
  if (env.REMOTE_HTTP_TRANSPORT === 'public-fetch' && forwardedHeaders.has('Host')) {
    throw new PublicError('公网出站模式不允许覆盖 Host 请求头');
  }
  let url = publicURL(input, options.httpsOnly);
  const requestedTimeout = options.timeout ?? REMOTE_TIMEOUT_MS;
  const timeout = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? Math.min(MAX_REMOTE_TIMEOUT_MS, Math.max(1, Math.trunc(requestedTimeout))) : REMOTE_TIMEOUT_MS;
  return withDeadline(timeout, async (signal, remaining) => {
  for (let hops = 0; hops < 6; hops++) {
    let response: Response;
    for (let attempt = 0; ; attempt++) {
      await assertPublicAddress(url, signal, remaining);
      try {
        const headers = new Headers(forwardedHeaders);
        headers.set('User-Agent', 'clash-verge/v2.0.0 SubHub-Worker');
        response = await checkedFetch(url, { headers, redirect: 'manual' }, signal, egress);
      } catch (error) {
        if (error instanceof TypeError && attempt === 0 && !signal.aborted) { await waitBeforeRetry(signal, remaining); continue; }
        throw new PublicError('无法连接远程服务或请求超时');
      }
      if (attempt === 0 && TRANSIENT_UPSTREAM_STATUSES.has(response.status)) {
        cancelBody(response.body);
        await waitBeforeRetry(signal, remaining);
        continue;
      }
      break;
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      cancelBody(response.body);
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
    if (!response.ok) { cancelBody(response.body); throw new PublicError(`远程服务返回 HTTP ${response.status}`); }
    if (Number(response.headers.get('Content-Length')) > MAX_BODY) { cancelBody(response.body); throw new PublicError('远程响应超过 8 MiB 限制'); }
    try {
      // Range chunks may split a code point; resumable sync strict-decodes the assembled bytes.
      const data = await readLimitedData(response.body, MAX_BODY, remaining(), signal, !options.allowPartialUtf8);
      return { ...data, headers: response.headers, status: response.status };
    }
    catch (error) {
      if (signal.aborted || error instanceof AppSignal && error.code === 'REQUEST_BODY_TIMEOUT') {
        throw new PublicError('无法连接远程服务或请求超时');
      }
      if (error instanceof InvalidUtf8Error) throw new PublicError('远程响应包含无效 UTF-8');
      throw error;
    }
  }
  throw new PublicError('远程服务重定向次数过多');
  });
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
