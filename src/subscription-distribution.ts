import { PublicError } from './util';

export type SubscriptionTarget = 'clash' | 'singbox' | 'base64' | 'links';

function entityTags(header: string): string[] | null {
  const tags: string[] = [];
  let offset = 0;
  while (offset < header.length) {
    while (offset < header.length && (header[offset] === ' ' || header[offset] === '\t' || header[offset] === ',')) offset++;
    if (offset === header.length) break;
    const start = offset;
    if (header.startsWith('W/', offset)) offset += 2;
    if (header[offset] !== '"') return null;
    offset++;
    while (offset < header.length && header[offset] !== '"') {
      const code = header.charCodeAt(offset);
      if (code < 0x21 || code === 0x7f || code > 0xff) return null;
      offset++;
    }
    if (offset === header.length) return null;
    offset++;
    tags.push(header.slice(start, offset));
    while (offset < header.length && (header[offset] === ' ' || header[offset] === '\t')) offset++;
    if (offset < header.length && header[offset] !== ',') return null;
  }
  return tags;
}

export function matchesSubscriptionETag(header: string | null, etag: string): boolean {
  if (!header || header.length > 8192) return false;
  if (/^[ \t]*\*[ \t]*$/.test(header)) return true;
  const tags = entityTags(header);
  if (!tags) return false;
  const target = etag.replace(/^W\//, '');
  return tags.some(candidate => candidate.replace(/^W\//, '') === target);
}

export function subscriptionTarget(url: URL, userAgent: string | null): SubscriptionTarget {
  const targets = url.searchParams.getAll('target');
  const formats = url.searchParams.getAll('format');
  if (targets.length > 1 || formats.length > 1) {
    throw new PublicError('订阅格式参数无效');
  }
  const explicit = targets[0] ?? formats[0] ?? null;
  if (explicit !== null && explicit !== 'auto') {
    return ['clash', 'singbox', 'base64', 'links'].includes(explicit) ? explicit as SubscriptionTarget : 'clash';
  }
  const agent = (userAgent || '').slice(0, 512);
  if (/\b(?:sing-box|singbox)\b/i.test(agent)) return 'singbox';
  if (/\b(?:clash(?:[\w-]*)?|mihomo|stash)\b/i.test(agent)) return 'clash';
  if (/\b(?:shadowrocket|v2rayn|v2rayng|hiddify|nekobox|nekoray)\b/i.test(agent)) return 'base64';
  return agent.trim() ? 'base64' : 'clash';
}

// Inspired by Doulor/SubHub's client-facing subscription headers: clients
// show profile-title as the imported subscription name. Send the raw title
// (UTF-8) rather than a base64: prefix, which some Clash clients ignore.
export function profileTitleHeader(title: string): string {
  const clean = title.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || 'WZ PROXY';
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  for (const character of clean) {
    const encoded = encoder.encode(character);
    if (bytes.length + encoded.length > 128) break;
    bytes.push(...encoded);
  }
  // Headers values are byte strings; encode UTF-8 bytes as latin1 code
  // points so the wire bytes are the raw UTF-8 title clients expect.
  return String.fromCharCode(...bytes);
}

export interface SourceTraffic { upload?: unknown; download?: unknown; total?: unknown; expire?: unknown }

export interface SubscriptionTrafficItem { id?: string; name?: string; traffic?: SourceTraffic | null }

function trafficCounter(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function validTrafficItem(row: SubscriptionTrafficItem) {
  const upload = trafficCounter(row.traffic?.upload);
  const download = trafficCounter(row.traffic?.download);
  const total = trafficCounter(row.traffic?.total);
  if (upload === null || download === null || total === null || total === 0) return null;
  const used = upload + download;
  const expire = trafficCounter(row.traffic?.expire);
  return { id: row.id, name: row.name, upload, download, used: Number.isSafeInteger(used) ? used : null, total, expire: expire ?? 0 };
}

// Aggregate per-source traffic snapshots into one subscription-userinfo
// header so clients can display used/total. Returns null when no source
// reported a positive total, so we never invent quota numbers.
export function aggregateSubscriptionUserinfo(rows: Array<SourceTraffic | null | undefined>): string | null {
  let upload = 0n, download = 0n, total = 0n, expire = 0, counted = 0;
  for (const row of rows) {
    if (!row) continue;
    const item = validTrafficItem({ traffic: row });
    if (!item) continue;
    counted++;
    total += BigInt(item.total);
    upload += BigInt(item.upload);
    download += BigInt(item.download);
    if (item.expire > 0) expire = expire ? Math.min(expire, item.expire) : item.expire;
  }
  if (!counted) return null;
  const maximum = BigInt(Number.MAX_SAFE_INTEGER);
  if (upload > maximum || download > maximum || total > maximum) return null;
  const parts = [`upload=${upload}`, `download=${download}`, `total=${total}`];
  if (expire) parts.push(`expire=${Math.floor(expire)}`);
  return parts.join('; ');
}

export function summarizeSubscriptionTraffic(rows: SubscriptionTrafficItem[]) {
  const validItems = rows.map(validTrafficItem).filter((item): item is NonNullable<typeof item> => item !== null);
  const items = validItems.map(({ id, name, used, total, expire }) => ({ id, name, used, total, expire }));
  if (!items.length) return { items, used: null, total: null, pct: null, expire: null };
  const used = validItems.reduce<bigint | null>((sum, item) => sum === null || item.used === null ? null : sum + BigInt(item.used), 0n);
  const total = validItems.reduce((sum, item) => sum + BigInt(item.total), 0n);
  const maximum = BigInt(Number.MAX_SAFE_INTEGER);
  const usedValue = used !== null && used <= maximum ? Number(used) : null;
  const totalValue = total <= maximum ? Number(total) : null;
  const percent = used === null || usedValue === null || totalValue === null ? null : used * 100n / total;
  const expires = validItems.map(item => item.expire).filter(value => value > 0);
  return {
    items,
    used: usedValue,
    total: totalValue,
    pct: percent === null ? null : Number(percent > 100n ? 100n : percent),
    expire: expires.length ? Math.min(...expires) : 0,
  };
}

// Protocol mix for the overview, as in Doulor/SubHub's overview page.
export function protocolDistribution(types: Array<string | null | undefined>) {
  const counts = new Map<string, number>();
  for (const raw of types) {
    const type = (raw || '').trim().toLowerCase() || 'unknown';
    counts.set(type, (counts.get(type) || 0) + 1);
  }
  const total = types.length;
  return {
    total,
    protocols: [...counts.entries()]
      .map(([type, count]) => ({ type, count, share: total ? Math.round(count / total * 1000) / 1000 : 0 }))
      .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
  };
}
