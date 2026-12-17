import { EXPORT_RETENTION_PROFILE_LIMITS, isExportHistoryRetentionPolicy, isExportRetentionSpikeThreshold,
  normalizeExportHistoryRetentionPolicy, normalizeExportRetentionSpikeThreshold,
  readExportRetentionProfiles, type ExportHistoryRetentionPolicy, type ExportRetentionProfile,
  type ExportRetentionProfileState, type ExportRetentionSpikeThreshold } from './export-retention-profiles';
import { PublicError, sha256, textEncoder } from './util';

export const EXPORT_RETENTION_PROFILE_BUNDLE_LIMITS = Object.freeze({
  profiles: EXPORT_RETENTION_PROFILE_LIMITS.profiles,
  bytes: EXPORT_RETENTION_PROFILE_LIMITS.profileBytes,
});

export const EXPORT_RETENTION_PROFILE_BUNDLE_SCHEMA = 'subhub.export-retention-profile-bundle.v1' as const;
export const EXPORT_RETENTION_PROFILE_BUNDLE_SCOPE = 'export_retention_profiles' as const;

export interface ExportRetentionProfileBundleEntry {
  id: string;
  name: string;
  policy: ExportHistoryRetentionPolicy;
  createdAt: number;
  updatedAt: number;
  spikeThreshold?: ExportRetentionSpikeThreshold;
}

export interface ExportRetentionProfileBundle {
  schema: typeof EXPORT_RETENTION_PROFILE_BUNDLE_SCHEMA;
  version: 1;
  scope: typeof EXPORT_RETENTION_PROFILE_BUNDLE_SCOPE;
  profiles: ExportRetentionProfileBundleEntry[];
}

export interface ExportRetentionProfileBundleIntegrityReport {
  schema: string | null;
  version: number | null;
  scope: string | null;
  integrity: 'verified' | 'invalid';
  sha256: string | null;
  bytes: number | null;
  profileCount: number | null;
  issues: string[];
}

export type ExportRetentionProfileConflictStrategy = 'reject' | 'skip' | 'overwrite' | 'rename';

export interface PlannedExportRetentionProfileImport {
  sourceId: string;
  sourceName: string;
  action: 'added' | 'updated' | 'skipped' | 'renamed' | 'conflicting';
  targetId: string | null;
  targetName: string | null;
  targetRevision: number | null;
}

export interface ExportRetentionProfileImportPlan {
  schema: 'subhub.export-retention-profile-import-plan.v1';
  version: 1;
  expectedStateRevision: number;
  asOf: number;
  conflictStrategy: ExportRetentionProfileConflictStrategy;
  addedIds: string[];
  updatedIds: string[];
  skippedIds: string[];
  renamedIds: string[];
  conflictingIds: string[];
  plannedImports: PlannedExportRetentionProfileImport[];
  canApply: boolean;
  issues: string[];
  fingerprint: string;
}

type PreviewCommand = {
  action: 'preview';
  confirmed: true;
  expectedStateRevision: number;
  bundle: string;
  conflictStrategy: ExportRetentionProfileConflictStrategy;
};

type ApplyCommand = {
  action: 'apply';
  confirmed: true;
  expectedStateRevision: number;
  asOf: number;
  fingerprint: string;
  bundle: string;
  conflictStrategy: ExportRetentionProfileConflictStrategy;
};

const profileIdPattern = /^retention-[1-9a-z][0-9a-z]{0,12}$/;
const nameLength = EXPORT_RETENTION_PROFILE_LIMITS.nameLength;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const strategies = new Set<ExportRetentionProfileConflictStrategy>(['reject', 'skip', 'overwrite', 'rename']);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
const nonNegativeInteger = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const positiveInteger = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const validTimestamp = (value: unknown, nowMs: number): value is number => nonNegativeInteger(value) && value <= nowMs && value <= MAX_TIMESTAMP;

function normalizedName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.normalize('NFKC').trim();
  if (!name || [...name].length > nameLength || /[\u0000-\u001f\u007f]/u.test(name)) return null;
  return name;
}

function nameKey(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase('en-US');
}

function encodedSize(value: unknown) {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? Number.POSITIVE_INFINITY : textEncoder.encode(serialized).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function integrityIssue(error: unknown): string {
  if (error instanceof PublicError) {
    if (error.message.includes('JSON')) return 'invalid_json';
    if (error.message.includes('大小')) return 'invalid_size';
    if (error.message.includes('结构') || error.message.includes('版本')) return 'invalid_structure';
    if (error.message.includes('重复')) return 'duplicate_profile';
    if (error.message.includes('记录')) return 'invalid_profile';
    if (error.message.includes('超限')) return 'limit_exceeded';
  }
  return 'invalid_bundle';
}

/**
 * Inspects an untrusted bundle without exposing its contents.  The digest and
 * byte count are computed before parsing so operators can identify a bad
 * attachment while the parser remains fail-closed.
 */
export async function inspectExportRetentionProfileBundle(input: unknown, nowMs = Date.now()): Promise<ExportRetentionProfileBundleIntegrityReport> {
  const isText = typeof input === 'string';
  const bytes = isText ? textEncoder.encode(input).byteLength : null;
  const digest = isText ? await sha256(input) : null;
  let schema: string | null = null;
  let version: number | null = null;
  let scope: string | null = null;
  let profileCount: number | null = null;
  const issues: string[] = [];
  if (!isText) {
    issues.push('input_not_string');
  } else {
    try {
      const parsed: unknown = JSON.parse(input);
      if (isRecord(parsed)) {
        schema = typeof parsed.schema === 'string' ? parsed.schema : null;
        version = Number.isSafeInteger(parsed.version) ? Number(parsed.version) : null;
        scope = typeof parsed.scope === 'string' ? parsed.scope : null;
        profileCount = Array.isArray(parsed.profiles) ? parsed.profiles.length : null;
      }
    } catch {
      issues.push('invalid_json');
    }
    try {
      parseExportRetentionProfileBundle(input, nowMs);
    } catch (error) {
      const issue = integrityIssue(error);
      if (!issues.includes(issue)) issues.push(issue);
    }
  }
  if (issues.length > 8) issues.splice(8);
  return { schema, version, scope, integrity: issues.length === 0 ? 'verified' : 'invalid',
    sha256: digest, bytes, profileCount, issues };
}

function validateBundleProfile(input: unknown, nowMs: number): ExportRetentionProfileBundleEntry {
  if (!isRecord(input) || !(exactKeys(input, ['id', 'name', 'policy', 'createdAt', 'updatedAt']) ||
      exactKeys(input, ['id', 'name', 'policy', 'createdAt', 'updatedAt', 'spikeThreshold'])) ||
      typeof input.id !== 'string' || !profileIdPattern.test(input.id) || !Number.isSafeInteger(Number.parseInt(input.id.slice(10), 36)) ||
      normalizedName(input.name) === null || !isExportHistoryRetentionPolicy(input.policy) ||
      Object.hasOwn(input, 'spikeThreshold') && !isExportRetentionSpikeThreshold(input.spikeThreshold) ||
      !validTimestamp(input.createdAt, nowMs) || !validTimestamp(input.updatedAt, nowMs) || input.updatedAt < input.createdAt) {
    throw new PublicError('导出历史保留档案包记录无效');
  }
  return { id: input.id, name: normalizedName(input.name)!, policy: normalizeExportHistoryRetentionPolicy(input.policy),
    createdAt: input.createdAt, updatedAt: input.updatedAt,
    ...(Object.hasOwn(input, 'spikeThreshold') ? { spikeThreshold: normalizeExportRetentionSpikeThreshold(
      input.spikeThreshold as ExportRetentionSpikeThreshold) } : {}) };
}

function canonicalBundle(input: unknown, nowMs: number): ExportRetentionProfileBundle {
  if (!isRecord(input) || !exactKeys(input, ['schema', 'version', 'scope', 'profiles']) ||
      input.schema !== EXPORT_RETENTION_PROFILE_BUNDLE_SCHEMA || input.version !== 1 ||
      input.scope !== EXPORT_RETENTION_PROFILE_BUNDLE_SCOPE || !Array.isArray(input.profiles) ||
      input.profiles.length > EXPORT_RETENTION_PROFILE_BUNDLE_LIMITS.profiles) {
    throw new PublicError('导出历史保留档案包结构或版本无效');
  }
  const profiles = input.profiles.map(profile => validateBundleProfile(profile, nowMs));
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const profile of profiles) {
    if (ids.has(profile.id) || names.has(nameKey(profile.name))) throw new PublicError('导出历史保留档案包含重复编号或名称');
    ids.add(profile.id);
    names.add(nameKey(profile.name));
  }
  profiles.sort((left, right) => left.id.localeCompare(right.id));
  return { schema: EXPORT_RETENTION_PROFILE_BUNDLE_SCHEMA, version: 1, scope: EXPORT_RETENTION_PROFILE_BUNDLE_SCOPE, profiles };
}

function parseCommand(input: unknown, action: 'preview'): PreviewCommand;
function parseCommand(input: unknown, action: 'apply'): ApplyCommand;
function parseCommand(input: unknown, action: 'preview' | 'apply'): PreviewCommand | ApplyCommand {
  const allowed = action === 'preview'
    ? ['action', 'confirmed', 'expectedStateRevision', 'bundle', 'conflictStrategy']
    : ['action', 'confirmed', 'expectedStateRevision', 'asOf', 'fingerprint', 'bundle', 'conflictStrategy'];
  if (!isRecord(input) || !exactKeys(input, allowed) || input.action !== action || input.confirmed !== true ||
      !nonNegativeInteger(input.expectedStateRevision) || typeof input.bundle !== 'string' ||
      !strategies.has(input.conflictStrategy as ExportRetentionProfileConflictStrategy) ||
      action === 'apply' && (!nonNegativeInteger(input.asOf) || typeof input.fingerprint !== 'string' ||
        !/^[a-f0-9]{64}$/.test(input.fingerprint))) {
    throw new PublicError('导出历史保留档案导入命令无效');
  }
  return input as unknown as PreviewCommand | ApplyCommand;
}

function profileEntry(profile: ExportRetentionProfile): ExportRetentionProfileBundleEntry {
  return { id: profile.id, name: profile.name, policy: normalizeExportHistoryRetentionPolicy(profile.policy),
    createdAt: profile.createdAt, updatedAt: profile.updatedAt,
    ...(profile.spikeThreshold ? { spikeThreshold: normalizeExportRetentionSpikeThreshold(profile.spikeThreshold) } : {}) };
}

function parseCurrentState(input: unknown, nowMs: number) {
  const read = readExportRetentionProfiles(input, nowMs);
  if (read.degraded) throw new PublicError('导出历史保留档案存储损坏，拒绝导入');
  return read.state;
}

function allocateFreshId(nextId: number, occupiedIds: Set<string>, reservedIds: Set<string>) {
  let candidate = nextId;
  while (candidate < Number.MAX_SAFE_INTEGER) {
    const id = `retention-${candidate.toString(36)}`;
    candidate++;
    if (!occupiedIds.has(id) && !reservedIds.has(id)) return { id, nextId: candidate };
  }
  return null;
}

function importedId(sourceId: string, nextId: number, occupiedIds: Set<string>, reservedIds: Set<string>, preserveSourceId: boolean) {
  const sourceNumber = Number.parseInt(sourceId.slice(10), 36);
  if (preserveSourceId && Number.isSafeInteger(sourceNumber) && sourceNumber >= nextId &&
      sourceNumber < Number.MAX_SAFE_INTEGER && !occupiedIds.has(sourceId)) {
    return { id: sourceId, nextId: sourceNumber + 1 };
  }
  return allocateFreshId(nextId, occupiedIds, reservedIds);
}

function uniqueRenamedName(sourceName: string, occupiedNames: Set<string>, reservedNames: Set<string>, ordinal: number) {
  for (let suffixNumber = ordinal; suffixNumber < ordinal + 1000; suffixNumber++) {
    const suffix = ` (import ${suffixNumber})`;
    const prefix = [...sourceName].slice(0, Math.max(1, nameLength - [...suffix].length)).join('');
    const candidate = prefix + suffix;
    const key = nameKey(candidate);
    if (!occupiedNames.has(key) && !reservedNames.has(key)) return candidate;
  }
  return null;
}

interface BuiltPlan {
  plan: ExportRetentionProfileImportPlan;
  state: ExportRetentionProfileState;
}

async function buildPlan(current: ExportRetentionProfileState, bundle: ExportRetentionProfileBundle,
  conflictStrategy: ExportRetentionProfileConflictStrategy, asOf: number): Promise<BuiltPlan> {
  const profiles = current.profiles.map(profile => ({ ...profile, policy: normalizeExportHistoryRetentionPolicy(profile.policy) }));
  let nextId = current.nextId;
  const addedIds: string[] = [];
  const updatedIds: string[] = [];
  const skippedIds: string[] = [];
  const renamedIds: string[] = [];
  const conflictingIds: string[] = [];
  const plannedImports: PlannedExportRetentionProfileImport[] = [];
  const issues: string[] = [];
  const reservedIds = new Set(bundle.profiles.map(profile => profile.id));
  const reservedNames = new Set(bundle.profiles.map(profile => nameKey(profile.name)));
  const nextRevision = current.revision + 1;
  if (!Number.isSafeInteger(nextRevision)) throw new PublicError('导出历史保留档案版本已达上限');

  for (const [index, imported] of bundle.profiles.entries()) {
    const byId = profiles.find(profile => profile.id === imported.id);
    const byName = profiles.find(profile => nameKey(profile.name) === nameKey(imported.name));
    if (byId && byName && byId.id !== byName.id) throw new PublicError('导入档案编号与名称分别指向不同档案，拒绝整批导入');
    const target = byId ?? byName;
    if (target) conflictingIds.push(imported.id);
    if (!target) {
      const occupiedIds = new Set(profiles.map(profile => profile.id));
      const identity = importedId(imported.id, nextId, occupiedIds, reservedIds, true);
      if (!identity) {
        issues.push('profile_id_space_exhausted');
        plannedImports.push({ sourceId: imported.id, sourceName: imported.name, action: 'conflicting', targetId: null,
          targetName: null, targetRevision: null });
        continue;
      }
      nextId = identity.nextId;
      const profile: ExportRetentionProfile = { id: identity.id, name: imported.name, revision: 1,
        createdAt: imported.createdAt, updatedAt: imported.updatedAt, policy: normalizeExportHistoryRetentionPolicy(imported.policy),
        ...(imported.spikeThreshold ? { spikeThreshold: normalizeExportRetentionSpikeThreshold(imported.spikeThreshold) } : {}) };
      profiles.push(profile);
      addedIds.push(imported.id);
      plannedImports.push({ sourceId: imported.id, sourceName: imported.name, action: 'added', targetId: profile.id,
        targetName: profile.name, targetRevision: profile.revision });
      continue;
    }
    if (conflictStrategy === 'reject') {
      plannedImports.push({ sourceId: imported.id, sourceName: imported.name, action: 'conflicting', targetId: target.id,
        targetName: target.name, targetRevision: target.revision });
      continue;
    }
    if (conflictStrategy === 'skip') {
      skippedIds.push(imported.id);
      plannedImports.push({ sourceId: imported.id, sourceName: imported.name, action: 'skipped', targetId: target.id,
        targetName: target.name, targetRevision: target.revision });
      continue;
    }
    if (conflictStrategy === 'overwrite') {
      if (target.revision >= Number.MAX_SAFE_INTEGER) {
        issues.push('profile_revision_exhausted');
        plannedImports.push({ sourceId: imported.id, sourceName: imported.name, action: 'conflicting', targetId: target.id,
          targetName: target.name, targetRevision: target.revision });
        continue;
      }
      const updated: ExportRetentionProfile = { id: target.id, name: imported.name, revision: target.revision + 1,
        createdAt: target.createdAt, updatedAt: asOf, policy: normalizeExportHistoryRetentionPolicy(imported.policy),
        ...(imported.spikeThreshold ? { spikeThreshold: normalizeExportRetentionSpikeThreshold(imported.spikeThreshold) } :
          target.spikeThreshold ? { spikeThreshold: normalizeExportRetentionSpikeThreshold(target.spikeThreshold) } : {}) };
      const targetIndex = profiles.findIndex(profile => profile.id === target.id);
      profiles[targetIndex] = updated;
      updatedIds.push(imported.id);
      plannedImports.push({ sourceId: imported.id, sourceName: imported.name, action: 'updated', targetId: updated.id,
        targetName: updated.name, targetRevision: updated.revision });
      continue;
    }
    const occupiedIds = new Set(profiles.map(profile => profile.id));
    const occupiedNames = new Set(profiles.map(profile => nameKey(profile.name)));
    const fresh = importedId(imported.id, nextId, occupiedIds, reservedIds, false);
    const renamedName = uniqueRenamedName(imported.name, occupiedNames, reservedNames, index + 1);
    if (!fresh || renamedName === null) {
      issues.push('rename_capacity_exceeded');
      plannedImports.push({ sourceId: imported.id, sourceName: imported.name, action: 'conflicting', targetId: target.id,
        targetName: target.name, targetRevision: target.revision });
      continue;
    }
    nextId = fresh.nextId;
    const renamed: ExportRetentionProfile = { id: fresh.id, name: renamedName, revision: 1,
      createdAt: imported.createdAt, updatedAt: imported.updatedAt, policy: normalizeExportHistoryRetentionPolicy(imported.policy),
      ...(imported.spikeThreshold ? { spikeThreshold: normalizeExportRetentionSpikeThreshold(imported.spikeThreshold) } : {}) };
    profiles.push(renamed);
    renamedIds.push(imported.id);
    plannedImports.push({ sourceId: imported.id, sourceName: imported.name, action: 'renamed', targetId: renamed.id,
      targetName: renamed.name, targetRevision: renamed.revision });
  }

  const hasChanges = addedIds.length + updatedIds.length + renamedIds.length > 0;
  if (conflictStrategy === 'reject' && conflictingIds.length > 0) issues.push('conflicts_rejected');
  if (!hasChanges) issues.push('no_changes');
  if (profiles.length > EXPORT_RETENTION_PROFILE_LIMITS.profiles) issues.push('profile_count_exceeded');
  const state: ExportRetentionProfileState = { ...current, revision: hasChanges ? nextRevision : current.revision,
    nextId, profiles };
  if (encodedSize(state) > EXPORT_RETENTION_PROFILE_LIMITS.profileBytes) issues.push('profile_storage_bytes_exceeded');
  const canApply = hasChanges && issues.length === 0;
  const planBase = { schema: 'subhub.export-retention-profile-import-plan.v1' as const, version: 1 as const,
    expectedStateRevision: current.revision, asOf, conflictStrategy, addedIds, updatedIds, skippedIds, renamedIds,
    conflictingIds, plannedImports, canApply, issues };
  const fingerprint = await sha256(JSON.stringify({ operation: 'export_retention_profile_import_v1', bundle,
    plan: planBase, state: canApply ? state : null }));
  return { plan: { ...planBase, fingerprint }, state };
}

/** Parses a bounded UTF-8 JSON bundle, normalizing names and policies while rejecting extra fields. */
export function parseExportRetentionProfileBundle(input: unknown, nowMs = Date.now()): ExportRetentionProfileBundle {
  if (typeof input !== 'string' || !Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > MAX_TIMESTAMP ||
      textEncoder.encode(input).byteLength > EXPORT_RETENTION_PROFILE_BUNDLE_LIMITS.bytes) {
    throw new PublicError('导出历史保留档案包大小或正文无效');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(input); } catch { throw new PublicError('导出历史保留档案包 JSON 无效'); }
  const bundle = canonicalBundle(parsed, nowMs);
  if (encodedSize(bundle) > EXPORT_RETENTION_PROFILE_BUNDLE_LIMITS.bytes) throw new PublicError('导出历史保留档案包超限');
  return bundle;
}

/** Exports a stable, bounded JSON projection containing no runtime-only fields or secrets. */
export function exportRetentionProfileBundle(input: unknown, nowMs = Date.now()) {
  const read = readExportRetentionProfiles(input, nowMs);
  if (read.degraded) throw new PublicError('导出历史保留档案存储损坏，拒绝导出');
  const bundle = canonicalBundle({ schema: EXPORT_RETENTION_PROFILE_BUNDLE_SCHEMA, version: 1,
    scope: EXPORT_RETENTION_PROFILE_BUNDLE_SCOPE, profiles: read.state.profiles.map(profileEntry) }, nowMs);
  const text = JSON.stringify(bundle);
  if (textEncoder.encode(text).byteLength > EXPORT_RETENTION_PROFILE_BUNDLE_LIMITS.bytes) {
    throw new PublicError('导出历史保留档案包超限');
  }
  return { text, filename: 'subhub-export-retention-profiles.json', contentType: 'application/json; charset=utf-8',
    profileCount: bundle.profiles.length };
}

/** Creates a deterministic preview without mutating the supplied profile state. */
export async function previewExportRetentionProfileImport(currentInput: unknown, commandInput: unknown, nowMs = Date.now()) {
  const command = parseCommand(commandInput, 'preview');
  const current = parseCurrentState(currentInput, nowMs);
  if (command.expectedStateRevision !== current.revision) throw new PublicError('导出历史保留档案版本冲突，请重新读取');
  const bundle = parseExportRetentionProfileBundle(command.bundle, nowMs);
  return (await buildPlan(current, bundle, command.conflictStrategy, nowMs)).plan;
}

/** Applies a matching, confirmed preview as one all-or-nothing new state value. */
export async function applyExportRetentionProfileImport(currentInput: unknown, commandInput: unknown, nowMs = Date.now()) {
  const command = parseCommand(commandInput, 'apply');
  const current = parseCurrentState(currentInput, nowMs);
  if (command.expectedStateRevision !== current.revision) throw new PublicError('导出历史保留档案版本冲突，请重新读取');
  if (command.asOf > nowMs) throw new PublicError('导入预览评估时刻无效');
  const bundle = parseExportRetentionProfileBundle(command.bundle, nowMs);
  const built = await buildPlan(current, bundle, command.conflictStrategy, command.asOf);
  if (command.fingerprint !== built.plan.fingerprint) throw new PublicError('导入预览已变更，请重新预览');
  if (!built.plan.canApply) throw new PublicError('导出历史保留档案导入计划不可应用');
  return { state: built.state, changed: true, result: { action: 'apply' as const,
    stateRevision: built.state.revision, addedCount: built.plan.addedIds.length, updatedCount: built.plan.updatedIds.length,
    skippedCount: built.plan.skippedIds.length, renamedCount: built.plan.renamedIds.length, plan: built.plan } };
}
