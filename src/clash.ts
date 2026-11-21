import type { Env } from './types';
import { collect } from './exporter';
import { fetchSubscription } from './fetch';
import { allNodes, getSettings, setSettings } from './store';
import { now, PublicError } from './util';
import { assertRemoteHttpEnabled, remoteHttpEnabled } from './outbound-policy';

function clashEndpoint(base: string, path: 'version' | 'proxies'): string {
  const url = new URL(base);
  url.pathname = url.pathname.replace(/\/+$/, '') + '/' + path;
  url.hash = '';
  return url.href;
}

export async function clashStatus(env: Env) {
  if (!remoteHttpEnabled(env)) return { configured: false, reachable: null, disabled: true };
  const st = await getSettings(env);
  if (!st.clash_api_url) return { configured: false, reachable: null };
  try {
    const response = await fetchSubscription(env, clashEndpoint(st.clash_api_url, 'version'), { httpsOnly: true, redirects: false, timeout: 6000,
      headers: st.clash_api_secret ? { Authorization: 'Bearer ' + st.clash_api_secret } : {} });
    const data = JSON.parse(response.text);
    if (!data || Array.isArray(data) || typeof data.version !== 'string' || !data.version.trim()) throw new PublicError('Clash API 缺少版本信息');
    return { configured: true, reachable: true };
  } catch { return { configured: true, reachable: false }; }
}
export async function syncClash(env: Env) {
  assertRemoteHttpEnabled(env);
  const st = await getSettings(env);
  if (!st.clash_api_url) throw new PublicError('请先配置可访问的 Clash HTTPS 接口');
  const response = await fetchSubscription(env, clashEndpoint(st.clash_api_url, 'proxies'), { httpsOnly: true, redirects: false, timeout: 6000,
    headers: st.clash_api_secret ? { Authorization: 'Bearer ' + st.clash_api_secret } : {} });
  let proxies: any;
  try { proxies = JSON.parse(response.text).proxies; } catch { throw new PublicError('Clash API 响应格式无效'); }
  if (!proxies || typeof proxies !== 'object' || Array.isArray(proxies)) throw new PublicError('Clash API 缺少 proxies');
  const { entries } = collect(await allNodes(env));
  let matched = 0, failed = 0, unmatched = 0;
  const updates: Array<{ id: string; delay: number }> = [];
  for (const entry of entries) {
    const proxy = proxies[entry.proxy.name];
    if (!proxy) { unmatched++; continue; }
    const recent = Array.isArray(proxy.history) ? [...proxy.history].reverse().find(h => {
      if (!h || typeof h !== 'object' || Array.isArray(h)) return false;
      const raw = h.delay;
      if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return false;
      const delay = Number(raw);
      return Number.isSafeInteger(delay) && delay > 0;
    }) : null;
    if (!recent) { failed++; continue; }
    matched++; updates.push({ id: entry.node.id, delay: Number(recent.delay) });
  }
  await env.DB.prepare(`UPDATE nodes SET clash_delay_ms=(SELECT json_extract(value,'$.delay') FROM json_each(?) WHERE json_extract(value,'$.id')=nodes.id),clash_delay_at=?
    WHERE id IN(SELECT json_extract(value,'$.id') FROM json_each(?))`).bind(JSON.stringify(updates), now(), JSON.stringify(updates)).run();
  await setSettings(env, { last_clash_sync: now() });
  return { matched, failed, unmatched };
}
