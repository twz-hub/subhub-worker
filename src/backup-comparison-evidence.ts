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
  chainVersion?: 1;
}

export interface BackupComparisonEvidencePlan {
  schema: BackupComparisonEvidenceState['schema'];
  version: 2;
  operation: 'backup_comparison_evidence_append_v2';
  expectedRevision: number;
  expectedChainRevision: number;
  expectedChainHead: string;
  entry: BackupComparisonEvidenceEntry;
  fingerprint: string;
}

export interface BackupComparisonEvidenceApplyCommand {
  action: 'apply';
  confirmed: true;
  expectedRevision: number;
  expectedChainRevision: number;
  expectedChainHead: string;
  fingerprint: string;
  entry: BackupComparisonEvidenceEntry;
}

export interface BackupComparisonEvidenceChainRecord {
  sequence: number;
  previousDigest: string;
  digest: string;
}

export interface BackupComparisonEvidenceChainState {
  schema: 'subhub.backup-comparison-evidence-chain.v1';
  version: 1;
  revision: number;
  anchorSequence: number;
  anchorDigest: string;
  legacyThrough: number;
  records: BackupComparisonEvidenceChainRecord[];
}

export interface BackupComparisonEvidenceChainHead {
  schema: 'subhub.backup-comparison-evidence-head.v1';
  version: 1;
  revision: number;
  anchorSequence: number;
  anchorDigest: string;
  legacyThrough: number;
  digest: string;
}

export interface BackupComparisonEvidenceIntegrityReport {
  schema: 'subhub.backup-comparison-evidence-integrity-report.v1';
  version: 1;
  verifiedAt: number;
  integrity: 'verified' | 'partial' | 'invalid';
  revision: number | null;
  retainedFrom: number | null;
  retainedThrough: number | null;
  retainedEntries: number;
  verifiedEntries: number;
  legacyThrough: number;
  partial: boolean;
  reasons: string[];
  firstInvalidSequence: number | null;
  expectedHead: string | null;
  computedHead: string | null;
  proof: BackupComparisonEvidenceChainRecord[];
}

export interface BackupComparisonEvidenceAttestation {
  schema: 'subhub.backup-comparison-evidence-attestation.v1';
  version: 1;
  snapshotAt: number;
  evidence: BackupComparisonEvidenceState;
  seal: {
    chain: BackupComparisonEvidenceChainState;
    head: BackupComparisonEvidenceChainHead;
    marker: { schema: 'subhub.backup-comparison-evidence-chain-marker.v1'; version: 1 };
  };
  snapshotSha256: string;
  signature?: BackupComparisonEvidenceAttestationSignature;
}

export interface BackupComparisonEvidenceAttestationSignature {
  schema: 'subhub.backup-comparison-evidence-attestation-signature.v1';
  version: 1;
  algorithm: 'ECDSA-P256-SHA256';
  keyId: string;
  keyFingerprint: string;
  snapshotSha256: string;
  chainHead: string;
  revision: number;
  signature: string;
}

export interface BackupComparisonEvidenceSigningKeyManifest {
  schema: 'subhub.backup-comparison-evidence-signing-keys.v1';
  version: 1;
  generatedAt: number;
  algorithm: 'ECDSA-P256-SHA256';
  keys: Array<{ id: string; publicKeySpki: string; fingerprint: string; disposition: 'current' | 'grace' }>;
}

export interface BackupComparisonEvidenceAttestationVerification extends Omit<BackupComparisonEvidenceIntegrityReport, 'schema'> {
  schema: 'subhub.backup-comparison-evidence-attestation-verification.v1';
  snapshotAt: number | null;
  snapshotSha256: string | null;
  authenticity: 'verified' | 'unsigned_legacy' | 'unknown_key' | 'invalid';
  signerKeyId: string | null;
  signerKeyDisposition: 'current' | 'grace' | 'unknown' | null;
  signerKeyFingerprint: string | null;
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
  integrity: 'verified' | 'partial' | 'unverified';
  integrityReasons: string[];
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
const chainSchema = 'subhub.backup-comparison-evidence-chain.v1' as const;
const headSchema = 'subhub.backup-comparison-evidence-head.v1' as const;
const markerSchema = 'subhub.backup-comparison-evidence-chain-marker.v1' as const;
const integritySchema = 'subhub.backup-comparison-evidence-integrity-report.v1' as const;
const attestationSchema = 'subhub.backup-comparison-evidence-attestation.v1' as const;
const attestationVerificationSchema = 'subhub.backup-comparison-evidence-attestation-verification.v1' as const;
const maxTimestamp = 8_640_000_000_000_000;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const genesisDigest = '0'.repeat(64);
const chainDomain = 'subhub-backup-comparison-evidence-chain-v1';
const chainRecordLimit = BACKUP_COMPARISON_EVIDENCE_LIMITS.entries;
const chainBytesLimit = 32 * 1024;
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

function canonicalJson(value: unknown, depth = 0): string {
  if (depth > 100) throw new PublicError('备份比较证据验证包嵌套过深');
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new PublicError('备份比较证据验证包无法规范化');
    return encoded;
  }
  if (Array.isArray(value)) return '[' + value.map(item => canonicalJson(item, depth + 1)).join(',') + ']';
  if (!isRecord(value)) throw new PublicError('备份比较证据验证包格式无效');
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key], depth + 1)).join(',') + '}';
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
  if (!isRecord(input) || !(exactKeys(input, ['schema', 'version', 'revision', 'entries']) ||
      exactKeys(input, ['schema', 'version', 'revision', 'entries', 'chainVersion']) && input.chainVersion === 1 &&
        isSafeInteger(input.revision, 1)) || input.schema !== schema ||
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

export interface BackupComparisonEvidenceSealInput {
  chain: unknown;
  head: unknown;
  marker: unknown;
}

interface BackupComparisonEvidenceChainMarker {
  schema: typeof markerSchema;
  version: 1;
}

interface ResolvedEvidenceChain {
  report: BackupComparisonEvidenceIntegrityReport;
  chain: BackupComparisonEvidenceChainState;
  head: BackupComparisonEvidenceChainHead;
  marker: BackupComparisonEvidenceChainMarker;
}

class BackupComparisonEvidenceChainError extends PublicError {
  constructor(readonly reason: string, readonly sequence: number | null = null, readonly expectedHead: string | null = null,
    readonly computedHead: string | null = null) {
    super('备份比较证据链状态损坏，拒绝覆盖');
  }
}

function canonicalEvidenceEntry(entry: BackupComparisonEvidenceEntry): string {
  const side = (value: BackupComparisonEvidenceSide) => ({ bytes: value.bytes, contentSha256: value.contentSha256,
    integrity: value.integrity, chunkIntegrity: value.chunkIntegrity });
  const diff = (value: BackupComparisonEvidenceDiff) => ({ leftCount: value.leftCount, rightCount: value.rightCount,
    added: value.added, removed: value.removed, changed: value.changed, unchanged: value.unchanged,
    duplicates: value.duplicates });
  const sectionNames = ['nodes', 'subscriptions', 'tokens', 'settings', 'metadata'] as const;
  const deltaNames = ['added', 'removed', 'changed', 'unchanged', 'duplicates'] as const;
  return JSON.stringify({ sequence: entry.sequence, at: entry.at, summary: {
    left: side(entry.summary.left), right: side(entry.summary.right), identicalContent: entry.summary.identicalContent,
    sections: Object.fromEntries(sectionNames.map(name => [name, diff(entry.summary.sections[name])])),
    totals: Object.fromEntries(deltaNames.map(name => [name, entry.summary.totals[name]])),
    integrityFailures: entry.summary.integrityFailures,
  }, trend: { priorSequence: entry.trend.priorSequence, addedDelta: entry.trend.addedDelta,
    removedDelta: entry.trend.removedDelta, changedDelta: entry.trend.changedDelta, bytesDelta: entry.trend.bytesDelta,
    changeRatio: entry.trend.changeRatio }, anomalies: [...entry.anomalies] });
}

function emptyEvidenceChain(): BackupComparisonEvidenceChainState {
  return { schema: chainSchema, version: 1, revision: 0, anchorSequence: 0, anchorDigest: genesisDigest,
    legacyThrough: 0, records: [] };
}

function evidenceChainHead(chain: BackupComparisonEvidenceChainState): BackupComparisonEvidenceChainHead {
  return { schema: headSchema, version: 1, revision: chain.revision, anchorSequence: chain.anchorSequence,
    anchorDigest: chain.anchorDigest, legacyThrough: chain.legacyThrough,
    digest: chain.records.at(-1)?.digest ?? chain.anchorDigest };
}

function validChainRecord(value: unknown): value is BackupComparisonEvidenceChainRecord {
  return isRecord(value) && exactKeys(value, ['sequence', 'previousDigest', 'digest']) &&
    isSafeInteger(value.sequence, 1) && typeof value.previousDigest === 'string' && sha256Pattern.test(value.previousDigest) &&
    typeof value.digest === 'string' && sha256Pattern.test(value.digest);
}

function validEvidenceChain(value: unknown): value is BackupComparisonEvidenceChainState {
  return isRecord(value) && exactKeys(value, ['schema', 'version', 'revision', 'anchorSequence', 'anchorDigest', 'legacyThrough', 'records']) &&
    value.schema === chainSchema && value.version === 1 && isSafeInteger(value.revision) &&
    isSafeInteger(value.anchorSequence, 0, value.revision) && typeof value.anchorDigest === 'string' && sha256Pattern.test(value.anchorDigest) &&
    isSafeInteger(value.legacyThrough, 0, value.anchorSequence) && Array.isArray(value.records) &&
    value.records.length <= chainRecordLimit && value.records.every(validChainRecord) &&
    value.records.length === value.revision - value.anchorSequence && encodedSize(value) <= chainBytesLimit;
}

function validEvidenceChainHead(value: unknown): value is BackupComparisonEvidenceChainHead {
  return isRecord(value) && exactKeys(value, ['schema', 'version', 'revision', 'anchorSequence', 'anchorDigest', 'legacyThrough', 'digest']) &&
    value.schema === headSchema && value.version === 1 && isSafeInteger(value.revision) &&
    isSafeInteger(value.anchorSequence, 0, value.revision) && typeof value.anchorDigest === 'string' && sha256Pattern.test(value.anchorDigest) &&
    isSafeInteger(value.legacyThrough, 0, value.anchorSequence) && typeof value.digest === 'string' && sha256Pattern.test(value.digest) &&
    encodedSize(value) <= 2048;
}

function validEvidenceChainMarker(value: unknown): value is BackupComparisonEvidenceChainMarker {
  return isRecord(value) && exactKeys(value, ['schema', 'version']) && value.schema === markerSchema && value.version === 1;
}

function reportBase(nowMs: number, state: BackupComparisonEvidenceState | null, integrity: 'verified' | 'partial' | 'invalid',
  reasons: string[], fields: Partial<BackupComparisonEvidenceIntegrityReport> = {}): BackupComparisonEvidenceIntegrityReport {
  const entries = state?.entries ?? [];
  return { schema: integritySchema, version: 1, verifiedAt: nowMs, integrity, revision: state?.revision ?? null,
    retainedFrom: entries[0]?.sequence ?? null, retainedThrough: entries.at(-1)?.sequence ?? null,
    retainedEntries: entries.length, verifiedEntries: 0, legacyThrough: 0, partial: integrity === 'partial',
    reasons: [...new Set(reasons)].slice(0, 8), firstInvalidSequence: null, expectedHead: null, computedHead: null, proof: [], ...fields };
}

function invalidEvidenceChainReport(nowMs: number, state: BackupComparisonEvidenceState | null, reason: string,
  expectedHead: string | null = null, firstInvalidSequence: number | null = null) {
  return reportBase(nowMs, state, 'invalid', [reason], { expectedHead, firstInvalidSequence });
}

async function resolveEvidenceChain(input: unknown, seal: BackupComparisonEvidenceSealInput | undefined,
  nowMs: number): Promise<ResolvedEvidenceChain> {
  const read = readBackupComparisonEvidence(input, nowMs);
  if (read.degraded) throw new PublicError('备份比较证据状态损坏，拒绝覆盖');
  const state = read.state;
  const storedChain = seal?.chain;
  const storedHead = seal?.head;
  const storedMarker = seal?.marker;
  const absent = storedChain === undefined && storedHead === undefined && storedMarker === undefined;
  let chain: BackupComparisonEvidenceChainState;
  if (absent) {
    if (state.chainVersion === 1) throw new BackupComparisonEvidenceChainError('chain_missing');
    if (state.revision === 0) chain = emptyEvidenceChain();
    else {
      const legacyDigest = await sha256(`${chainDomain}:legacy-anchor\n${state.revision}\n${canonicalJson(state)}`);
      chain = { schema: chainSchema, version: 1, revision: state.revision, anchorSequence: state.revision,
        anchorDigest: legacyDigest, legacyThrough: state.revision, records: [] };
    }
  } else {
    if (state.chainVersion !== 1) throw new BackupComparisonEvidenceChainError('state_chain_marker_missing');
    if (storedChain === undefined || storedHead === undefined || storedMarker === undefined) {
      throw new BackupComparisonEvidenceChainError(storedChain === undefined ? 'chain_missing' :
        storedHead === undefined ? 'head_missing' : 'marker_missing', null,
        validEvidenceChainHead(storedHead) ? storedHead.digest : null);
    }
    if (!validEvidenceChain(storedChain) || !validEvidenceChainHead(storedHead) || !validEvidenceChainMarker(storedMarker)) {
      throw new BackupComparisonEvidenceChainError(!validEvidenceChain(storedChain) ? 'chain_corrupt' :
        !validEvidenceChainHead(storedHead) ? 'head_corrupt' : 'marker_corrupt', null,
        validEvidenceChainHead(storedHead) ? storedHead.digest : null);
    }
    chain = structuredClone(storedChain);
    const head = evidenceChainHead(chain);
    if (chain.revision !== state.revision) {
      throw new BackupComparisonEvidenceChainError('revision_mismatch', null, storedHead.digest, head.digest);
    }
    if (head.revision !== storedHead.revision || head.anchorSequence !== storedHead.anchorSequence ||
        head.anchorDigest !== storedHead.anchorDigest || head.legacyThrough !== storedHead.legacyThrough ||
        head.digest !== storedHead.digest) {
      throw new BackupComparisonEvidenceChainError('head_mismatch', null, storedHead.digest, head.digest);
    }
    let priorDigest = chain.anchorDigest;
    const records: BackupComparisonEvidenceChainRecord[] = [];
    for (const record of chain.records) {
      const entry = state.entries.find(item => item.sequence === record.sequence);
      if (record.sequence !== (records.at(-1)?.sequence ?? chain.anchorSequence) + 1) {
        throw new BackupComparisonEvidenceChainError('chain_gap', record.sequence, storedHead.digest, priorDigest);
      }
      if (!entry) {
        throw new BackupComparisonEvidenceChainError('chain_entry_missing', record.sequence, storedHead.digest, priorDigest);
      }
      if (record.previousDigest !== priorDigest) {
        throw new BackupComparisonEvidenceChainError('previous_digest_mismatch', record.sequence, storedHead.digest, priorDigest);
      }
      const expectedDigest = await sha256(`${chainDomain}\n${priorDigest}\n${canonicalEvidenceEntry(entry)}`);
      if (expectedDigest !== record.digest) {
        throw new BackupComparisonEvidenceChainError('entry_digest_mismatch', record.sequence, storedHead.digest, expectedDigest);
      }
      records.push(record);
      priorDigest = record.digest;
    }
    if (priorDigest !== head.digest || state.entries.some(entry => entry.sequence > chain.anchorSequence &&
        !records.some(record => record.sequence === entry.sequence))) {
      const missing = state.entries.find(entry => entry.sequence > chain.anchorSequence &&
        !records.some(record => record.sequence === entry.sequence));
      throw new BackupComparisonEvidenceChainError(missing ? 'chain_record_missing' : 'chain_head_mismatch',
        missing?.sequence ?? null, storedHead.digest, priorDigest);
    }
  }
  const head = evidenceChainHead(chain);
  const partialReasons: string[] = [];
  if (chain.legacyThrough > 0) partialReasons.push('legacy_unsealed');
  if (sourcePartial(state.entries, state.revision)) partialReasons.push('history_pruned');
  const marker: BackupComparisonEvidenceChainMarker = { schema: markerSchema, version: 1 };
  return { report: reportBase(nowMs, state, partialReasons.length ? 'partial' : 'verified', partialReasons, {
    verifiedEntries: chain.records.length, legacyThrough: chain.legacyThrough, partial: partialReasons.length > 0,
    expectedHead: head.digest, computedHead: head.digest, proof: structuredClone(chain.records),
  }), chain, head, marker };
}

export async function verifyBackupComparisonEvidenceChain(input: unknown, seal: BackupComparisonEvidenceSealInput | undefined,
  nowMs = Date.now()): Promise<BackupComparisonEvidenceIntegrityReport> {
  if (!isTimestamp(nowMs)) throw new PublicError('备份比较证据校验时刻无效');
  const read = readBackupComparisonEvidence(input, nowMs);
  if (read.degraded) return invalidEvidenceChainReport(nowMs, null, 'state_corrupt');
  const present = [seal?.chain, seal?.head, seal?.marker].filter(value => value !== undefined).length;
  if (present === 0 && read.state.revision > 0 && read.state.chainVersion !== 1) {
    return reportBase(nowMs, read.state, 'partial', ['legacy_unsealed'], { partial: true,
      legacyThrough: read.state.revision });
  }
  if (present > 0 && present < 3) return invalidEvidenceChainReport(nowMs, read.state,
    seal?.chain === undefined ? 'chain_missing' : seal?.head === undefined ? 'head_missing' : 'marker_missing',
    validEvidenceChainHead(seal?.head) ? seal.head.digest : null);
  try {
    const resolved = await resolveEvidenceChain(input, seal, nowMs);
    return resolved.report;
  } catch (error) {
    const state = read.state;
    if (error instanceof BackupComparisonEvidenceChainError) {
      return reportBase(nowMs, state, 'invalid', [error.reason], { expectedHead: error.expectedHead,
        computedHead: error.computedHead, firstInvalidSequence: error.sequence });
    }
    return invalidEvidenceChainReport(nowMs, state, 'chain_mismatch');
  }
}

async function appendEvidenceChain(resolved: ResolvedEvidenceChain, state: BackupComparisonEvidenceState,
  entry: BackupComparisonEvidenceEntry) {
  const previousDigest = resolved.chain.records.at(-1)?.digest ?? resolved.chain.anchorDigest;
  const digest = await sha256(`${chainDomain}\n${previousDigest}\n${canonicalEvidenceEntry(entry)}`);
  let records = [...resolved.chain.records, { sequence: entry.sequence, previousDigest, digest }];
  let anchorSequence = resolved.chain.anchorSequence;
  let anchorDigest = resolved.chain.anchorDigest;
  const retainedFrom = state.entries[0]?.sequence ?? state.revision + 1;
  while (records.length && records[0]!.sequence < retainedFrom) {
    const removed = records.shift()!;
    anchorSequence = removed.sequence;
    anchorDigest = removed.digest;
  }
  const chain: BackupComparisonEvidenceChainState = { schema: chainSchema, version: 1, revision: state.revision,
    anchorSequence, anchorDigest, legacyThrough: resolved.chain.legacyThrough, records };
  if (!validEvidenceChain(chain)) throw new PublicError('备份比较证据链容量超限，拒绝写入');
  return { chain, head: evidenceChainHead(chain), marker: resolved.marker };
}

export async function verifyBackupComparisonEvidenceIntegrity(input: unknown, seal: BackupComparisonEvidenceSealInput | undefined,
  nowMs = Date.now()): Promise<BackupComparisonEvidenceIntegrityReport> {
  return verifyBackupComparisonEvidenceChain(input, seal, nowMs);
}

export async function exportBackupComparisonEvidenceAttestation(input: unknown,
  seal: BackupComparisonEvidenceSealInput | undefined, snapshotAt = Date.now()) {
  if (!isTimestamp(snapshotAt)) throw new PublicError('备份比较证据验证包时刻无效');
  const read = readBackupComparisonEvidence(input, snapshotAt);
  if (read.degraded) throw new PublicError('备份比较证据状态损坏，拒绝导出验证包');
  const resolved = await resolveEvidenceChain(input, seal, snapshotAt);
  const base = { schema: attestationSchema, version: 1 as const, snapshotAt,
    evidence: read.state, seal: { chain: resolved.chain, head: resolved.head, marker: resolved.marker } };
  const snapshotSha256 = await sha256(canonicalJson(base));
  const attestation: BackupComparisonEvidenceAttestation = { ...base, snapshotSha256 };
  const text = JSON.stringify(attestation) + '\n';
  const bytes = textEncoder.encode(text).byteLength;
  if (bytes > BACKUP_COMPARISON_EVIDENCE_LIMITS.outputBytes) throw new PublicError('备份比较证据验证包超出大小限制');
  return { attestation, text, bytes, sha256: await sha256(text), sequence: read.state.revision,
    head: resolved.head.digest, integrity: resolved.report.integrity };
}

function attestationVerificationReport(nowMs: number, report: BackupComparisonEvidenceIntegrityReport,
  snapshotAt: number | null, snapshotSha256: string | null, signature?: unknown): BackupComparisonEvidenceAttestationVerification {
  const signed = signature !== undefined;
  const signatureRecord = isRecord(signature) ? signature : null;
  const signatureShapeValid = signatureRecord !== null && exactKeys(signatureRecord, ['schema', 'version', 'algorithm',
    'keyId', 'keyFingerprint', 'snapshotSha256', 'chainHead', 'revision', 'signature']) &&
    signatureRecord.schema === 'subhub.backup-comparison-evidence-attestation-signature.v1' &&
    signatureRecord.version === 1 && signatureRecord.algorithm === 'ECDSA-P256-SHA256' &&
    typeof signatureRecord.keyId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(signatureRecord.keyId) &&
    typeof signatureRecord.keyFingerprint === 'string' && sha256Pattern.test(signatureRecord.keyFingerprint) &&
    typeof signatureRecord.snapshotSha256 === 'string' && sha256Pattern.test(signatureRecord.snapshotSha256) &&
    typeof signatureRecord.chainHead === 'string' && sha256Pattern.test(signatureRecord.chainHead) &&
    isSafeInteger(signatureRecord.revision) && typeof signatureRecord.signature === 'string' &&
    /^[A-Za-z0-9_-]{86}$/u.test(signatureRecord.signature);
  const authenticity = report.integrity === 'invalid' || signed && !signatureShapeValid ? 'invalid' as const :
    signed ? 'unknown_key' as const : 'unsigned_legacy' as const;
  return { ...report, schema: attestationVerificationSchema, verifiedAt: nowMs, snapshotAt, snapshotSha256,
    authenticity, signerKeyId: signatureShapeValid ? signatureRecord.keyId as string : null,
    signerKeyDisposition: signatureShapeValid ? 'unknown' : null,
    signerKeyFingerprint: signatureShapeValid ? signatureRecord.keyFingerprint as string : null };
}

async function verifyBackupComparisonEvidenceAttestationIntegrity(input: unknown,
  nowMs = Date.now()): Promise<BackupComparisonEvidenceAttestationVerification> {
  if (!isTimestamp(nowMs)) throw new PublicError('备份比较证据验证时刻无效');
  if (!isRecord(input) || encodedSize(input) > BACKUP_COMPARISON_EVIDENCE_LIMITS.outputBytes ||
      !(exactKeys(input, ['schema', 'version', 'snapshotAt', 'evidence', 'seal', 'snapshotSha256']) ||
        exactKeys(input, ['schema', 'version', 'snapshotAt', 'evidence', 'seal', 'snapshotSha256', 'signature'])) ||
      input.schema !== attestationSchema || input.version !== 1 || !isTimestamp(input.snapshotAt) ||
      !isRecord(input.seal) || !exactKeys(input.seal, ['chain', 'head', 'marker']) ||
      typeof input.snapshotSha256 !== 'string' || !sha256Pattern.test(input.snapshotSha256)) {
    throw new PublicError('备份比较证据验证包格式无效或超出大小限制');
  }
  const snapshotAt = input.snapshotAt as number;
  const snapshotSha256 = input.snapshotSha256 as string;
  const base = { schema: input.schema, version: input.version, snapshotAt: input.snapshotAt,
    evidence: input.evidence, seal: input.seal };
  const snapshotDigest = await sha256(canonicalJson(base));
  if (snapshotDigest !== snapshotSha256) {
    return attestationVerificationReport(nowMs, invalidEvidenceChainReport(nowMs, null, 'snapshot_digest_mismatch'),
      snapshotAt, snapshotSha256, input.signature);
  }
  const read = readBackupComparisonEvidence(input.evidence, snapshotAt);
  if (read.degraded) return attestationVerificationReport(nowMs,
    invalidEvidenceChainReport(nowMs, null, 'state_corrupt'), snapshotAt, snapshotSha256, input.signature);
  try {
    const isLegacyState = read.state.chainVersion !== 1;
    const resolved = await resolveEvidenceChain(input.evidence, isLegacyState ? undefined :
      input.seal as unknown as BackupComparisonEvidenceSealInput, snapshotAt);
    if (isLegacyState && (!isRecord(input.seal) || !exactKeys(input.seal, ['chain', 'head', 'marker']) ||
        !validEvidenceChain(input.seal.chain) || !validEvidenceChainHead(input.seal.head) ||
        !validEvidenceChainMarker(input.seal.marker) || canonicalJson(input.seal.chain) !== canonicalJson(resolved.chain) ||
        canonicalJson(input.seal.head) !== canonicalJson(resolved.head) ||
        canonicalJson(input.seal.marker) !== canonicalJson(resolved.marker))) {
      throw new BackupComparisonEvidenceChainError('attestation_seal_mismatch');
    }
    return attestationVerificationReport(nowMs, resolved.report, snapshotAt, snapshotSha256, input.signature);
  } catch (error) {
    if (error instanceof BackupComparisonEvidenceChainError) {
      return attestationVerificationReport(nowMs, reportBase(nowMs, read.state, 'invalid', [error.reason], {
        expectedHead: error.expectedHead, computedHead: error.computedHead, firstInvalidSequence: error.sequence,
      }), snapshotAt, snapshotSha256, input.signature);
    }
    return attestationVerificationReport(nowMs, invalidEvidenceChainReport(nowMs, read.state, 'chain_mismatch'),
      snapshotAt, snapshotSha256, input.signature);
  }
}

export async function verifyBackupComparisonEvidenceAttestation(input: unknown,
  nowMs = Date.now()): Promise<BackupComparisonEvidenceAttestationVerification> {
  return verifyBackupComparisonEvidenceAttestationIntegrity(input, nowMs);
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
  let next: BackupComparisonEvidenceState = { schema, version: 1, revision: entry.sequence, entries, chainVersion: 1 };
  while (encodedSize(next) > BACKUP_COMPARISON_EVIDENCE_LIMITS.bytes && next.entries.length > 1) {
    next = { ...next, entries: next.entries.slice(1) };
  }
  if (encodedSize(next) > BACKUP_COMPARISON_EVIDENCE_LIMITS.bytes) throw new PublicError('备份比较证据历史容量超限，拒绝写入');
  return next;
}

export async function previewBackupComparisonEvidence(input: unknown, report: unknown, nowMs = Date.now(),
  sealInput?: BackupComparisonEvidenceSealInput) {
  if (!isTimestamp(nowMs)) throw new PublicError('备份比较证据时刻无效');
  const read = readBackupComparisonEvidence(input, nowMs);
  if (read.degraded) throw new PublicError('备份比较证据状态损坏，拒绝覆盖');
  const resolved = await resolveEvidenceChain(input, sealInput, nowMs);
  const summary = summarizeBackupComparisonReport(report);
  const prior = read.state.entries.at(-1) ?? null;
  const evaluated = evaluateBackupComparisonEvidence(summary, prior);
  if (read.state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('备份比较证据序号已达上限');
  const entry: BackupComparisonEvidenceEntry = { sequence: read.state.revision + 1, at: nowMs, summary,
    trend: evaluated.trend, anomalies: evaluated.anomalies };
  const planBase = { schema, version: 2 as const, operation: 'backup_comparison_evidence_append_v2' as const,
    expectedRevision: read.state.revision, expectedChainRevision: resolved.chain.revision,
    expectedChainHead: resolved.head.digest, entry };
  const fingerprint = await sha256(JSON.stringify(planBase));
  const plan: BackupComparisonEvidencePlan = { ...planBase, fingerprint };
  const state = appendState(read.state, entry);
  const nextSeal = await appendEvidenceChain(resolved, state, entry);
  return { plan, state, ...nextSeal, changed: true };
}

function validCommand(value: unknown): value is BackupComparisonEvidenceApplyCommand {
  return isRecord(value) && exactKeys(value, ['action', 'confirmed', 'expectedRevision', 'expectedChainRevision',
    'expectedChainHead', 'fingerprint', 'entry']) &&
    value.action === 'apply' && value.confirmed === true && isSafeInteger(value.expectedRevision) &&
    isSafeInteger(value.expectedChainRevision) && typeof value.expectedChainHead === 'string' &&
    sha256Pattern.test(value.expectedChainHead) &&
    typeof value.fingerprint === 'string' && sha256Pattern.test(value.fingerprint) &&
    validEntry(value.entry, maxTimestamp, value.expectedRevision + 1);
}

export async function applyBackupComparisonEvidence(input: unknown, commandInput: unknown, nowMs = Date.now(),
  sealInput?: BackupComparisonEvidenceSealInput) {
  if (!isTimestamp(nowMs)) throw new PublicError('备份比较证据时刻无效');
  if (!validCommand(commandInput)) throw new PublicError('备份比较证据应用参数无效');
  const command = commandInput;
  const read = readBackupComparisonEvidence(input, nowMs);
  if (read.degraded) throw new PublicError('备份比较证据状态损坏，拒绝覆盖');
  const resolved = await resolveEvidenceChain(input, sealInput, nowMs);
  if (read.state.revision !== command.expectedRevision || command.entry.sequence !== read.state.revision + 1) {
    throw new PublicError('备份比较证据版本冲突，请重新预览');
  }
  if (resolved.chain.revision !== command.expectedChainRevision || resolved.head.digest !== command.expectedChainHead) {
    throw new PublicError('备份比较证据链版本冲突，请重新预览');
  }
  if (!validEntry(command.entry, nowMs, command.expectedRevision + 1, read.state.entries.at(-1) ?? null)) {
    throw new PublicError('备份比较证据应用参数无效');
  }
  if (command.entry.at > nowMs) throw new PublicError('备份比较证据时刻无效');
  const planBase = { schema, version: 2 as const, operation: 'backup_comparison_evidence_append_v2' as const,
    expectedRevision: command.expectedRevision, expectedChainRevision: command.expectedChainRevision,
    expectedChainHead: command.expectedChainHead, entry: command.entry };
  if (await sha256(JSON.stringify(planBase)) !== command.fingerprint) throw new PublicError('备份比较证据预览已变更，请重新预览');
  const state = appendState(read.state, command.entry);
  const nextSeal = await appendEvidenceChain(resolved, state, command.entry);
  return { state, ...nextSeal, changed: true, entry: structuredClone(command.entry) };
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
    partial: sourcePartial(read.state.entries, read.state.revision), integrity: 'unverified', integrityReasons: ['chain_not_verified'],
    total: selected.length, rows: structuredClone(rows),
    nextBefore: oldest !== undefined && selected.some(entry => entry.sequence < oldest) ? oldest : null, comparison };
}

export async function queryVerifiedBackupComparisonEvidence(input: unknown, seal: BackupComparisonEvidenceSealInput | undefined,
  query: BackupComparisonEvidenceQuery, nowMs = Date.now()): Promise<BackupComparisonEvidenceView> {
  const integrity = await verifyBackupComparisonEvidenceChain(input, seal, nowMs);
  if (integrity.integrity === 'invalid') throw new PublicError('备份比较证据链状态损坏，拒绝读取');
  const view = queryBackupComparisonEvidence(input, query, nowMs);
  view.integrity = integrity.integrity;
  view.integrityReasons = [...integrity.reasons];
  view.partial ||= integrity.partial;
  return view;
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
  format: BackupComparisonEvidenceFormat, nowMs = Date.now(), seal?: BackupComparisonEvidenceSealInput) {
  if (!formatSet.has(format)) throw new PublicError('备份比较证据导出格式无效');
  const view = await queryVerifiedBackupComparisonEvidence(input, seal, query, nowMs);
  let text: string;
  let contentType: string;
  if (format === 'json') {
    text = JSON.stringify(view, null, 2) + '\n';
    contentType = 'application/json; charset=utf-8';
  } else if (format === 'ndjson') {
    text = [JSON.stringify({ type: 'manifest', schema: view.schema, version: view.version, generatedAt: view.generatedAt,
      sequence: view.sequence, partial: view.partial, integrity: view.integrity, integrityReasons: view.integrityReasons,
      total: view.total, nextBefore: view.nextBefore }),
      ...view.rows.map(row => JSON.stringify({ type: 'evidence', ...row })),
      ...(view.comparison ? [JSON.stringify({ type: 'comparison', ...view.comparison })] : [])].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
  } else {
    const columns = ['record_type', 'schema', 'version', 'sequence', 'generated_at', 'partial', 'integrity', 'integrity_reasons',
      'total', 'entry_sequence', 'at', 'left_bytes', 'right_bytes', 'added', 'removed', 'changed', 'unchanged',
      'duplicates', 'anomalies', 'trend', 'comparison_sequence', 'comparison'];
    const rows: unknown[][] = [columns, ['manifest', view.schema, view.version, view.sequence, new Date(view.generatedAt).toISOString(),
      view.partial, view.integrity, view.integrityReasons, view.total, null, null, null, null, null, null, null, null, null, null, null, null],
      ...view.rows.map(row => ['evidence', view.schema, view.version, view.sequence, new Date(view.generatedAt).toISOString(),
        view.partial, view.integrity, view.integrityReasons, view.total, row.sequence, new Date(row.at).toISOString(),
        row.summary.left.bytes, row.summary.right.bytes,
        row.summary.totals.added, row.summary.totals.removed, row.summary.totals.changed, row.summary.totals.unchanged,
        row.summary.totals.duplicates, row.anomalies.join('|'), row.trend, null, null]),
      ...(view.comparison ? [['comparison', view.schema, view.version, view.sequence, new Date(view.generatedAt).toISOString(),
        view.partial, view.integrity, view.integrityReasons, view.total, null, null, null, null, null, null, null, null, null, null,
        null, null, view.comparison.sequence,
        view.comparison]] : [])];
    text = rows.map(csvRow).join('');
    contentType = 'text/csv; charset=utf-8';
  }
  const bytes = outputSize(text);
  return { format, filename: `subhub-backup-comparison-evidence.${format}`, contentType, text, bytes, sha256: await sha256(text),
    sequence: view.sequence };
}
