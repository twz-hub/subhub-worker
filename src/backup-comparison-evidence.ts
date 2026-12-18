import { PublicError, sha256, textEncoder } from './util';
import { BACKUP_MAX_BODY } from './backup-format';

export type BackupComparisonEvidenceFormat = 'json' | 'ndjson' | 'csv';
export type BackupComparisonEvidenceAnomaly =
  | 'change_spike'
  | 'size_drift'
  | 'integrity_legacy'
  | 'empty_history';

export interface BackupComparisonEvidenceDiff {
  leftCount: number;
  rightCount: number;
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  duplicates: number;
}

export interface BackupComparisonEvidenceSide {
  bytes: number;
  contentSha256: string;
  integrity: 'sha256' | 'legacy-size';
  chunkIntegrity: 'sha256' | 'legacy';
}

export interface BackupComparisonEvidenceSummary {
  left: BackupComparisonEvidenceSide;
  right: BackupComparisonEvidenceSide;
  identicalContent: boolean;
  sections: {
    nodes: BackupComparisonEvidenceDiff;
    subscriptions: BackupComparisonEvidenceDiff;
    tokens: BackupComparisonEvidenceDiff;
    settings: BackupComparisonEvidenceDiff;
    metadata: BackupComparisonEvidenceDiff;
  };
  totals: {
    added: number;
    removed: number;
    changed: number;
    unchanged: number;
    duplicates: number;
  };
  integrityFailures: number;
}

export interface BackupComparisonEvidenceTrend {
  priorSequence: number | null;
  addedDelta: number | null;
  removedDelta: number | null;
  changedDelta: number | null;
  bytesDelta: number | null;
  changeRatio: number | null;
}

export interface BackupComparisonEvidenceEntry {
  sequence: number;
  at: number;
  summary: BackupComparisonEvidenceSummary;
  trend: BackupComparisonEvidenceTrend;
  anomalies: BackupComparisonEvidenceAnomaly[];
}

export interface BackupComparisonEvidenceState {
  schema: 'subhub.backup-comparison-evidence.v1';
  version: 1;
  revision: number;
  entries: BackupComparisonEvidenceEntry[];
}

export interface BackupComparisonEvidencePlan {
  schema: BackupComparisonEvidenceState['schema'];
  version: 1;
  operation: 'backup_comparison_evidence_append_v1';
  expectedRevision: number;
  entry: BackupComparisonEvidenceEntry;
  fingerprint: string;
}

export interface BackupComparisonEvidenceApplyCommand {
  action: 'apply';
  confirmed: true;
  expectedRevision: number;
  fingerprint: string;
  entry: BackupComparisonEvidenceEntry;
}

export interface BackupComparisonEvidenceQuery {
  limit: number;
  before?: number;
  compareSequence?: number;
}

export interface BackupComparisonEvidenceView {
  schema: BackupComparisonEvidenceState['schema'];
  version: 1;
  generatedAt: number;
  sequence: number;
  partial: boolean;
  total: number;
  rows: BackupComparisonEvidenceEntry[];
  nextBefore: number | null;
  comparison: {
    sequence: number;
    current: BackupComparisonEvidenceEntry;
    prior: BackupComparisonEvidenceEntry | null;
  } | null;
}

export const BACKUP_COMPARISON_EVIDENCE_LIMITS = Object.freeze({
  entries: 128,
  bytes: 96 * 1024,
  pageSize: 50,
  outputBytes: 256 * 1024,
});

const schema = 'subhub.backup-comparison-evidence.v1' as const;
const maxTimestamp = 8_640_000_000_000_000;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const anomalySet = new Set<BackupComparisonEvidenceAnomaly>([
  'change_spike', 'size_drift', 'integrity_legacy', 'empty_history',
]);
const formatSet = new Set<BackupComparisonEvidenceFormat>(['json', 'ndjson', 'csv']);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isSafeInteger = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const isTimestamp = (value: unknown): value is number => isSafeInteger(value, 0, maxTimestamp);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) => {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every(key => keys.includes(key));
};

function encodedSize(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? Number.POSITIVE_INFINITY : textEncoder.encode(text).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function emptyState(): BackupComparisonEvidenceState {
  return { schema, version: 1, revision: 0, entries: [] };
}

function validSide(value: unknown): value is BackupComparisonEvidenceSide {
  return isRecord(value) && exactKeys(value, ['bytes', 'contentSha256', 'integrity', 'chunkIntegrity']) &&
    isSafeInteger(value.bytes, 1) && value.bytes <= BACKUP_MAX_BODY &&
    typeof value.contentSha256 === 'string' && sha256Pattern.test(value.contentSha256) &&
    (value.integrity === 'sha256' || value.integrity === 'legacy-size') &&
    (value.chunkIntegrity === 'sha256' || value.chunkIntegrity === 'legacy');
}

function validDiff(value: unknown): value is BackupComparisonEvidenceDiff {
  return isRecord(value) && exactKeys(value, ['leftCount', 'rightCount', 'added', 'removed', 'changed', 'unchanged', 'duplicates']) &&
    isSafeInteger(value.leftCount) && isSafeInteger(value.rightCount) &&
    isSafeInteger(value.added) && isSafeInteger(value.removed) && isSafeInteger(value.changed) &&
    isSafeInteger(value.unchanged) && isSafeInteger(value.duplicates) &&
    value.added <= value.rightCount && value.removed <= value.leftCount && value.changed <= Math.min(value.leftCount, value.rightCount) &&
    value.unchanged <= Math.min(value.leftCount, value.rightCount) && value.duplicates <= value.leftCount + value.rightCount;
}

function validSummary(value: unknown): value is BackupComparisonEvidenceSummary {
  if (!isRecord(value) || !exactKeys(value, ['left', 'right', 'identicalContent', 'sections', 'totals', 'integrityFailures']) ||
      !validSide(value.left) || !validSide(value.right) || typeof value.identicalContent !== 'boolean' ||
      !isRecord(value.sections) || !exactKeys(value.sections, ['nodes', 'subscriptions', 'tokens', 'settings', 'metadata']) ||
      !validDiff(value.sections.nodes) || !validDiff(value.sections.subscriptions) || !validDiff(value.sections.tokens) ||
      !validDiff(value.sections.settings) || !validDiff(value.sections.metadata) || !isRecord(value.totals) ||
      !exactKeys(value.totals, ['added', 'removed', 'changed', 'unchanged', 'duplicates']) ||
      !isSafeInteger(value.totals.added) || !isSafeInteger(value.totals.removed) || !isSafeInteger(value.totals.changed) ||
      !isSafeInteger(value.totals.unchanged) || !isSafeInteger(value.totals.duplicates) ||
      !isSafeInteger(value.integrityFailures, 0, 2)) return false;
  if (value.identicalContent !== (value.left.contentSha256 === value.right.contentSha256)) return false;
  const sections: BackupComparisonEvidenceDiff[] = [value.sections.nodes, value.sections.subscriptions,
    value.sections.tokens, value.sections.settings, value.sections.metadata];
  const totals = ['added', 'removed', 'changed', 'unchanged', 'duplicates'] as const;
  for (const key of totals) if (value.totals[key] !== sections.reduce((sum, section) => sum + section[key], 0)) return false;
  const integrityFailures = Number(value.left.integrity !== 'sha256' || value.left.chunkIntegrity !== 'sha256') +
    Number(value.right.integrity !== 'sha256' || value.right.chunkIntegrity !== 'sha256');
  if (value.integrityFailures !== integrityFailures) return false;
  return true;
}

function validTrend(value: unknown): value is BackupComparisonEvidenceTrend {
  return isRecord(value) && exactKeys(value, ['priorSequence', 'addedDelta', 'removedDelta', 'changedDelta', 'bytesDelta', 'changeRatio']) &&
    (value.priorSequence === null || isSafeInteger(value.priorSequence, 1)) &&
    (value.addedDelta === null || Number.isSafeInteger(value.addedDelta)) &&
    (value.removedDelta === null || Number.isSafeInteger(value.removedDelta)) &&
    (value.changedDelta === null || Number.isSafeInteger(value.changedDelta)) &&
    (value.bytesDelta === null || Number.isSafeInteger(value.bytesDelta)) &&
    (value.changeRatio === null || typeof value.changeRatio === 'number' && Number.isFinite(value.changeRatio) && value.changeRatio >= 0 && value.changeRatio <= 1_000_000);
}

function sameTrend(left: BackupComparisonEvidenceTrend, right: BackupComparisonEvidenceTrend): boolean {
  return left.priorSequence === right.priorSequence && left.addedDelta === right.addedDelta &&
    left.removedDelta === right.removedDelta && left.changedDelta === right.changedDelta &&
    left.bytesDelta === right.bytesDelta && left.changeRatio === right.changeRatio;
}

function inferredPrior(summary: BackupComparisonEvidenceSummary, trend: BackupComparisonEvidenceTrend,
  sequence: number): BackupComparisonEvidenceEntry | null {
  if (sequence <= 1 || trend.priorSequence !== sequence - 1 || trend.addedDelta === null ||
      trend.removedDelta === null || trend.changedDelta === null || trend.bytesDelta === null) return null;
  const added = summary.totals.added - trend.addedDelta;
  const removed = summary.totals.removed - trend.removedDelta;
  const changed = summary.totals.changed - trend.changedDelta;
  const signedBytes = (summary.right.bytes - summary.left.bytes) - trend.bytesDelta;
  if (![added, removed, changed, signedBytes].every(Number.isSafeInteger) || added < 0 || removed < 0 || changed < 0 ||
      Math.abs(signedBytes) >= BACKUP_MAX_BODY) return null;
  const leftBytes = signedBytes < 0 ? 1 - signedBytes : 1;
  const rightBytes = signedBytes < 0 ? 1 : 1 + signedBytes;
  return { sequence: sequence - 1, at: 0,
    summary: { ...summary, left: { ...summary.left, bytes: leftBytes }, right: { ...summary.right, bytes: rightBytes },
      totals: { ...summary.totals, added, removed, changed } },
    trend: { priorSequence: null, addedDelta: null, removedDelta: null, changedDelta: null, bytesDelta: null, changeRatio: null },
    anomalies: [] };
}

function validEntry(value: unknown, nowMs: number, expectedSequence?: number,
  prior: BackupComparisonEvidenceEntry | null = null): value is BackupComparisonEvidenceEntry {
  if (!isRecord(value) || !exactKeys(value, ['sequence', 'at', 'summary', 'trend', 'anomalies']) ||
      !isSafeInteger(value.sequence, 1) || expectedSequence !== undefined && value.sequence !== expectedSequence ||
      prior !== null && value.sequence !== prior.sequence + 1 || !isTimestamp(value.at) || value.at > nowMs ||
      !validSummary(value.summary) || !validTrend(value.trend) || !Array.isArray(value.anomalies) ||
      value.anomalies.some(code => !anomalySet.has(code as BackupComparisonEvidenceAnomaly)) ||
      new Set(value.anomalies).size !== value.anomalies.length) return false;
  const entry = value as unknown as BackupComparisonEvidenceEntry;
  if (entry.trend.priorSequence !== (entry.sequence === 1 ? null : entry.sequence - 1)) return false;
  const previous = prior ?? inferredPrior(entry.summary, entry.trend, entry.sequence);
  if (entry.sequence > 1 && !previous) return false;
  const evaluated = evaluateBackupComparisonEvidence(entry.summary, previous);
  return sameTrend(entry.trend, evaluated.trend) && entry.anomalies.length === evaluated.anomalies.length &&
    entry.anomalies.every((code, index) => code === evaluated.anomalies[index]);
}

export function readBackupComparisonEvidence(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: emptyState(), degraded: true });
  if (!isTimestamp(nowMs)) return fail();
  if (input === undefined) return { state: emptyState(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, ['schema', 'version', 'revision', 'entries']) || input.schema !== schema ||
      input.version !== 1 || !isSafeInteger(input.revision) || !Array.isArray(input.entries) ||
      input.entries.length > BACKUP_COMPARISON_EVIDENCE_LIMITS.entries || encodedSize(input) > BACKUP_COMPARISON_EVIDENCE_LIMITS.bytes) return fail();
  let previous: BackupComparisonEvidenceEntry | null = null;
  for (const [index, entry] of input.entries.entries()) {
    const expectedSequence = index === 0 && isRecord(entry) && isSafeInteger(entry.sequence, 1)
      ? entry.sequence : previous ? previous.sequence + 1 : undefined;
    if (!validEntry(entry, nowMs, expectedSequence, previous) || entry.sequence > input.revision) return fail();
    previous = entry;
  }
  const sequence = previous?.sequence ?? 0;
  if (sequence !== input.revision || input.revision === 0 && input.entries.length > 0) return fail();
  return { state: structuredClone(input) as unknown as BackupComparisonEvidenceState, degraded: false };
}

function diffFromReport(value: unknown): BackupComparisonEvidenceDiff {
  if (!isRecord(value) || !isSafeInteger(value.leftCount) || !isSafeInteger(value.rightCount) ||
      !isSafeInteger(value.added) || !isSafeInteger(value.removed) || !isSafeInteger(value.changed) ||
      !isSafeInteger(value.unchanged) || !isRecord(value.duplicates) ||
      !isSafeInteger(value.duplicates.left) || !isSafeInteger(value.duplicates.right)) {
    throw new PublicError('备份比较证据摘要无效');
  }
  return { leftCount: value.leftCount, rightCount: value.rightCount, added: value.added, removed: value.removed,
    changed: value.changed, unchanged: value.unchanged, duplicates: value.duplicates.left + value.duplicates.right };
}

function sideFromReport(value: unknown): BackupComparisonEvidenceSide {
  if (!isRecord(value) || !isSafeInteger(value.size, 1) || value.size > BACKUP_MAX_BODY ||
      typeof value.contentSha256 !== 'string' || !sha256Pattern.test(value.contentSha256) ||
      (value.integrity !== 'sha256' && value.integrity !== 'legacy-size') ||
      (value.chunkIntegrity !== 'sha256' && value.chunkIntegrity !== 'legacy')) {
    throw new PublicError('备份比较证据完整性摘要无效');
  }
  return { bytes: value.size, contentSha256: value.contentSha256, integrity: value.integrity,
    chunkIntegrity: value.chunkIntegrity };
}

export function summarizeBackupComparisonReport(report: unknown): BackupComparisonEvidenceSummary {
  if (!isRecord(report) || report.version !== 1 || report.dryRun !== true || report.mutationsPerformed !== false ||
      report.scope !== 'backup_recovery_point_comparison' || !isRecord(report.left) || !isRecord(report.right) ||
      !isRecord(report.changes)) throw new PublicError('备份比较证据报告无效');
  const left = sideFromReport(report.left), right = sideFromReport(report.right);
  if (typeof report.identicalContent !== 'boolean' || report.identicalContent !== (left.contentSha256 === right.contentSha256) ||
      !isRecord(report.changes.metadata) || !isRecord(report.changes.nodes) || !isRecord(report.changes.subscriptions) ||
      !isRecord(report.changes.tokens) || !isRecord(report.changes.settings) || !isRecord(report.changes.metadata.sourceLabels) ||
      !isRecord(report.changes.metadata.regionalProbes)) throw new PublicError('备份比较证据差异无效');
  const mergeDiffs = (leftDiff: BackupComparisonEvidenceDiff, rightDiff: BackupComparisonEvidenceDiff): BackupComparisonEvidenceDiff => ({
    leftCount: leftDiff.leftCount + rightDiff.leftCount,
    rightCount: leftDiff.rightCount + rightDiff.rightCount,
    added: leftDiff.added + rightDiff.added,
    removed: leftDiff.removed + rightDiff.removed,
    changed: leftDiff.changed + rightDiff.changed,
    unchanged: leftDiff.unchanged + rightDiff.unchanged,
    duplicates: leftDiff.duplicates + rightDiff.duplicates,
  });
  const sections = {
    nodes: diffFromReport(report.changes.nodes),
    subscriptions: diffFromReport(report.changes.subscriptions),
    tokens: diffFromReport(report.changes.tokens),
    settings: diffFromReport(report.changes.settings),
    metadata: mergeDiffs(diffFromReport(report.changes.metadata.sourceLabels),
      diffFromReport(report.changes.metadata.regionalProbes)),
  };
  const all = Object.values(sections);
  const totals = {
    added: all.reduce((sum, item) => sum + item.added, 0),
    removed: all.reduce((sum, item) => sum + item.removed, 0),
    changed: all.reduce((sum, item) => sum + item.changed, 0),
    unchanged: all.reduce((sum, item) => sum + item.unchanged, 0),
    duplicates: all.reduce((sum, item) => sum + item.duplicates, 0),
  };
  const integrityFailures = Number(left.integrity !== 'sha256' || left.chunkIntegrity !== 'sha256') +
    Number(right.integrity !== 'sha256' || right.chunkIntegrity !== 'sha256');
  return { left, right, identicalContent: report.identicalContent, sections, totals, integrityFailures };
}

function trendFor(summary: BackupComparisonEvidenceSummary, prior: BackupComparisonEvidenceEntry | null): BackupComparisonEvidenceTrend {
  if (!prior) return { priorSequence: null, addedDelta: null, removedDelta: null, changedDelta: null, bytesDelta: null, changeRatio: null };
  const previousTotal = prior.summary.totals.added + prior.summary.totals.removed + prior.summary.totals.changed;
  const currentTotal = summary.totals.added + summary.totals.removed + summary.totals.changed;
  return { priorSequence: prior.sequence, addedDelta: summary.totals.added - prior.summary.totals.added,
    removedDelta: summary.totals.removed - prior.summary.totals.removed,
    changedDelta: summary.totals.changed - prior.summary.totals.changed,
    bytesDelta: (summary.right.bytes - summary.left.bytes) - (prior.summary.right.bytes - prior.summary.left.bytes),
    changeRatio: previousTotal === 0 ? currentTotal === 0 ? 0 : currentTotal : currentTotal / previousTotal };
}

export function evaluateBackupComparisonEvidence(summary: BackupComparisonEvidenceSummary,
  prior: BackupComparisonEvidenceEntry | null, options: { spikeMinimum?: number; spikeRatio?: number; sizeRatio?: number } = {}) {
  const spikeMinimum = options.spikeMinimum ?? 5;
  const spikeRatio = options.spikeRatio ?? 1.5;
  const sizeRatio = options.sizeRatio ?? 2;
  if (!Number.isSafeInteger(spikeMinimum) || spikeMinimum < 1 || spikeMinimum > 100_000 ||
      typeof spikeRatio !== 'number' || !Number.isFinite(spikeRatio) || spikeRatio < 1 || spikeRatio > 100 ||
      typeof sizeRatio !== 'number' || !Number.isFinite(sizeRatio) || sizeRatio < 1 || sizeRatio > 100) {
    throw new PublicError('备份比较证据异常阈值无效');
  }
  const trend = trendFor(summary, prior);
  const anomalies: BackupComparisonEvidenceAnomaly[] = [];
  const currentChanges = summary.totals.added + summary.totals.removed + summary.totals.changed;
  if (prior === null && currentChanges === 0) anomalies.push('empty_history');
  if (summary.integrityFailures > 0) anomalies.push('integrity_legacy');
  if (prior && currentChanges >= spikeMinimum && (trend.changeRatio ?? 0) >= spikeRatio) anomalies.push('change_spike');
  const priorBytes = prior ? Math.abs(prior.summary.right.bytes - prior.summary.left.bytes) : 0;
  const currentBytes = Math.abs(summary.right.bytes - summary.left.bytes);
  if (prior && currentBytes >= 1 && currentBytes >= Math.max(1, priorBytes) * sizeRatio) anomalies.push('size_drift');
  return { trend, anomalies };
}

function appendState(state: BackupComparisonEvidenceState, entry: BackupComparisonEvidenceEntry): BackupComparisonEvidenceState {
  const entries = [...state.entries, structuredClone(entry)];
  while (entries.length > BACKUP_COMPARISON_EVIDENCE_LIMITS.entries) entries.shift();
  let next: BackupComparisonEvidenceState = { schema, version: 1, revision: entry.sequence, entries };
  while (encodedSize(next) > BACKUP_COMPARISON_EVIDENCE_LIMITS.bytes && next.entries.length > 1) {
    next = { ...next, entries: next.entries.slice(1) };
  }
  if (encodedSize(next) > BACKUP_COMPARISON_EVIDENCE_LIMITS.bytes) throw new PublicError('备份比较证据历史容量超限，拒绝写入');
  return next;
}

export async function previewBackupComparisonEvidence(input: unknown, report: unknown, nowMs = Date.now()) {
  if (!isTimestamp(nowMs)) throw new PublicError('备份比较证据时刻无效');
  const read = readBackupComparisonEvidence(input, nowMs);
  if (read.degraded) throw new PublicError('备份比较证据状态损坏，拒绝覆盖');
  const summary = summarizeBackupComparisonReport(report);
  const prior = read.state.entries.at(-1) ?? null;
  const evaluated = evaluateBackupComparisonEvidence(summary, prior);
  if (read.state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('备份比较证据序号已达上限');
  const entry: BackupComparisonEvidenceEntry = { sequence: read.state.revision + 1, at: nowMs, summary,
    trend: evaluated.trend, anomalies: evaluated.anomalies };
  const planBase = { schema, version: 1 as const, operation: 'backup_comparison_evidence_append_v1' as const,
    expectedRevision: read.state.revision, entry };
  const fingerprint = await sha256(JSON.stringify(planBase));
  const plan: BackupComparisonEvidencePlan = { ...planBase, fingerprint };
  return { plan, state: appendState(read.state, entry), changed: true };
}

function validCommand(value: unknown): value is BackupComparisonEvidenceApplyCommand {
  return isRecord(value) && exactKeys(value, ['action', 'confirmed', 'expectedRevision', 'fingerprint', 'entry']) &&
    value.action === 'apply' && value.confirmed === true && isSafeInteger(value.expectedRevision) &&
    typeof value.fingerprint === 'string' && sha256Pattern.test(value.fingerprint) &&
    validEntry(value.entry, maxTimestamp, value.expectedRevision + 1);
}

export async function applyBackupComparisonEvidence(input: unknown, commandInput: unknown, nowMs = Date.now()) {
  if (!isTimestamp(nowMs)) throw new PublicError('备份比较证据时刻无效');
  if (!validCommand(commandInput)) throw new PublicError('备份比较证据应用参数无效');
  const command = commandInput;
  const read = readBackupComparisonEvidence(input, nowMs);
  if (read.degraded) throw new PublicError('备份比较证据状态损坏，拒绝覆盖');
  if (read.state.revision !== command.expectedRevision || command.entry.sequence !== read.state.revision + 1) {
    throw new PublicError('备份比较证据版本冲突，请重新预览');
  }
  if (!validEntry(command.entry, nowMs, command.expectedRevision + 1, read.state.entries.at(-1) ?? null)) {
    throw new PublicError('备份比较证据应用参数无效');
  }
  if (command.entry.at > nowMs) throw new PublicError('备份比较证据时刻无效');
  const planBase = { schema, version: 1 as const, operation: 'backup_comparison_evidence_append_v1' as const,
    expectedRevision: command.expectedRevision, entry: command.entry };
  if (await sha256(JSON.stringify(planBase)) !== command.fingerprint) throw new PublicError('备份比较证据预览已变更，请重新预览');
  const state = appendState(read.state, command.entry);
  return { state, changed: true, entry: structuredClone(command.entry) };
}

export function parseBackupComparisonEvidenceQuery(params: URLSearchParams): BackupComparisonEvidenceQuery {
  const allowed = new Set(['limit', 'before', 'compareSequence']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const parse = (value: string | null, required: boolean) => {
    if (value === null) return required ? undefined : null;
    if (!/^[1-9]\d{0,15}$/u.test(value)) return undefined;
    const number = Number(value);
    return isSafeInteger(number, 1) ? number : undefined;
  };
  const limitText = params.get('limit') ?? String(BACKUP_COMPARISON_EVIDENCE_LIMITS.pageSize);
  const limit = /^(?:[1-9]|[1-4]\d|50)$/u.test(limitText) ? Number(limitText) : undefined;
  const before = parse(params.get('before'), false);
  const compareSequence = parse(params.get('compareSequence'), false);
  if (invalid || limit === undefined || before === undefined || compareSequence === undefined) {
    throw new PublicError('备份比较证据查询参数无效');
  }
  return { limit, ...(before === null ? {} : { before }), ...(compareSequence === null ? {} : { compareSequence }) };
}

function sourcePartial(entries: BackupComparisonEvidenceEntry[], revision: number): boolean {
  if (!entries.length) return revision > 0;
  return entries[0]!.sequence > 1 || entries.at(-1)!.sequence < revision ||
    entries.some((entry, index) => index > 0 && entry.sequence !== entries[index - 1]!.sequence + 1);
}

export function queryBackupComparisonEvidence(input: unknown, query: BackupComparisonEvidenceQuery, nowMs = Date.now()): BackupComparisonEvidenceView {
  if (!isTimestamp(nowMs) || !isSafeInteger(query?.limit, 1, BACKUP_COMPARISON_EVIDENCE_LIMITS.pageSize) ||
      query.before !== undefined && !isSafeInteger(query.before, 1) ||
      query.compareSequence !== undefined && !isSafeInteger(query.compareSequence, 1)) throw new PublicError('备份比较证据查询参数无效');
  const read = readBackupComparisonEvidence(input, nowMs);
  if (read.degraded) throw new PublicError('备份比较证据状态损坏，拒绝读取');
  const selected = query.before === undefined ? read.state.entries : read.state.entries.filter(entry => entry.sequence < query.before!);
  const rows = selected.slice(-query.limit).reverse();
  let comparison: BackupComparisonEvidenceView['comparison'] = null;
  if (query.compareSequence !== undefined) {
    const current = read.state.entries.find(entry => entry.sequence === query.compareSequence);
    if (!current) throw new PublicError('备份比较证据序号不存在');
    const prior = read.state.entries.find(entry => entry.sequence === query.compareSequence! - 1) ?? null;
    comparison = { sequence: current.sequence, current: structuredClone(current), prior: prior ? structuredClone(prior) : null };
  }
  const oldest = rows.at(-1)?.sequence;
  return { schema, version: 1, generatedAt: nowMs, sequence: read.state.revision,
    partial: sourcePartial(read.state.entries, read.state.revision), total: selected.length, rows: structuredClone(rows),
    nextBefore: oldest !== undefined && selected.some(entry => entry.sequence < oldest) ? oldest : null, comparison };
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  const safe = /^[=+\-@]/u.test(text) ? `'${text}` : text;
  return /[",\r\n]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
function csvRow(values: unknown[]): string { return values.map(csvCell).join(',') + '\r\n'; }
function outputSize(text: string): number {
  const bytes = textEncoder.encode(text).byteLength;
  if (bytes > BACKUP_COMPARISON_EVIDENCE_LIMITS.outputBytes) throw new PublicError('备份比较证据导出超出大小限制');
  return bytes;
}

export async function exportBackupComparisonEvidence(input: unknown, query: BackupComparisonEvidenceQuery,
  format: BackupComparisonEvidenceFormat, nowMs = Date.now()) {
  if (!formatSet.has(format)) throw new PublicError('备份比较证据导出格式无效');
  const view = queryBackupComparisonEvidence(input, query, nowMs);
  let text: string;
  let contentType: string;
  if (format === 'json') {
    text = JSON.stringify(view, null, 2) + '\n';
    contentType = 'application/json; charset=utf-8';
  } else if (format === 'ndjson') {
    text = [JSON.stringify({ type: 'manifest', schema: view.schema, version: view.version, generatedAt: view.generatedAt,
      sequence: view.sequence, partial: view.partial, total: view.total, nextBefore: view.nextBefore }),
      ...view.rows.map(row => JSON.stringify({ type: 'evidence', ...row })),
      ...(view.comparison ? [JSON.stringify({ type: 'comparison', ...view.comparison })] : [])].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
  } else {
    const columns = ['record_type', 'schema', 'version', 'sequence', 'generated_at', 'partial', 'total', 'entry_sequence',
      'at', 'left_bytes', 'right_bytes', 'added', 'removed', 'changed', 'unchanged', 'duplicates', 'anomalies', 'trend',
      'comparison_sequence', 'comparison'];
    const rows: unknown[][] = [columns, ['manifest', view.schema, view.version, view.sequence, new Date(view.generatedAt).toISOString(),
      view.partial, view.total, null, null, null, null, null, null, null, null, null, null, null, null, null],
      ...view.rows.map(row => ['evidence', view.schema, view.version, view.sequence, new Date(view.generatedAt).toISOString(),
        view.partial, view.total, row.sequence, new Date(row.at).toISOString(), row.summary.left.bytes, row.summary.right.bytes,
        row.summary.totals.added, row.summary.totals.removed, row.summary.totals.changed, row.summary.totals.unchanged,
        row.summary.totals.duplicates, row.anomalies.join('|'), row.trend, null, null]),
      ...(view.comparison ? [['comparison', view.schema, view.version, view.sequence, new Date(view.generatedAt).toISOString(),
        view.partial, view.total, null, null, null, null, null, null, null, null, null, null, null, view.comparison.sequence,
        view.comparison]] : [])];
    text = rows.map(csvRow).join('');
    contentType = 'text/csv; charset=utf-8';
  }
  const bytes = outputSize(text);
  return { format, filename: `subhub-backup-comparison-evidence.${format}`, contentType, text, bytes, sha256: await sha256(text),
    sequence: view.sequence };
}
