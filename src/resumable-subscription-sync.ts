import type { Env } from './types';
import { fetchSubscription, MAX_BODY } from './fetch';
import { syncSubscriptionContent } from './store';
import { isQuotaError } from './scheduler';
import { PublicError } from './util';

export interface ResumableSyncStorage {
  get<Value>(key: string): Promise<Value | undefined>;
  put(values: Record<string, unknown>): Promise<void>;
  delete(keys: string[]): Promise<unknown>;
}

export const RESUMABLE_SYNC_LIMITS = Object.freeze({ chunkBytes: 96 * 1024, lifetimeMs: 48 * 3600_000 });
const JOB_KEY = 'remote-sync:job';
const PART_PREFIX = 'remote-sync:part:';
interface Job {
  version: 1;
  sourceId: string;
  createdAt: number;
  expiresAt: number;
  offset: number;
  parts: number;
  total?: number;
  etag?: string;
  lastModified?: string;
  userinfo: string | null;
  phase: 'fetching' | 'committing';
}

const partKey = (index: number) => `${PART_PREFIX}${index}`;
const validJob = (value: unknown): value is Job => {
  if (!value || typeof value !== 'object') return false;
  const job = value as Job;
  return job.version === 1 && /^[\w-]{1,128}$/.test(job.sourceId) && Number.isSafeInteger(job.createdAt) &&
    Number.isSafeInteger(job.expiresAt) && Number.isSafeInteger(job.offset) && job.offset >= 0 &&
    Number.isSafeInteger(job.parts) && job.parts >= 0 && job.parts <= 100 &&
    (job.total === undefined || Number.isSafeInteger(job.total) && job.total >= 0 && job.total <= MAX_BODY) &&
    (job.phase === 'fetching' || job.phase === 'committing') &&
    (job.userinfo === null || typeof job.userinfo === 'string' && job.userinfo.length <= 4096);
};

export class ResumableSubscriptionSync {
  constructor(private readonly storage: ResumableSyncStorage, private readonly clock: () => number = Date.now) {}

  private async clear(job?: Job) {
    const count = job?.parts || 0;
    for (let start = 0; start < count; start += 64) {
      await this.storage.delete(Array.from({ length: Math.min(64, count - start) }, (_, index) => partKey(start + index)));
    }
    await this.storage.delete([JOB_KEY]);
  }

  async discardExpired(): Promise<void> {
    const value = await this.storage.get<unknown>(JOB_KEY);
    if (validJob(value) && value.expiresAt <= this.clock()) await this.clear(value);
  }

  async advance(env: Env, sub: Record<string, any>): Promise<{ added: number; removed: number; skipped: number; unchanged?: boolean; retained?: boolean }> {
    const nowMs = this.clock();
    let job = await this.storage.get<Job>(JOB_KEY);
    if (!validJob(job) || job.expiresAt <= nowMs || job.sourceId !== String(sub.id)) {
      if (validJob(job)) await this.clear(job);
      job = { version: 1, sourceId: String(sub.id), createdAt: nowMs, expiresAt: nowMs + RESUMABLE_SYNC_LIMITS.lifetimeMs,
        offset: 0, parts: 0, userinfo: null, phase: 'fetching' } satisfies Job;
      await this.storage.put({ [JOB_KEY]: job });
    }
    if (job.phase === 'fetching') {
      const end = Math.min(MAX_BODY - 1, job.offset + RESUMABLE_SYNC_LIMITS.chunkBytes - 1);
      const headers = new Headers({ Range: `bytes=${job.offset}-${end}` });
      const validator = job.etag || job.lastModified;
      if (job.offset && validator) headers.set('If-Range', validator);
      const response = await fetchSubscription(env, String(sub.url), { headers });
      const body = response.bytes;
      if (body.byteLength > MAX_BODY) throw new PublicError('远程响应超过 8 MiB 限制');
      if (response.status === 200) {
        await this.clear(job);
        const pieces: Record<string, unknown> = {};
        for (let start = 0, index = 0; start < body.byteLength; start += RESUMABLE_SYNC_LIMITS.chunkBytes, index++) {
          pieces[partKey(index)] = body.slice(start, start + RESUMABLE_SYNC_LIMITS.chunkBytes);
        }
        job = { ...job, offset: body.byteLength, parts: Math.ceil(body.byteLength / RESUMABLE_SYNC_LIMITS.chunkBytes),
          total: body.byteLength, userinfo: response.headers.get('subscription-userinfo'), phase: 'committing' };
        await this.storage.put({ ...pieces, [JOB_KEY]: job });
      } else if (response.status === 206) {
        const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') || '');
        const etag = response.headers.get('ETag') || undefined, lastModified = response.headers.get('Last-Modified') || undefined;
        if (!match || Number(match[1]) !== job.offset || Number(match[2]) + 1 !== job.offset + body.byteLength ||
            Number(match[3]) > MAX_BODY || Number(match[3]) < Number(match[2]) + 1 ||
            job.etag && etag && job.etag !== etag || job.lastModified && lastModified && job.lastModified !== lastModified) {
          await this.clear(job);
          throw new PublicError('订阅分片响应不一致，已丢弃断点并保留现有节点');
        }
        job.offset += body.byteLength; job.parts++; job.total = Number(match[3]);
        job.etag = etag || job.etag; job.lastModified = lastModified || job.lastModified;
        job.userinfo = response.headers.get('subscription-userinfo') || job.userinfo;
        if (job.parts > 100 || job.offset > MAX_BODY) { await this.clear(job); throw new PublicError('远程响应超过 8 MiB 限制'); }
        const state = job.offset === job.total ? 'committing' : 'fetching';
        job.phase = state;
        await this.storage.put({ [partKey(job.parts - 1)]: body, [JOB_KEY]: job });
      } else {
        throw new PublicError('订阅服务器不支持有效的分片响应');
      }
      return { added: 0, removed: 0, skipped: 0 };
    }
    const pieces: Uint8Array[] = [];
    for (let index = 0; index < job.parts; index++) {
      const part = await this.storage.get<unknown>(partKey(index));
      if (!(part instanceof Uint8Array)) { await this.clear(job); throw new PublicError('订阅分片状态损坏，已保留现有节点'); }
      pieces.push(part);
    }
    const bytes = new Uint8Array(job.total || 0);
    let offset = 0;
    for (const part of pieces) { bytes.set(part, offset); offset += part.byteLength; }
    if (offset !== job.total) { await this.clear(job); throw new PublicError('订阅分片长度校验失败，已保留现有节点'); }
    const body = new TextDecoder().decode(bytes);
    let result;
    try { result = await syncSubscriptionContent(env, sub, body, job.userinfo); }
    catch (error) {
      if (!isQuotaError(error)) await this.clear(job);
      throw error;
    }
    await this.clear(job);
    return result;
  }
}
