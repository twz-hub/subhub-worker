import { diagnoseExportCompatibility, EXPORT_COMPATIBILITY_FORMATS, type ExportCompatibilityFormat } from './export-compatibility-v2';
import { connectionIdentity, parsePayload } from './parser';
import type { NodeRecord } from './types';
import { PublicError, textEncoder } from './util';

export const EXPORT_VALIDATION_LIMITS = Object.freeze({
  bytes: 2 * 1024 * 1024,
  nodes: 5000,
  expected: 5000,
});

export type ExportValidationExpectedNode = Pick<NodeRecord, 'id' | 'detail'> | {
  id?: string;
  detail: Record<string, unknown>;
};

export interface ExportValidationIssue {
  code: 'FORMAT_MISMATCH' | 'PARSE_ERRORS' | 'EMPTY_EXPORT' | 'EXPECTED_MISSING' | 'UNEXPECTED_NODE' |
    'DUPLICATE_CONNECTION' | 'COMPATIBILITY_BLOCKED' | 'COMPATIBILITY_LOSSY';
  count: number;
}

export interface ExportValidationResult {
  version: 1;
  scope: 'export_text_validation';
  format: ExportCompatibilityFormat;
  parsedKind: string;
  valid: boolean;
  bytes: number;
  nodeCount: number;
  expectedCount: number | null;
  matchedCount: number | null;
  missingCount: number | null;
  unexpectedCount: number | null;
  duplicateConnectionCount: number;
  compatibility: {
    lossless: number;
    partial: number;
    unsupported: number;
    issueCodes: Array<{ code: string; count: number }>;
  };
  issues: ExportValidationIssue[];
}

const validFormats = new Set<ExportCompatibilityFormat>(EXPORT_COMPATIBILITY_FORMATS);
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function invalid() {
  return new PublicError('导出校验参数无效');
}

function identityKey(detail: Record<string, unknown>): string {
  return JSON.stringify(connectionIdentity(detail));
}

function countKeys(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function sortedCounts(values: Map<string, number>) {
  return [...values.entries()].sort(([left], [right]) => left.localeCompare(right))
    .map(([code, count]) => ({ code, count }));
}

function expectedDetails(expected: unknown): Record<string, unknown>[] {
  if (!Array.isArray(expected) || expected.length > EXPORT_VALIDATION_LIMITS.expected) throw invalid();
  return expected.map(item => {
    if (!record(item) || !record(item.detail)) throw invalid();
    if (item.id !== undefined && !validId(item.id)) throw invalid();
    return item.detail;
  });
}

function expectedFormatKind(format: ExportCompatibilityFormat): string[] {
  if (format === 'clash' || format === 'mihomo') return ['clash', 'clash-base64'];
  return [format];
}

export function validateExportText(text: unknown, format: ExportCompatibilityFormat,
  expected?: unknown): ExportValidationResult {
  if (!validFormats.has(format) || typeof text !== 'string') throw invalid();
  const bytes = textEncoder.encode(text).byteLength;
  if (!bytes) throw new PublicError('导出正文为空');
  if (bytes > EXPORT_VALIDATION_LIMITS.bytes) throw new PublicError('导出正文超过校验上限');
  const expectedRows = expected === undefined ? null : expectedDetails(expected);
  let parsed: ReturnType<typeof parsePayload>;
  try {
    parsed = parsePayload(text);
  } catch (error) {
    if (error instanceof PublicError) throw error;
    throw new PublicError('导出正文无法解析');
  }
  const issues: ExportValidationIssue[] = [];
  const add = (code: ExportValidationIssue['code'], count: number) => { if (count > 0) issues.push({ code, count }); };
  if (!expectedFormatKind(format).includes(parsed.kind)) add('FORMAT_MISMATCH', 1);
  if (parsed.errors.length) add('PARSE_ERRORS', parsed.errors.length);
  if (!parsed.nodes.length) add('EMPTY_EXPORT', 1);
  if (parsed.nodes.length > EXPORT_VALIDATION_LIMITS.nodes) throw new PublicError('导出节点数超过校验上限');

  const issueCodes = new Map<string, number>();
  let lossless = 0, partial = 0, unsupported = 0;
  const actualKeys: string[] = [];
  for (const node of parsed.nodes) {
    try {
      actualKeys.push(identityKey(node.detail));
      const diagnostic = diagnoseExportCompatibility({ id: 'validated', detail: node.detail }, format);
      if (diagnostic.status === 'lossless') lossless++;
      else if (diagnostic.status === 'partial') partial++;
      else unsupported++;
      for (const issue of diagnostic.issues) issueCodes.set(issue.code, (issueCodes.get(issue.code) ?? 0) + 1);
    } catch {
      unsupported++;
      issueCodes.set('INVALID_NODE', (issueCodes.get('INVALID_NODE') ?? 0) + 1);
    }
  }
  const actualCounts = countKeys(actualKeys);
  let duplicateConnectionCount = 0;
  for (const count of actualCounts.values()) if (count > 1) duplicateConnectionCount += count - 1;
  add('DUPLICATE_CONNECTION', duplicateConnectionCount);

  let expectedCount: number | null = null, matchedCount: number | null = null;
  let missingCount: number | null = null, unexpectedCount: number | null = null;
  if (expectedRows) {
    expectedCount = expectedRows.length;
    const expectedCounts = countKeys(expectedRows.map(identityKey));
    matchedCount = 0;
    for (const [key, count] of expectedCounts) {
      const matched = Math.min(count, actualCounts.get(key) ?? 0);
      matchedCount += matched;
      if (matched < count) add('EXPECTED_MISSING', count - matched);
    }
    for (const [key, count] of actualCounts) {
      const expectedCountForKey = expectedCounts.get(key) ?? 0;
      if (count > expectedCountForKey) add('UNEXPECTED_NODE', count - expectedCountForKey);
    }
    missingCount = expectedCount - matchedCount;
    unexpectedCount = Math.max(0, actualKeys.length - matchedCount);
  }
  add('COMPATIBILITY_BLOCKED', unsupported);
  add('COMPATIBILITY_LOSSY', partial);
  const valid = !issues.some(issue => ['FORMAT_MISMATCH', 'PARSE_ERRORS', 'EMPTY_EXPORT', 'EXPECTED_MISSING', 'UNEXPECTED_NODE',
    'COMPATIBILITY_BLOCKED'].includes(issue.code));
  return { version: 1, scope: 'export_text_validation', format, parsedKind: parsed.kind, valid, bytes,
    nodeCount: parsed.nodes.length, expectedCount, matchedCount, missingCount, unexpectedCount, duplicateConnectionCount,
    compatibility: { lossless, partial, unsupported, issueCodes: sortedCounts(issueCodes) }, issues };
}
