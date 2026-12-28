import { stringify } from 'yaml';
import type { NodeRecord } from './types';
import { assertValidTlsFlags, countryLabel, hasValidShadowsocksPluginOptionContainer, hasValidTlsFlags, hasValidUdpFlag,
  normalizeSubscriptionServer, regionOrder } from './parser';
import { base64Encode, PublicError, str } from './util';

export const MAX_EXPORT_GROUP_MEMBERSHIPS = 20_000;
const markedInvalidHysteriaBandwidthFields = new WeakMap<Record<string, any>, ReadonlySet<string>>();

export function normalizeExportPort(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d{1,5}$/.test(value))) return null;
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

export function validExportServer(value: unknown): value is string {
  return normalizeSubscriptionServer(value) !== null;
}

export function hasValidRealityOptions(detail: Record<string, any>): boolean {
  const reality = detail['reality-opts'];
  return reality == null || record(reality) && typeof reality['public-key'] === 'string' && !!reality['public-key'].trim() && !!detail.tls &&
    (reality['short-id'] == null || typeof reality['short-id'] === 'string' && /^(?:[a-f\d]{2}){0,8}$/i.test(reality['short-id']));
}

export function validRequiredFields(detail: Record<string, any>, allowMissingCredentials = false): boolean {
  if (!hasValidUdpFlag(detail)) return false;
  const hasText = (value: unknown) => typeof value === 'string' && value.length > 0;
  const optionalText = (value: unknown) => value == null || typeof value === 'string';
  const requiredText = (value: unknown) => allowMissingCredentials ? optionalText(value) : hasText(value);
  const requiredString = (value: unknown) => allowMissingCredentials ? optionalText(value) : typeof value === 'string';
  const textFields: Record<string, string[]> = {
    ss: ['plugin'], ssr: ['protocol', 'obfs', 'protocol-param', 'obfs-param'], vmess: ['cipher'], vless: ['flow'],
    hysteria: ['auth-str', 'obfs'], hysteria2: ['obfs', 'obfs-password'],
    tuic: ['congestion-controller', 'udp-relay-mode'], http: ['username', 'password'], socks5: ['username', 'password'],
  };
  if ((textFields[detail.type] || []).some(field => !optionalText(detail[field])) ||
      !hasValidShadowsocksPluginOptionContainer(detail)) return false;
  switch (detail.type) {
    case 'ss': return requiredText(detail.cipher) && requiredString(detail.password);
    case 'ssr': return requiredText(detail.cipher) && optionalText(detail.protocol) && optionalText(detail.obfs) && requiredText(detail.password);
    case 'vmess': {
      const alterId = detail.alterId;
      return requiredText(detail.uuid) && (alterId === undefined ||
        (typeof alterId === 'number' || typeof alterId === 'string' && /^\d+$/.test(alterId)) &&
          Number.isSafeInteger(Number(alterId)) && Number(alterId) >= 0);
    }
    case 'vless': return requiredText(detail.uuid);
    case 'trojan': case 'hysteria2': case 'anytls': return requiredText(detail.password);
    case 'tuic': return requiredText(detail.uuid) && requiredText(detail.password);
    case 'snell': return requiredText(detail.psk);
    case 'http': case 'socks5': case 'hysteria': return true;
    default: return false;
  }
}

export function validTlsAndTransportFields(detail: Record<string, any>): boolean {
  const textOrAbsent = (value: unknown) => value == null || typeof value === 'string';
  const serverNameOrAbsent = (value: unknown) => value == null || value === '' || typeof value === 'string' &&
    !value.includes(':') && !value.includes('%') && normalizeSubscriptionServer(value) === value;
  if (['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls'].includes(detail.type) && detail.tls === false) return false;
  if (!serverNameOrAbsent(detail.sni) || !serverNameOrAbsent(detail.servername)) return false;
  if (!textOrAbsent(detail['client-fingerprint'])) return false;
  if (detail.alpn != null && (!Array.isArray(detail.alpn) || detail.alpn.some((value: unknown) => typeof value !== 'string'))) return false;
  if (detail['ech-opts'] != null) {
    const ech = detail['ech-opts'];
    if (!record(ech) || ech.config != null && typeof ech.config !== 'string' &&
        (!Array.isArray(ech.config) || ech.config.some((value: unknown) => typeof value !== 'string')) ||
        ech['query-server-name'] != null && !serverNameOrAbsent(ech['query-server-name'])) return false;
  }
  if (detail['reality-opts'] != null) {
    if (!hasValidRealityOptions(detail)) return false;
  }
  if (!textOrAbsent(detail.network)) return false;
  if (detail.network === 'ws' && detail['ws-opts'] != null) {
    const options = detail['ws-opts'];
    if (!record(options) || options.path != null && typeof options.path !== 'string' ||
        options.headers != null && (!record(options.headers) || Object.values(options.headers).some(value => !textList(value)))) return false;
  }
  if (detail.network === 'grpc' && detail['grpc-opts'] != null) {
    const options = detail['grpc-opts'];
    if (!record(options) || options['grpc-service-name'] != null && typeof options['grpc-service-name'] !== 'string') return false;
  }
  if (detail.network === 'h2' && detail['h2-opts'] != null) {
    const options = detail['h2-opts'];
    if (!record(options) || options.path != null && !textList(options.path) || options.host != null && !textList(options.host)) return false;
  }
  if (detail.network === 'http' && detail['http-opts'] != null) {
    const options = detail['http-opts'];
    if (!record(options) || options.path != null && !textList(options.path) ||
        options.headers != null && (!record(options.headers) || Object.values(options.headers).some(value => !textList(value)))) return false;
  }
  if (detail.network === 'xhttp' && detail['xhttp-opts'] != null) {
    const options = detail['xhttp-opts'];
    if (!record(options) || options.path != null && typeof options.path !== 'string' ||
        options.host != null && typeof options.host !== 'string' ||
        options.mode != null && !['auto', 'packet-up', 'stream-up', 'stream-one'].includes(options.mode) ||
        options.extra != null && !record(options.extra)) return false;
  }
  return true;
}

const MAIN = '🚀 节点选择', AUTO = '♻️ 自动选择', FALLBACK = '🐟 漏网之鱼';
const PROBE = 'http://www.gstatic.com/generate_204';
const label = (key: string) => key.startsWith('G|') ? '🏷️ ' + key.slice(2) : countryLabel(key).join(' ');
const suffixes = new WeakMap<Set<string>, Map<string, number>>();
function unique(base: string, used: Set<string>) {
  let counters = suffixes.get(used);
  if (!counters) { counters = new Map(); suffixes.set(used, counters); }
  let value = base, i = counters.get(base) || 2;
  while (used.has(value)) value = `${base} #${i++}`;
  used.add(value);
  counters.set(base, i);
  return value;
}

export function collect(nodes: NodeRecord[], excludeDead = false, skipInvalidTls = false) {
  const used = new Set([MAIN, AUTO, FALLBACK, 'DIRECT', 'REJECT', 'GLOBAL']);
  const groups = new Map<string, string[]>();
  const labels = new Map<string, string>();
  let membershipCount = 0, eligible = 0;
  const entries: Array<{ proxy: Record<string, any>; node: NodeRecord }> = [];
  for (const node of [...nodes].sort((a, b) => Number(b.pinned) - Number(a.pinned))) {
    if (node.disabled || (excludeDead && node.status === 'dead')) continue;
    eligible++;
    const port = normalizeExportPort(node.detail?.port);
    const server = normalizeSubscriptionServer(node.detail?.server);
    if (!server || port === null || !validRequiredFields(node.detail) ||
        !validTlsAndTransportFields(node.detail)) continue;
    if (!hasValidTlsFlags(node.detail)) {
      if (skipInvalidTls) continue;
      assertValidTlsFlags(node.detail);
    }
    const d = structuredClone(node.detail);
    d.server = server;
    const invalidBandwidthFields = invalidHysteriaBandwidthFields(d);
    for (const field of invalidBandwidthFields) delete d[field];
    for (const k of Object.keys(d)) if (d[k] == null || (d[k] === '' && k !== 'password')) delete d[k];
    d.port = port;
    const rawName = typeof node.name === 'string' ? node.name : '';
    const name = unique(rawName.trim() ? rawName : `${d.type}-${d.server}`, used);
    const proxy = { ...d, name, port: Number(d.port) };
    if (invalidBandwidthFields.length) markedInvalidHysteriaBandwidthFields.set(proxy, new Set(invalidBandwidthFields));
    entries.push({ proxy, node });
    const fallbackKey = node.node_group ? 'G|' + node.node_group : node.country || 'OTHER';
    const memberships = node.export_groups?.length ? node.export_groups : [{ key: fallbackKey, label: label(fallbackKey) }];
    const seen = new Set<string>();
    for (const group of memberships) {
      if (seen.has(group.key)) continue;
      seen.add(group.key);
      if (++membershipCount > MAX_EXPORT_GROUP_MEMBERSHIPS) {
        throw new PublicError('来源分组中的节点引用超过 20,000 个，请减少重叠来源或合并自定义分组后重试');
      }
      if (!labels.has(group.key)) labels.set(group.key, group.label);
      const members = groups.get(group.key);
      if (members) members.push(name);
      else groups.set(group.key, [name]);
    }
  }
  const rank = (key: string) => key.startsWith('G|') ? -4 : key.startsWith('S|') ? -3 : key.startsWith('B|') ? -2 :
    key.startsWith('L|') ? -1 : regionOrder.includes(key) ? regionOrder.indexOf(key) : 99;
  const keys = [...groups.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return { entries, groups, keys, used, labels, skipped: eligible - entries.length };
}

export function buildConfig(nodes: NodeRecord[], excludeDead = false, enableDNS = false,
  options: { skipInvalidTls?: boolean } = {}) {
  const { entries, groups: byGroup, keys, used, labels, skipped } = collect(nodes, excludeDead, options.skipInvalidTls);
  const proxies = entries.map(e => e.proxy), names = proxies.map(p => p.name);
  const groups: any[] = [], autoNames: string[] = [], selectNames: string[] = [];
  const groupNames = new Map<string, string>();
  const auto = (name: string, members: string[]) => ({ name, type: 'url-test', url: PROBE, interval: 300, tolerance: 50, lazy: true, proxies: members });
  for (const key of keys) {
    const members = byGroup.get(key)!;
    const groupLabel = labels.get(key) || label(key);
    const selectName = unique(groupLabel, used);
    const autoName = members.length >= 2 ? unique(groupLabel + ' · Auto', used) : '';
    if (autoName) { groups.push(auto(autoName, members)); autoNames.push(autoName); }
    groups.push({ name: selectName, type: 'select', proxies: [...(autoName ? [autoName] : []), ...members, 'DIRECT'] });
    selectNames.push(selectName);
    groupNames.set(key, selectName);
  }
  const allGroups = [{ name: MAIN, type: 'select', proxies: [...(names.length >= 2 ? [AUTO] : []), ...autoNames, ...selectNames, 'DIRECT'] },
    ...(names.length >= 2 ? [auto(AUTO, names)] : []), ...groups,
    { name: FALLBACK, type: 'select', proxies: [MAIN, 'DIRECT'] }];
  const config: Record<string, any> = {
    'mixed-port': 7890, 'allow-lan': false, mode: 'rule', 'log-level': 'info', 'unified-delay': true,
    proxies, 'proxy-groups': allGroups,
    rules: ['DOMAIN-SUFFIX,local,DIRECT', 'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve', 'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
      'IP-CIDR,172.16.0.0/12,DIRECT,no-resolve', 'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve', 'IP-CIDR6,::1/128,DIRECT,no-resolve', `MATCH,${MAIN}`],
  };
  if (enableDNS) config.dns = {
    enable: true, ipv6: false, 'enhanced-mode': 'fake-ip', 'fake-ip-range': '198.18.0.1/16',
    'fake-ip-filter': ['*.lan', '*.local', '+.stun.*.*'], 'default-nameserver': ['223.5.5.5', '119.29.29.29'],
    nameserver: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'],
  };
  return { config, info: { proxy_count: proxies.length, skipped, group_count: allGroups.length,
    countries: keys.map(key => ({ key, label: groupNames.get(key)!, count: byGroup.get(key)!.length })) } };
}
export const configYAML = (config: any) => stringify(config, { lineWidth: 0, aliasDuplicateObjects: false });

function sip003Plugin(d: Record<string, any>) {
  const obfs = d.plugin === 'obfs';
  return {
    name: obfs ? 'obfs-local' : d.plugin,
    options: Object.entries(d['plugin-opts'] || {}).map(([key, value]) => {
      const name = obfs ? (key === 'mode' ? 'obfs' : 'obfs-' + key) : key;
      return value === true ? name : `${name}=${value}`;
    }).join(';'),
  };
}

const ANYTLS_FIELDS = new Set(['name', 'type', 'server', 'port', 'password', 'udp', 'tls', 'network',
  'sni', 'servername', 'skip-cert-verify', 'alpn', 'client-fingerprint', 'ech-opts']);
const ANYTLS_ECH_FIELDS = new Set(['enable', 'config', 'query-server-name']);
const DISABLED_TCP_OPTIMIZATIONS = new Set(['tfo', 'mptcp']);
const disabledTcpOptimization = (key: string, value: unknown) => value === false && DISABLED_TCP_OPTIMIZATIONS.has(key);
function supportedAnyTlsFields(d: Record<string, any>): boolean {
  // Skip formats that would discard certificate checks, client authentication
  // or a future connection option. Clash export keeps the original fields.
  if (Object.keys(d).some(key => !ANYTLS_FIELDS.has(key) && d[key] != null && d[key] !== '' && !disabledTcpOptimization(key, d[key]))) return false;
  if (d.network && d.network !== 'tcp') return false;
  if (d.servername && d.sni && d.servername !== d.sni) return false;
  const ech = d['ech-opts'];
  if (ech != null && (typeof ech !== 'object' || Array.isArray(ech) ||
      Object.keys(ech).some(key => !ANYTLS_ECH_FIELDS.has(key)) ||
      ech.config != null && typeof ech.config !== 'string' &&
        (!Array.isArray(ech.config) || ech.config.some((value: unknown) => typeof value !== 'string')))) return false;
  return true;
}

const CONNECTION_FIELDS: Record<string, string[]> = {
  ss: ['cipher', 'password', 'plugin', 'plugin-opts'],
  ssr: ['cipher', 'password', 'protocol', 'protocol-param', 'obfs', 'obfs-param'],
  vmess: ['uuid', 'alterId', 'cipher'], vless: ['uuid', 'flow'], trojan: ['password'],
  hysteria: ['auth-str', 'up', 'down', 'obfs'], hysteria2: ['password', 'obfs', 'obfs-password'],
  tuic: ['uuid', 'password', 'congestion-controller', 'udp-relay-mode'],
  http: ['username', 'password'], socks5: ['username', 'password'],
};
const record = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
const onlyKeys = (value: unknown, keys: string[]) => value == null || (record(value) && Object.keys(value).every(key => keys.includes(key)));
const textList = (value: unknown) => typeof value === 'string' || (Array.isArray(value) && value.every(item => typeof item === 'string'));

export function hysteriaBandwidth(value: unknown): { bytes: bigint; mbps: number | null } | undefined | null {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isSafeInteger(value))) return null;
  const match = /^(\d{1,20})(?:\s*([KMGT]?)([Bb])ps)?$/.exec(String(value));
  if (!match) return null;
  // Mihomo uses decimal units and implicit Mbps. Convert through bytes so a
  // target's different unit-prefix conventions cannot change the bandwidth.
  const scales: Record<string, bigint> = { '': 1n, K: 1000n, M: 1000000n, G: 1000000000n, T: 1000000000000n };
  const amount = BigInt(match[1]) * scales[match[2] ?? 'M'];
  if (amount > 18446744073709551615n) return null;
  if ((match[3] ?? 'b') === 'b' && amount % 8n !== 0n) return null;
  const bytes = (match[3] ?? 'b') === 'b' ? amount / 8n : amount;
  if (bytes < 16384n) return null;
  return { bytes, mbps: bytes % 125000n === 0n ? Number(bytes / 125000n) : null };
}

export function invalidHysteriaBandwidthFields(d: Record<string, any>): string[] {
  return d.type === 'hysteria' ? ['up', 'down'].filter(field => hysteriaBandwidth(d[field]) === null) : [];
}

export function supportedConnectionFields(d: Record<string, any>, format: 'singbox' | 'link', allowMissingCredentials = false): boolean {
  if (!validRequiredFields(d, allowMissingCredentials) || !validExportServer(d.server) || !validTlsAndTransportFields(d)) return false;
  if (format === 'link' && Array.isArray(d.alpn) && d.alpn.some((value: string) => value.includes(','))) return false;
  if (d.type === 'anytls') return supportedAnyTlsFields(d);
  const fields = CONNECTION_FIELDS[d.type];
  if (!fields) return false;
  if (format === 'singbox' && d.type === 'hysteria2' && d['obfs-password'] && !d.obfs) return false;
  if (d.type === 'ss') {
    if (format === 'link' && typeof d.cipher === 'string' && d.cipher.includes(':')) return false;
    if (d.plugin != null && (typeof d.plugin !== 'string' || !d.plugin || /[;=]/.test(d.plugin))) return false;
    if (d['plugin-opts'] != null && (!d.plugin || !record(d['plugin-opts']) ||
        Object.entries(d['plugin-opts']).some(([key, value]) => !key || /[;=]/.test(key) ||
          !['string', 'boolean', 'number'].includes(typeof value) ||
          typeof value === 'number' && !Number.isFinite(value) || /;/.test(String(value))))) return false;
  }
  if (format === 'link' && d.type === 'ssr' && ['cipher', 'protocol', 'obfs'].some(field =>
      typeof d[field] === 'string' && /:|\/\?/.test(d[field]))) return false;
  if (d.type === 'hysteria' && [d.up, d.down].some(value => {
    const bandwidth = hysteriaBandwidth(value);
    return format === 'link' && bandwidth !== undefined && bandwidth !== null && bandwidth.mbps === null;
  })) return false;
  const allowed = new Set(['name', 'type', 'server', 'port', 'udp', 'network', 'tls', ...fields]);
  const hasTransport = ['vmess', 'vless', 'trojan'].includes(d.type);
  const hasTls = !['ss', 'ssr', 'socks5'].includes(d.type);
  if (format === 'singbox' && !d.tls && !['trojan', 'hysteria', 'hysteria2', 'tuic'].includes(d.type) &&
      (d.sni || d.servername || d['skip-cert-verify'] || d.alpn?.length || d['client-fingerprint'])) return false;
  const network = d.network || 'tcp';
  const xhttp = format === 'link' && d.type === 'vless' && network === 'xhttp';
  if ((!hasTransport && network !== 'tcp') || (hasTransport && !['tcp', 'ws', 'grpc', 'h2', 'http'].includes(network) && !xhttp)) return false;
  if (d.type === 'hysteria2' && format === 'link') {
    allowed.add('fingerprint');
    if (d.fingerprint != null && (typeof d.fingerprint !== 'string' ||
        !/^(?:[a-f\d]{64}|(?:[a-f\d]{2}:){31}[a-f\d]{2})$/i.test(d.fingerprint))) return false;
  }
  if (xhttp) {
    allowed.add('xhttp-opts');
    const options = d['xhttp-opts'];
    if (!onlyKeys(options, ['path', 'host', 'mode', 'extra'])) return false;
    if (options?.path != null && typeof options.path !== 'string' || options?.host != null && typeof options.host !== 'string') return false;
    if (options?.mode != null && !['auto', 'packet-up', 'stream-up', 'stream-one'].includes(options.mode)) return false;
    if (options?.extra != null && !record(options.extra)) return false;
  }
  if (!hasTls && d.tls) return false;
  // These encoders cannot represent TLS for SS/SSR/SOCKS5. An explicit false
  // override is still the default; enabled TLS options must not be discarded.
  if (!hasTls && d['skip-cert-verify'] === false) allowed.add('skip-cert-verify');
  if (hasTls) {
    for (const field of ['sni', 'servername', 'skip-cert-verify', 'alpn']) allowed.add(field);
    if (format === 'link' || hasTransport) allowed.add('client-fingerprint');
    if (d.servername && d.sni && d.servername !== d.sni) return false;
    if (d.alpn != null && (!Array.isArray(d.alpn) || d.alpn.some((value: unknown) => typeof value !== 'string'))) return false;
  }
  if (d.type === 'vless' || (format === 'singbox' && hasTransport)) {
    allowed.add('reality-opts');
    if (d['reality-opts'] != null && (!onlyKeys(d['reality-opts'], ['public-key', 'short-id']) ||
        !d['reality-opts']['public-key'] || (!d.tls && d.type !== 'trojan'))) return false;
  }
  if (hasTransport && network === 'ws') {
    allowed.add('ws-opts');
    const ws = d['ws-opts'];
    if (!onlyKeys(ws, ['path', 'headers']) || (ws?.path != null && typeof ws.path !== 'string')) return false;
    if (ws?.headers != null && (!record(ws.headers) || Object.values(ws.headers).some(value => !textList(value)))) return false;
    if (format === 'link' && ws?.headers != null && (!onlyKeys(ws.headers, ['Host']) ||
        (ws.headers.Host != null && typeof ws.headers.Host !== 'string'))) return false;
  }
  if (hasTransport && network === 'grpc') {
    allowed.add('grpc-opts');
    const grpc = d['grpc-opts'];
    if (!onlyKeys(grpc, ['grpc-service-name']) || (grpc?.['grpc-service-name'] != null && typeof grpc['grpc-service-name'] !== 'string')) return false;
  }
  if (hasTransport && ['h2', 'http'].includes(network)) {
    const key = network === 'h2' ? 'h2-opts' : 'http-opts';
    allowed.add(key);
    const options = d[key];
    if (!onlyKeys(options, network === 'h2' ? ['path', 'host'] : ['path', 'headers'])) return false;
    if (options?.path != null && (!textList(options.path) || (Array.isArray(options.path) && options.path.length !== 1))) return false;
    if (options?.host != null && !textList(options.host)) return false;
    if (options?.headers != null && (!onlyKeys(options.headers, ['Host']) ||
        (options.headers.Host != null && !textList(options.headers.Host)))) return false;
    const hosts = network === 'h2' ? options?.host : options?.headers?.Host;
    const hostValues = typeof hosts === 'string' ? [hosts] : hosts;
    if (format === 'link' && Array.isArray(hostValues) && hostValues.some(host => host.includes(','))) return false;
  }
  // Whitelist what this encoder actually represents. Unknown fields can carry
  // certificate pins, ECH, client keys or a required transport extension.
  // Clash keeps them; conversion reports a skipped node instead of losing them.
  return Object.keys(d).every(key => allowed.has(key) || d[key] == null || d[key] === '' || disabledTcpOptimization(key, d[key]));
}

function outbound(d: Record<string, any>): Record<string, any> | null {
  if (!supportedConnectionFields(d, 'singbox')) return null;
  let ob: Record<string, any> = { tag: d.name, server: d.server, server_port: Number(d.port) };
  switch (d.type) {
    case 'ss': {
      const plugin = sip003Plugin(d);
      ob = { ...ob, type: 'shadowsocks', method: d.cipher, password: str(d.password), ...(d.plugin ? { plugin: plugin.name, plugin_opts: plugin.options } : {}) };
      break;
    }
    case 'vmess': ob = { ...ob, type: 'vmess', uuid: d.uuid, security: d.cipher || 'auto', alter_id: Number(d.alterId || 0) }; break;
    case 'vless': ob = { ...ob, type: 'vless', uuid: d.uuid, ...(d.flow ? { flow: d.flow } : {}) }; break;
    case 'trojan': ob = { ...ob, type: 'trojan', password: str(d.password) }; break;
    case 'hysteria2': ob = { ...ob, type: 'hysteria2', password: str(d.password), ...(d.obfs ? { obfs: { type: d.obfs, password: str(d['obfs-password']) } } : {}) }; break;
    case 'anytls':
      if (!supportedAnyTlsFields(d)) return null;
      ob = { ...ob, type: 'anytls', password: str(d.password) }; break;
    case 'hysteria': {
      const invalidFields = markedInvalidHysteriaBandwidthFields.get(d);
      const bandwidthFields = (field: 'up' | 'down') => {
        if (invalidFields?.has(field)) return {};
        const bandwidth = hysteriaBandwidth(d[field]);
        if (bandwidth === undefined) return { [`${field}_mbps`]: 100 };
        if (bandwidth === null) return {};
        return bandwidth.mbps === null ? { [field]: `${bandwidth.bytes} Bps` } : { [`${field}_mbps`]: bandwidth.mbps };
      };
      ob = { ...ob, type: 'hysteria', auth_str: str(d['auth-str']),
        ...bandwidthFields('up'), ...bandwidthFields('down'),
        ...(d.obfs ? { obfs: d.obfs } : {}) };
      break;
    }
    case 'tuic': ob = { ...ob, type: 'tuic', uuid: d.uuid, password: str(d.password), ...(d['congestion-controller'] ? { congestion_control: d['congestion-controller'] } : {}), ...(d['udp-relay-mode'] ? { udp_relay_mode: d['udp-relay-mode'] } : {}) }; break;
    case 'http': case 'socks5': ob = { ...ob, type: d.type === 'http' ? 'http' : 'socks', ...(d.type === 'socks5' ? { version: '5' } : {}), ...(d.username != null || d.password != null ? { username: str(d.username), password: str(d.password) } : {}) }; break;
    default: return null;
  }
  if (d.tls || ['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls'].includes(d.type)) {
    const tls: Record<string, any> = { enabled: true };
    if (d.servername || d.sni) tls.server_name = d.servername || d.sni;
    if (d['skip-cert-verify']) tls.insecure = true;
    if (d.alpn) tls.alpn = d.alpn;
    if (d['client-fingerprint'] && ['vless', 'vmess', 'trojan', 'anytls'].includes(d.type)) tls.utls = { enabled: true, fingerprint: d['client-fingerprint'] };
    if (d.type === 'anytls' && d['ech-opts']?.enable) {
      const config = d['ech-opts'].config;
      const configs = config == null ? [] : (Array.isArray(config) ? config : [config]).map(echConfigPem);
      if (configs.some(pem => !pem)) return null;
      tls.ech = { enabled: true, ...(configs.length ? { config: configs } : {}),
        ...(d['ech-opts']['query-server-name'] ? { query_server_name: d['ech-opts']['query-server-name'] } : {}) };
    }
    if (d['reality-opts']?.['public-key']) tls.reality = { enabled: true, public_key: d['reality-opts']['public-key'], short_id: d['reality-opts']['short-id'] || '' };
    ob.tls = tls;
  }
  if (['vmess', 'vless', 'trojan'].includes(d.type)) {
    if (d.network === 'ws') ob.transport = { type: 'ws', path: d['ws-opts']?.path || '/', ...(d['ws-opts']?.headers ? { headers: d['ws-opts'].headers } : {}) };
    else if (d.network === 'grpc') ob.transport = { type: 'grpc', service_name: d['grpc-opts']?.['grpc-service-name'] || '' };
    else if (d.network === 'h2' || d.network === 'http') {
      const opts = d[d.network === 'h2' ? 'h2-opts' : 'http-opts'] || {};
      const hosts = opts.host || opts.headers?.Host || [];
      ob.transport = { type: 'http', path: Array.isArray(opts.path) ? opts.path[0] : opts.path || '/', host: typeof hosts === 'string' ? [hosts] : hosts };
    } else if (d.network && d.network !== 'tcp') return null;
  }
  return ob;
}

function echConfigPem(value: string): string {
  value = value.trim();
  if (value.startsWith('-----BEGIN')) {
    const pem = /^-----BEGIN ECH CONFIGS-----\s+([A-Za-z0-9+/=\s]+?)\s+-----END ECH CONFIGS-----$/.exec(value);
    if (!pem) return '';
    value = pem[1];
  }
  const base64 = value.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!base64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 === 1) return '';
  try {
    const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);
    const decoded = atob(padded);
    if (!decoded.length) return '';
    const encoded = btoa(decoded);
    const lines = encoded.match(/.{1,64}/g) || [];
    return ['-----BEGIN ECH CONFIGS-----', ...lines, '-----END ECH CONFIGS-----'].join('\n');
  } catch { return ''; }
}

export function toSingboxConfig(nodes: NodeRecord[], excludeDead = false,
  prebuilt?: ReturnType<typeof buildConfig>) {
  const eligibleNodes = nodes.filter(node => !node.disabled && (!excludeDead || node.status !== 'dead'));
  const clash = prebuilt || buildConfig(nodes, excludeDead);
  const outbounds: any[] = [], supported = new Set<string>();
  for (const p of clash.config.proxies) {
    const ob = outbound(p);
    if (ob) { outbounds.push(ob); supported.add(p.name); }
  }
  const groups = clash.config['proxy-groups'] as any[];
  const valid = new Set([...supported, 'DIRECT', MAIN, FALLBACK]);
  const supportedCounts = new Map<string, number>();
  // Generated subgroups list their leaf proxies directly. DIRECT alone must
  // not retain a group whose nodes were all skipped during conversion.
  for (const g of groups) {
    const count = g.proxies.filter((p: string) => supported.has(p)).length;
    supportedCounts.set(g.name, count);
    if (count >= (g.type === 'url-test' ? 2 : 1)) valid.add(g.name);
  }
  for (const g of groups) {
    if (!valid.has(g.name)) continue;
    const members = g.proxies.filter((p: string) => valid.has(p));
    if (!members.length) continue;
    outbounds.push({ type: g.type === 'url-test' ? 'urltest' : 'selector', tag: g.name, outbounds: members,
      ...(g.type === 'url-test' ? { url: PROBE, interval: '5m', tolerance: 50 } : {}) });
  }
  outbounds.push({ type: 'direct', tag: 'DIRECT' });
  const countries = clash.info.countries.map(country => ({ ...country,
    count: supportedCounts.get(country.label) || 0 })).filter(country => country.count > 0);
  return { config: { log: { level: 'info', timestamp: true }, inbounds: [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 7890 }], outbounds,
    route: { rules: [{ ip_is_private: true, outbound: 'DIRECT' }], final: MAIN, auto_detect_interface: true } },
    info: { proxy_count: supported.size, skipped: Math.max(0, eligibleNodes.length - supported.size),
      group_count: outbounds.filter(o => ['selector', 'urltest'].includes(o.type)).length, countries } };
}

export function toLink(d: Record<string, any>, name: string, allowMissingCredentials = false, allowDisabledUdp = false): string | null {
  if (typeof name !== 'string' || d.udp === false && !allowDisabledUdp || !hasValidTlsFlags(d) || !wellFormedStrings(d) || !wellFormedText(name) ||
      !supportedConnectionFields(d, 'link', allowMissingCredentials)) return null;
  const port = normalizeExportPort(d.port);
  const server = normalizeSubscriptionServer(d.server);
  if (port === null || !server) return null;
  const host = server.includes(':') ? `[${server}]` : server;
  const fragment = '#' + encodeURIComponent(name), addr = `${host}:${port}`, q = new URLSearchParams();
  const put = (key: string, value: any) => { if (value != null && value !== '') q.set(key, String(value)); };
  const http = d.network === 'xhttp' ? d['xhttp-opts'] : d.network === 'h2' ? d['h2-opts'] : d.network === 'http' ? d['http-opts'] : null;
  const path = http?.path, hosts = http?.host || http?.headers?.Host;
  const transportPath = d['ws-opts']?.path || d['grpc-opts']?.['grpc-service-name'] || (Array.isArray(path) ? path[0] : path) || '';
  const transportHost = d['ws-opts']?.headers?.Host || (Array.isArray(hosts) ? hosts.join(',') : hosts) || '';
  if (d.type === 'ss') {
    if (d.plugin) {
      const plugin = sip003Plugin(d);
      put('plugin', plugin.name + (plugin.options ? ';' + plugin.options : ''));
    }
    return `ss://${base64Encode(`${d.cipher}:${d.password || ''}`)}@${addr}${q.size ? '?' + q : ''}${fragment}`;
  }
  if (d.type === 'ssr') {
    q.set('remarks', base64Encode(name));
    if (d['protocol-param']) q.set('protoparam', base64Encode(d['protocol-param']));
    if (d['obfs-param']) q.set('obfsparam', base64Encode(d['obfs-param']));
    return 'ssr://' + base64Encode(`${server}:${port}:${d.protocol || 'origin'}:${d.cipher}:${d.obfs || 'plain'}:${base64Encode(str(d.password))}/?${q}`);
  }
  if (d.type === 'anytls') {
    if (!supportedAnyTlsFields(d) || d['ech-opts']?.enable || d['client-fingerprint'] || d.alpn?.length) return null;
    put('sni', d.servername || d.sni);
    if (d['skip-cert-verify']) put('insecure', 1);
    const auth = encodeURIComponent(d.password || '');
    return `anytls://${auth}@${addr}/${q.size ? '?' + q : ''}#${encodeURIComponent(name)}`;
  }
  if (d.type === 'vmess') {
    // This JSON URI has no reliable mapping for these TLS/transport settings.
    // Keep them in structured exports rather than silently changing a link.
    if (d['skip-cert-verify'] === true || str(d['client-fingerprint']) ||
        d.servername && d.sni && d.servername !== d.sni) return null;
    if (d.network === 'ws') {
      const ws = d['ws-opts'] || {};
      if (Object.keys(ws).some(key => !['path', 'headers'].includes(key)) ||
          Object.keys(ws.headers || {}).some(key => key !== 'Host')) return null;
    }
    return 'vmess://' + base64Encode(JSON.stringify({ v: '2', ps: name, add: server, port: str(port), id: d.uuid,
      aid: str(d.alterId || 0), scy: d.cipher || 'auto', net: d.network || 'tcp', type: 'none', tls: d.tls ? 'tls' : '', sni: d.servername || d.sni || '',
      host: transportHost, path: transportPath, alpn: (d.alpn || []).join(',') }));
  }
  if (!['vless', 'trojan', 'hysteria', 'hysteria2', 'tuic'].includes(d.type)) return null;
  put('sni', d.servername || d.sni); put('fp', d['client-fingerprint']); put('alpn', d.alpn?.join(','));
  if (d['skip-cert-verify']) put(d.type === 'trojan' ? 'allowInsecure' : 'insecure', 1);
  if (d.network && d.network !== 'tcp') put('type', d.network);
  if (d.network !== 'grpc') put('path', transportPath);
  put('host', transportHost);
  if (d.network === 'xhttp') {
    put('mode', d['xhttp-opts']?.mode || 'auto');
    if (d['xhttp-opts']?.extra != null) put('extra', JSON.stringify(d['xhttp-opts'].extra));
  }
  if (d.type === 'hysteria2') put('pinSHA256', d.fingerprint);
  put('serviceName', d['grpc-opts']?.['grpc-service-name']);
  let auth = '';
  if (d.type === 'vless') {
    auth = encodeURIComponent(d.uuid || '') + '@';
    put('encryption', 'none'); put('security', d['reality-opts'] ? 'reality' : d.tls ? 'tls' : 'none');
    put('pbk', d['reality-opts']?.['public-key']); put('sid', d['reality-opts']?.['short-id']); put('flow', d.flow);
  } else if (d.type === 'tuic') { auth = `${encodeURIComponent(d.uuid || '')}:${encodeURIComponent(d.password || '')}@`; put('congestion_control', d['congestion-controller']); put('udp_relay_mode', d['udp-relay-mode']); }
  else if (d.type === 'hysteria') {
    put('auth', d['auth-str']); put('peer', d.sni);
    put('upmbps', hysteriaBandwidth(d.up)?.mbps); put('downmbps', hysteriaBandwidth(d.down)?.mbps);
  }
  else auth = encodeURIComponent(d.password || '') + '@';
  put('obfs', d.obfs); put('obfs-password', d['obfs-password']);
  return `${d.type}://${auth}${addr}${q.size ? '?' + q : ''}${fragment}`;
}

function wellFormedText(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

function wellFormedStrings(value: unknown, seen = new WeakSet<object>()): boolean {
  if (typeof value === 'string') return wellFormedText(value);
  if (!value || typeof value !== 'object') return true;
  if (seen.has(value)) return false;
  seen.add(value);
  const valid = Object.entries(value).every(([key, item]) => wellFormedText(key) && wellFormedStrings(item, seen));
  seen.delete(value);
  return valid;
}

export function exportLinks(nodes: NodeRecord[], excludeDead = false, base64 = false, allowDisabledUdp = false) {
  const active = nodes.filter(n => !n.disabled && (!excludeDead || n.status !== 'dead'));
  const links = active.map(n => toLink(n.detail, n.name, false, allowDisabledUdp)).filter((x): x is string => Boolean(x));
  const text = links.join('\n');
  return { text: base64 ? base64Encode(text) : text, proxy_count: links.length, skipped: active.length - links.length };
}
