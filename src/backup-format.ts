import { PublicError, textEncoder } from './util';

// Backup uploads alone need room for the supported 5,000-node library and history.
export const BACKUP_MAX_BODY = 32 * 1024 * 1024;

export function serializeBackup(payload: Record<string, unknown>): string {
  const serialized = JSON.stringify(payload);
  if (textEncoder.encode(serialized).byteLength > BACKUP_MAX_BODY) {
    throw new PublicError('备份超过 32 MiB 限制，请减少库存或节点历史后重试');
  }
  return serialized;
}
