import { isPrivateHost } from './util';
import { MAX_DNS_BODY, readLimited } from './fetch';

const MAX_DNS_ANSWERS = 64;
const MAX_PROBE_ADDRESSES = 8;

export interface ProbeSocket {
  opened: Promise<unknown>;
  closed: Promise<unknown>;
  close(): Promise<unknown>;
}

export interface ProbeResult {
  alive: boolean | null;
  ms: number | null;
  reason: string;
}

function canonicalHost(input: string): string | null {
  const host = input.trim();
  if (!host || host.length > 253 || /[\s/@?#%]/.test(host)) return null;
  try {
    const parsed = host.includes(':') ? new URL(`http://[${host}]/`) : new URL(`http://${host}/`);
    if (parsed.port || parsed.username || parsed.password) return null;
    return parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch { return null; }
}

function isIPv4(host: string): boolean {
  const parts = host.split('.');
  return parts.length === 4 && parts.every(part => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

function isIPv6(host: string): boolean {
  if (!host.includes(':')) return false;
  try {
    const parsed = new URL(`http://[${host}]/`);
    return parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']');
  } catch { return false; }
}

function validAnswer(value: unknown, type: 'A' | 'AAAA'): value is string {
  if (typeof value !== 'string') return false;
  const address = value.trim();
  return type === 'A' ? isIPv4(address) : isIPv6(address);
}

async function lookupType(hostname: string, type: 'A' | 'AAAA', signal: AbortSignal): Promise<string[]> {
  let response: Response;
  try {
    const query = new URL('https://cloudflare-dns.com/dns-query');
    query.searchParams.set('name', hostname);
    query.searchParams.set('type', type);
    response = await fetch(query, {
      headers: { Accept: 'application/dns-json' },
      redirect: 'manual',
      signal,
    });
  } catch { throw new Error('DNS_LOOKUP_FAILED'); }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error('DNS_LOOKUP_FAILED');
  }

  let data: any;
  try { data = JSON.parse(await readLimited(response.body, MAX_DNS_BODY, 0, signal)); }
  catch { throw new Error('DNS_RESPONSE_INVALID'); }
  if (!data || !Number.isInteger(data.Status) || ![0, 3].includes(data.Status)) throw new Error('DNS_LOOKUP_FAILED');
  if (data.Status === 3) return [];
  const answers = data.Answer === undefined ? [] : data.Answer;
  if (!Array.isArray(answers) || answers.length > MAX_DNS_ANSWERS) throw new Error('DNS_RESPONSE_INVALID');

  const recordType = type === 'A' ? 1 : 28;
  return answers.filter((answer: any) => answer?.type === recordType).map((answer: any) => {
    if (!validAnswer(answer.data, type)) throw new Error('DNS_RESPONSE_INVALID');
    return answer.data.trim();
  });
}

export async function resolvePublicProbeAddresses(input: string, timeoutMs = 5000): Promise<string[]> {
  const hostname = canonicalHost(input);
  if (!hostname || isPrivateHost(hostname)) throw new Error('PROBE_TARGET_RESTRICTED');
  if (isIPv4(hostname) || isIPv6(hostname)) return [hostname];

  const boundedTimeout = Math.max(1, Math.min(5000, Math.trunc(timeoutMs)));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), boundedTimeout);
  let answerSets: string[][];
  try {
    answerSets = await Promise.all([
      lookupType(hostname, 'A', controller.signal),
      lookupType(hostname, 'AAAA', controller.signal),
    ]);
  } catch (error) {
    if (error instanceof Error && error.message === 'DNS_RESPONSE_INVALID') throw error;
    throw new Error('DNS_LOOKUP_FAILED');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }

  const records = answerSets.flat();
  if (!records.length) throw new Error('DNS_LOOKUP_FAILED');
  if (records.some(isPrivateHost)) throw new Error('PROBE_TARGET_RESTRICTED');
  return [...new Set(records)].slice(0, MAX_PROBE_ADDRESSES);
}

function platformRestricted(error: unknown): boolean {
  const message = String(error).toLowerCase();
  return /not allowed|prohibited|proxy request failed|disallowed|cannot connect/.test(message);
}

async function closeSocket(socket: ProbeSocket): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const closing = Promise.resolve().then(() => socket.close()).catch(() => {});
  try {
    await Promise.race([closing, new Promise<void>(resolve => { timer = setTimeout(resolve, 250); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function probeTcpHost(
  input: string,
  port: number,
  timeoutSeconds: number,
  connect: (hostname: string, port: number) => ProbeSocket,
  resolve = resolvePublicProbeAddresses,
): Promise<ProbeResult> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { alive: null, ms: null, reason: 'platform_restricted' };
  const timeoutMs = Number.isFinite(timeoutSeconds) && timeoutSeconds > 0
    ? Math.min(10_000, Math.max(1_000, Math.trunc(timeoutSeconds * 1000)))
    : 3_000;
  const started = Date.now(), deadline = started + timeoutMs;

  let addresses: string[];
  try {
    addresses = await resolve(input, timeoutMs);
  } catch (error) {
    return { alive: null, ms: null, reason: error instanceof Error && error.message === 'PROBE_TARGET_RESTRICTED' ? 'platform_restricted' : 'dns' };
  }
  if (Date.now() >= deadline) return { alive: null, ms: null, reason: 'dns' };

  let lastReason = 'error';
  for (const address of addresses) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { alive: false, ms: null, reason: 'timeout' };

    let socket: ProbeSocket | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Connect to the checked numeric address so the socket cannot re-resolve a changed hostname.
      socket = connect(address, port);
      const closedBeforeOpen = socket.closed.then(() => { throw new Error('socket_closed_before_open'); }, () => { throw new Error('socket_closed_before_open'); });
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('probe_timeout')), remaining);
      });
      await Promise.race([socket.opened, closedBeforeOpen, timeout]);
      return { alive: true, ms: Math.max(1, Date.now() - started), reason: '' };
    } catch (error) {
      if (platformRestricted(error)) return { alive: null, ms: null, reason: 'platform_restricted' };
      const message = String(error).toLowerCase();
      lastReason = message.includes('timeout') ? 'timeout' : /dns|resolve/.test(message) ? 'dns' : /refused/.test(message) ? 'refused' : 'error';
    } finally {
      if (timer) clearTimeout(timer);
      if (socket) await closeSocket(socket);
    }
  }

  return { alive: false, ms: null, reason: lastReason };
}
