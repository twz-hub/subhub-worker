import type { Env, ParsedNode } from './types';
import { fingerprint, parseSubscriptionResponse } from './parser';
import { commitPreparedSubscription, SubscriptionSyncStateError, unchangedSubscriptionResult } from './store';
import { isQuotaError } from './scheduler';
import { nextUtcDay } from './free-policy';
import { id, PublicError, sha256, str, textEncoder } from './util';

export interface StagedSyncStorage {
  get<Value>(key: string): Promise<Value | undefined>;
  put(values: Record<string, unknown>): Promise<void>;
  delete(keys: string[]): Promise<unknown>;
}
export const STAGED_SYNC_LIMITS = Object.freeze({ bodyBytes: 8 * 1024 * 1024, pageBytes: 96 * 1024,
  pageNodes: 100, maxNodes: 5000, historyEntries: 32, historyOutputBytes: 128 * 1024,
  lifetimeMs: 48 * 3600_000, chunkCharacters: 16_000 });
type Phase = 'receiving' | 'parsing' | 'fingerprinting' | 'committing' | 'complete' | 'failed' | 'cancelled';
type TerminalPhase = Extract<Phase, 'complete' | 'failed' | 'cancelled'>;
interface Job {
  version: 1 | 2;
  id: string;
  sourceId: string;
  baselineVersion: string;
  phase: Phase;
  createdAt: number;
  expiresAt: number;
  rawCount: number;
  pageCount: number;
  pageCursor: number;
  processed: number;
  total: number;
  userinfo: string | null;
  bodyLength?: number;
  contentHash?: string;
  kind?: string;
  error?: string;
  result?: { added: number; removed: number; skipped: number; unchanged?: boolean; retained?: boolean };
  nextAt: number;
  cleanupPending?: boolean;
}
interface Page { nodes: ParsedNode[]; fingerprints?: string[]; nodesHash?: string; fingerprintsHash?: string }
const JOB_KEY = 'staged-sync:job';
const HISTORY_KEY = 'staged-sync:history';
const phases: readonly Phase[] = ['receiving', 'parsing', 'fingerprinting', 'committing', 'complete', 'failed', 'cancelled'];
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const failureCodes = ['STAGED_SYNC_EXPIRED', 'STAGED_SYNC_SOURCE_MISSING', 'STAGED_SYNC_OVERSIZED',
  'STAGED_SYNC_SOURCE_CHANGED', 'STAGED_SYNC_INVALID_CONTENT', 'STAGED_SYNC_FAILED'] as const;
const hashPattern = /^[a-f0-9]{64}$/;
const jobRequiredKeys = ['version', 'id', 'sourceId', 'baselineVersion', 'phase', 'createdAt', 'expiresAt', 'rawCount',
  'pageCount', 'pageCursor', 'processed', 'total', 'userinfo', 'nextAt'];
const jobOptionalKeys = ['bodyLength', 'contentHash', 'kind', 'error', 'result', 'cleanupPending'];
const terminal = (job: Job) => ['complete', 'failed', 'cancelled'].includes(job.phase);
const rawKey = (job: Job, index: number) => `staged-sync:${job.id}:raw:${index}`;
const pageKey = (job: Job, index: number) => `staged-sync:${job.id}:page:${index}`;
const sourceVersion = (sub: Record<string, any>) => sha256(JSON.stringify([str(sub.content_hash), str(sub.node_ids), str(sub.url)]));
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const safeInteger = (value: unknown, min: number, max: number) => Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;

export interface StagedSyncHistoryEntry {
  id: string;
  sourceId: string;
  phase: TerminalPhase;
  createdAt: number;
  finishedAt: number;
  expiresAt: number;
  processed: number;
  total: number;
  error?: typeof failureCodes[number];
  result?: { added: number; removed: number; skipped: number; unchanged?: boolean; retained?: boolean };
}

interface StagedSyncHistoryState {
  version: 1;
  truncated: boolean;
  entries: StagedSyncHistoryEntry[];
}

export interface StagedSyncHistoryQuery {
  beforeId: string | null;
  limit: number;
  sourceId?: string | null;
}

export type StagedSyncHistoryExportFormat = 'json' | 'ndjson' | 'csv';
export interface StagedSyncHistoryExportQuery extends StagedSyncHistoryQuery {
  format: StagedSyncHistoryExportFormat;
}

export class StagedSyncHistoryCursorError extends PublicError {
  constructor() { super('分片同步历史游标已失效'); }
}

export class StagedSyncStorageCorruptionError extends PublicError {
  constructor() { super('分片同步存储损坏，拒绝操作'); }
}

export function parseStagedSyncHistoryQuery(params: URLSearchParams): StagedSyncHistoryQuery {
  const invalid = () => new PublicError('分片同步历史查询参数无效');
  const allowed = new Set(['beforeId', 'sourceId', 'limit']);
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) throw invalid(); });
  const beforeText = params.get('beforeId');
  const beforeId = beforeText === null || /^[a-f0-9]{16}$/.test(beforeText) ? beforeText : undefined;
  const sourceText = params.get('sourceId');
  const sourceId = sourceText === null || /^[\w-]{1,128}$/.test(sourceText) ? sourceText : undefined;
  const limitText = params.get('limit') ?? '20';
  const limit = /^(?:[1-9]|[12]\d|3[0-2])$/.test(limitText) ? Number(limitText) : undefined;
  if (beforeId === undefined || sourceId === undefined || limit === undefined) throw invalid();
  return { beforeId, sourceId, limit };
}

export function parseStagedSyncHistoryExportQuery(params: URLSearchParams): StagedSyncHistoryExportQuery {
  const invalid = () => new PublicError('分片同步历史导出参数无效');
  if (params.getAll('format').length > 1) throw invalid();
  const formatText = params.get('format') ?? 'json';
  if (formatText !== 'json' && formatText !== 'ndjson' && formatText !== 'csv') throw invalid();
  const filtered = new URLSearchParams();
  params.forEach((value, key) => { if (key !== 'format') filtered.append(key, value); });
  try {
    return { ...parseStagedSyncHistoryQuery(filtered), format: formatText };
  } catch (error) {
    if (error instanceof PublicError) throw invalid();
    throw error;
  }
}

function validHistoryEntry(value: unknown): value is StagedSyncHistoryEntry {
  if (!isRecord(value) || Object.keys(value).some(key => !['id', 'sourceId', 'phase', 'createdAt', 'finishedAt', 'expiresAt',
    'processed', 'total', 'error', 'result'].includes(key)) ||
      typeof value.id !== 'string' || !/^[\w-]{1,128}$/.test(value.id) ||
      typeof value.sourceId !== 'string' || !/^[\w-]{1,128}$/.test(value.sourceId) ||
      !['complete', 'failed', 'cancelled'].includes(String(value.phase)) ||
      !safeInteger(value.createdAt, 0, 8_640_000_000_000_000) ||
      !safeInteger(value.finishedAt, Number(value.createdAt), 8_640_000_000_000_000) ||
      !safeInteger(value.expiresAt, Number(value.createdAt), 8_640_000_000_000_000) ||
      Number(value.expiresAt) - Number(value.createdAt) !== STAGED_SYNC_LIMITS.lifetimeMs ||
      !safeInteger(value.processed, 0, STAGED_SYNC_LIMITS.maxNodes) ||
      !safeInteger(value.total, 0, STAGED_SYNC_LIMITS.maxNodes) || Number(value.processed) > Number(value.total) ||
      value.error !== undefined && !failureCodes.includes(value.error as typeof failureCodes[number]) ||
      value.result !== undefined && !validResult(value.result)) return false;
  if (value.phase === 'complete' && (value.result === undefined || value.error !== undefined) ||
      value.phase === 'failed' && value.error === undefined ||
      value.phase !== 'failed' && value.error !== undefined ||
      value.phase === 'cancelled' && value.result !== undefined) return false;
  return true;
}

function readHistory(value: unknown): StagedSyncHistoryState {
  if (value === undefined) return { version: 1, truncated: false, entries: [] };
  if (!isRecord(value) || Object.keys(value).some(key => !['version', 'truncated', 'entries'].includes(key)) ||
      value.version !== 1 || typeof value.truncated !== 'boolean' || !Array.isArray(value.entries) ||
      value.entries.length > STAGED_SYNC_LIMITS.historyEntries || Object.keys(value.entries).length !== value.entries.length ||
      Array.from(value.entries).some(entry => !validHistoryEntry(entry)) ||
      new Set(value.entries.map(entry => (entry as StagedSyncHistoryEntry).id)).size !== value.entries.length) {
    throw new StagedSyncStorageCorruptionError();
  }
  return value as unknown as StagedSyncHistoryState;
}

function historyEntry(job: Job, finishedAt: number): StagedSyncHistoryEntry {
  return { id: job.id, sourceId: job.sourceId, phase: job.phase as TerminalPhase, createdAt: job.createdAt,
    finishedAt, expiresAt: job.expiresAt, processed: job.processed, total: job.total,
    ...(job.error ? { error: job.error as typeof failureCodes[number] } : {}),
    ...(job.result ? { result: { added: job.result.added, removed: job.result.removed, skipped: job.result.skipped,
      ...(job.result.unchanged !== undefined ? { unchanged: job.result.unchanged } : {}),
      ...(job.result.retained !== undefined ? { retained: job.result.retained } : {}) } } : {}) };
}

function completionTimestamp(job: Job, nowMs: number): number {
  return Number.isSafeInteger(nowMs) ? Math.min(MAX_TIMESTAMP, Math.max(job.createdAt, nowMs)) : job.createdAt;
}

function appendHistory(state: StagedSyncHistoryState, entry: StagedSyncHistoryEntry): StagedSyncHistoryState {
  if (state.entries.some(existing => existing.id === entry.id)) return state;
  const entries = [entry, ...state.entries];
  return { version: 1, truncated: state.truncated || entries.length > STAGED_SYNC_LIMITS.historyEntries,
    entries: entries.slice(0, STAGED_SYNC_LIMITS.historyEntries) };
}

function quoteStagedSyncHistoryCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

function stagedSyncHistoryCsv(report: {
  version: number; scope: string; generatedAt: number; partial: boolean; total: number;
  filters: { beforeId: string | null; sourceId: string | null; limit: number };
  entries: StagedSyncHistoryEntry[]; nextBeforeId: string | null;
}): string {
  const columns = ['recordType', 'version', 'scope', 'generatedAt', 'partial', 'total', 'nextBeforeId',
    'beforeId', 'sourceIdFilter', 'limit', 'id', 'sourceId', 'phase', 'createdAt', 'finishedAt',
    'expiresAt', 'processed', 'entryTotal', 'error', 'result'];
  const filters = report.filters;
  const summary = ['summary', report.version, report.scope, report.generatedAt, report.partial, report.total,
    report.nextBeforeId, filters.beforeId, filters.sourceId, filters.limit, ...Array(10).fill(null)];
  const rows = [columns, summary, ...report.entries.map(entry => ['history', report.version, report.scope,
    report.generatedAt, report.partial, report.total, report.nextBeforeId, filters.beforeId, filters.sourceId,
    filters.limit, entry.id, entry.sourceId, entry.phase, entry.createdAt, entry.finishedAt, entry.expiresAt,
    entry.processed, entry.total, entry.error, entry.result ? JSON.stringify(entry.result) : null])];
  return rows.map(row => row.map(quoteStagedSyncHistoryCsvCell).join(',')).join('\r\n') + '\r\n';
}

function validResult(value: unknown): boolean {
  if (!isRecord(value) || Object.keys(value).some(key => !['added', 'removed', 'skipped', 'unchanged', 'retained'].includes(key)) ||
      !['added', 'removed', 'skipped'].every(key => safeInteger(value[key], 0, STAGED_SYNC_LIMITS.maxNodes)) ||
      value.unchanged !== undefined && typeof value.unchanged !== 'boolean' ||
      value.retained !== undefined && typeof value.retained !== 'boolean' || value.unchanged === true && value.retained === true) return false;
  return true;
}

function validJob(value: unknown): value is Job {
  if (!isRecord(value) || jobRequiredKeys.some(key => !(key in value)) ||
      Object.keys(value).some(key => !jobRequiredKeys.includes(key) && !jobOptionalKeys.includes(key)) ||
      value.version !== 1 && value.version !== 2 || typeof value.id !== 'string' || !/^[\w-]{1,128}$/.test(value.id) ||
      typeof value.sourceId !== 'string' || !/^[\w-]{1,128}$/.test(value.sourceId) ||
      typeof value.baselineVersion !== 'string' || !hashPattern.test(value.baselineVersion) ||
      !phases.includes(value.phase as Phase) || !safeInteger(value.createdAt, 0, 8_640_000_000_000_000) ||
      !safeInteger(value.expiresAt, Number(value.createdAt), 8_640_000_000_000_000) ||
      Number(value.expiresAt) - Number(value.createdAt) !== STAGED_SYNC_LIMITS.lifetimeMs ||
      !safeInteger(value.rawCount, 1, Math.ceil(STAGED_SYNC_LIMITS.bodyBytes / STAGED_SYNC_LIMITS.chunkCharacters)) ||
      !safeInteger(value.pageCount, 0, STAGED_SYNC_LIMITS.maxNodes) ||
      !safeInteger(value.pageCursor, 0, Number(value.pageCount)) ||
      !safeInteger(value.processed, 0, STAGED_SYNC_LIMITS.maxNodes) || !safeInteger(value.total, 0, STAGED_SYNC_LIMITS.maxNodes) ||
      typeof value.userinfo !== 'string' && value.userinfo !== null || typeof value.userinfo === 'string' && value.userinfo.length > 4096 ||
      !safeInteger(value.nextAt, 0, 8_640_000_000_000_000) ||
      Number(value.nextAt) < Number(value.createdAt) ||
      value.bodyLength !== undefined && !safeInteger(value.bodyLength, 1, STAGED_SYNC_LIMITS.bodyBytes) ||
      value.bodyLength !== undefined && Math.ceil(Number(value.bodyLength) / STAGED_SYNC_LIMITS.chunkCharacters) !== value.rawCount ||
      value.contentHash !== undefined && (typeof value.contentHash !== 'string' || !hashPattern.test(value.contentHash)) ||
      value.kind !== undefined && (typeof value.kind !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(value.kind)) ||
      value.error !== undefined && !failureCodes.includes(value.error as typeof failureCodes[number]) ||
      value.cleanupPending !== undefined && typeof value.cleanupPending !== 'boolean' ||
      value.result !== undefined && !validResult(value.result)) return false;
  if (value.version === 2 && (value.bodyLength === undefined || value.contentHash === undefined)) return false;
  if ((Number(value.pageCount) === 0) !== (Number(value.total) === 0) ||
      Number(value.pageCount) > Number(value.total) || Number(value.total) > Number(value.pageCount) * STAGED_SYNC_LIMITS.pageNodes) return false;
  if (value.phase === 'receiving' && (Number(value.pageCount) !== 0 || Number(value.pageCursor) !== 0 ||
      Number(value.processed) !== 0 || Number(value.total) !== 0)) return false;
  if (value.phase === 'parsing' && (Number(value.pageCursor) !== 0 || Number(value.processed) !== 0)) return false;
  if (value.phase === 'fingerprinting' && (Number(value.pageCount) < 1 || Number(value.pageCursor) >= Number(value.pageCount) ||
      Number(value.total) < 1 || Number(value.processed) >= Number(value.total) ||
      Number(value.processed) < Number(value.pageCursor) || Number(value.processed) > Number(value.pageCursor) * STAGED_SYNC_LIMITS.pageNodes ||
      Number(value.total) - Number(value.processed) < Number(value.pageCount) - Number(value.pageCursor) ||
      Number(value.total) - Number(value.processed) > (Number(value.pageCount) - Number(value.pageCursor)) * STAGED_SYNC_LIMITS.pageNodes)) return false;
  if (['fingerprinting', 'committing'].includes(value.phase as string) && (!value.contentHash || !value.kind)) return false;
  if (value.phase === 'committing' && (Number(value.pageCount) < 1 || Number(value.pageCursor) !== Number(value.pageCount) ||
      Number(value.processed) !== Number(value.total))) return false;
  if (value.cleanupPending === true && !terminal(value as unknown as Job) ||
      terminal(value as unknown as Job) && value.userinfo !== null ||
      value.phase === 'complete' && (value.result === undefined || value.error !== undefined) ||
      value.phase === 'failed' && value.error === undefined ||
      value.phase !== 'failed' && value.error !== undefined) return false;
  return true;
}

async function hashJson(value: unknown): Promise<string> {
  let serialized: string;
  try { serialized = JSON.stringify(value); } catch { throw new StagedSyncStorageCorruptionError(); }
  if (typeof serialized !== 'string') throw new StagedSyncStorageCorruptionError();
  return sha256(serialized);
}

function validPage(value: unknown, requireNodesHash = false, requireFingerprintsHash = false): value is Page {
  if (!isRecord(value) || Object.keys(value).some(key => !['nodes', 'fingerprints', 'nodesHash', 'fingerprintsHash'].includes(key)) ||
      !Array.isArray(value.nodes) || value.nodes.length < 1 || value.nodes.length > STAGED_SYNC_LIMITS.pageNodes ||
      value.nodes.some(node => !isRecord(node) || Object.keys(node).some(key => !['detail', 'name'].includes(key)) ||
        !isRecord(node.detail) || typeof node.name !== 'string' || node.name.length < 1 || node.name.length > 256)) return false;
  let nodesJson: string;
  try { nodesJson = JSON.stringify(value.nodes); } catch { return false; }
  if (textEncoder.encode(nodesJson).byteLength > STAGED_SYNC_LIMITS.pageBytes ||
      value.fingerprints !== undefined && (!Array.isArray(value.fingerprints) || value.fingerprints.length !== value.nodes.length ||
        value.fingerprints.some(item => typeof item !== 'string' || !hashPattern.test(item))) ||
      value.nodesHash !== undefined && (typeof value.nodesHash !== 'string' || !hashPattern.test(value.nodesHash)) ||
      value.fingerprintsHash !== undefined && (typeof value.fingerprintsHash !== 'string' || !hashPattern.test(value.fingerprintsHash))) return false;
  if (value.fingerprints === undefined && value.fingerprintsHash !== undefined) return false;
  if (requireNodesHash && value.nodesHash === undefined || requireFingerprintsHash && value.fingerprintsHash === undefined) return false;
  return true;
}

function pagesFor(nodes: ParsedNode[]): Page[] {
  const pages: Page[] = [];
  let page: Page = { nodes: [] }, bytes = 32;
  for (const node of nodes) {
    const nodeBytes = textEncoder.encode(JSON.stringify(node)).byteLength + 70;
    if (nodeBytes + 32 > STAGED_SYNC_LIMITS.pageBytes) throw new PublicError('分片同步单节点配置超过存储限制');
    if (page.nodes.length >= STAGED_SYNC_LIMITS.pageNodes || bytes + nodeBytes > STAGED_SYNC_LIMITS.pageBytes) {
      pages.push(page); page = { nodes: [] }; bytes = 32;
    }
    page.nodes.push(node); bytes += nodeBytes;
  }
  if (page.nodes.length) pages.push(page);
  return pages;
}

export class StagedSync {
  private operationTail: Promise<void> = Promise.resolve();

  constructor(private storage: StagedSyncStorage, private clock: () => number = Date.now) {}

  private serialize<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = this.operationTail.then(operation, operation);
    this.operationTail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async load(): Promise<Job | undefined> {
    const job: unknown = await this.storage.get<unknown>(JOB_KEY);
    if (job === undefined) return undefined;
    if (!validJob(job)) throw new StagedSyncStorageCorruptionError();
    return job;
  }

  status() {
    return this.serialize(() => this.statusUnlocked());
  }

  private async statusUnlocked() {
    const job = await this.load();
    const publicPhase = job?.phase === 'fingerprinting' ? 'processing' : job?.phase;
    return { active: Boolean(job && !terminal(job)), job: job ? { id: job.id, sourceId: job.sourceId,
      phase: publicPhase, processed: job.processed, total: job.total, createdAt: job.createdAt,
      expiresAt: job.expiresAt, nextAt: terminal(job) ? null : job.nextAt,
      ...(job.error ? { error: job.error } : {}), ...(job.result ? { result: job.result } : {}) } : null };
  }

  history(query: StagedSyncHistoryQuery) {
    return this.serialize(() => this.historyUnlocked(query));
  }

  private async historyUnlocked(query: StagedSyncHistoryQuery) {
    const page = await this.historyPage(query);
    return { version: page.state.version, partial: page.state.truncated, entries: page.entries,
      nextBeforeId: page.hasMore && page.entries.length ? page.entries[page.entries.length - 1].id : null };
  }

  historyExport(query: StagedSyncHistoryExportQuery) {
    return this.serialize(() => this.historyExportUnlocked(query));
  }

  private async historyExportUnlocked(query: StagedSyncHistoryExportQuery) {
    if (!isRecord(query) || query.format !== 'json' && query.format !== 'ndjson' && query.format !== 'csv') {
      throw new PublicError('分片同步历史导出参数无效');
    }
    await this.load();
    const page = await this.historyPage({ beforeId: query.beforeId, sourceId: query.sourceId, limit: query.limit });
    const nextBeforeId = page.hasMore && page.entries.length ? page.entries[page.entries.length - 1].id : null;
    const report = { version: page.state.version, scope: 'retained_staged_sync_history_export' as const,
      generatedAt: this.clock(), partial: page.state.truncated, total: page.selected.length,
      filters: { beforeId: query.beforeId, sourceId: page.sourceId, limit: query.limit },
      entries: page.entries, nextBeforeId };
    const { entries, ...summary } = report;
    const text = query.format === 'json' ? JSON.stringify(report) : query.format === 'ndjson'
      ? [{ type: 'summary', ...summary }, ...entries.map(entry => ({ type: 'history', ...entry }))]
        .map(record => JSON.stringify(record)).join('\n') + '\n'
      : stagedSyncHistoryCsv(report);
    if (textEncoder.encode(text).byteLength > STAGED_SYNC_LIMITS.historyOutputBytes) {
      throw new PublicError('分片同步历史导出超出大小限制');
    }
    const extension = query.format === 'ndjson' ? 'ndjson' : query.format;
    return { text, contentType: query.format === 'ndjson' ? 'application/x-ndjson' :
      query.format === 'csv' ? 'text/csv' : 'application/json',
      filename: `staged-sync-history.${extension}`, partial: report.partial, total: report.total };
  }

  private async historyPage(query: StagedSyncHistoryQuery) {
    if (!isRecord(query) || Object.keys(query).some(key => !['beforeId', 'limit', 'sourceId'].includes(key)) ||
        query.beforeId !== null && (typeof query.beforeId !== 'string' || !/^[a-f0-9]{16}$/.test(query.beforeId)) ||
        !safeInteger(query.limit, 1, STAGED_SYNC_LIMITS.historyEntries) ||
        query.sourceId !== undefined && query.sourceId !== null &&
        (typeof query.sourceId !== 'string' || !/^[\w-]{1,128}$/.test(query.sourceId))) {
      throw new PublicError('分片同步历史查询参数无效');
    }
    const state = readHistory(await this.storage.get<unknown>(HISTORY_KEY));
    const sourceId = query.sourceId === undefined ? null : query.sourceId;
    const selected = sourceId === null ? state.entries : state.entries.filter(entry => entry.sourceId === sourceId);
    const cursorIndex = query.beforeId === null ? -1 : selected.findIndex(entry => entry.id === query.beforeId);
    if (query.beforeId !== null && cursorIndex < 0) throw new StagedSyncHistoryCursorError();
    const start = cursorIndex + 1;
    const entries = selected.slice(start, start + query.limit);
    const hasMore = start + entries.length < selected.length;
    return { state, sourceId, selected, entries, hasMore };
  }

  enqueue(sub: Record<string, any>, value: string, userinfo: string | null = null) {
    return this.serialize(() => this.enqueueUnlocked(sub, value, userinfo));
  }

  private async enqueueUnlocked(sub: Record<string, any>, value: string, userinfo: string | null) {
    if (!/^[\w-]{1,128}$/.test(str(sub.id)) || typeof value !== 'string' || !value.trim() ||
        textEncoder.encode(value).byteLength > STAGED_SYNC_LIMITS.bodyBytes ||
        userinfo !== null && (typeof userinfo !== 'string' || userinfo.length > 4096)) throw new PublicError('分片同步输入无效或超过限制');
    const previous = await this.load();
    readHistory(await this.storage.get<unknown>(HISTORY_KEY));
    const interruptedReceiving = previous?.phase === 'receiving';
    if (previous && interruptedReceiving) await this.finish(previous, 'failed', 'STAGED_SYNC_FAILED');
    else if (previous && !terminal(previous) && previous.expiresAt > this.clock()) throw new PublicError('已有分片同步任务，请等待完成或取消');
    else if (previous && !terminal(previous)) await this.finish(previous, 'failed', 'STAGED_SYNC_EXPIRED');
    else if (previous) await this.recordHistory(previous);
    if (previous && !interruptedReceiving) await this.cleanup(previous);
    const createdAt = this.clock(), contentHash = await sha256(value);
    const job: Job = { version: 2, id: id(), sourceId: str(sub.id), baselineVersion: await sourceVersion(sub), phase: 'receiving', createdAt,
      expiresAt: createdAt + STAGED_SYNC_LIMITS.lifetimeMs, rawCount: Math.ceil(value.length / STAGED_SYNC_LIMITS.chunkCharacters),
      pageCount: 0, pageCursor: 0, processed: 0, total: 0, userinfo, bodyLength: value.length, contentHash, nextAt: createdAt + 1000 };
    try {
      await this.storage.put({ [JOB_KEY]: job });
      for (let start = 0; start < job.rawCount; start += 64) {
        const values: Record<string, unknown> = {};
        for (let index = start; index < Math.min(start + 64, job.rawCount); index++) {
          values[rawKey(job, index)] = value.slice(index * STAGED_SYNC_LIMITS.chunkCharacters, (index + 1) * STAGED_SYNC_LIMITS.chunkCharacters);
        }
        await this.storage.put(values);
      }
      job.phase = 'parsing';
      await this.storage.put({ [JOB_KEY]: job });
    } catch (error) {
      try { await this.finish(job, 'failed', 'STAGED_SYNC_FAILED'); } catch {}
      throw error;
    }
    return this.statusUnlocked();
  }

  private async recordHistory(job: Job) {
    if (!terminal(job)) throw new StagedSyncStorageCorruptionError();
    const current = readHistory(await this.storage.get<unknown>(HISTORY_KEY));
    const next = appendHistory(current, historyEntry(job, completionTimestamp(job, this.clock())));
    if (next !== current) await this.storage.put({ [HISTORY_KEY]: next });
  }

  private async cleanup(job: Job) {
    const keys = [...Array.from({ length: job.rawCount }, (_, index) => rawKey(job, index)),
      ...Array.from({ length: job.pageCount }, (_, index) => pageKey(job, index))];
    for (let index = 0; index < keys.length; index += 64) await this.storage.delete(keys.slice(index, index + 64));
  }

  private async finish(job: Job, phase: 'complete' | 'failed' | 'cancelled', error?: string) {
    job.phase = phase; job.error = error; job.cleanupPending = true; job.userinfo = null;
    const current = readHistory(await this.storage.get<unknown>(HISTORY_KEY));
    const history = appendHistory(current, historyEntry(job, completionTimestamp(job, this.clock())));
    await this.storage.put({ [JOB_KEY]: job, [HISTORY_KEY]: history });
    await this.cleanup(job);
    job.cleanupPending = false;
    await this.storage.put({ [JOB_KEY]: job });
  }

  cancel() {
    return this.serialize(() => this.cancelUnlocked());
  }

  private async cancelUnlocked() {
    const job = await this.load();
    if (job && !terminal(job)) await this.finish(job, 'cancelled');
    return this.statusUnlocked();
  }

  advance(env: Env): Promise<{ active: boolean; nextAt: number | null; changed: boolean }> {
    return this.serialize(() => this.advanceUnlocked(env));
  }

  private async advanceUnlocked(env: Env): Promise<{ active: boolean; nextAt: number | null; changed: boolean }> {
    const job = await this.load(), nowMs = this.clock();
    if (!job) return { active: false, nextAt: null, changed: false };
    if (terminal(job)) {
      await this.recordHistory(job);
      if (job.cleanupPending) { await this.cleanup(job); job.cleanupPending = false; await this.storage.put({ [JOB_KEY]: job }); }
      return { active: false, nextAt: null, changed: false };
    }
    if (job.expiresAt <= nowMs) {
      await this.finish(job, 'failed', 'STAGED_SYNC_EXPIRED');
      return { active: false, nextAt: null, changed: false };
    }
    if (job.nextAt > nowMs) return { active: true, nextAt: job.nextAt, changed: false };
    try {
      if (job.phase === 'receiving') throw new Error('INCOMPLETE_STAGE');
      if (job.phase === 'parsing') {
        const pieces: string[] = [];
        for (let index = 0; index < job.rawCount; index++) {
          const part = await this.storage.get<string>(rawKey(job, index));
          const expectedLength = job.bodyLength === undefined
            ? index === job.rawCount - 1 ? part?.length ?? 0 : STAGED_SYNC_LIMITS.chunkCharacters
            : Math.min(STAGED_SYNC_LIMITS.chunkCharacters, job.bodyLength - index * STAGED_SYNC_LIMITS.chunkCharacters);
          if (typeof part !== 'string' || part.length !== expectedLength || expectedLength < 1 ||
              part.length > STAGED_SYNC_LIMITS.chunkCharacters) {
            throw new StagedSyncStorageCorruptionError();
          }
          pieces.push(part);
        }
        const body = pieces.join('');
        if (textEncoder.encode(body).byteLength > STAGED_SYNC_LIMITS.bodyBytes) throw new StagedSyncStorageCorruptionError();
        const bodyHash = await sha256(body);
        if (job.contentHash && job.contentHash !== bodyHash) throw new StagedSyncStorageCorruptionError();
        if (!job.contentHash) job.contentHash = bodyHash;
        const sub = await env.DB.prepare('SELECT * FROM subscriptions WHERE id=?').bind(job.sourceId).first<Record<string, any>>();
        if (!sub) {
          env.CLOUD?.recordSourceSync?.(job.sourceId, 'sync_failed');
          await this.finish(job, 'failed', 'STAGED_SYNC_SOURCE_MISSING');
          return { active: false, nextAt: null, changed: false };
        }
        if (str(sub.content_hash) === job.contentHash) {
          const { withDataLock } = await import('./api');
          const unchanged = await withDataLock(env, async leaseToken => {
            const current = await env.DB.prepare('SELECT * FROM subscriptions WHERE id=?').bind(job.sourceId).first<Record<string, any>>();
            if (!current) throw new Error('STAGED_SOURCE_CONFLICT');
            if (str(current.content_hash) !== job.contentHash) return null;
            return unchangedSubscriptionResult(env, current);
          }, true);
          if (unchanged) {
            job.result = unchanged;
            await this.finish(job, 'complete');
            return { active: false, nextAt: null, changed: false };
          }
        }
        const parsed = parseSubscriptionResponse(body);
        if (parsed.errors.length) throw new PublicError('分片同步要求完整解析');
        const pages = pagesFor(parsed.nodes);
        for (const page of pages) page.nodesHash = await hashJson(page.nodes);
        job.pageCount = pages.length; job.total = parsed.nodes.length; job.kind = parsed.kind;
        await this.storage.put({ [JOB_KEY]: job });
        for (let start = 0; start < pages.length; start += 64) {
          await this.storage.put(Object.fromEntries(pages.slice(start, start + 64).map((page, index) => [pageKey(job, start + index), page])));
        }
        job.phase = 'fingerprinting';
      } else if (job.phase === 'fingerprinting') {
        const key = pageKey(job, job.pageCursor), page = await this.storage.get<Page>(key);
        if (!validPage(page, job.version === 2)) throw new StagedSyncStorageCorruptionError();
        const nodesHash = await hashJson(page.nodes);
        if (page.nodesHash && page.nodesHash !== nodesHash) throw new StagedSyncStorageCorruptionError();
        if (page.fingerprints === undefined && page.fingerprintsHash !== undefined) throw new StagedSyncStorageCorruptionError();
        if (page.fingerprints !== undefined) {
          const fingerprintsHash = await hashJson(page.fingerprints);
          if (page.fingerprintsHash && fingerprintsHash !== page.fingerprintsHash ||
              job.version === 2 && !page.fingerprintsHash) {
            throw new StagedSyncStorageCorruptionError();
          }
          const recalculated = await Promise.all(page.nodes.map(node => fingerprint(node.detail)));
          if (recalculated.some((value, index) => value !== page.fingerprints![index])) {
            throw new StagedSyncStorageCorruptionError();
          }
          page.fingerprintsHash = fingerprintsHash;
        }
        page.nodesHash = nodesHash;
        page.fingerprints = await Promise.all(page.nodes.map(node => fingerprint(node.detail)));
        page.fingerprintsHash = await hashJson(page.fingerprints);
        const nextCursor = job.pageCursor + 1, nextProcessed = job.processed + page.nodes.length;
        if (nextProcessed > job.total || nextCursor === job.pageCount && nextProcessed !== job.total) {
          throw new StagedSyncStorageCorruptionError();
        }
        job.pageCursor = nextCursor; job.processed = nextProcessed;
        if (job.pageCursor === job.pageCount) job.phase = 'committing';
        job.nextAt = nowMs + 1000;
        await this.storage.put({ [key]: page, [JOB_KEY]: job });
        return { active: true, nextAt: job.nextAt, changed: false };
      } else {
        const budget = env.CLOUD?.syncWriteBudget?.();
        const estimate = Math.max(1000, job.total * 8) + 64;
        if (budget && estimate > budget.remaining) {
          if (estimate > budget.limit) {
            env.CLOUD?.recordSourceSync?.(job.sourceId, 'sync_failed');
            await this.finish(job, 'failed', 'STAGED_SYNC_OVERSIZED');
            return { active: false, nextAt: null, changed: false };
          }
          job.nextAt = nextUtcDay(nowMs);
          await this.storage.put({ [JOB_KEY]: job });
          return { active: true, nextAt: job.nextAt, changed: false };
        }
        const nodes: ParsedNode[] = [], fingerprints: string[] = [];
        for (let index = 0; index < job.pageCount; index++) {
          const page = await this.storage.get<Page>(pageKey(job, index));
          if (!validPage(page, job.version === 2, job.version === 2) || !page.fingerprints) throw new StagedSyncStorageCorruptionError();
          const nodesHash = await hashJson(page.nodes), fingerprintsHash = await hashJson(page.fingerprints);
          if (page.nodesHash && page.nodesHash !== nodesHash ||
              page.fingerprintsHash && page.fingerprintsHash !== fingerprintsHash) throw new StagedSyncStorageCorruptionError();
          if (!page.fingerprintsHash) {
            const recalculated = await Promise.all(page.nodes.map(node => fingerprint(node.detail)));
            if (recalculated.some((value, fingerprintIndex) => value !== page.fingerprints![fingerprintIndex])) {
              throw new StagedSyncStorageCorruptionError();
            }
          }
          nodes.push(...page.nodes); fingerprints.push(...page.fingerprints);
        }
        if (nodes.length !== job.total) throw new StagedSyncStorageCorruptionError();
        const { withDataLock } = await import('./api');
        const result = await withDataLock(env, async leaseToken => {
          const sub = await env.DB.prepare('SELECT * FROM subscriptions WHERE id=?').bind(job.sourceId).first<Record<string, any>>();
          if (!sub) throw new Error('STAGED_SOURCE_CONFLICT');
          if (str(sub.content_hash) === job.contentHash) {
            return unchangedSubscriptionResult(env, sub);
          }
          if (str(sub.content_hash) !== job.contentHash && await sourceVersion(sub) !== job.baselineVersion) throw new Error('STAGED_SOURCE_CONFLICT');
          return commitPreparedSubscription(env, sub, { nodes, fingerprints, contentHash: job.contentHash!, kind: job.kind! }, job.userinfo,
            undefined, leaseToken || undefined);
        }, true);
        job.result = { added: result.added, removed: result.removed, skipped: result.skipped,
          ...('unchanged' in result ? { unchanged: true } : {}), ...('retained' in result ? { retained: true } : {}) };
        await this.finish(job, 'complete');
        return { active: false, nextAt: null, changed: !('unchanged' in result) && !('retained' in result) };
      }
      job.nextAt = nowMs + 1000;
      await this.storage.put({ [JOB_KEY]: job });
      return { active: true, nextAt: job.nextAt, changed: false };
    } catch (error) {
      if (terminal(job) || error instanceof StagedSyncStorageCorruptionError) throw error;
      if (isQuotaError(error)) {
        job.nextAt = nextUtcDay(nowMs);
        await this.storage.put({ [JOB_KEY]: job });
        return { active: true, nextAt: job.nextAt, changed: false };
      }
      const invalidContent = error instanceof PublicError && !(error instanceof SubscriptionSyncStateError);
      const code = error instanceof Error && error.message === 'STAGED_SOURCE_CONFLICT' ? 'STAGED_SYNC_SOURCE_CHANGED'
        : invalidContent ? 'STAGED_SYNC_INVALID_CONTENT' : 'STAGED_SYNC_FAILED';
      env.CLOUD?.recordSourceSync?.(job.sourceId, invalidContent ? 'parse_failed' : 'sync_failed');
      await this.finish(job, 'failed', code);
      return { active: false, nextAt: null, changed: false };
    }
  }
}
