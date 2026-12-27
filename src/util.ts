import '../static/node-quality.js';

export const textEncoder = new TextEncoder();
export const textDecoder = new TextDecoder();
export const SECURITY_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

export function secureHeaders(headers: HeadersInit = {}, requestUrl?: string | URL): Headers {
  const result = new Headers(headers);
  result.set('X-Frame-Options', 'DENY');
  result.set('X-Content-Type-Options', 'nosniff');
  result.set('Content-Security-Policy', SECURITY_CSP);
  result.set('Referrer-Policy', 'no-referrer');
  result.set('X-Robots-Tag', 'noindex, nofollow');
  if (/^text\/html(?:\s*;|$)/i.test(result.get('Content-Type') || '')) {
    result.set('Content-Type', 'text/html; charset=utf-8');
  }
  if (requestUrl !== undefined) {
    // Scope the HTTPS policy to this host without committing sibling subdomains.
    if (new URL(requestUrl).protocol === 'https:') result.set('Strict-Transport-Security', 'max-age=31536000');
    else result.delete('Strict-Transport-Security');
  }
  return result;
}

export function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  const h = secureHeaders(headers);
  h.set('Content-Type', 'application/json; charset=utf-8');
  h.set('Cache-Control', 'no-store, private');
  return new Response(JSON.stringify(data), { status, headers: h });
}

export const ok = (data: Record<string, unknown> = {}) => json({ ...data, ok: true });
export const fail = (error: string, status = 400, extra: Record<string, unknown> = {}) =>
  json({ ...extra, ok: false, error }, status);

// Only explicitly marked validation/business errors may be returned verbatim to callers.
export class PublicError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublicError';
  }
}

export type AppSignalCode = 'CONFIG_SESSION_SECRET' | 'REQUEST_BODY_TIMEOUT' | 'FREE_D1_BUDGET' |
  'REQUEST_CANCELLED' |
  'REMOTE_HTTP_DISABLED' |
  'FREE_D1_QUOTA' | 'FREE_HEALTH_BUDGET' | 'BUSY_DATA_WRITE' | 'DATABASE_OPERATION_FAILED' |
  'D1_COLUMN_NOTFOUND' | 'UNMETERED_D1_OPERATION';

// Internal control-flow signals are created only at the source that knows the condition.
export class AppSignal extends Error {
  constructor(readonly code: AppSignalCode) {
    super(code);
    this.name = 'AppSignal';
  }
}

export function randomHex(bytes = 16): string {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return [...data].map(b => b.toString(16).padStart(2, '0')).join('');
}

export const id = () => randomHex(8);

export function now(): string {
  return new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' });
}

const calendar = (globalThis as unknown as { SubHubTime: { validCalendarDate(value: string): boolean } }).SubHubTime;
export const validCalendarDate = calendar.validCalendarDate;

export function timestamp(date: string): number {
  if (!date || !calendar.validCalendarDate(date)) return 0;
  const text = date.replace('t', 'T');
  const normalized = /(?:Z|[+-]\d{2}:\d{2})$/i.test(text)
    ? text : (text.includes('T') ? text : text.replace(' ', 'T')) + '+08:00';
  const parsed = new Date(normalized).getTime();
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

export function base64Encode(value: string): string {
  const bytes = textEncoder.encode(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

export function base64Decode(value: string): string | null {
  try {
    let s = value.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
    s += '='.repeat((-s.length % 4 + 4) % 4);
    return textDecoder.decode(Uint8Array.from(atob(s), c => c.charCodeAt(0)));
  } catch { return null; }
}

export async function sha256(value: string): Promise<string> {
  const data = await crypto.subtle.digest('SHA-256', textEncoder.encode(value));
  return [...new Uint8Array(data)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host.includes(':')) {
    // Only use global-unicast IPv6 space and reject its special-use/documentation ranges.
    // Reject mapped/translated IPv4 and malformed literals before checking special-use prefixes.
    if (!/^[23][0-9a-f]{3}:/i.test(host)) return true;
    let canonical: string;
    try { canonical = new URL(`http://[${host}]/`).hostname.slice(1, -1).toLowerCase(); }
    catch { return true; }
    const groups = canonical.split(':');
    const second = Number.parseInt(groups[1] || '0', 16);
    const third = Number.parseInt(groups[2] || '0', 16);
    const inIetfProtocolRange = canonical.startsWith('2001:') && second <= 0x01ff;
    const globallyReachableIetfAllocation = second === 3 ||
      (second === 4 && third === 0x112) || (second === 0x30 && third <= 0x0fff);
    if (/^2001:db8:/.test(canonical) || canonical.startsWith('2002:') || canonical.startsWith('5f00:') ||
      (inIetfProtocolRange && !globallyReachableIetfAllocation) ||
      (canonical.startsWith('3fff:') && second < 0x1000)) return true;
  }
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const p = m.slice(1).map(Number);
  if (p.some(x => x > 255)) return true;
  return p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] >= 224 ||
    (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
    (p[0] === 192 && ((p[1] === 0 && (p[2] === 0 || p[2] === 2)) || p[1] === 168 || (p[1] === 88 && p[2] === 99))) ||
    (p[0] === 198 && (p[1] === 18 || p[1] === 19 || (p[1] === 51 && p[2] === 100))) ||
    (p[0] === 203 && p[1] === 0 && p[2] === 113);
}

export function parseJSON<T>(value: unknown, fallback: T): T {
  try { return JSON.parse(String(value)) as T; } catch { return fallback; }
}

export function cleanIds(value: unknown): string[] {
  return Array.isArray(value) && value.length <= 5000 && value.every(item => typeof item === 'string' && item.length <= 128)
    ? [...new Set(value as string[])] : [];
}

export function jsonBatches(rows: unknown[], maxRows = 100, maxBytes = 500000): string[] {
  const batches: string[] = [];
  let pending: string[] = [], bytes = 2;
  for (const value of rows) {
    const row = JSON.stringify(value), size = textEncoder.encode(row).byteLength + 1;
    if (size > 1500000) throw new PublicError('单条数据过大，无法写入 D1');
    if (pending.length && (pending.length >= maxRows || bytes + size > maxBytes)) {
      batches.push('[' + pending.join(',') + ']'); pending = []; bytes = 2;
    }
    pending.push(row); bytes += size;
  }
  if (pending.length) batches.push('[' + pending.join(',') + ']');
  return batches;
}

export const str = (v: unknown): string => v == null ? '' : String(v);
export const int = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};
