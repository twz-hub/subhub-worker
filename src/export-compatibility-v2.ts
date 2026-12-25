import { PublicError } from './util';
import { hasValidRealityOptions, invalidHysteriaBandwidthFields, normalizeExportPort, supportedConnectionFields, toLink, toSingboxConfig,
  validExportServer, validRequiredFields, validTlsAndTransportFields } from './exporter';
import { hasValidTlsFlags, hasValidUdpFlag } from './parser';
import { EXPORT_COMPATIBILITY_FORMATS, protocolCompatibilityMatrix } from './protocol-matrix';

export const EXPORT_COMPATIBILITY_LIMITS = Object.freeze({ nodes: 500, fields: 80 });
export { EXPORT_COMPATIBILITY_FORMATS };
export type ExportCompatibilityFormat = typeof EXPORT_COMPATIBILITY_FORMATS[number];
export type ExportCompatibilityStatus = 'lossless' | 'partial' | 'unsupported';
type DroppedFieldCategory = 'authentication' | 'endpoint' | 'other' | 'protocol' | 'tls' | 'transport';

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
  issues: Array<{ code: string; fields: string[] }>;
}
export interface ExportCompatibilityPlan {
  version: 1;
  scope: 'bounded_export_compatibility_preview';
  formats: ExportCompatibilityFormat[];
  nodes: Array<{ id: string; diagnostics: ExportCompatibilityDiagnostic[] }>;
  summary: Record<ExportCompatibilityStatus, number>;
  formatReadinessComparisons: Array<{ from: ExportCompatibilityFormat; to: ExportCompatibilityFormat;
    bothReady: number; fromOnlyReady: number; toOnlyReady: number; neitherReady: number;
    fromOnlyEvaluated: number; toOnlyEvaluated: number }>;
  fallbackRecommendations: Array<{ format: ExportCompatibilityFormat; alternatives: Array<{
    format: ExportCompatibilityFormat; recoveredNodes: number; blockedInBoth: number; lostReadyNodes: number;
  }> }>;
  byFormat: Array<Record<ExportCompatibilityStatus, number> & {
    format: ExportCompatibilityFormat;
    evaluatedNodes: number;
    losslessPercent: number | null;
    partialPercent: number | null;
    unsupportedPercent: number | null;
    coverageBand: 'no_samples' | 'all_lossless' | 'all_exportable_with_loss' | 'mostly_exportable' | 'evenly_split' | 'mostly_unsupported' | 'all_unsupported';
    issueNodes: number;
    missingCredentialNodes: number;
    multipleMissingCredentialNodes: number;
    readyNodes: number;
    degradedNodes: number;
    blockedNodes: number;
    blockedCauses: { credentialsOnly: number; credentialsWithLoss: number; unsupportedOnly: number; both: number };
    codeCounts: Array<{ code: string; count: number }>;
    issueCounts: Array<{ code: string; count: number }>;
    blockedIssueCounts: Array<{ code: string; count: number }>;
    degradedIssueCounts: Array<{ code: string; count: number }>;
    singleBlockedIssueCounts: Array<{ code: string; count: number }>;
    multipleBlockedIssueNodes: number;
    droppedFieldCategories: Array<{ category: DroppedFieldCategory; count: number }>;
  }>;
}

export interface ExportFormatAssignmentPlan {
  version: 1;
  scope: 'bounded_lossless_export_format_assignment';
  formats: ExportCompatibilityFormat[];
  assignments: Array<{ format: ExportCompatibilityFormat; nodeIds: string[] }>;
  assignedNodes: number;
  unassignedNodeIds: string[];
}

const compareText = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
const sort = (values: Iterable<string>) => [...new Set(values)].sort(compareText);
const sortedCounts = (counts: Map<string, number>) => [...counts].sort(([left], [right]) => compareText(left, right))
  .map(([code, count]) => ({ code, count }));
function coverageBand(lossless: number, partial: number, unsupported: number): ExportCompatibilityPlan['byFormat'][number]['coverageBand'] {
  const evaluated = lossless + partial + unsupported;
  if (!evaluated) return 'no_samples';
  if (lossless === evaluated) return 'all_lossless';
  if (unsupported === evaluated) return 'all_unsupported';
  if (!unsupported) return 'all_exportable_with_loss';
  if (lossless + partial === unsupported) return 'evenly_split';
  return lossless + partial > unsupported ? 'mostly_exportable' : 'mostly_unsupported';
}
const supportNoticeCodes = new Set(['PIN_SHA256_SUPPORTED', 'XHTTP_LINK_SUPPORTED']);

export function compareFormatReadiness(samples: Array<{ format: ExportCompatibilityFormat; ready: ReadonlyMap<string, boolean> }>) {
  return samples.flatMap((fromSample, fromIndex) => samples.slice(fromIndex + 1).map(toSample => {
    let bothReady = 0, fromOnlyReady = 0, toOnlyReady = 0, neitherReady = 0, common = 0;
    for (const [id, fromReady] of fromSample.ready) {
      const toReady = toSample.ready.get(id);
      if (toReady === undefined) continue;
      common++;
      if (fromReady && toReady) bothReady++;
      else if (fromReady) fromOnlyReady++;
      else if (toReady) toOnlyReady++;
      else neitherReady++;
    }
    return { from: fromSample.format, to: toSample.format, bothReady, fromOnlyReady, toOnlyReady, neitherReady,
      fromOnlyEvaluated: fromSample.ready.size - common, toOnlyEvaluated: toSample.ready.size - common };
  }));
}

export function recommendExportFallbacks(samples: Array<{ format: ExportCompatibilityFormat; ready: ReadonlyMap<string, boolean> }>) {
  if (samples.length < 2) return [];
  return samples.flatMap((sample, index) => {
    if (![...sample.ready.values()].some(ready => !ready)) return [];
    const alternatives = samples.filter((_, otherIndex) => otherIndex !== index).map(alternative => {
      let recoveredNodes = 0, blockedInBoth = 0, lostReadyNodes = 0;
      for (const [id, sourceReady] of sample.ready) {
        const alternativeReady = alternative.ready.get(id);
        if (alternativeReady === undefined) continue;
        if (!sourceReady && alternativeReady) recoveredNodes++;
        else if (!sourceReady && !alternativeReady) blockedInBoth++;
        else if (sourceReady && !alternativeReady) lostReadyNodes++;
      }
      return { format: alternative.format, recoveredNodes, blockedInBoth, lostReadyNodes };
    }).sort((left, right) => right.recoveredNodes - left.recoveredNodes || left.lostReadyNodes - right.lostReadyNodes ||
      compareText(left.format, right.format));
    return [{ format: sample.format, alternatives }];
  });
}

function droppedFieldCategory(field: string): DroppedFieldCategory {
  if (field === 'server' || field === 'port') return 'endpoint';
  if (field === 'type') return 'protocol';
  if (['username', 'password', 'uuid', 'psk', 'auth-str', 'cipher'].includes(field)) return 'authentication';
  if (['tls', 'sni', 'servername', 'skip-cert-verify', 'alpn', 'fingerprint', 'client-fingerprint', 'ech-opts', 'reality-opts'].includes(field)) return 'tls';
  if (['network', 'udp', 'ws-opts', 'grpc-opts', 'http-opts', 'h2-opts', 'xhttp-opts'].includes(field)) return 'transport';
  return 'other';
}

function isMissingCredentialField(detail: Record<string, unknown>, field: string): boolean {
  const value = detail[field];
  return typeof value !== 'string' || !value.length && !(detail.type === 'ss' && field === 'password');
}

function issueFields(code: string, detail: Record<string, unknown>, requiredCredentials: string[], dropped: string[]) {
  if (code === 'AUTHENTICATION_FIELD_EMPTY') return requiredCredentials.filter(field => isMissingCredentialField(detail, field));
  if (code === 'EMPTY_FIELDS_OMITTED') return dropped;
  if (code === 'HOST_INVALID') return ['server'];
  if (code === 'PORT_INVALID') return ['port'];
  if (code === 'UDP_FLAG_INVALID') return ['udp'];
  if (code === 'REALITY_FIELDS_INVALID') return ['reality-opts'];
  if (code === 'TLS_FLAGS_INVALID') return ['tls', 'skip-cert-verify'].filter(field =>
    detail[field] !== undefined && typeof detail[field] !== 'boolean');
  if (code === 'NODE_UNEXPORTABLE' || code === 'PROTOCOL_UNSUPPORTED') return ['type'];
  if (code === 'FIELDS_NOT_ENCODABLE') return dropped;
  if (code === 'TRANSPORT_UNSUPPORTED') return ['network', 'ws-opts', 'grpc-opts', 'http-opts', 'h2-opts', 'xhttp-opts']
    .filter(field => detail[field] !== undefined);
  if (code === 'LINK_ECH_UNSUPPORTED' || code === 'SINGBOX_ECH_CONFIG_INVALID') return ['ech-opts'];
  if (code === 'LINK_CLIENT_FINGERPRINT_UNSUPPORTED') return ['client-fingerprint'];
  if (code === 'LINK_ALPN_UNSUPPORTED') return ['alpn'];
  if (code === 'LINK_INSECURE_TLS_UNSUPPORTED') return ['skip-cert-verify'];
  return [];
}

function result(format: ExportCompatibilityFormat, status: ExportCompatibilityStatus, fields: string[], preserved: string[], codes: string[], missingCredentialCount: number, credentialCoveragePercent: number | null,
  detail: Record<string, unknown>, requiredCredentials: string[]): ExportCompatibilityDiagnostic {
  const dropped = fields.filter(field => !preserved.includes(field));
  return { format, status, preservedFields: sort(preserved), droppedFields: sort(dropped),
    fieldCoveragePercent: fields.length ? Math.round(preserved.length * 1000 / fields.length) / 10 : null,
    fieldCounts: { provided: fields.length, preserved: preserved.length, dropped: dropped.length },
    missingCredentialCount, credentialCoveragePercent, codes: sort(codes),
    issues: sort(codes).filter(code => !supportNoticeCodes.has(code)).map(code => ({ code, fields: sort(issueFields(code, detail, requiredCredentials, dropped)) })) };
}
const protocols = new Map(protocolCompatibilityMatrix().protocols.map(row => [row.type, row]));
const requiredCredentialFields: Record<string, string[]> = {
  ss: ['cipher', 'password'], ssr: ['cipher', 'password'], vmess: ['uuid'], vless: ['uuid'],
  trojan: ['password'], hysteria2: ['password'], tuic: ['uuid', 'password'], anytls: ['password'], snell: ['psk'],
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
  const protocol = protocols.get(type);
  if (!protocol) return result(format, 'unsupported', fields, [], ['NODE_UNEXPORTABLE'], 0, null, detail, []);
  const requiredCredentials = requiredCredentialFields[type] ?? [];
  const missingCredentialCount = requiredCredentials.filter(field => isMissingCredentialField(detail, field)).length;
  const credentialCoveragePercent = requiredCredentials.length
    ? Math.round((requiredCredentials.length - missingCredentialCount) * 1000 / requiredCredentials.length) / 10 : null;
  const credentialCodes = missingCredentialCount ? ['AUTHENTICATION_FIELD_EMPTY'] : [];
  const report = (status: ExportCompatibilityStatus, preserved: string[], codes: string[] = []) =>
    result(format, status, fields, preserved, [...codes, ...credentialCodes], missingCredentialCount, credentialCoveragePercent,
      detail, requiredCredentials);
  if (!hasValidTlsFlags(detail)) return report('unsupported', [], ['TLS_FLAGS_INVALID']);
  if (!hasValidUdpFlag(detail)) return report('unsupported', [], ['UDP_FLAG_INVALID']);
  if (!hasValidRealityOptions(detail)) return report('unsupported', [], ['REALITY_FIELDS_INVALID']);
  if (!validExportServer(detail.server)) {
    return report('unsupported', [], ['HOST_INVALID']);
  }
  if (normalizeExportPort(detail.port) === null) {
    return report('unsupported', [], ['PORT_INVALID']);
  }
  if (!protocol[format === 'mihomo' ? 'clash' : format]) return report('unsupported', [], ['PROTOCOL_UNSUPPORTED']);
  const invalidBandwidth = invalidHysteriaBandwidthFields(detail);
  if (format === 'clash' || format === 'mihomo') {
    if (!validRequiredFields(detail, true) || !validTlsAndTransportFields(detail)) {
      return report('unsupported', [], ['FIELDS_NOT_ENCODABLE']);
    }
    const dropped = fields.filter(field => invalidBandwidth.includes(field) || detail[field] == null || detail[field] === '' && field !== 'password');
    const preserved = fields.filter(field => !dropped.includes(field));
    const codes = [...(dropped.some(field => !invalidBandwidth.includes(field)) ? ['EMPTY_FIELDS_OMITTED'] : []),
      ...(invalidBandwidth.length ? ['FIELDS_NOT_ENCODABLE'] : [])];
    return report(dropped.length ? 'partial' : 'lossless', preserved, codes);
  }
  const target = format === 'singbox' ? 'singbox' : 'link';
  if (target === 'link' && Array.isArray(detail.alpn) && detail.alpn.some(value =>
      typeof value === 'string' && value.includes(','))) return report('unsupported', [], ['LINK_ALPN_UNSUPPORTED']);
  if (!supportedConnectionFields(detail, target, true)) return report('unsupported', [],
    [type === 'vless' && detail.network === 'xhttp' && target === 'singbox' ? 'TRANSPORT_UNSUPPORTED' : 'FIELDS_NOT_ENCODABLE']);
  const linkProbe = target === 'link' && detail.udp === false ? { ...detail, udp: true } : detail;
  if (target === 'link' && toLink(linkProbe, 'compatibility-preview', true) === null) {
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
    const probeDetail = missingCredentialCount > 0 ? { ...detail, password: 'compatibility-diagnostic' } : detail;
    const probe = { id: 'compatibility-preview', name: 'compatibility-preview', detail: probeDetail, type, server: String(detail.server),
      port: Number(detail.port), fingerprint: '', country: '', status: 'unknown' as const, latency_ms: null, fail_reason: null,
      last_check: null, history: [], fail_streak: 0, disabled: false, pinned: false, node_group: '',
      clash_delay_ms: null, clash_delay_at: null, source: '', created: '' };
    if (toSingboxConfig([probe]).info.proxy_count === 0) {
      return report('unsupported', [], ['SINGBOX_ECH_CONFIG_INVALID']);
    }
  }
  const dropped = fields.filter(field => invalidBandwidth.includes(field) || detail[field] == null || detail[field] === '' && field !== 'password' ||
    field === 'udp' && detail.udp === false);
  const codes = [...(dropped.some(field => !invalidBandwidth.includes(field) && !(field === 'udp' && detail.udp === false))
    ? ['EMPTY_FIELDS_OMITTED'] : []),
    ...(invalidBandwidth.length || detail.udp === false ? ['FIELDS_NOT_ENCODABLE'] : [])];
  if (target === 'link' && type === 'vless' && detail.network === 'xhttp') codes.push('XHTTP_LINK_SUPPORTED');
  if (target === 'link' && type === 'hysteria2' && detail.fingerprint != null) codes.push('PIN_SHA256_SUPPORTED');
  const preserved = fields.filter(field => !dropped.includes(field));
  return report(dropped.length ? 'partial' : 'lossless', preserved, codes);
}

export function diagnoseExportCompatibility(input: unknown, format: ExportCompatibilityFormat): ExportCompatibilityDiagnostic {
  if (!EXPORT_COMPATIBILITY_FORMATS.includes(format)) throw new PublicError('导出格式无效');
  return diagnostic(format, validateNode(input).detail);
}

export function filterExportReadyNodes<T extends ExportCompatibilityNode>(input: T[], format: ExportCompatibilityFormat): {
  nodes: T[]; excluded: { partial: number; unsupported: number; missingCredentials: number };
} {
  if (!Array.isArray(input) || input.length > 5000) throw new PublicError('导出兼容性范围无效');
  if (!EXPORT_COMPATIBILITY_FORMATS.includes(format)) throw new PublicError('导出格式无效');
  const nodes: T[] = [];
  const excluded = { partial: 0, unsupported: 0, missingCredentials: 0 };
  for (const node of input) {
    const item = diagnostic(format, validateNode(node).detail);
    if (item.status === 'unsupported') excluded.unsupported++;
    else if (item.missingCredentialCount > 0) excluded.missingCredentials++;
    else if (item.status === 'partial') excluded.partial++;
    else nodes.push(node);
  }
  return { nodes, excluded };
}

export function planExportFormatAssignments(input: unknown, formats: readonly ExportCompatibilityFormat[]): ExportFormatAssignmentPlan {
  if (!Array.isArray(input) || input.length > EXPORT_COMPATIBILITY_LIMITS.nodes || !Array.isArray(formats) ||
      !formats.length || formats.length > EXPORT_COMPATIBILITY_FORMATS.length) {
    throw new PublicError('导出兼容性范围无效');
  }
  if (formats.some(format => !EXPORT_COMPATIBILITY_FORMATS.includes(format)) || new Set(formats).size !== formats.length) {
    throw new PublicError('导出格式无效');
  }
  const nodes = input.map(validateNode);
  if (new Set(nodes.map(node => node.id)).size !== nodes.length) throw new PublicError('导出兼容性输入无效');
  const assignments = formats.map(format => ({ format, nodeIds: [] as string[] }));
  const unassignedNodeIds: string[] = [];
  for (const node of nodes) {
    const assignment = formats.find(format => {
      const item = diagnostic(format, node.detail);
      return item.status === 'lossless' && item.missingCredentialCount === 0;
    });
    if (assignment === undefined) unassignedNodeIds.push(node.id);
    else assignments[formats.indexOf(assignment)].nodeIds.push(node.id);
  }
  return { version: 1, scope: 'bounded_lossless_export_format_assignment', formats: [...formats], assignments,
    assignedNodes: nodes.length - unassignedNodeIds.length, unassignedNodeIds };
}

export function hasExportIssue(item: ExportCompatibilityDiagnostic): boolean {
  return item.status !== 'lossless' || item.missingCredentialCount > 0;
}

export function buildExportCompatibilityPlan(input: unknown, formats: readonly ExportCompatibilityFormat[] = EXPORT_COMPATIBILITY_FORMATS): ExportCompatibilityPlan {
  if (!Array.isArray(input) || input.length > EXPORT_COMPATIBILITY_LIMITS.nodes || !Array.isArray(formats) || !formats.length || formats.length > EXPORT_COMPATIBILITY_FORMATS.length) {
    throw new PublicError('导出兼容性范围无效');
  }
  if (formats.some(format => !EXPORT_COMPATIBILITY_FORMATS.includes(format)) || new Set(formats).size !== formats.length) throw new PublicError('导出格式无效');
  const selected = sort(formats) as ExportCompatibilityFormat[];
  const nodes = input.map(validateNode).map(node => ({ id: node.id, diagnostics: selected.map(format => diagnostic(format, node.detail)) }));
  const summary = { lossless: 0, partial: 0, unsupported: 0 };
  const byFormat = selected.map((format, index) => {
    const counts = { lossless: 0, partial: 0, unsupported: 0 };
    const codes = new Map<string, number>();
    let issueNodes = 0, missingCredentialNodes = 0, readyNodes = 0, degradedNodes = 0, blockedNodes = 0;
    let multipleMissingCredentialNodes = 0;
    const blockedCauses = { credentialsOnly: 0, credentialsWithLoss: 0, unsupportedOnly: 0, both: 0 };
    const issueCodes = new Map<string, number>();
    const blockedIssueCodes = new Map<string, number>();
    const degradedIssueCodes = new Map<string, number>();
    const singleBlockedIssueCodes = new Map<string, number>();
    const droppedFieldCategories = new Map<DroppedFieldCategory, number>();
    let multipleBlockedIssueNodes = 0;
    for (const node of nodes) {
      const item = node.diagnostics[index];
      const missingCredentials = item.missingCredentialCount > 0;
      const blocked = item.status === 'unsupported' || missingCredentials;
      summary[item.status]++;
      counts[item.status]++;
      if (hasExportIssue(item)) issueNodes++;
      if (missingCredentials) missingCredentialNodes++;
      if (item.missingCredentialCount > 1) multipleMissingCredentialNodes++;
      if (blocked) {
        blockedNodes++;
        if (!missingCredentials) blockedCauses.unsupportedOnly++;
        else if (item.status === 'unsupported') blockedCauses.both++;
        else if (item.status === 'partial') blockedCauses.credentialsWithLoss++;
        else blockedCauses.credentialsOnly++;
        if (item.issues.length === 1) {
          const code = item.issues[0].code;
          singleBlockedIssueCodes.set(code, (singleBlockedIssueCodes.get(code) ?? 0) + 1);
        } else if (item.issues.length > 1) multipleBlockedIssueNodes++;
      } else if (item.status === 'partial') degradedNodes++;
      else readyNodes++;
      for (const code of item.codes) codes.set(code, (codes.get(code) ?? 0) + 1);
      if (hasExportIssue(item)) for (const { code } of item.issues) {
        issueCodes.set(code, (issueCodes.get(code) ?? 0) + 1);
        if (blocked) {
          blockedIssueCodes.set(code, (blockedIssueCodes.get(code) ?? 0) + 1);
        } else if (item.status === 'partial') degradedIssueCodes.set(code, (degradedIssueCodes.get(code) ?? 0) + 1);
      }
      for (const category of new Set(item.droppedFields.map(droppedFieldCategory))) {
        droppedFieldCategories.set(category, (droppedFieldCategories.get(category) ?? 0) + 1);
      }
    }
    const percentage = (count: number) => nodes.length ? Math.round(count * 1000 / nodes.length) / 10 : null;
    return { format, evaluatedNodes: nodes.length, ...counts,
      losslessPercent: percentage(counts.lossless), partialPercent: percentage(counts.partial),
      unsupportedPercent: percentage(counts.unsupported), coverageBand: coverageBand(counts.lossless, counts.partial, counts.unsupported),
      issueNodes, missingCredentialNodes, multipleMissingCredentialNodes, readyNodes, degradedNodes, blockedNodes, blockedCauses,
      codeCounts: sortedCounts(codes), issueCounts: sortedCounts(issueCodes),
      blockedIssueCounts: sortedCounts(blockedIssueCodes), degradedIssueCounts: sortedCounts(degradedIssueCodes),
      singleBlockedIssueCounts: sortedCounts(singleBlockedIssueCodes), multipleBlockedIssueNodes,
      droppedFieldCategories: [...droppedFieldCategories].sort(([left], [right]) => compareText(left, right))
        .map(([category, count]) => ({ category, count })) };
  });
  const formatReadinessComparisons = selected.length === 1 ? [] : compareFormatReadiness(selected.map((format, index) => ({ format,
    ready: new Map(nodes.map((node, nodeIndex) => [String(nodeIndex), !hasExportIssue(node.diagnostics[index])])) })));
  const fallbackRecommendations = recommendExportFallbacks(selected.map((format, index) => ({ format,
    ready: new Map(nodes.map((node, nodeIndex) => [String(nodeIndex), !hasExportIssue(node.diagnostics[index])])) })));
  return { version: 1, scope: 'bounded_export_compatibility_preview', formats: selected, nodes, summary,
    formatReadinessComparisons, fallbackRecommendations, byFormat };
}
