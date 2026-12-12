import { normalizeAuditLog } from './audit-log';
import { PublicError } from './util';

export function auditExport(input: unknown, url: URL, nowMs = Date.now()) {
  url.searchParams.forEach((_value, key) => {
    if (!['format', 'since'].includes(key) || url.searchParams.getAll(key).length !== 1) throw new PublicError('审计导出参数无效');
  });
  const format = url.searchParams.get('format') || 'json';
  const since = url.searchParams.get('since');
  if (!['json', 'ndjson'].includes(format) || since !== null &&
      (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(since) || !Number.isFinite(Date.parse(since)) ||
      new Date(since).toISOString() !== since || Date.parse(since) > nowMs)) throw new PublicError('审计导出参数无效');
  const state = normalizeAuditLog(input, nowMs);
  const entries = state.entries.filter(entry => since === null || Date.parse(entry.at) >= Date.parse(since));
  const metadata = { version: 1, generatedAt: new Date(nowMs).toISOString(), scope: 'retained_admin_operations',
    maxEntries: 200, retentionDays: 7, count: entries.length, completeHistory: false };
  return { format, text: format === 'json' ? JSON.stringify({ ...metadata, entries }) :
    [JSON.stringify({ type: 'metadata', ...metadata }), ...entries.map(entry => JSON.stringify({ type: 'entry', ...entry }))].join('\n') + '\n',
    contentType: format === 'json' ? 'application/json' : 'application/x-ndjson' };
}
