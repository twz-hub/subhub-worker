import { parseDocument } from 'yaml';
import type { ParsedNode } from './types';
import { base64Decode, PublicError, sha256, str } from './util';
import { checkImportTextBounds, invalidBase64Utf8, invalidImportDocument, MAX_IMPORT_LINE_LENGTH } from './parser-input';
export { MAX_IMPORT_LINES, MAX_IMPORT_LINE_LENGTH } from './parser-input';

const regions: Array<[string, string, string]> = [
  ['HK', '香港', '香港|Hong\\s*Kong|HKG'], ['TW', '台湾', '台湾|臺灣|台北|臺北|新北|彰化|台中|Taiwan|TWN'],
  ['MO', '澳门', '澳门|澳門|Macau|Macao'], ['JP', '日本', '日本|东京|東京|大阪|埼玉|名古屋|横滨|Japan|Tokyo|Osaka|JPN'],
  ['SG', '新加坡', '新加坡|狮城|Singapore|SGP'], ['US', '美国', '美国|洛杉矶|圣何塞|凤凰城|西雅图|芝加哥|纽约|达拉斯|硅谷|United\\s*States|America|USA'],
  ['KR', '韩国', '韩国|韓國|首尔|首爾|春川|Korea|Seoul|KOR'], ['GB', '英国', '英国|倫敦|伦敦|曼城|United\\s*Kingdom|Britain|London|UK|GBR'],
  ['DE', '德国', '德国|法蘭克福|法兰克福|柏林|Germany|Frankfurt|Berlin|DEU'], ['FR', '法国', '法国|巴黎|马赛|France|Paris'],
  ['CA', '加拿大', '加拿大|多伦多|溫哥華|温哥华|Canada|Toronto'], ['AU', '澳大利亚', '澳大利亚|澳洲|悉尼|墨尔本|Australia|Sydney'],
  ['NL', '荷兰', '荷兰|阿姆斯特丹|Netherlands|Amsterdam'], ['RU', '俄罗斯', '俄罗斯|莫斯科|圣彼得堡|Russia|Moscow'],
  ['IN', '印度', '印度(?!尼)|孟买|新德里|India(?!nesia)|Mumbai'], ['MY', '马来西亚', '马来西亚|吉隆坡|Malaysia'],
  ['TH', '泰国', '泰国|曼谷|Thailand|Bangkok'], ['VN', '越南', '越南|Vietnam'], ['PH', '菲律宾', '菲律宾|Philippines'],
  ['ID', '印尼', '印尼|印度尼西亚|雅加达|Indonesia'], ['TR', '土耳其', '土耳其|伊斯坦布尔|Turkey|Türkiye'],
  ['AE', '阿联酋', '阿联酋|迪拜|Dubai|Emirates|UAE'], ['BR', '巴西', '巴西|Brazil'], ['AR', '阿根廷', '阿根廷|Argentina'],
  ['IT', '意大利', '意大利|米兰|Italy|Milan'], ['ES', '西班牙', '西班牙|马德里|Spain|Madrid'],
];
const flag = (code: string) => [...code].map(c => String.fromCodePoint(127397 + c.charCodeAt(0))).join('');
const regionRules = regions.map(([code, , pattern]) => [code, new RegExp(`${pattern}|${flag(code)}|(?<![a-z0-9])${code}(?![a-z])`, 'i')] as const);
export const regionOrder = regions.map(r => r[0]);
export const detectCountry = (name: string): string => regionRules.find(([, re]) => re.test(name))?.[0] || 'OTHER';
export function countryLabel(code: string): [string, string] {
  const region = regions.find(r => r[0] === code);
  return region ? [flag(code), region[1]] : ['🌏', '其他'];
}

const types = new Set(['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls', 'socks5', 'http', 'snell']);
const MAX_IMPORT_NODES = 5000;
const MAX_IMPORT_OUTBOUNDS = MAX_IMPORT_NODES * 2 + 100;
const decode = (s: string) => decodeURIComponent(s);
export function normalizeNodeName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const wellFormed: string[] = [];
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        wellFormed.push(value[index], value[++index]);
      }
    } else if (code < 0xdc00 || code > 0xdfff) {
      wellFormed.push(value[index]);
    }
  }
  return wellFormed.join('').slice(0, 256).replace(/[\uD800-\uDBFF]$/, '');
}
export function normalizeSubscriptionServer(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value;
  if (!raw || raw.length > 253 || /[\u0000-\u001f\u007f\\]/.test(raw)) return null;
  if (/[\[\]]/.test(raw) && !/^\[[^\[\]]+\]$/.test(raw)) return null;
  const server = raw.replace(/^\[|\]$/g, '');
  if (!server || /[\s/@?#\[\]]/.test(server)) return null;
  try {
    new URL(`http://${server.includes(':') ? `[${server}]` : server}/`);
  } catch {
    return null;
  }
  return server;
}
function normalizeSubscriptionPort(value: unknown): number | null {
  const port = typeof value === 'number' ? value
    : typeof value === 'string' && /^\d{1,5}$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(port) && port >= 1 && port <= 65535 ? port : null;
}
const decodeBase64Utf8 = (value: string): string | null => {
  const decoded = base64Decode(value);
  return decoded === null || invalidBase64Utf8(value, decoded) ? null : decoded;
};

const MAX_SUBSCRIPTION_JSON_DEPTH = 64;
function withinSubscriptionJsonDepth(value: string): boolean {
  let depth = 0, inString = false, escaped = false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (inString) {
      if (escaped) escaped = false;
      else if (code === 92) escaped = true;
      else if (code === 34) inString = false;
      continue;
    }
    if (code === 34) { inString = true; continue; }
    if (code === 123 || code === 91) {
      if (++depth > MAX_SUBSCRIPTION_JSON_DEPTH) return false;
    } else if (code === 125 || code === 93) {
      if (--depth < 0) return false;
    }
  }
  return !inString && depth === 0;
}

function parseStrictJSON(value: string): any {
  try {
    if (!withinSubscriptionJsonDepth(value)) return null;
    const document = parseDocument(value, { uniqueKeys: true, customTags: [] });
    if (document.errors.length) return null;
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function parseSingboxPluginOptions(plugin: unknown, options: unknown): { plugin: string; 'plugin-opts': Record<string, string | boolean> } | null {
  if (typeof plugin !== 'string' || !plugin || options != null && typeof options !== 'string') return null;
  const name = plugin === 'obfs-local' ? 'obfs' : plugin;
  const parsed: Record<string, string | boolean> = {};
  if (options == null || options === '') return { plugin: name, 'plugin-opts': parsed };
  for (const token of options.split(';')) {
    if (!token) return null;
    const equals = token.indexOf('=');
    const rawKey = equals < 0 ? token : token.slice(0, equals);
    if (!rawKey) return null;
    const key = plugin === 'obfs-local'
      ? rawKey === 'obfs' ? 'mode' : rawKey.replace(/^obfs-/, '')
      : rawKey;
    if (!key) return null;
    parsed[key] = equals < 0 ? true : token.slice(equals + 1);
  }
  return { plugin: name, 'plugin-opts': parsed };
}

function validHysteriaBandwidth(value: unknown): boolean {
  if (value == null || value === '') return true;
  if (typeof value !== 'number' && typeof value !== 'string' || typeof value === 'number' && !Number.isSafeInteger(value)) return false;
  const match = /^(\d{1,20})(?:\s*([KMGT]?)([Bb])ps)?$/.exec(String(value));
  if (!match) return false;
  const scales: Record<string, bigint> = { '': 1n, K: 1000n, M: 1000000n, G: 1000000000n, T: 1000000000000n };
  const amount = BigInt(match[1]) * scales[match[2] ?? 'M'];
  const bytes = (match[3] ?? 'b') === 'b' ? amount / 8n : amount;
  return amount <= 18446744073709551615n && bytes >= 16384n;
}
function parseHysteriaUriBandwidth(value: string): number | null {
  if (!/^\d{1,20}$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function hasValidTlsFlags(detail: Record<string, any>): boolean {
  const booleanOrAbsent = (value: unknown) => value == null || typeof value === 'boolean';
  return booleanOrAbsent(detail.tls) && booleanOrAbsent(detail['skip-cert-verify']) &&
    booleanOrAbsent(detail['ech-opts']?.enable);
}

export function hasValidUdpFlag(detail: Record<string, any>): boolean {
  return detail.udp == null || typeof detail.udp === 'boolean';
}

export function assertValidTlsFlags(detail: Record<string, any>): void {
  // A quoted "false" is truthy in JavaScript and must never turn off certificate
  // verification or silently enable TLS/ECH when converting a configuration.
  if (!hasValidTlsFlags(detail)) throw new PublicError('节点 TLS 开关必须为布尔值 true 或 false，请检查配置后重新导入');
}

export function hasValidShadowsocksPluginOptionContainer(detail: Record<string, any>): boolean {
  if (detail.type !== 'ss') return true;
  const plugin = detail.plugin;
  const options = detail['plugin-opts'];
  if (options == null) return true;
  if (!options || typeof options !== 'object' || Array.isArray(options)) return false;
  return !Object.keys(options).length || typeof plugin === 'string' && plugin.length > 0;
}

function normalize(detail: Record<string, any>, name = ''): ParsedNode {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) throw new PublicError('节点配置无效');
  assertValidTlsFlags(detail);
  if (!hasValidUdpFlag(detail)) throw new PublicError('节点 UDP 开关无效');
  const type = str(detail.type).toLowerCase();
  const server = typeof detail.server === 'string' ? normalizeSubscriptionServer(detail.server.trim()) : null;
  const port = normalizeSubscriptionPort(detail.port);
  if (!types.has(type) || !server || port === null) {
    throw new PublicError('节点类型、主机或端口无效');
  }
  const clean: Record<string, any> = { ...detail, type, server, port };
  const requiredFields: Record<string, string[]> = {
    ss: ['cipher'], ssr: ['cipher', 'password'],
    vmess: ['uuid'], vless: ['uuid'], trojan: ['password'], hysteria2: ['password'],
    tuic: ['uuid', 'password'], anytls: ['password'], snell: ['psk'],
  };
  const textFields: Record<string, string[]> = {
    ss: ['plugin'], ssr: ['protocol', 'obfs', 'protocol-param', 'obfs-param'], vmess: ['cipher'], vless: ['flow'],
    hysteria: ['auth-str', 'obfs'], hysteria2: ['obfs', 'obfs-password'],
    tuic: ['congestion-controller', 'udp-relay-mode'], http: ['username', 'password'], socks5: ['username', 'password'],
  };
  if ((requiredFields[type] || []).some(key => typeof clean[key] !== 'string' || !clean[key].length) ||
      type === 'ss' && typeof clean.password !== 'string' ||
      (textFields[type] || []).some(key => clean[key] != null && typeof clean[key] !== 'string')) {
    throw new PublicError('节点认证或协议字段缺失或无效');
  }
  if (!hasValidShadowsocksPluginOptionContainer(clean)) throw new PublicError('Shadowsocks 插件选项无效');
  if (type === 'hysteria' && ['up', 'down'].some(key => !validHysteriaBandwidth(clean[key]))) {
    throw new PublicError('Hysteria 带宽值无效');
  }
  if (type === 'vmess' && clean.alterId !== undefined) {
    const alterId = clean.alterId;
    if (typeof alterId !== 'number' && (typeof alterId !== 'string' || !/^\d+$/.test(alterId)) ||
        !Number.isSafeInteger(Number(alterId)) || Number(alterId) < 0) throw new PublicError('VMess alterId 必须为非负安全整数');
    clean.alterId = Number(alterId);
  }
  const network = clean.network == null ? 'tcp' : typeof clean.network === 'string' ? clean.network.toLowerCase() : '';
  if (clean.network != null && typeof clean.network !== 'string') {
    throw new PublicError('节点传输方式无效');
  }
  if (clean.network != null && ['tcp', 'ws', 'grpc', 'h2', 'http', 'xhttp'].includes(network)) clean.network = network;
  if ((clean.servername != null && typeof clean.servername !== 'string') || (clean.sni != null && typeof clean.sni !== 'string')) {
    throw new PublicError('节点 SNI 必须为字符串');
  }
  if (clean['client-fingerprint'] != null && typeof clean['client-fingerprint'] !== 'string') {
    throw new PublicError('节点 TLS 指纹必须为字符串');
  }
  if (clean.alpn != null && typeof clean.alpn !== 'string' &&
      (!Array.isArray(clean.alpn) || clean.alpn.some((value: unknown) => typeof value !== 'string'))) {
    throw new PublicError('节点 ALPN 必须为字符串列表');
  }
  if (clean['ech-opts'] != null) {
    const ech = clean['ech-opts'];
    if (!ech || typeof ech !== 'object' || Array.isArray(ech) ||
        ech.config != null && typeof ech.config !== 'string' &&
          (!Array.isArray(ech.config) || ech.config.some((value: unknown) => typeof value !== 'string')) ||
        ech['query-server-name'] != null && typeof ech['query-server-name'] !== 'string') {
      throw new PublicError('ECH 选项无效');
    }
  }
  if (clean['reality-opts'] != null) {
    const reality = clean['reality-opts'];
    if (!reality || typeof reality !== 'object' || Array.isArray(reality) || typeof reality['public-key'] !== 'string' || !reality['public-key'].trim() ||
        !clean.tls || reality['short-id'] != null && (typeof reality['short-id'] !== 'string' || !/^(?:[a-f\d]{2}){0,8}$/i.test(reality['short-id']))) {
      throw new PublicError('Reality 公钥或短 ID 无效');
    }
  }
  if (network === 'ws') {
    const options = clean['ws-opts'];
    if (options != null && (!options || typeof options !== 'object' || Array.isArray(options) ||
        options.path != null && typeof options.path !== 'string' ||
        options.headers != null && (!options.headers || typeof options.headers !== 'object' || Array.isArray(options.headers) ||
          Object.values(options.headers).some(value => typeof value !== 'string' &&
            (!Array.isArray(value) || value.some(item => typeof item !== 'string')))))) throw new PublicError('WebSocket 传输选项无效');
  }
  if (network === 'grpc') {
    const options = clean['grpc-opts'];
    if (options != null && (!options || typeof options !== 'object' || Array.isArray(options) ||
        options['grpc-service-name'] != null && typeof options['grpc-service-name'] !== 'string')) throw new PublicError('gRPC 传输选项无效');
  }
  if (network === 'h2' || network === 'http') {
    const options = clean[network === 'h2' ? 'h2-opts' : 'http-opts'];
    const path = options?.path;
    const hosts = network === 'h2' ? options?.host : options?.headers?.Host;
    const headers = network === 'http' ? options?.headers : undefined;
    const validTextList = (value: unknown) => typeof value === 'string' || Array.isArray(value) && value.every(item => typeof item === 'string');
    if (options != null && (!options || typeof options !== 'object' || Array.isArray(options) || path != null && !validTextList(path) ||
        hosts != null && !validTextList(hosts) ||
        headers != null && (!headers || typeof headers !== 'object' || Array.isArray(headers) ||
          Object.values(headers).some(value => !validTextList(value))))) throw new PublicError('HTTP 传输选项无效');
  }
  if (network === 'xhttp') {
    const options = clean['xhttp-opts'];
    if (options != null && (!options || typeof options !== 'object' || Array.isArray(options) ||
        options.path != null && typeof options.path !== 'string' || options.host != null && typeof options.host !== 'string' ||
        options.mode != null && !['auto', 'packet-up', 'stream-up', 'stream-one'].includes(options.mode) ||
        options.extra != null && (!options.extra || typeof options.extra !== 'object' || Array.isArray(options.extra)))) {
      throw new PublicError('XHTTP 传输选项无效');
    }
  }
  if (['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls'].includes(type) && clean.tls === false) {
    throw new PublicError('此协议必须启用 TLS');
  }
  if (type === 'anytls') clean.tls = true;
  delete clean.name;
  if (clean.alpn != null) clean.alpn = (Array.isArray(clean.alpn) ? clean.alpn : clean.alpn.split(',')).filter(Boolean);
  if (JSON.stringify(clean).length > 65536) throw new PublicError('单节点配置过大');
  const safeName = normalizeNodeName(name);
  const displayName = safeName.trim() ? safeName : `${type}-${server}:${port}`;
  return { detail: clean, name: normalizeNodeName(displayName) };
}
export const normalizeNode = normalize;

function netOptions(q: URLSearchParams, d: Record<string, any>) {
  const network = (q.get('type') || 'tcp').toLowerCase();
  if (!['tcp', 'ws', 'grpc', 'h2', 'http', 'xhttp'].includes(network)) {
    throw new PublicError('暂不支持此分享链接的传输方式，请改用包含完整连接参数的 Clash YAML 配置');
  }
  if (network === 'xhttp') {
    if (d.type !== 'vless') throw new PublicError('XHTTP 分享链接当前仅支持 VLESS，请改用 Clash YAML 配置');
    if (!d.uuid) throw new PublicError('XHTTP 分享链接缺少 UUID');
    for (const key of ['type', 'path', 'host', 'mode', 'extra']) {
      if (q.getAll(key).length > 1) throw new PublicError('XHTTP 分享链接包含重复参数');
    }
    const mode = q.get('mode') || 'auto';
    if (!['auto', 'packet-up', 'stream-up', 'stream-one'].includes(mode)) throw new PublicError('XHTTP mode 无效');
    let extra: unknown;
    if (q.has('extra')) {
      try { extra = JSON.parse(q.get('extra') || ''); } catch { throw new PublicError('XHTTP extra 必须为 JSON 对象'); }
      if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new PublicError('XHTTP extra 必须为 JSON 对象');
    }
    d['xhttp-opts'] = { path: q.get('path') || '/', mode, ...(q.get('host') ? { host: q.get('host') } : {}),
      ...(extra ? { extra } : {}) };
  }
  d.network = network;
  if (network === 'ws') d['ws-opts'] = { path: q.get('path') || '/', ...(q.get('host') ? { headers: { Host: q.get('host') } } : {}) };
  if (network === 'grpc') d['grpc-opts'] = { 'grpc-service-name': q.get('serviceName') || '' };
  if (network === 'h2' || network === 'http') d[network === 'h2' ? 'h2-opts' : 'http-opts'] = {
    path: network === 'h2' ? (q.get('path') || '/') : [q.get('path') || '/'],
    ...(q.get('host') ? (network === 'h2' ? { host: q.get('host')!.split(',') } : { headers: { Host: q.get('host')!.split(',') } }) : {}),
  };
}

export function parseURI(input: string): ParsedNode | null {
  return parseURIWithErrors(input);
}

function parseURIWithErrors(input: string, errors?: string[]): ParsedNode | null {
  try {
    const uri = input.trim().replace(/^([A-Z0-9]+):/i, m => m.toLowerCase());
    if (/%(?![a-f\d]{2})/i.test(uri)) return null;
    try { decodeURIComponent(uri); } catch { return null; }
    const scheme = uri.split('://')[0];
    if (scheme === 'ss') {
      let [body, fragment = ''] = uri.slice(5).split(/#(.*)/s);
      const [authority, query = ''] = body.split(/\?(.*)/s);
      body = authority.replace(/\/$/, '');
      if (!body.includes('@')) body = decodeBase64Utf8(body) || '';
      const at = body.lastIndexOf('@');
      if (at < 0) return null;
      const user = decode(body.slice(0, at));
      const credentials = user.includes(':') ? user : decodeBase64Utf8(user) || '';
      const colon = credentials.indexOf(':');
      if (colon < 1) return null;
      const address = new URL('ss://' + body.slice(at + 1));
      const port = normalizeSubscriptionPort(address.port);
      if (port === null) return null;
      const detail: Record<string, any> = { type: 'ss', server: address.hostname, port, cipher: credentials.slice(0, colon), password: credentials.slice(colon + 1), udp: true };
      const plugin = new URLSearchParams(query).get('plugin');
      if (plugin) {
        const [pluginName, ...opts] = plugin.split(';');
        detail.plugin = pluginName === 'obfs-local' ? 'obfs' : pluginName;
        detail['plugin-opts'] = Object.fromEntries(opts.filter(Boolean).map(v => {
          const eq = v.indexOf('=');
          const rawKey = eq < 0 ? v : v.slice(0, eq);
          const key = pluginName === 'obfs-local' ? rawKey === 'obfs' ? 'mode' : rawKey.replace(/^obfs-/, '') : rawKey;
          return [key, eq < 0 ? true : v.slice(eq + 1)];
        }));
      }
      return normalize(detail, decode(fragment));
    }
    if (scheme === 'ssr') {
      const raw = decodeBase64Utf8(uri.slice(6));
      if (!raw) return null;
      const [main, query = ''] = raw.split('/?');
      const parts = main.split(':');
      if (parts.length < 6) return null;
      const [port, protocol, cipher, obfs, password] = parts.splice(-5);
      const q = new URLSearchParams(query);
      const decodedPassword = decodeBase64Utf8(password);
      if (decodedPassword === null) return null;
      const numericPort = normalizeSubscriptionPort(port);
      if (numericPort === null) return null;
      const d: Record<string, any> = { type: 'ssr', server: parts.join(':'), port: numericPort, protocol, cipher, obfs, password: decodedPassword, udp: true };
      for (const [src, dest] of [['protoparam', 'protocol-param'], ['obfsparam', 'obfs-param']]) {
        if (q.has(src)) {
          const value = decodeBase64Utf8(q.get(src) || '');
          if (value === null) return null;
          if (value) d[dest] = value;
        }
      }
      const remarks = q.has('remarks') ? decodeBase64Utf8(q.get('remarks') || '') : '';
      if (remarks === null) return null;
      return normalize(d, remarks || '');
    }
    if (scheme === 'vmess') {
      const decoded = decodeBase64Utf8(uri.slice(8));
      if (decoded === null) return null;
      const j = parseStrictJSON(decoded || '{}');
      if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
      if (['net', 'path', 'host', 'alpn', 'sni', 'scy', 'type'].some(field => j[field] != null && typeof j[field] !== 'string') ||
          typeof j.type === 'string' && j.type !== '' && j.type.toLowerCase() !== 'none') return null;
      const tls = typeof j.tls === 'string' ? j.tls.toLowerCase() : j.tls;
      const tlsEnabled = ['tls', 'true', '1', true, 1].includes(tls);
      if (!tlsEnabled && tls != null && !['', 'none', 'false', '0', false, 0].includes(tls)) return null;
      if (j.port != null && !['number', 'string'].includes(typeof j.port)) return null;
      if (typeof j.id !== 'string' || !j.id) return null;
      if (j.aid !== undefined) {
        const aid = typeof j.aid === 'number' ? j.aid
          : typeof j.aid === 'string' && /^\d+$/.test(j.aid) ? Number(j.aid) : NaN;
        if (!Number.isSafeInteger(aid) || aid < 0) return null;
      }
      const numericPort = normalizeSubscriptionPort(j.port ?? 443);
      if (numericPort === null) return null;
      const d: Record<string, any> = { type: 'vmess', server: j.add, port: numericPort, uuid: j.id, alterId: j.aid === undefined ? 0 : j.aid, cipher: j.scy || 'auto', udp: true };
      if (tlsEnabled) d.tls = true;
      if (j.sni || (j.sni == null && d.tls && j.host)) d.servername = j.sni || j.host;
      if (j.net && str(j.net).toLowerCase() !== 'tcp') netOptions(new URLSearchParams({ type: str(j.net), path: j.path || '/', host: j.host || '', serviceName: j.path || '' }), d);
      if (j.alpn) d.alpn = str(j.alpn).split(',');
      return normalize(d, str(j.ps));
    }
    if (!['vless', 'trojan', 'hysteria', 'hysteria2', 'hy2', 'tuic', 'anytls'].includes(scheme)) return null;
    const u = new URL(uri), q = u.searchParams, type = scheme === 'hy2' ? 'hysteria2' : scheme;
    const port = normalizeSubscriptionPort(u.port || 443);
    if (port === null) return null;
    const d: Record<string, any> = { type, server: u.hostname, port, udp: true };
    if (type === 'hysteria2' && q.has('pinSHA256')) {
      const pins = q.getAll('pinSHA256');
      if (pins.length !== 1 || !/^(?:[a-f\d]{64}|(?:[a-f\d]{2}:){31}[a-f\d]{2})$/i.test(pins[0])) {
        throw new PublicError('Hysteria2 pinSHA256 必须为单个 SHA-256 十六进制指纹');
      }
      d.fingerprint = pins[0].replace(/:/g, '').toLowerCase();
    }
    const user = decode(u.username), password = decode(u.password);
    if (type === 'vless') {
      d.uuid = user;
      if (q.get('flow')) d.flow = q.get('flow');
      const security = (q.get('security') || '').toLowerCase();
      if (!['', 'none', 'tls', 'reality'].includes(security)) return null;
      if (['tls', 'reality'].includes(security)) d.tls = true;
      if (security === 'reality') {
        if (!q.get('pbk')) throw new PublicError('Reality 分享链接缺少公钥');
        d['reality-opts'] = { 'public-key': q.get('pbk'), 'short-id': q.get('sid') || '' };
      }
    } else if (type === 'tuic') {
      d.uuid = user; d.password = password;
      if (q.get('congestion_control')) d['congestion-controller'] = q.get('congestion_control');
      if (q.get('udp_relay_mode')) d['udp-relay-mode'] = q.get('udp_relay_mode');
    } else if (type === 'hysteria') {
      d['auth-str'] = q.get('auth') || user;
      for (const [from, to] of [['upmbps', 'up'], ['downmbps', 'down']]) {
        const value = q.get(from);
        if (!value) continue;
        const bandwidth = parseHysteriaUriBandwidth(value);
        if (bandwidth === null) return null;
        d[to] = bandwidth;
      }
    } else d.password = (password ? `${user}:${password}` : user) || q.get('auth') || '';
    if (type === 'hysteria2' && d.fingerprint && !d.password) throw new PublicError('Hysteria2 分享链接缺少密码');
    if (type === 'trojan' || type === 'anytls') d.tls = true;
    if (q.get('type')) netOptions(q, d);
    if (q.get('sni') || q.get('peer')) d[type === 'vless' ? 'servername' : 'sni'] = q.get('sni') || q.get('peer');
    if (q.get('fp')) d['client-fingerprint'] = q.get('fp');
    if (['1', 'true'].includes(q.get('insecure') || '') || ['1', 'true'].includes(q.get('allowInsecure') || '')) d['skip-cert-verify'] = true;
    if (q.get('alpn')) d.alpn = q.get('alpn')!.split(',').filter(Boolean);
    if (q.get('obfs')) d.obfs = q.get('obfs');
    if (q.get('obfs-password')) d['obfs-password'] = q.get('obfs-password');
    return normalize(d, decode(u.hash.slice(1)));
  } catch (error) {
    if (error instanceof PublicError) errors?.push(error.message);
    return null;
  }
}

export function parsePayload(input: string): { nodes: ParsedNode[]; errors: string[]; kind: string } {
  const text = str(input).trim();
  if (!text) return { nodes: [], errors: ['内容为空'], kind: 'empty' };
  const base64Envelope = !text.includes('://') && /^[A-Za-z0-9+/_=\s-]+$/.test(text);
  checkImportTextBounds(text, base64Envelope);
  const invalid = invalidImportDocument(str(input));
  if (invalid) return invalid;
  function clash(raw: string, kind: string) {
    try {
      const normalizedRaw = raw.replace(/\r\n?/g, '\n');
      const doc = parseDocument(normalizedRaw, { uniqueKeys: true, customTags: [] });
      if (doc.errors.length) return null;
      const proxyNode = doc.get('proxies', true) as { items?: unknown[] } | undefined;
      if (Array.isArray(proxyNode?.items) && proxyNode.items.length > MAX_IMPORT_NODES) {
        throw new PublicError('一次最多导入 5000 个节点');
      }
      const obj = doc.toJS({ maxAliasCount: 20 });
      if (!obj || !Array.isArray(obj.proxies)) return null;
      if (obj.proxies.length > MAX_IMPORT_NODES) throw new PublicError('一次最多导入 5000 个节点');
      const nodes: ParsedNode[] = [], errors: string[] = [];
      obj.proxies.forEach((p: any, i: number) => {
        try {
          if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error();
          nodes.push(normalize(p, str(p.name)));
        } catch { errors.push(`第 ${i + 1} 项节点配置无效`); }
      });
      return { nodes, errors: errors.slice(0, 50), kind };
    } catch (error) {
      if (error instanceof PublicError) throw error;
      return null;
    }
  }
  function singbox(raw: string) {
    const value = parseStrictJSON(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray((value as any).outbounds)) return null;
    const outbounds = (value as any).outbounds as unknown[];
    if (outbounds.length > MAX_IMPORT_OUTBOUNDS) throw new PublicError('一次最多导入 5000 个节点');
    const protocolFields: Record<string, string[]> = {
      ss: ['method', 'password', 'plugin', 'plugin_opts'],
      vmess: ['uuid', 'security', 'alter_id', 'tls', 'transport'],
      vless: ['uuid', 'flow', 'tls', 'transport'], trojan: ['password', 'tls', 'transport'],
      hysteria: ['auth_str', 'up_mbps', 'down_mbps', 'up', 'down', 'obfs', 'tls'],
      hysteria2: ['password', 'obfs', 'tls'], tuic: ['uuid', 'password', 'congestion_control', 'udp_relay_mode', 'tls'],
      anytls: ['password', 'tls'], http: ['username', 'password', 'tls'], socks5: ['version', 'username', 'password'],
    };
    const nodes: ParsedNode[] = [], errors: string[] = [];
    for (let index = 0; index < outbounds.length; index++) {
      const outbound = outbounds[index];
      const candidateType = outbound && typeof outbound === 'object' && !Array.isArray(outbound) &&
        typeof (outbound as Record<string, unknown>).type === 'string'
        ? (outbound as Record<string, string>).type === 'shadowsocks' ? 'ss'
          : (outbound as Record<string, string>).type === 'socks' ? 'socks5' : (outbound as Record<string, string>).type
        : null;
      if (candidateType && types.has(candidateType) && nodes.length >= MAX_IMPORT_NODES) {
        throw new PublicError('一次最多导入 5000 个节点');
      }
      try {
        if (!outbound || typeof outbound !== 'object' || Array.isArray(outbound)) throw new Error();
        const item = outbound as Record<string, any>;
        if (typeof item.type !== 'string' || !item.type.trim()) throw new Error();
        const type = item.type === 'shadowsocks' ? 'ss' : item.type === 'socks' ? 'socks5' : item.type;
        if (!types.has(type)) continue;
        const fields = protocolFields[type];
        if (!fields || Object.keys(item).some(field => item[field] != null &&
            !['type', 'tag', 'server', 'server_port', ...fields].includes(field))) throw new Error();
        if (type === 'socks5' && item.version != null && item.version !== '5') throw new Error();
        const tls = item.tls;
        if (tls != null && (typeof tls !== 'object' || Array.isArray(tls))) throw new Error();
        if (tls != null && Object.keys(tls).some(field => tls[field] != null &&
            !['enabled', 'server_name', 'insecure', 'alpn', 'utls', 'reality', 'ech'].includes(field))) throw new Error();
        if (tls?.enabled != null && typeof tls.enabled !== 'boolean' || tls?.insecure != null && typeof tls.insecure !== 'boolean') throw new Error();
        if (tls?.enabled === false && ['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls'].includes(type)) throw new Error();
        const utls = tls?.utls, reality = tls?.reality, ech = tls?.ech;
        if (utls != null && (!utls || typeof utls !== 'object' || Array.isArray(utls) ||
            utls.enabled != null && typeof utls.enabled !== 'boolean' ||
            utls.fingerprint != null && typeof utls.fingerprint !== 'string')) throw new Error();
        if (reality != null && (!reality || typeof reality !== 'object' || Array.isArray(reality) ||
            reality.enabled != null && typeof reality.enabled !== 'boolean' ||
            reality.public_key != null && typeof reality.public_key !== 'string' ||
            reality.short_id != null && typeof reality.short_id !== 'string')) throw new Error();
        if (ech != null && (!ech || typeof ech !== 'object' || Array.isArray(ech) ||
            ech.enabled != null && typeof ech.enabled !== 'boolean' ||
            ech.config != null && (!Array.isArray(ech.config) ||
              ech.config.some((value: unknown) => typeof value !== 'string' || !value)) ||
            ech.query_server_name != null && typeof ech.query_server_name !== 'string')) throw new Error();
        if ((utls?.enabled === true || utls?.fingerprint || reality?.enabled || ech?.enabled === true) &&
            tls?.enabled !== true && !['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls'].includes(type)) throw new Error();
        const detail: Record<string, any> = { type, server: item.server, port: item.server_port };
        if (type === 'ss') {
          const plugin = item.plugin != null || item.plugin_opts != null
            ? parseSingboxPluginOptions(item.plugin, item.plugin_opts)
            : null;
          if ((item.plugin != null || item.plugin_opts != null) && !plugin) throw new Error();
          Object.assign(detail, { cipher: item.method, password: item.password, ...(plugin || {}) });
        }
        else if (type === 'vmess') Object.assign(detail, { uuid: item.uuid, cipher: item.security ?? 'auto', alterId: item.alter_id === undefined ? 0 : item.alter_id });
        else if (type === 'vless' || type === 'tuic') Object.assign(detail, { uuid: item.uuid,
          ...(item.flow != null ? { flow: item.flow } : {}), ...(type === 'tuic' ? { password: item.password,
            ...(item.congestion_control != null ? { 'congestion-controller': item.congestion_control } : {}),
            ...(item.udp_relay_mode != null ? { 'udp-relay-mode': item.udp_relay_mode } : {}) } : {}) });
        else if (type === 'hysteria') Object.assign(detail, { 'auth-str': item.auth_str,
          ...(item.up_mbps != null ? { up: item.up_mbps } : item.up != null ? { up: item.up } : {}),
          ...(item.down_mbps != null ? { down: item.down_mbps } : item.down != null ? { down: item.down } : {}) });
        else if (type === 'http' || type === 'socks5') Object.assign(detail, { ...(item.username != null ? { username: item.username } : {}),
          ...(item.password != null ? { password: item.password } : {}) });
        else Object.assign(detail, { password: item.password });
        if (tls?.enabled === true || ['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls'].includes(type)) {
          detail.tls = true;
          if (tls?.server_name != null) detail.servername = tls.server_name;
          if (tls?.insecure === true) detail['skip-cert-verify'] = true;
          if (tls?.alpn != null) detail.alpn = tls.alpn;
          if (utls?.fingerprint && utls.enabled !== false) detail['client-fingerprint'] = utls.fingerprint;
          if (utls) {
            const extra = Object.fromEntries(Object.entries(utls).filter(([key]) => !['enabled', 'fingerprint'].includes(key)));
            if (Object.keys(extra).length) detail['utls-opts'] = extra;
          }
          if (reality?.enabled) detail['reality-opts'] = { ...Object.fromEntries(Object.entries(reality)
            .filter(([key]) => !['enabled', 'public_key', 'short_id'].includes(key))),
            'public-key': reality.public_key || '', 'short-id': reality.short_id || '' };
          if (ech) detail['ech-opts'] = { ...Object.fromEntries(Object.entries(ech)
            .filter(([key]) => !['enabled', 'config', 'query_server_name'].includes(key))),
            enable: ech.enabled === true,
            ...(ech.config?.length ? { config: ech.config.length === 1 ? ech.config[0] : ech.config } : {}),
            ...(ech.query_server_name ? { 'query-server-name': ech.query_server_name } : {}) };
        }
        if (item.obfs != null) {
          if (type === 'hysteria2') {
            if (!item.obfs || typeof item.obfs !== 'object' || Array.isArray(item.obfs) ||
                typeof item.obfs.type !== 'string' || !item.obfs.type ||
                Object.keys(item.obfs).some(field => item.obfs[field] != null && !['type', 'password'].includes(field))) throw new Error();
            detail.obfs = item.obfs.type; detail['obfs-password'] = item.obfs.password;
          } else detail.obfs = item.obfs;
        }
        const transport = item.transport;
        if (transport != null) {
          if (!transport || typeof transport !== 'object' || Array.isArray(transport)) throw new Error();
          const transportFields: Record<string, string[]> = { ws: ['path', 'headers'], grpc: ['service_name'], http: ['path', 'host'] };
          const fields = transportFields[transport.type];
          if (!fields || Object.keys(transport).some(field => transport[field] != null && field !== 'type' && !fields.includes(field))) throw new Error();
          if (transport.type === 'ws') { detail.network = 'ws'; detail['ws-opts'] = { path: transport.path ?? '/', ...(transport.headers != null ? { headers: transport.headers } : {}) }; }
          else if (transport.type === 'grpc') { detail.network = 'grpc'; detail['grpc-opts'] = { 'grpc-service-name': transport.service_name ?? '' }; }
          else if (transport.type === 'http') { detail.network = 'http'; detail['http-opts'] = { path: transport.path ?? '/', ...(transport.host != null ? { headers: { Host: transport.host } } : {}) }; }
          else throw new Error();
        }
        nodes.push(normalize(detail, str(item.tag)));
      } catch { if (errors.length < 50) errors.push(`第 ${index + 1} 项 sing-box 出站配置无效`); }
    }
    return { nodes, errors, kind: 'singbox' };
  }
  function lines(raw: string, kind: string) {
    const nodes: ParsedNode[] = [], errors: string[] = [];
    let start = 0, index = 0, offset = 0;
    while (offset <= raw.length) {
      if (offset < raw.length) {
        const code = raw.charCodeAt(offset);
        if (code !== 10 && code !== 13) { offset++; continue; }
      }
      const end = offset;
      const line = raw.slice(start, end);
      index++;
      if (line.trim() && !line.trim().startsWith('#')) {
        const problems: string[] = [];
        const node = parseURIWithErrors(line, problems);
        if (node) {
          nodes.push(node);
          if (nodes.length > MAX_IMPORT_NODES) throw new PublicError('一次最多导入 5000 个节点');
        } else if (errors.length < 50) errors.push(`第 ${index} 行链接无法解析${problems[0] ? '：' + problems[0] : ''}`);
      }
      if (offset === raw.length) break;
      if (raw.charCodeAt(offset) === 13 && raw.charCodeAt(offset + 1) === 10) offset++;
      start = offset + 1;
      offset++;
    }
    return { nodes, errors, kind };
  }
  if (/^\s*(proxies\s*:|\{|---)/m.test(text)) {
    const sing = singbox(text);
    if (sing) return sing;
    const result = clash(text, 'clash');
    if (result) return result;
  }
  // A large single-line base64 feed is an encoded envelope, not a semantic
  // subscription line. Avoid passing the full envelope through URI parsing.
  const direct = base64Envelope && text.length > MAX_IMPORT_LINE_LENGTH
    ? { nodes: [] as ParsedNode[], errors: [] as string[], kind: 'links' }
    : lines(text, 'links');
  if (direct.nodes.length) return direct;
  const decoded = base64Decode(text);
  if (decoded) {
    checkImportTextBounds(decoded);
    const invalid = invalidImportDocument(decoded);
    if (invalid) return invalid;
    if (invalidBase64Utf8(text, decoded)) return { nodes: [], errors: ['Base64 正文不是有效 UTF-8 文本'], kind: 'unknown' };
    const yaml = clash(decoded, 'clash-base64');
    if (yaml) return yaml;
    const links = lines(decoded, 'base64');
    if (links.nodes.length || (base64Envelope && links.errors.length)) return links;
  }
  return { nodes: [], errors: direct.errors.length ? direct.errors : ['无法识别的内容格式'], kind: 'unknown' };
}

export function parseSubscriptionResponse(text: string) {
  const result = parsePayload(text);
  if (!result.nodes.length) throw new PublicError(result.errors[0] || '订阅中没有可识别的节点');
  return result;
}

function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
export function connectionIdentity(detail: Record<string, any>): Record<string, unknown> {
  const normalized = normalize(detail).detail;
  // Keep all connection options, including future protocol fields. A whitelist here
  // previously merged nodes that differed in TLS, certificate checks or VMess aid.
  // The name is removed by normalize; udp retains the legacy deduplication policy.
  const identity = { ...normalized };
  delete identity.udp;
  for (const key of Object.keys(identity)) if (identity[key] == null || identity[key] === '') delete identity[key];
  for (const key of ['uuid', 'password', 'cipher', 'protocol', 'username', 'psk', 'flow', 'auth-str', 'client-fingerprint',
    'plugin', 'obfs', 'obfs-password', 'obfs-param', 'protocol-param']) identity[key] = str(normalized[key]);
  identity.network = normalized.network || 'tcp';
  identity.tls = ['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls'].includes(normalized.type) || Boolean(normalized.tls);
  identity['skip-cert-verify'] = Boolean(normalized['skip-cert-verify']);
  identity.servername = str(normalized.servername || normalized.sni);
  // Conflicting aliases are observable by different export targets; do not merge them.
  if (!normalized.servername || !normalized.sni || normalized.servername === normalized.sni) delete identity.sni;
  identity.alpn = normalized.alpn || [];
  if (normalized.type === 'vmess') {
    identity.alterId = Number(normalized.alterId || 0);
    identity.cipher = normalized.cipher || 'auto';
  }
  const ws = normalized['ws-opts'] || {}, grpc = normalized['grpc-opts'] || {}, reality = normalized['reality-opts'] || {};
  identity['ws-opts'] = { ...ws, path: ws.path || (identity.network === 'ws' ? '/' : ''), headers: ws.headers || {} };
  identity['grpc-opts'] = { ...grpc, 'grpc-service-name': str(grpc['grpc-service-name']) };
  identity['reality-opts'] = { ...reality, 'public-key': str(reality['public-key']), 'short-id': str(reality['short-id']) };
  const asList = (value: unknown) => value == null ? value : Array.isArray(value) ? value : [value];
  const pathList = (value: unknown) => {
    const list = asList(value);
    return list == null || list.length === 0 || list.every(item => item === '') ? ['/'] : list;
  };
  const hostList = (value: unknown) => {
    const list = asList(value);
    return list == null || list.length === 0 || list.every(item => item === '') ? undefined : list;
  };
  const h2 = normalized['h2-opts'];
  if (identity.network === 'h2') {
    if (h2 && typeof h2 === 'object' && !Array.isArray(h2)) {
      const options = { ...h2, path: pathList(h2.path) };
      const host = hostList(h2.host);
      if (host) options.host = host;
      else delete options.host;
      identity['h2-opts'] = options;
    } else identity['h2-opts'] = { path: ['/'] };
  } else identity['h2-opts'] = h2 || {};
  const http = normalized['http-opts'];
  if (identity.network === 'http') {
    if (http && typeof http === 'object' && !Array.isArray(http)) {
      let headers = http.headers;
      if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
        headers = { ...headers };
        const host = hostList(headers.Host);
        if (host) headers.Host = host;
        else delete headers.Host;
      }
      const { headers: _headers, ...httpOptions } = http;
      identity['http-opts'] = { ...httpOptions, path: pathList(http.path),
        ...(headers != null && (typeof headers !== 'object' || Array.isArray(headers) || Object.keys(headers).length) ? { headers } : {}) };
    } else identity['http-opts'] = { path: ['/'] };
  } else identity['http-opts'] = http || {};
  const pluginOpts = normalized['plugin-opts'];
  identity['plugin-opts'] = pluginOpts && typeof pluginOpts === 'object' && !Array.isArray(pluginOpts)
    ? Object.fromEntries(Object.entries(pluginOpts).map(([key, value]) => [
      key, value === true ? true : typeof value === 'boolean' || typeof value === 'number' ? String(value) : value,
    ]))
    : pluginOpts || {};
  return canonical(identity);
}

export async function fingerprint(detail: Record<string, any>): Promise<string> {
  return sha256(JSON.stringify({ identity: connectionIdentity(detail), version: FINGERPRINT_VERSION }));
}

export const FINGERPRINT_VERSION = 2;
