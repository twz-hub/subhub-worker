import type { Env } from './types';
import { loadVerifiedBackup, previewBackupRestore } from './backups';
import { validateMetadataBackup } from './metadata-backup';
import { PublicError } from './util';

export type BackupComparisonFormat = 'json' | 'ndjson' | 'csv';

const BACKUP_NAME = /^subhub-[\w-]{1,128}\.json$/;
const COMPARISON_FIELDS = ['left', 'right'] as const;
const FORMAT_FIELDS = ['format'] as const;
type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function canonical(value: unknown, depth = 0): string {
  if (depth > 80) throw new PublicError('备份比较数据嵌套过深');
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) {
    const values = value.map(item => canonical(item, depth + 1));
    values.sort();
    return '[' + values.join(',') + ']';
  }
  const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item, depth + 1));
  return '{' + entries.join(',') + '}';
}

function validBackupName(value: unknown): value is string {
  return typeof value === 'string' && BACKUP_NAME.test(value);
}

export function parseBackupComparisonRequest(input: unknown): { left: string; right: string } {
  if (!isRecord(input) || Object.keys(input).length !== COMPARISON_FIELDS.length ||
      Object.keys(input).some(key => !COMPARISON_FIELDS.includes(key as typeof COMPARISON_FIELDS[number])) ||
      !validBackupName(input.left) || !validBackupName(input.right) || input.left === input.right) {
    throw new PublicError('备份比较参数无效');
  }
  return { left: input.left, right: input.right };
}

export function parseBackupComparisonFormat(params: URLSearchParams): BackupComparisonFormat | null {
  let invalid = false;
  params.forEach((_value, key) => { if (!FORMAT_FIELDS.includes(key as typeof FORMAT_FIELDS[number])) invalid = true; });
  if (invalid) throw new PublicError('备份比较格式参数无效');
  if (!params.has('format')) return null;
  const values = params.getAll('format');
  if (values.length !== 1 || !['json', 'ndjson', 'csv'].includes(values[0])) throw new PublicError('备份比较格式参数无效');
  return values[0] as BackupComparisonFormat;
}

interface CollectionDiff {
  leftCount: number;
  rightCount: number;
  leftUnique: number;
  rightUnique: number;
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  duplicates: { left: number; right: number };
}

function identity(row: RecordValue, kind: 'node' | 'subscription' | 'token'): string {
  if (kind === 'node' && typeof row.fingerprint === 'string' && /^[a-f\d]{64}$/i.test(row.fingerprint)) {
    return 'fingerprint:' + row.fingerprint.toLowerCase();
  }
  if (typeof row.id === 'string' && /^[\w-]{1,128}$/.test(row.id)) return 'id:' + row.id;
  if (kind === 'subscription' && typeof row.url === 'string') return 'url:' + row.url;
  if (kind === 'token' && typeof row.token === 'string') return 'token:' + row.token;
  return 'record:' + canonical(row);
}

function collect(rows: unknown[], kind: 'node' | 'subscription' | 'token') {
  const values = new Map<string, string>();
  let duplicates = 0;
  for (const row of rows) {
    if (!isRecord(row)) throw new PublicError('备份比较记录格式无效');
    const key = identity(row, kind), value = canonical(row);
    const previous = values.get(key);
    if (previous !== undefined) {
      duplicates++;
      if (value < previous) values.set(key, value);
    } else values.set(key, value);
  }
  return { values, duplicates };
}

function compareRows(leftRows: unknown[], rightRows: unknown[], kind: 'node' | 'subscription' | 'token'): CollectionDiff {
  const left = collect(leftRows, kind), right = collect(rightRows, kind);
  let added = 0, removed = 0, changed = 0, unchanged = 0;
  for (const [key, value] of left.values) {
    if (!right.values.has(key)) removed++;
    else if (right.values.get(key) === value) unchanged++;
    else changed++;
  }
  for (const key of right.values.keys()) if (!left.values.has(key)) added++;
  return { leftCount: leftRows.length, rightCount: rightRows.length, leftUnique: left.values.size,
    rightUnique: right.values.size, added, removed, changed, unchanged,
    duplicates: { left: left.duplicates, right: right.duplicates } };
}

function compareEntries(leftValue: RecordValue, rightValue: RecordValue): CollectionDiff {
  const leftRows = Object.entries(leftValue).map(([key, value]) => ({ key, value }));
  const rightRows = Object.entries(rightValue).map(([key, value]) => ({ key, value }));
  const left = new Map(leftRows.map(row => [row.key, canonical(row.value)]));
  const right = new Map(rightRows.map(row => [row.key, canonical(row.value)]));
  let added = 0, removed = 0, changed = 0, unchanged = 0;
  for (const [key, value] of left) {
    if (!right.has(key)) removed++;
    else if (right.get(key) === value) unchanged++;
    else changed++;
  }
  for (const key of right.keys()) if (!left.has(key)) added++;
  return { leftCount: leftRows.length, rightCount: rightRows.length, leftUnique: left.size,
    rightUnique: right.size, added, removed, changed, unchanged, duplicates: { left: 0, right: 0 } };
}

function compareProbeRows(leftRows: unknown[], rightRows: unknown[]): CollectionDiff {
  const key = (row: unknown) => {
    if (!isRecord(row) || typeof row.nodeId !== 'string' || typeof row.region !== 'string' ||
        !Number.isSafeInteger(row.observedAt)) throw new PublicError('备份元数据观测记录无效');
    return `${row.nodeId}\u0000${row.region}\u0000${row.observedAt}`;
  };
  const collectProbes = (rows: unknown[]) => {
    const values = new Map<string, string>();
    let duplicates = 0;
    for (const row of rows) {
      const identity = key(row), value = canonical(row), previous = values.get(identity);
      if (previous !== undefined) {
        duplicates++;
        if (value < previous) values.set(identity, value);
      } else values.set(identity, value);
    }
    return { values, duplicates };
  };
  const left = collectProbes(leftRows), right = collectProbes(rightRows);
  let added = 0, removed = 0, changed = 0, unchanged = 0;
  for (const [identity, value] of left.values) {
    if (!right.values.has(identity)) removed++;
    else if (right.values.get(identity) === value) unchanged++;
    else changed++;
  }
  for (const identity of right.values.keys()) if (!left.values.has(identity)) added++;
  return { leftCount: leftRows.length, rightCount: rightRows.length, leftUnique: left.values.size,
    rightUnique: right.values.size, added, removed, changed, unchanged,
    duplicates: { left: left.duplicates, right: right.duplicates } };
}

function rows(payload: RecordValue, key: string): unknown[] {
  const value = payload[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new PublicError('备份比较记录列表无效');
  return value;
}

function metadataComparison(leftPayload: RecordValue, rightPayload: RecordValue) {
  const left = leftPayload.metadata === undefined ? null : validateMetadataBackup(leftPayload.metadata);
  const right = rightPayload.metadata === undefined ? null : validateMetadataBackup(rightPayload.metadata);
  const leftLabels = left?.sourceLabels.entries ?? {};
  const rightLabels = right?.sourceLabels.entries ?? {};
  const leftProbes = left?.regionalProbes.observations ?? [];
  const rightProbes = right?.regionalProbes.observations ?? [];
  const labels = compareEntries(leftLabels, rightLabels);
  const probes = compareProbeRows(leftProbes, rightProbes);
  return { leftPresent: left !== null, rightPresent: right !== null,
    versionChanged: left?.version !== right?.version, sourceLabels: labels, regionalProbes: probes };
}

function impactSummary(preview: Awaited<ReturnType<typeof previewBackupRestore>>) {
  return { restoredNodes: preview.impact.restored_nodes, skippedBad: preview.impact.skipped_bad,
    mergedDuplicateNodes: preview.impact.merged_duplicate_nodes,
    missingNodeReferences: preview.impact.subscription_node_references?.missing_nodes ?? null,
    reviewReasons: preview.reviewReasons.length };
}

async function loadComparisonBackup(env: Env, name: string) {
  const row = await env.DB.prepare('SELECT name,size,created FROM backups WHERE name=?').bind(name)
    .first<{ name: string; size: number; created: string }>();
  if (!row) return null;
  try {
    const backup = await loadVerifiedBackup(env, name);
    if (!backup) return null;
    const preview = await previewBackupRestore(backup.payload);
    return { name, created: typeof row.created === 'string' ? row.created : '', size: backup.size,
      integrity: backup.integrity, chunkIntegrity: backup.chunkIntegrity, contentSha256: backup.contentSha256,
      payload: backup.payload as RecordValue, impact: impactSummary(preview) };
  } catch (error) {
    if (!(error instanceof PublicError)) throw error;
    throw new PublicError('备份比较完整性校验失败，请重新选择有效恢复点');
  }
}

export async function compareBackups(env: Env, leftName: string, rightName: string) {
  if (!validBackupName(leftName) || !validBackupName(rightName) || leftName === rightName) {
    throw new PublicError('备份比较参数无效');
  }
  const left = await loadComparisonBackup(env, leftName);
  const right = await loadComparisonBackup(env, rightName);
  if (!left || !right) return null;
  const nodes = compareRows(rows(left.payload, 'nodes'), rows(right.payload, 'nodes'), 'node');
  const subscriptions = compareRows(rows(left.payload, 'subs'), rows(right.payload, 'subs'), 'subscription');
  const tokens = compareRows(rows(left.payload, 'tokens'), rows(right.payload, 'tokens'), 'token');
  const leftSettings = isRecord(left.payload.settings) ? left.payload.settings : {};
  const rightSettings = isRecord(right.payload.settings) ? right.payload.settings : {};
  const settings = compareEntries(leftSettings, rightSettings);
  const metadata = metadataComparison(left.payload, right.payload);
  return {
    version: 1, dryRun: true, mutationsPerformed: false, scope: 'backup_recovery_point_comparison',
    privacy: { payloadIncluded: false, nodeIdentityIncluded: false, subscriptionUrlsIncluded: false,
      tokenValuesIncluded: false, metadataValuesIncluded: false },
    left: { name: left.name, created: left.created, size: left.size, integrity: left.integrity,
      chunkIntegrity: left.chunkIntegrity, contentSha256: left.contentSha256, validation: left.impact },
    right: { name: right.name, created: right.created, size: right.size, integrity: right.integrity,
      chunkIntegrity: right.chunkIntegrity, contentSha256: right.contentSha256, validation: right.impact },
    identicalContent: left.contentSha256 === right.contentSha256,
    changes: { nodes, subscriptions, tokens, settings, metadata },
  };
}

function csvCell(value: unknown): string {
  const text = value == null ? '' : String(value);
  const safe = /^[=+\-@]/.test(text) ? "'" + text : text;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

function csvRow(values: unknown[]): string { return values.map(csvCell).join(','); }

export function exportBackupComparison(report: Awaited<ReturnType<typeof compareBackups>>, format: BackupComparisonFormat) {
  if (!report) throw new PublicError('备份不存在');
  if (format === 'json') return { format, filename: 'subhub-backup-comparison.json', contentType: 'application/json', text: JSON.stringify(report) };
  if (format === 'ndjson') return { format, filename: 'subhub-backup-comparison.ndjson', contentType: 'application/x-ndjson',
    text: JSON.stringify({ type: 'backup-comparison', ...report }) + '\n' };
  const header = ['section', 'left_count', 'right_count', 'added', 'removed', 'changed', 'unchanged', 'duplicates_left', 'duplicates_right'];
  const rowsOut: string[] = [csvRow(header)];
  const add = (section: string, diff: CollectionDiff) => rowsOut.push(csvRow([section, diff.leftCount, diff.rightCount, diff.added,
    diff.removed, diff.changed, diff.unchanged, diff.duplicates.left, diff.duplicates.right]));
  add('nodes', report.changes.nodes); add('subscriptions', report.changes.subscriptions); add('tokens', report.changes.tokens);
  add('settings', report.changes.settings); add('metadata.sourceLabels', report.changes.metadata.sourceLabels);
  add('metadata.regionalProbes', report.changes.metadata.regionalProbes);
  return { format, filename: 'subhub-backup-comparison.csv', contentType: 'text/csv', text: rowsOut.join('\r\n') + '\r\n' };
}
