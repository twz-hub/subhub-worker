// These are conservative application allowances, not Cloudflare account quotas.
// Other Workers, manual operations and indexed writes can consume quota too.
export const FREE_HEALTH_DAILY_WRITES = 20_000;
export const HEALTH_QUEUE_WRITES_PER_NODE = 3;
export const HEALTH_QUEUE_OVERHEAD_WRITES = 16;
export const HEALTH_BATCH_WRITES_PER_NODE = 8;
export const HEALTH_BATCH_OVERHEAD_WRITES = 8;
export const FREE_AUTO_SYNC_MINUTES = 60;
export const FREE_CLASH_SYNC_MINUTES = 60;
export const DAY_MS = 86_400_000;

export interface FreePolicy {
  node_count: number;
  requested_check_interval_min: number;
  effective_check_interval_min: number;
  estimated_health_writes_per_round: number;
  health_daily_write_allowance: number;
  auto_sync_minimum_min: number;
  clash_sync_minimum_min: number;
  explanation: string;
}

export function nextUtcDay(nowMs = Date.now()): number {
  // A small margin avoids racing the platform's daily reset.
  return Math.floor(nowMs / DAY_MS) * DAY_MS + DAY_MS + 60_000;
}

export function utcDay(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function getFreePolicy(nodeCount: number, requestedCheckMin: number, _concurrency = 3): FreePolicy {
  const count = Math.max(0, Math.min(5000, Math.trunc(Number(nodeCount) || 0)));
  const requested = Math.max(0, Math.trunc(Number(requestedCheckMin) || 0));
  // Includes queue insertion, indexed health-item changes, job leases and cleanup.
  // Actual daily D1 accounting is enforced separately by the Durable Object.
  const estimate = count ? count * 16 + 64 : 0;
  const quotaInterval = Math.ceil(estimate * 1440 / FREE_HEALTH_DAILY_WRITES);
  const effective = requested && count ? Math.max(requested, quotaInterval, 10) : 0;
  return {
    node_count: count,
    requested_check_interval_min: requested,
    effective_check_interval_min: effective,
    estimated_health_writes_per_round: estimate,
    health_daily_write_allowance: FREE_HEALTH_DAILY_WRITES,
    auto_sync_minimum_min: FREE_AUTO_SYNC_MINUTES,
    clash_sync_minimum_min: FREE_CLASH_SYNC_MINUTES,
    explanation: '全部任务在 Cloudflare 执行；按节点数量延长自动巡检间隔，后台预算不足时保留进度并在 UTC 次日继续。额度为本应用的保守估算，不代表账户剩余额度。',
  };
}
