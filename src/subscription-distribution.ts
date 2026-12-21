export type SubscriptionTarget = 'clash' | 'singbox' | 'base64' | 'links';

export function matchesSubscriptionETag(header: string | null, etag: string): boolean {
  if (!header || header.length > 8192) return false;
  if (header.trim() === '*') return true;
  return header.split(',').some(candidate => candidate.trim().replace(/^W\//, '') === etag);
}

export function subscriptionTarget(url: URL, userAgent: string | null): SubscriptionTarget {
  const explicit = url.searchParams.get('target') ?? url.searchParams.get('format');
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
  const clean = title.replace(/[\r\n]+/g, ' ').trim().slice(0, 128) || 'WZ PROXY';
  // Headers values are byte strings; encode UTF-8 bytes as latin1 code
  // points so the wire bytes are the raw UTF-8 title clients expect.
  return String.fromCharCode(...new TextEncoder().encode(clean));
}

export interface SourceTraffic { upload?: unknown; download?: unknown; total?: unknown; expire?: unknown }

// Aggregate per-source traffic snapshots into one subscription-userinfo
// header so clients can display used/total. Returns null when no source
// reported a positive total, so we never invent quota numbers.
export function aggregateSubscriptionUserinfo(rows: Array<SourceTraffic | null | undefined>): string | null {
  let upload = 0, download = 0, total = 0, expire = 0, counted = 0;
  for (const row of rows) {
    if (!row) continue;
    const t = Number(row.total);
    if (!Number.isFinite(t) || t <= 0) continue;
    counted++;
    total += t;
    upload += Math.max(0, Number(row.upload) || 0);
    download += Math.max(0, Number(row.download) || 0);
    const e = Number(row.expire);
    if (Number.isFinite(e) && e > 0) expire = expire ? Math.min(expire, e) : e;
  }
  if (!counted) return null;
  const parts = [`upload=${Math.floor(upload)}`, `download=${Math.floor(download)}`, `total=${Math.floor(total)}`];
  if (expire) parts.push(`expire=${Math.floor(expire)}`);
  return parts.join('; ');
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
