import type { Env, ParsedNode } from './types';
import { fingerprint, parseSubscriptionResponse } from './parser';
import { commitPreparedSubscription } from './store';
import { isQuotaError } from './scheduler';
import { nextUtcDay } from './free-policy';
import { id, parseJSON, PublicError, sha256, str, textEncoder } from './util';

export interface StagedSyncStorage {
  get<Value>(key: string): Promise<Value | undefined>;
  put(values: Record<string, unknown>): Promise<void>;
  delete(keys: string[]): Promise<unknown>;
}
export const STAGED_SYNC_LIMITS = Object.freeze({ bodyBytes: 8 * 1024 * 1024, pageBytes: 96 * 1024,
  pageNodes: 100, maxNodes: 5000, lifetimeMs: 48 * 3600_000, chunkCharacters: 16_000 });
type Phase = 'receiving' | 'parsing' | 'fingerprinting' | 'committing' | 'complete' | 'failed' | 'cancelled';
interface Job {
  version: 1;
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
  contentHash?: string;
  kind?: string;
  error?: string;
  result?: { added: number; removed: number; skipped: number; unchanged?: boolean; retained?: boolean };
  nextAt: number;
  cleanupPending?: boolean;
}
interface Page { nodes: ParsedNode[]; fingerprints?: string[] }
const JOB_KEY = 'staged-sync:job';
const terminal = (job: Job) => ['complete', 'failed', 'cancelled'].includes(job.phase);
const rawKey = (job: Job, index: number) => `staged-sync:${job.id}:raw:${index}`;
const pageKey = (job: Job, index: number) => `staged-sync:${job.id}:page:${index}`;
const sourceVersion = (sub: Record<string, any>) => sha256(JSON.stringify([str(sub.content_hash), str(sub.node_ids), str(sub.url)]));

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
  constructor(private storage: StagedSyncStorage, private clock: () => number = Date.now) {}

  private async load(): Promise<Job | undefined> {
    const job = await this.storage.get<Job>(JOB_KEY);
    if (!job || job.version !== 1 || !/^[\w-]{1,128}$/.test(job.id) || !/^[\w-]{1,128}$/.test(job.sourceId) ||
        !['receiving', 'parsing', 'fingerprinting', 'committing', 'complete', 'failed', 'cancelled'].includes(job.phase) ||
        !Number.isSafeInteger(job.rawCount) || job.rawCount < 1 || job.rawCount > 525 ||
        !Number.isSafeInteger(job.pageCount) || job.pageCount < 0 || job.pageCount > 5000 ||
        !Number.isSafeInteger(job.pageCursor) || job.pageCursor < 0 || job.pageCursor > job.pageCount ||
        !Number.isSafeInteger(job.expiresAt) || !Number.isSafeInteger(job.nextAt)) return undefined;
    return job;
  }

  async status() {
    const job = await this.load();
    const publicPhase = job?.phase === 'fingerprinting' ? 'processing' : job?.phase;
    return { active: Boolean(job && !terminal(job)), job: job ? { id: job.id, sourceId: job.sourceId,
      phase: publicPhase, processed: job.processed, total: job.total, createdAt: job.createdAt,
      expiresAt: job.expiresAt, nextAt: terminal(job) ? null : job.nextAt,
      ...(job.error ? { error: job.error } : {}), ...(job.result ? { result: job.result } : {}) } : null };
  }

  async enqueue(sub: Record<string, any>, value: string, userinfo: string | null = null) {
    if (!/^[\w-]{1,128}$/.test(str(sub.id)) || typeof value !== 'string' || !value.trim() ||
        textEncoder.encode(value).byteLength > STAGED_SYNC_LIMITS.bodyBytes ||
        userinfo !== null && (typeof userinfo !== 'string' || userinfo.length > 4096)) throw new PublicError('分片同步输入无效或超过限制');
    const previous = await this.load();
    if (previous && !terminal(previous) && previous.expiresAt > this.clock()) throw new PublicError('已有分片同步任务，请等待完成或取消');
    if (previous) await this.cleanup(previous);
    const createdAt = this.clock();
    const job: Job = { version: 1, id: id(), sourceId: str(sub.id), baselineVersion: await sourceVersion(sub), phase: 'receiving', createdAt,
      expiresAt: createdAt + STAGED_SYNC_LIMITS.lifetimeMs, rawCount: Math.ceil(value.length / STAGED_SYNC_LIMITS.chunkCharacters),
      pageCount: 0, pageCursor: 0, processed: 0, total: 0, userinfo, nextAt: createdAt + 1000 };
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
    return this.status();
  }

  private async cleanup(job: Job) {
    const keys = [...Array.from({ length: job.rawCount }, (_, index) => rawKey(job, index)),
      ...Array.from({ length: job.pageCount }, (_, index) => pageKey(job, index))];
    for (let index = 0; index < keys.length; index += 64) await this.storage.delete(keys.slice(index, index + 64));
  }

  private async finish(job: Job, phase: 'complete' | 'failed' | 'cancelled', error?: string) {
    job.phase = phase; job.error = error; job.cleanupPending = true; job.userinfo = null;
    await this.storage.put({ [JOB_KEY]: job });
    await this.cleanup(job);
    job.cleanupPending = false;
    await this.storage.put({ [JOB_KEY]: job });
  }

  async cancel() {
    const job = await this.load();
    if (job && !terminal(job)) await this.finish(job, 'cancelled');
    return this.status();
  }

  async advance(env: Env): Promise<{ active: boolean; nextAt: number | null; changed: boolean }> {
    const job = await this.load(), nowMs = this.clock();
    if (!job) return { active: false, nextAt: null, changed: false };
    if (terminal(job)) {
      if (job.cleanupPending) { await this.cleanup(job); job.cleanupPending = false; await this.storage.put({ [JOB_KEY]: job }); }
      return { active: false, nextAt: null, changed: false };
    }
    if (job.expiresAt <= nowMs) {
      await this.finish(job, 'failed', 'STAGED_SYNC_EXPIRED');
      return { active: false, nextAt: null, changed: false };
    }
    if (job.nextAt > nowMs) return { active: true, nextAt: job.nextAt, changed: false };
    let committed = false;
    try {
      if (job.phase === 'receiving') throw new Error('INCOMPLETE_STAGE');
      if (job.phase === 'parsing') {
        const pieces: string[] = [];
        for (let index = 0; index < job.rawCount; index++) {
          const part = await this.storage.get<string>(rawKey(job, index));
          if (typeof part !== 'string') throw new Error('MISSING_STAGE');
          pieces.push(part);
        }
        const body = pieces.join('');
        job.contentHash = await sha256(body);
        const sub = await env.DB.prepare('SELECT * FROM subscriptions WHERE id=?').bind(job.sourceId).first<Record<string, any>>();
        if (!sub) { await this.finish(job, 'failed', 'STAGED_SYNC_SOURCE_MISSING'); return { active: false, nextAt: null, changed: false }; }
        if (str(sub.content_hash) === job.contentHash) {
          const members = parseJSON<unknown>(sub.node_ids, []);
          job.result = { added: 0, removed: 0, skipped: Array.isArray(members) ? members.length : 0, unchanged: true };
          env.CLOUD?.recordSourceSync?.(job.sourceId, 'unchanged');
          await this.finish(job, 'complete');
          return { active: false, nextAt: null, changed: false };
        }
        const parsed = parseSubscriptionResponse(body);
        if (parsed.errors.length) throw new PublicError('分片同步要求完整解析');
        const pages = pagesFor(parsed.nodes);
        job.pageCount = pages.length; job.total = parsed.nodes.length; job.kind = parsed.kind;
        await this.storage.put({ [JOB_KEY]: job });
        for (let start = 0; start < pages.length; start += 64) {
          await this.storage.put(Object.fromEntries(pages.slice(start, start + 64).map((page, index) => [pageKey(job, start + index), page])));
        }
        job.phase = 'fingerprinting';
      } else if (job.phase === 'fingerprinting') {
        const key = pageKey(job, job.pageCursor), page = await this.storage.get<Page>(key);
        if (!page || !Array.isArray(page.nodes) || !page.nodes.length || page.nodes.length > STAGED_SYNC_LIMITS.pageNodes) throw new Error('INVALID_STAGE');
        page.fingerprints = await Promise.all(page.nodes.map(node => fingerprint(node.detail)));
        job.pageCursor++; job.processed += page.nodes.length;
        if (job.pageCursor === job.pageCount) job.phase = 'committing';
        job.nextAt = nowMs + 1000;
        await this.storage.put({ [key]: page, [JOB_KEY]: job });
        return { active: true, nextAt: job.nextAt, changed: false };
      } else {
        const budget = env.CLOUD?.syncWriteBudget?.();
        const estimate = Math.max(1000, job.total * 8) + 64;
        if (budget && estimate > budget.remaining) {
          if (estimate > budget.limit) { await this.finish(job, 'failed', 'STAGED_SYNC_OVERSIZED'); return { active: false, nextAt: null, changed: false }; }
          job.nextAt = nextUtcDay(nowMs);
          await this.storage.put({ [JOB_KEY]: job });
          return { active: true, nextAt: job.nextAt, changed: false };
        }
        const nodes: ParsedNode[] = [], fingerprints: string[] = [];
        for (let index = 0; index < job.pageCount; index++) {
          const page = await this.storage.get<Page>(pageKey(job, index));
          if (!page || !Array.isArray(page.nodes) || !Array.isArray(page.fingerprints) || page.nodes.length !== page.fingerprints.length) throw new Error('INVALID_STAGE');
          nodes.push(...page.nodes); fingerprints.push(...page.fingerprints);
        }
        if (nodes.length !== job.total) throw new Error('INVALID_STAGE');
        const { withDataLock } = await import('./api');
        const result = await withDataLock(env, async () => {
          const sub = await env.DB.prepare('SELECT * FROM subscriptions WHERE id=?').bind(job.sourceId).first<Record<string, any>>();
          if (!sub) throw new Error('STAGED_SOURCE_CONFLICT');
          if (str(sub.content_hash) !== job.contentHash && await sourceVersion(sub) !== job.baselineVersion) throw new Error('STAGED_SOURCE_CONFLICT');
          return commitPreparedSubscription(env, sub, { nodes, fingerprints, contentHash: job.contentHash!, kind: job.kind! }, job.userinfo);
        }, true);
        committed = true;
        job.result = { added: result.added, removed: result.removed, skipped: result.skipped,
          ...('unchanged' in result ? { unchanged: true } : {}), ...('retained' in result ? { retained: true } : {}) };
        await this.finish(job, 'complete');
        return { active: false, nextAt: null, changed: !('unchanged' in result) && !('retained' in result) };
      }
      job.nextAt = nowMs + 1000;
      await this.storage.put({ [JOB_KEY]: job });
      return { active: true, nextAt: job.nextAt, changed: false };
    } catch (error) {
      if (committed) throw error;
      if (isQuotaError(error)) {
        job.nextAt = nextUtcDay(nowMs);
        await this.storage.put({ [JOB_KEY]: job });
        return { active: true, nextAt: job.nextAt, changed: false };
      }
      const code = error instanceof Error && error.message === 'STAGED_SOURCE_CONFLICT' ? 'STAGED_SYNC_SOURCE_CHANGED'
        : error instanceof PublicError ? 'STAGED_SYNC_INVALID_CONTENT' : 'STAGED_SYNC_FAILED';
      env.CLOUD?.recordSourceSync?.(job.sourceId, error instanceof PublicError ? 'parse_failed' : 'sync_failed');
      await this.finish(job, 'failed', code);
      return { active: false, nextAt: null, changed: false };
    }
  }
}
