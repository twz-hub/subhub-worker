import { PublicError } from './util';

const MAX_PROTECTIONS = 7;
const MAX_RETAINED_ROWS = 64;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const MAX_REVISION = Number.MAX_SAFE_INTEGER;
const DAY_MS = 86_400_000;
const backupNamePattern = /^subhub-[\w-]{1,128}\.json$/;

interface StoredProtection {
  name: string;
  revision: number;
  protectedAt: number;
  expiresAt: number;
  contentSha256: string;
}

interface ProtectionRegistry {
  revision: number;
  protections: StoredProtection[];
}

export interface BackupProtectionCommand {
  action: 'protect' | 'release';
  confirmed: true;
  expectedStateRevision: number;
  expectedRevision: number;
  name: string;
  expiresInDays?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = MAX_REVISION): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, MAX_TIMESTAMP);
const exactKeys = (value: Record<string, unknown>, expected: string[]) =>
  Object.keys(value).sort().join(',') === [...expected].sort().join(',');

function invalidState(): never {
  throw new PublicError('备份保护持久状态损坏，拒绝读取或覆盖');
}

export async function backupProtectionSchemaInstalled(db: D1Database) {
  const result = await db.prepare(`SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table'
    AND name IN ('backup_protection_state','backup_protections')`).first<{ count: number }>();
  const count = Number(result?.count);
  if (count === 0) return false;
  if (count !== 2) invalidState();
  return true;
}

function parseProtection(value: unknown): StoredProtection | null {
  if (!isRecord(value) || Object.keys(value).sort().join(',') !==
      'content_sha256,expires_at,name,protected_at,revision' ||
      typeof value.name !== 'string' || !backupNamePattern.test(value.name) || !integer(value.revision, 1) ||
      !timestamp(value.protected_at) || !timestamp(value.expires_at) || value.expires_at <= value.protected_at ||
      typeof value.content_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.content_sha256)) return null;
  return { name: value.name, revision: Number(value.revision), protectedAt: Number(value.protected_at),
    expiresAt: Number(value.expires_at), contentSha256: value.content_sha256 };
}

async function readRegistry(db: D1Database, nowMs = Date.now()): Promise<ProtectionRegistry> {
  try {
    if (!await backupProtectionSchemaInstalled(db)) throw new PublicError('备份保护功能尚未迁移');
    const results = await db.batch([
      db.prepare('SELECT revision FROM backup_protection_state WHERE singleton=1'),
      db.prepare('SELECT name,revision,protected_at,expires_at,content_sha256 FROM backup_protections ORDER BY protected_at DESC,name ASC LIMIT ?')
        .bind(MAX_RETAINED_ROWS + 1),
    ]);
    const stateRows = (results[0]?.results ?? []) as Array<Record<string, unknown>>;
    const rawProtections = (results[1]?.results ?? []) as unknown[];
    if (stateRows.length !== 1 || !integer(stateRows[0]?.revision) || rawProtections.length > MAX_RETAINED_ROWS) invalidState();
    const protections = rawProtections.map(parseProtection);
    if (protections.some(value => !value) || new Set(protections.map(value => value!.name)).size !== protections.length) invalidState();
    const valid = protections as StoredProtection[];
    if (valid.filter(value => value.expiresAt > nowMs).length > MAX_PROTECTIONS) invalidState();
    return { revision: Number(stateRows[0].revision), protections: valid };
  } catch (error) {
    if (error instanceof PublicError) throw error;
    throw new PublicError('备份保护持久状态损坏，拒绝读取或覆盖');
  }
}

export function parseBackupProtectionCommand(input: unknown): BackupProtectionCommand {
  if (!isRecord(input) || (input.action !== 'protect' && input.action !== 'release') || input.confirmed !== true ||
      !integer(input.expectedStateRevision) || !integer(input.expectedRevision) ||
      typeof input.name !== 'string' || !backupNamePattern.test(input.name)) {
    throw new PublicError('备份保护操作参数无效');
  }
  const expected = input.action === 'protect'
    ? ['action', 'confirmed', 'expectedStateRevision', 'expectedRevision', 'name', 'expiresInDays']
    : ['action', 'confirmed', 'expectedStateRevision', 'expectedRevision', 'name'];
  if (!exactKeys(input, expected) || input.action === 'protect' && !integer(input.expiresInDays, 1, 90)) {
    throw new PublicError('备份保护操作参数无效');
  }
  return { action: input.action, confirmed: true, expectedStateRevision: Number(input.expectedStateRevision),
    expectedRevision: Number(input.expectedRevision), name: input.name,
    ...(input.action === 'protect' ? { expiresInDays: Number(input.expiresInDays) } : {}) };
}

export async function backupProtectionRegistry(db: D1Database, nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw new PublicError('备份保护查询时间无效');
  const state = await readRegistry(db, nowMs);
  return { version: 1 as const, scope: 'backup_recovery_point_protections' as const,
    generatedAt: nowMs, revision: state.revision, limit: MAX_PROTECTIONS, maxProtectionDays: 90,
    protections: state.protections.map(protection => ({ ...protection, active: protection.expiresAt > nowMs })) };
}

export async function backupProtectionForName(db: D1Database, name: string, nowMs = Date.now()) {
  if (!backupNamePattern.test(name) || !timestamp(nowMs)) throw new PublicError('备份保护查询参数无效');
  const state = await readRegistry(db, nowMs);
  const protection = state.protections.find(entry => entry.name === name);
  return protection && protection.expiresAt > nowMs ? protection : null;
}

export async function changeBackupProtection(db: D1Database, commandInput: unknown, contentSha256: string | null,
  nowMs = Date.now()) {
  const command = parseBackupProtectionCommand(commandInput);
  if (!timestamp(nowMs)) throw new PublicError('备份保护操作时间无效');
  const state = await readRegistry(db, nowMs);
  if (state.revision !== command.expectedStateRevision) throw new PublicError('备份保护状态版本冲突');
  if (state.revision >= MAX_REVISION) throw new PublicError('备份保护状态版本已达上限');
  const current = state.protections.find(entry => entry.name === command.name);
  if ((current?.revision ?? 0) !== command.expectedRevision) throw new PublicError('备份保护记录版本冲突');

  if (command.action === 'release') {
    if (!current) return { released: false, revision: state.revision };
    const result = await db.prepare('DELETE FROM backup_protections WHERE name=? AND revision=? AND ' +
      '(SELECT revision FROM backup_protection_state WHERE singleton=1)=?')
      .bind(command.name, command.expectedRevision, command.expectedStateRevision).run();
    if (Number(result.meta.changes) !== 1) throw new PublicError('备份保护状态版本冲突');
    return { released: true, revision: command.expectedStateRevision + 1 };
  }

  if (typeof contentSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(contentSha256)) {
    throw new PublicError('备份保护内容完整性无效');
  }
  if (current && current.expiresAt > nowMs && current.contentSha256 !== contentSha256) {
    throw new PublicError('备份保护内容摘要不匹配，拒绝覆盖');
  }
  if (!current) {
    const backup = await db.prepare('SELECT name FROM backups WHERE name=?').bind(command.name).first();
    if (!backup) throw new PublicError('备份不存在');
  }
  const active = state.protections.filter(entry => entry.expiresAt > nowMs).length;
  if ((!current || current.expiresAt <= nowMs) && active >= MAX_PROTECTIONS) {
    throw new PublicError('备份保护数量已达上限');
  }
  const expiresAt = nowMs + Number(command.expiresInDays) * DAY_MS;
  if (!timestamp(expiresAt)) throw new PublicError('备份保护到期时间无效');
  const result = current
    ? await db.prepare('UPDATE backup_protections SET revision=revision+1,protected_at=?,expires_at=?,content_sha256=? ' +
      'WHERE name=? AND revision=? AND (SELECT revision FROM backup_protection_state WHERE singleton=1)=? ' +
      'AND (expires_at>? OR (SELECT COUNT(*) FROM backup_protections WHERE expires_at>?)<?) ' +
      'AND EXISTS(SELECT 1 FROM backups b WHERE b.name=? AND b.sha256=?)')
      .bind(nowMs, expiresAt, contentSha256, command.name, command.expectedRevision, command.expectedStateRevision,
        nowMs, nowMs, MAX_PROTECTIONS, command.name, contentSha256).run()
    : await db.prepare('INSERT INTO backup_protections(name,revision,protected_at,expires_at,content_sha256) ' +
      'SELECT ?,1,?,?,? WHERE (SELECT revision FROM backup_protection_state WHERE singleton=1)=? ' +
      'AND NOT EXISTS(SELECT 1 FROM backup_protections WHERE name=?) ' +
      'AND (SELECT COUNT(*) FROM backup_protections WHERE expires_at>?)<? ' +
      'AND EXISTS(SELECT 1 FROM backups WHERE name=? AND sha256=?)')
      .bind(command.name, nowMs, expiresAt, contentSha256, command.expectedStateRevision, command.name, nowMs,
        MAX_PROTECTIONS, command.name, contentSha256).run();
  if (Number(result.meta.changes) !== 1) throw new PublicError('备份保护状态版本冲突或数量已达上限');
  return { protected: true, revision: command.expectedRevision + 1, stateRevision: command.expectedStateRevision + 1,
    name: command.name, protectedAt: nowMs, expiresAt, contentSha256 };
}

export async function deleteBackupIfUnprotected(db: D1Database, name: string, nowMs = Date.now()) {
  if (!backupNamePattern.test(name) || !timestamp(nowMs)) throw new PublicError('备份名称无效');
  const protectionsInstalled = await backupProtectionSchemaInstalled(db);
  if (protectionsInstalled) await readRegistry(db, nowMs);
  const result = protectionsInstalled
    ? await db.prepare('DELETE FROM backups WHERE name=? AND NOT EXISTS(' +
      'SELECT 1 FROM backup_protections WHERE name=? AND expires_at>?)').bind(name, name, nowMs).run()
    : await db.prepare('DELETE FROM backups WHERE name=?').bind(name).run();
  if (Number(result.meta.changes) > 0) return { deleted: true };
  const backup = await db.prepare('SELECT name FROM backups WHERE name=?').bind(name).first();
  if (!backup) return { deleted: false, reason: 'missing' as const };
  return { deleted: false, reason: 'protected' as const };
}
