import { PublicError } from './util';
import { normalizeExportPort, supportedConnectionFields, toLink, toSingboxConfig } from './exporter';
import { hasValidTlsFlags } from './parser';

export const EXPORT_COMPATIBILITY_LIMITS = Object.freeze({ nodes: 500, fields: 80 });
export const EXPORT_COMPATIBILITY_FORMATS = ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const;
export type ExportCompatibilityFormat = typeof EXPORT_COMPATIBILITY_FORMATS[number];
export type ExportCompatibilityStatus = 'lossless' | 'partial' | 'unsupported';

export interface ExportCompatibilityNode { id: string; detail: Record<string, unknown> }
export interface ExportCompatibilityDiagnostic {
  format: ExportCompatibilityFormat;
  status: ExportCompatibilityStatus;
  preservedFields: string[];
  droppedFields: string[];
  fieldCoveragePercent: number | null;
  fieldCounts: { provided: number; preserved: number; dropped: number };
  missingCredentialCount: number;
  credentialCoveragePercent: number | null;
  codes: string[];
}
export interface ExportCompatibilityPlan {
  version: 1;
  scope: 'bounded_export_compatibility_preview';
  formats: ExportCompatibilityFormat[];
  nodes: Array<{ id: string; diagnostics: ExportCompatibilityDiagnostic[] }>;
  summary: Record<ExportCompatibilityStatus, number>;
}

const compareText = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
const sort = (values: Iterable<string>) => [...new Set(values)].sort(compareText);
function result(format: ExportCompatibilityFormat, status: ExportCompatibilityStatus, fields: string[], preserved: string[], codes: string[], missingCredentialCount: number, credentialCoveragePercent: number | null): ExportCompatibilityDiagnostic {
  const dropped = fields.filter(field => !preserved.includes(field));
  return { format, status, preservedFields: sort(preserved), droppedFields: sort(dropped),
    fieldCoveragePercent: fields.length ? Math.round(preserved.length * 1000 / fields.length) / 10 : null,
    fieldCounts: { provided: fields.length, preserved: preserved.length, dropped: dropped.length },
    missingCredentialCount, credentialCoveragePercent, codes: sort(codes) };
}
const linkProtocols = new Set(['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls']);
const requiredCredentialFields: Record<string, string[]> = {
  ss: ['cipher', 'password'], ssr: ['cipher', 'password'], vmess: ['uuid'], vless: ['uuid'],
  trojan: ['password'], hysteria2: ['password'], tuic: ['uuid', 'password'], anytls: ['password'],
};
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function validateNode(value: unknown): ExportCompatibilityNode {
  if (!record(value) || !validId(value.id) || !record(value.detail) || Object.keys(value.detail).length > EXPORT_COMPATIBILITY_LIMITS.fields) {
    throw new PublicError('导出兼容性输入无效');
  }
  if (Object.keys(value.detail).some(field => !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(field))) {
    throw new PublicError('导出兼容性输入无效');
  }
  return { id: value.id, detail: value.detail };
}

function diagnostic(format: ExportCompatibilityFormat, detail: Record<string, unknown>): ExportCompatibilityDiagnostic {
  const fields = Object.keys(detail);
  const type = typeof detail.type === 'string' ? detail.type : '';
  const hasRequiredCredentials = requiredCredentialFields[type]?.every(field =>
    typeof detail[field] === 'string' && detail[field].trim().length > 0) ?? true;
  const missingCredentialCount = (requiredCredentialFields[type] ?? []).filter(field =>
    typeof detail[field] !== 'string' || !detail[field].trim()).length;
  const requiredCredentials = requiredCredentialFields[type] ?? [];
  const credentialCoveragePercent = requiredCredentials.length
    ? Math.round((requiredCredentials.length - missingCredentialCount) * 1000 / requiredCredentials.length) / 10 : null;
  const credentialCodes = hasRequiredCredentials ? [] : ['AUTHENTICATION_FIELD_EMPTY'];
  const report = (status: ExportCompatibilityStatus, preserved: string[], codes: string[] = []) =>
    result(format, status, fields, preserved, [...codes, ...credentialCodes], missingCredentialCount, credentialCoveragePercent);
  const protocolFieldSet = new Set(['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls', 'http', 'socks5']);
  if (!type || !protocolFieldSet.has(type)) {
    return report('unsupported', [], ['NODE_UNEXPORTABLE']);
  }
  if (!hasValidTlsFlags(detail)) return report('unsupported', [], ['TLS_FLAGS_INVALID']);
  if (typeof detail.server !== 'string' || !detail.server.trim()) {
    return report('unsupported', [], ['HOST_INVALID']);
  }
  if (normalizeExportPort(detail.port) === null) {
    return report('unsupported', [], ['PORT_INVALID']);
  }
  if (format === 'clash' || format === 'mihomo') {
    const dropped = fields.filter(field => detail[field] == null || detail[field] === '' && field !== 'password');
    const preserved = fields.filter(field => !dropped.includes(field));
    return report(dropped.length ? 'partial' : 'lossless', preserved, dropped.length ? ['EMPTY_FIELDS_OMITTED'] : []);
  }
  const target = format === 'singbox' ? 'singbox' : 'link';
  if (target === 'link' && !linkProtocols.has(type)) return report('unsupported', [], ['PROTOCOL_UNSUPPORTED']);
  if (!supportedConnectionFields(detail, target)) return report('unsupported', [],
    [type === 'vless' && detail.network === 'xhttp' && target === 'singbox' ? 'TRANSPORT_UNSUPPORTED' : 'FIELDS_NOT_ENCODABLE']);
  if (target === 'link' && toLink(detail, 'compatibility-preview') === null) {
    const codes: string[] = [];
    if (type === 'anytls') {
      if (detail['ech-opts'] && (detail['ech-opts'] as Record<string, unknown>).enable) codes.push('LINK_ECH_UNSUPPORTED');
      if (detail['client-fingerprint']) codes.push('LINK_CLIENT_FINGERPRINT_UNSUPPORTED');
      if (Array.isArray(detail.alpn) && detail.alpn.length) codes.push('LINK_ALPN_UNSUPPORTED');
    }
    if (type === 'vmess') {
      if (detail['skip-cert-verify'] === true) codes.push('LINK_INSECURE_TLS_UNSUPPORTED');
      if (detail['client-fingerprint']) codes.push('LINK_CLIENT_FINGERPRINT_UNSUPPORTED');
    }
    return report('unsupported', [], codes.length ? codes : ['LINK_EXPORTER_SKIPS_NODE']);
  }
  if (target === 'singbox' && type === 'anytls' && detail['ech-opts'] != null) {
    const probe = { id: 'compatibility-preview', name: 'compatibility-preview', detail, type, server: String(detail.server),
      port: Number(detail.port), fingerprint: '', country: '', status: 'unknown' as const, latency_ms: null, fail_reason: null,
      last_check: null, history: [], fail_streak: 0, disabled: false, pinned: false, node_group: '',
      clash_delay_ms: null, clash_delay_at: null, source: '', created: '' };
    if (toSingboxConfig([probe]).info.proxy_count === 0) {
      return report('unsupported', [], ['SINGBOX_ECH_CONFIG_INVALID']);
    }
  }
  const dropped = fields.filter(field => detail[field] == null || detail[field] === '' && field !== 'password');
  const codes = dropped.length ? ['EMPTY_FIELDS_OMITTED'] : [];
  if (target === 'link' && type === 'vless' && detail.network === 'xhttp') codes.push('XHTTP_LINK_SUPPORTED');
  if (target === 'link' && type === 'hysteria2' && detail.fingerprint != null) codes.push('PIN_SHA256_SUPPORTED');
  const preserved = fields.filter(field => !dropped.includes(field));
  return report(dropped.length ? 'partial' : 'lossless', preserved, codes);
}

export function diagnoseExportCompatibility(input: unknown, format: ExportCompatibilityFormat): ExportCompatibilityDiagnostic {
  if (!EXPORT_COMPATIBILITY_FORMATS.includes(format)) throw new PublicError('导出格式无效');
  return diagnostic(format, validateNode(input).detail);
}

export function buildExportCompatibilityPlan(input: unknown, formats: readonly ExportCompatibilityFormat[] = EXPORT_COMPATIBILITY_FORMATS): ExportCompatibilityPlan {
  if (!Array.isArray(input) || input.length > EXPORT_COMPATIBILITY_LIMITS.nodes || !Array.isArray(formats) || !formats.length || formats.length > EXPORT_COMPATIBILITY_FORMATS.length) {
    throw new PublicError('导出兼容性范围无效');
  }
  if (formats.some(format => !EXPORT_COMPATIBILITY_FORMATS.includes(format)) || new Set(formats).size !== formats.length) throw new PublicError('导出格式无效');
  const selected = sort(formats) as ExportCompatibilityFormat[];
  const nodes = input.map(validateNode).map(node => ({ id: node.id, diagnostics: selected.map(format => diagnostic(format, node.detail)) }));
  const summary = { lossless: 0, partial: 0, unsupported: 0 } as Record<ExportCompatibilityStatus, number>;
  nodes.forEach(node => node.diagnostics.forEach(item => { summary[item.status]++; }));
  return { version: 1, scope: 'bounded_export_compatibility_preview', formats: selected, nodes, summary };
}
