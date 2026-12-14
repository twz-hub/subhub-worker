import { diagnoseExportCompatibility, EXPORT_COMPATIBILITY_FORMATS, hasExportIssue, type ExportCompatibilityFormat } from './export-compatibility-v2';
import { applyExportTemplate, type ExportTemplatePolicy } from './export-templates';
import { buildConfig, configYAML, exportLinks, toSingboxConfig } from './exporter';
import { connectionIdentity, parsePayload } from './parser';
import { applySmartGroups, type SmartGroupsPolicy } from './smart-groups';
import type { NodeRecord, Settings } from './types';
import { PublicError } from './util';

export function parseExportPreflight(params: URLSearchParams) {
  const allowed = new Set(['format', 'limit', 'offset']);
  const invalid = () => new PublicError('导出预检参数无效');
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw invalid(); });
  const format = params.get('format') as ExportCompatibilityFormat | null;
  const limit = params.get('limit') ?? '20';
  const offset = params.get('offset') ?? '0';
  if (format !== null && !EXPORT_COMPATIBILITY_FORMATS.includes(format) || !/^(?:[1-9]|[1-4]\d|50)$/.test(limit) ||
      !/^(?:0|[1-9]\d{0,2}|[1-4]\d{3})$/.test(offset)) throw invalid();
  return { formats: format ? [format] : EXPORT_COMPATIBILITY_FORMATS, limit: Number(limit), offset: Number(offset) };
}

export function selectExportNodes(inventory: NodeRecord[], format: ExportCompatibilityFormat,
  template?: ExportTemplatePolicy, groups?: SmartGroupsPolicy) {
  const templated = template ? applyExportTemplate(inventory, template, format === 'mihomo' ? 'clash' : format) : inventory;
  return groups ? applySmartGroups(templated, groups) : templated;
}

export function serializeExport(nodes: NodeRecord[], format: ExportCompatibilityFormat,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>) {
  const excludeDead = settings.exclude_dead_in_sub;
  if (format === 'singbox') return JSON.stringify(toSingboxConfig(nodes, excludeDead).config, null, 2);
  if (format === 'links' || format === 'base64') return exportLinks(nodes, excludeDead, format === 'base64').text;
  return configYAML(buildConfig(nodes, excludeDead, settings.clash_dns).config);
}

const publicFields = new Set(['type', 'server', 'port', 'udp', 'network', 'tls', 'servername', 'sni', 'skip-cert-verify',
  'alpn', 'fingerprint', 'client-fingerprint', 'uuid', 'password', 'username', 'cipher', 'psk', 'protocol', 'auth-str',
  'alterId', 'flow', 'obfs', 'obfs-password', 'plugin', 'plugin-opts', 'ws-opts', 'grpc-opts', 'h2-opts', 'http-opts',
  'xhttp-opts', 'reality-opts', 'ech-opts', 'up', 'down', 'congestion-controller', 'udp-relay-mode']);

function safeFields(fields: string[]) {
  return [...new Set(fields.map(field => publicFields.has(field) ? field : 'other'))].sort();
}

function changedFields(before: NodeRecord['detail'], after: NodeRecord['detail']) {
  const original = connectionIdentity(before), imported = connectionIdentity(after);
  const keys = new Set([...Object.keys(original), ...Object.keys(imported)]);
  const changed = [...keys].filter(key => JSON.stringify(original[key]) !== JSON.stringify(imported[key]));
  if (before.udp != null && before.udp !== after.udp) changed.push('udp');
  return safeFields(changed);
}

interface PreflightCheck {
  id: string;
  status: 'blocked' | 'lossy' | 'verified' | 'unverified';
  codes: string[];
  fields: string[];
}

export function checkExportPage(nodes: NodeRecord[], format: ExportCompatibilityFormat,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>): PreflightCheck[] {
  const candidates: Array<{ node: NodeRecord; check: PreflightCheck }> = [];
  const checks = nodes.map((node): PreflightCheck => {
    try {
      const diagnostic = diagnoseExportCompatibility(node, format);
      if (hasExportIssue(diagnostic)) return { id: node.id,
        status: diagnostic.status === 'unsupported' || diagnostic.missingCredentialCount ? 'blocked' : 'lossy',
        codes: diagnostic.issues.map(issue => issue.code), fields: safeFields(diagnostic.issues.flatMap(issue => issue.fields)) };
      const check: PreflightCheck = { id: node.id, status: 'unverified', codes: ['ROUND_TRIP_FAILED'], fields: [] };
      candidates.push({ node, check });
      return check;
    } catch {
      return { id: node.id, status: 'blocked', codes: ['INVALID_NODE'], fields: [] };
    }
  });
  if (!candidates.length) return checks;
  if (format !== 'links' && format !== 'base64') candidates.sort((left, right) => Number(right.node.pinned) - Number(left.node.pinned));
  try {
    const parsed = parsePayload(serializeExport(candidates.map(item => item.node), format, settings));
    if (parsed.kind !== (format === 'mihomo' ? 'clash' : format) || parsed.errors.length || parsed.nodes.length !== candidates.length) {
      return checks;
    }
    for (const [index, { node, check }] of candidates.entries()) {
      check.fields = changedFields(node.detail, parsed.nodes[index].detail);
      check.status = check.fields.length ? 'lossy' : 'verified';
      check.codes = check.fields.length ? ['ROUND_TRIP_CHANGED'] : [];
    }
  } catch {
    return checks;
  }
  return checks;
}

export function exportPreflight(inventory: NodeRecord[], query: ReturnType<typeof parseExportPreflight>,
  settings: Pick<Settings, 'exclude_dead_in_sub' | 'clash_dns'>, template?: ExportTemplatePolicy, groups?: SmartGroupsPolicy) {
  const reports = query.formats.map(format => {
    const selected = selectExportNodes(inventory, format, template, groups)
      .filter(node => !node.disabled && !(settings.exclude_dead_in_sub && node.status === 'dead'));
    const page = selected.slice(query.offset, query.offset + query.limit);
    const checks = checkExportPage(page, format, settings);
    const nextOffset = query.offset + page.length < selected.length ? query.offset + page.length : null;
    return { format, selectedNodes: selected.length, nextOffset, checks,
      pageVerified: checks.length > 0 && checks.every(check => check.status === 'verified') };
  });
  return { version: 1, scope: 'selected_node_connections', clientRuntimeVerified: false,
    offset: query.offset, limit: query.limit, reports };
}
