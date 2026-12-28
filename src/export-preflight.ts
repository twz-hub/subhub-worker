import { parseDocument } from 'yaml';
import { diagnoseExportCompatibility, EXPORT_COMPATIBILITY_FORMATS, hasExportIssue, type ExportCompatibilityFormat } from './export-compatibility-v2';
import { clientProfileIssue, declaredCapabilityIssues, selectClientProfile, type ExportClientProfile,
  type parseExportNegotiation } from './export-client-profiles';
import { applyExportTemplate, type ExportTemplatePolicy } from './export-templates';
import { buildConfig, configYAML, exportLinks, hysteriaBandwidth, toSingboxConfig } from './exporter';
import { connectionIdentity, parsePayload } from './parser';
import { applySmartGroups, type SmartGroupsPolicy } from './smart-groups';
import type { NodeRecord, Settings } from './types';
import { PublicError } from './util';

export function parseExportPreflight(params: URLSearchParams, userAgent: string | null = null) {
  const allowed = new Set(['format', 'limit', 'offset', 'client', 'version']);
  const invalid = () => new PublicError('导出预检参数无效');
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw invalid(); });
  const client = params.get('client'), version = params.get('version');
  if (version !== null && client === null || client !== null && version === null && client !== 'auto' ||
      client === 'auto' && version !== null) throw invalid();
  const clientProfile = selectClientProfile(client, version, userAgent);
  const format = (params.get('format') ?? clientProfile?.format) as ExportCompatibilityFormat | undefined;
  const limit = params.get('limit') ?? '20';
  const offset = params.get('offset') ?? '0';
  if (format !== undefined && !EXPORT_COMPATIBILITY_FORMATS.includes(format) || clientProfile && format !== clientProfile.format ||
      !/^(?:[1-9]|[1-4]\d|50)$/.test(limit) ||
      !/^(?:0|[1-9]\d{0,2}|[1-4]\d{3})$/.test(offset)) throw invalid();
  return { formats: format ? [format] : EXPORT_COMPATIBILITY_FORMATS, limit: Number(limit), offset: Number(offset),
    ...(clientProfile ? { clientProfile, clientDetection: { source: client === 'auto' ? 'user_agent_signature' as const : 'explicit' as const,
      verified: false as const } } : {}) };
}

export function selectExportNodes(inventory: NodeRecord[], format: ExportCompatibilityFormat,
  settings: Pick<Settings, 'exclude_dead_in_sub'>, template?: ExportTemplatePolicy, groups?: SmartGroupsPolicy) {
  const templated = template ? applyExportTemplate(inventory, template, format === 'mihomo' ? 'clash' : format) : inventory;
  const grouped = groups ? applySmartGroups(templated, groups) : templated;
  return grouped.filter(node => !node.disabled && !(settings.exclude_dead_in_sub && node.status === 'dead'));
}

export function renderExport(nodes: NodeRecord[], format: ExportCompatibilityFormat,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>,
  options: { clashDownload?: boolean; allowLossyLinks?: boolean } = {}) {
  const excludeDead = settings.exclude_dead_in_sub;
  if (format === 'singbox') {
    const built = toSingboxConfig(nodes, excludeDead);
    return { text: JSON.stringify(built.config, null, 2), info: built.info };
  }
  if (format === 'links' || format === 'base64') {
    const links = exportLinks(nodes, excludeDead, format === 'base64', options.allowLossyLinks);
    return { text: links.text, info: { proxy_count: links.proxy_count, skipped: links.skipped, group_count: 0 } };
  }
  const built = buildConfig(nodes, excludeDead, settings.clash_dns,
    options.clashDownload ? { skipInvalidTls: true } : undefined);
  const text = configYAML(built.config);
  if (options.clashDownload) validateClashDownload(text, built.config.proxies.length);
  return { text, info: built.info };
}

export function serializeExport(nodes: NodeRecord[], format: ExportCompatibilityFormat,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>,
  options: { clashDownload?: boolean; allowLossyLinks?: boolean } = {}) {
  return renderExport(nodes, format, settings, options).text;
}

function validateClashDownload(text: string, expectedProxyCount: number) {
  const invalid = () => new PublicError('Clash YAML 生成失败，请检查节点配置后重试');
  try {
    const document = parseDocument(text, { uniqueKeys: true, customTags: [] });
    if (document.errors.length) throw invalid();
    const config = document.toJS({ maxAliasCount: 20 }) as Record<string, unknown> | null;
    if (!config || Array.isArray(config) || !Array.isArray(config.proxies) || config.proxies.length !== expectedProxyCount ||
        !Array.isArray(config['proxy-groups']) || !Array.isArray(config.rules)) throw invalid();
    for (const proxy of config.proxies) {
      if (!proxy || typeof proxy !== 'object' || Array.isArray(proxy)) throw invalid();
      const entry = proxy as Record<string, unknown>;
      if (typeof entry.name !== 'string' || typeof entry.type !== 'string' || typeof entry.server !== 'string' ||
          typeof entry.port !== 'number' || !Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535) throw invalid();
    }
  } catch {
    throw invalid();
  }
}

const publicFields = new Set(['type', 'server', 'port', 'udp', 'network', 'tls', 'servername', 'sni', 'skip-cert-verify',
  'alpn', 'fingerprint', 'client-fingerprint', 'uuid', 'password', 'username', 'cipher', 'psk', 'protocol', 'auth-str',
  'alterId', 'flow', 'obfs', 'obfs-password', 'plugin', 'plugin-opts', 'ws-opts', 'grpc-opts', 'h2-opts', 'http-opts',
  'xhttp-opts', 'reality-opts', 'ech-opts', 'up', 'down', 'congestion-controller', 'udp-relay-mode']);

function safeFields(fields: string[]) {
  return [...new Set(fields.map(field => publicFields.has(field) ? field : 'other'))].sort();
}

function canonicalEchConfig(value: string): string {
  let base64 = value.trim();
  if (base64.startsWith('-----BEGIN')) {
    const pem = /^-----BEGIN ECH CONFIGS-----\s+([A-Za-z0-9+/=\s]+?)\s+-----END ECH CONFIGS-----$/.exec(base64);
    if (!pem) return value;
    base64 = pem[1];
  }
  base64 = base64.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!base64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 === 1) return value;
  try {
    return btoa(atob(base64 + '='.repeat((4 - base64.length % 4) % 4)));
  } catch {
    return value;
  }
}

function targetConnectionDetail(detail: NodeRecord['detail'], format: ExportCompatibilityFormat) {
  const projected = structuredClone(detail);
  if (format === 'clash' || format === 'mihomo') return projected;
  for (const field of ['tfo', 'mptcp']) if (projected[field] === false) delete projected[field];
  if (projected.type === 'hysteria') {
    for (const field of ['up', 'down']) {
      const bandwidth = hysteriaBandwidth(projected[field]);
      if (bandwidth) projected[field] = `${bandwidth.bytes} Bps`;
      else if (bandwidth === undefined && format === 'singbox') projected[field] = '12500000 Bps';
    }
  }
  if (projected.type === 'anytls') {
    const ech = projected['ech-opts'];
    if (ech && ech.enable !== true && Object.keys(ech).every(field => ['enable', 'config', 'query-server-name'].includes(field))) {
      delete projected['ech-opts'];
    } else if (ech && format === 'singbox') {
      const configs = ech.config == null ? [] : Array.isArray(ech.config) ? ech.config : [ech.config];
      if (configs.length) ech.config = configs.map(canonicalEchConfig);
      else delete ech.config;
    }
  }
  if (format === 'singbox') {
    if (projected.network === 'h2') {
      const { host, ...options } = projected['h2-opts'] || {};
      projected.network = 'http';
      projected['http-opts'] = { ...options, ...(host != null ? { headers: { Host: host } } : {}) };
      delete projected['h2-opts'];
    }
  } else {
    if (projected.type === 'ssr') {
      projected.protocol ||= 'origin';
      projected.obfs ||= 'plain';
    }
    if (projected.type === 'hysteria2' && typeof projected.fingerprint === 'string') {
      projected.fingerprint = projected.fingerprint.replace(/:/g, '').toLowerCase();
    }
    if (projected.type === 'vless' && projected.network === 'xhttp') {
      const options = projected['xhttp-opts'] || {};
      projected['xhttp-opts'] = { ...options, path: options.path || '/', mode: options.mode || 'auto' };
      if (options.host == null || options.host === '') delete projected['xhttp-opts'].host;
    }
  }
  return projected;
}

function changedFields(before: NodeRecord['detail'], after: NodeRecord['detail'], format: ExportCompatibilityFormat) {
  const original = connectionIdentity(targetConnectionDetail(before, format));
  const imported = connectionIdentity(targetConnectionDetail(after, format));
  const keys = new Set([...Object.keys(original), ...Object.keys(imported)]);
  const changed = [...keys].filter(key => JSON.stringify(original[key]) !== JSON.stringify(imported[key]));
  const importedUdp = format === 'singbox' && after.udp === undefined ? true : after.udp;
  if (before.udp != null && before.udp !== importedUdp) changed.push('udp');
  return safeFields(changed);
}

interface PreflightCheck {
  id: string;
  status: 'blocked' | 'lossy' | 'verified' | 'unverified';
  codes: string[];
  fields: string[];
}

interface PreflightIssue {
  id: string;
  severity: 'error' | 'warning';
  code: string;
  fields: string[];
  remediation: string;
}

const remediation: Record<string, string> = {
  AUTHENTICATION_FIELD_EMPTY: '请从原订阅补齐认证字段，勿用占位凭据替代。',
  HOST_INVALID: '请核对来源中的主机名或 IP 地址。',
  PORT_INVALID: '请将端口修正为 1 至 65535 的整数。',
  UDP_FLAG_INVALID: '请将 UDP 开关修正为布尔值 true 或 false。',
  REALITY_FIELDS_INVALID: '请在启用 TLS 时提供非空的 Reality 公钥和有效的短 ID。',
  TLS_FLAGS_INVALID: '请将 TLS 开关修正为布尔值，保留来源的证书校验要求。',
  PROTOCOL_UNSUPPORTED: '请从协议矩阵选择可表示此协议的导出格式。',
  TRANSPORT_UNSUPPORTED: '请改用能保留此传输方式的结构化格式，并核对内核支持。',
  EMPTY_FIELDS_OMITTED: '请核实省略空字段是否改变默认值，必要时显式设置后再预检。',
  SINGBOX_ECH_CONFIG_INVALID: '请核对来源中的 ECH 配置编码，勿关闭安全选项绕过转换。',
  ROUND_TRIP_CHANGED: '请核对变更字段，改用能保留这些连接选项的格式后重新预检。',
  ROUND_TRIP_FAILED: '请将 limit 调整为 1，逐项定位不能回读的节点。',
  INVALID_NODE: '请检查节点标识、配置结构及字段数量后重新导入。',
};

function preflightIssue(id: string, code: string, fields: string[]): PreflightIssue {
  const severity = code === 'EMPTY_FIELDS_OMITTED' || code === 'ROUND_TRIP_CHANGED' ||
    code === 'FIELDS_NOT_ENCODABLE' && fields.length === 1 && fields[0] === 'udp' ? 'warning' : 'error';
  return { id, code, severity, fields: safeFields(fields),
    remediation: remediation[code] ?? '请选择可保留原始连接选项的格式，并重新核对协议及认证参数。' };
}

function preflightIssues(id: string, code: string, fields: string[]): PreflightIssue[] {
  const safe = safeFields(fields);
  if (code !== 'FIELDS_NOT_ENCODABLE' || !safe.includes('udp')) return [preflightIssue(id, code, safe)];
  const otherFields = safe.filter(field => field !== 'udp');
  return [preflightIssue(id, code, ['udp']), ...(otherFields.length ? [preflightIssue(id, code, otherFields)] : [])];
}

function inspectExportPage(nodes: NodeRecord[], format: ExportCompatibilityFormat,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>, profile?: ExportClientProfile) {
  const issues: PreflightIssue[] = [];
  const candidates: Array<{ node: NodeRecord; check: PreflightCheck }> = [];
  const checks = nodes.map((node): PreflightCheck => {
    try {
      const diagnostic = diagnoseExportCompatibility(node, format);
      if (hasExportIssue(diagnostic)) {
        for (const issue of diagnostic.issues) issues.push(...preflightIssues(node.id, issue.code, issue.fields));
        return { id: node.id,
          status: diagnostic.status === 'unsupported' || diagnostic.missingCredentialCount ? 'blocked' : 'lossy',
          codes: diagnostic.issues.map(issue => issue.code), fields: safeFields(diagnostic.issues.flatMap(issue => issue.fields)) };
      }
      const check: PreflightCheck = { id: node.id, status: 'unverified', codes: ['ROUND_TRIP_FAILED'], fields: [] };
      candidates.push({ node, check });
      return check;
    } catch {
      const id = typeof node.id === 'string' && /^[\w-]{1,128}$/.test(node.id) ? node.id : '';
      issues.push(preflightIssue(id, 'INVALID_NODE', []));
      return { id, status: 'blocked', codes: ['INVALID_NODE'], fields: [] };
    }
  });
  if (candidates.length) verifyRoundTrip(candidates, format, settings);
  for (const [index, check] of checks.entries()) {
    if (check.status === 'unverified' || check.codes[0] === 'ROUND_TRIP_CHANGED') {
      issues.push(preflightIssue(check.id, check.codes[0], check.fields));
    }
    if (!profile || check.status === 'blocked') continue;
    const issue = clientProfileIssue(profile, nodes[index].detail);
    if (!issue) continue;
    issues.push({ id: check.id, ...issue });
    check.codes.push(issue.code);
    check.fields = safeFields([...check.fields, ...issue.fields]);
    if (issue.severity === 'error') check.status = 'blocked';
    else if (check.status === 'verified') check.status = 'unverified';
  }
  return { checks, issues };
}

function verifyRoundTrip(candidates: Array<{ node: NodeRecord; check: PreflightCheck }>, format: ExportCompatibilityFormat,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>) {
  if (format !== 'links' && format !== 'base64') candidates.sort((left, right) => Number(right.node.pinned) - Number(left.node.pinned));
  try {
    const parsed = parsePayload(serializeExport(candidates.map(item => item.node), format, settings));
    if (parsed.kind !== (format === 'mihomo' ? 'clash' : format) || parsed.errors.length || parsed.nodes.length !== candidates.length) {
      return;
    }
    for (const [index, { node, check }] of candidates.entries()) {
      check.fields = changedFields(node.detail, parsed.nodes[index].detail, format);
      check.status = check.fields.length ? 'lossy' : 'verified';
      check.codes = check.fields.length ? ['ROUND_TRIP_CHANGED'] : [];
    }
  } catch {
    return;
  }
}

export function checkExportPage(nodes: NodeRecord[], format: ExportCompatibilityFormat,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>): PreflightCheck[] {
  return inspectExportPage(nodes, format, settings).checks;
}

export function negotiateExport(inventory: NodeRecord[], request: ReturnType<typeof parseExportNegotiation>,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>, template?: ExportTemplatePolicy, groups?: SmartGroupsPolicy) {
  const { profile, strategy, accepted, rejected, source } = request;
  const eligible = selectExportNodes(inventory, profile.format, settings, template, groups);
  if (eligible.length > 500) throw new PublicError('协商导出最多处理 500 个节点，请先使用模板筛选');
  const excluded: Array<{ id: string; codes: string[] }> = [];
  const compatible: NodeRecord[] = [];
  for (let offset = 0; offset < eligible.length; offset += 50) {
    const page = eligible.slice(offset, offset + 50);
    const { checks } = inspectExportPage(page, profile.format, settings, profile);
    for (const [index, check] of checks.entries()) {
      const node = page[index];
      const codes = [...check.codes];
      if (check.status !== 'blocked') codes.push(...declaredCapabilityIssues(node.detail, accepted));
      if (check.status === 'verified' && !codes.length) compatible.push(node);
      else excluded.push({ id: check.id, codes });
    }
  }
  const degraded = rejected.length > 0 || excluded.length > 0;
  const blocked = !compatible.length || strategy === 'strict' && degraded;
  const nodes = blocked ? [] : compatible;
  const report = { profileId: profile.profileId, revision: profile.revision, format: profile.format, source, eligibleCount: eligible.length,
    clientRuntimeVerified: false, strategy, accepted, rejected, excluded,
    outcome: blocked ? 'blocked' : degraded ? 'degraded' : 'accepted', nodeIds: nodes.map(node => node.id) };
  return { report, nodes };
}

export function exportPreflight(inventory: NodeRecord[], query: ReturnType<typeof parseExportPreflight>,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>, template?: ExportTemplatePolicy, groups?: SmartGroupsPolicy) {
  const reports = query.formats.map(format => {
    const selected = selectExportNodes(inventory, format, settings, template, groups);
    const page = selected.slice(query.offset, query.offset + query.limit);
    const { checks, issues } = inspectExportPage(page, format, settings, query.clientProfile);
    const nextOffset = query.offset + page.length < selected.length ? query.offset + page.length : null;
    return { format, selectedNodes: selected.length, nextOffset, checks, issues,
      pageVerified: checks.length > 0 && checks.every(check => check.status === 'verified') };
  });
  return { version: 1, scope: 'selected_node_connections', clientRuntimeVerified: false,
    ...(query.clientProfile ? { clientProfile: query.clientProfile } : {}),
    ...(query.clientDetection ? { clientDetection: query.clientDetection } : {}),
    offset: query.offset, limit: query.limit, reports };
}
