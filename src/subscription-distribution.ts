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
