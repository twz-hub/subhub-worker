import { API_JSON_LIMITS, assertJsonTextLimits, assertJsonValueLimits, type JsonLimits } from './json-limits';
import { PublicError } from './util';
import { validateMetadataBackup } from './metadata-backup';

// Backup uploads alone need room for the supported 5,000-node library and history.
export const BACKUP_MAX_BODY = 32 * 1024 * 1024;
export const BACKUP_JSON_LIMITS: JsonLimits = {
  ...API_JSON_LIMITS, containers: 250_000, values: 2_500_000,
  rootKeys: new Set(['version', 'exported', 'exported_at', 'nodes', 'tokens', 'subs', 'settings', 'metadata']),
};

function assertBackupRoot(payload: unknown): asserts payload is Record<string, any> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray((payload as Record<string, unknown>).nodes)) {
    throw new PublicError('备份格式无效');
  }
  const backup = payload as Record<string, unknown>;
  if (Object.hasOwn(backup, 'version') &&
      (!Number.isSafeInteger(backup.version) || Number(backup.version) < 1 || Number(backup.version) > 3)) {
    throw new PublicError('备份格式无效');
  }
  if ('tokens' in backup && (!Array.isArray(backup.tokens) || backup.tokens.length > 500)) {
    throw new PublicError('备份密钥列表无效或超过 500 条');
  }
  if ('subs' in backup && (!Array.isArray(backup.subs) || backup.subs.length > 100)) {
    throw new PublicError('备份订阅源列表无效或超过 100 条');
  }
  if (backup.settings != null && (typeof backup.settings !== 'object' || Array.isArray(backup.settings))) {
    throw new PublicError('备份设置格式无效');
  }
}

export function parseBackup(text: string): Record<string, any> {
  if (!withinByteLimit(text)) throw new PublicError('备份超过 32 MiB 限制，请减少库存或节点历史后重试');
  assertJsonTextLimits(text, BACKUP_JSON_LIMITS);
  const payload = JSON.parse(text);
  assertBackupRoot(payload);
  if (Object.hasOwn(payload, 'metadata')) validateMetadataBackup(payload.metadata);
  return payload;
}

export function backupUtf8ByteLength(text: string, maximum = Number.POSITIVE_INFINITY): number | null {
  if (maximum !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(maximum) || maximum < 0)) return null;
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length &&
        text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) { bytes += 4; index++; }
    else bytes += 3;
    if (bytes > maximum) return null;
  }
  return bytes;
}

function withinByteLimit(text: string): boolean {
  return backupUtf8ByteLength(text, BACKUP_MAX_BODY) !== null;
}

export function serializeBackup(payload: Record<string, unknown>): string {
  assertBackupRoot(payload);
  assertJsonValueLimits(payload, BACKUP_JSON_LIMITS);
  if (Object.hasOwn(payload, 'metadata')) validateMetadataBackup(payload.metadata);
  let serialized: string | undefined;
  try { serialized = JSON.stringify(payload); } catch { throw new PublicError('备份格式无效'); }
  if (typeof serialized !== 'string') throw new PublicError('备份格式无效');
  parseBackup(serialized);
  return serialized;
}
