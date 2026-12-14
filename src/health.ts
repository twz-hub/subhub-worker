import { connect } from 'cloudflare:sockets';
import type { Env, NodeRecord } from './types';
import { getSettings, parseNode } from './store';
import { probeTcpHost } from './health-probe';
import { id, now, parseJSON, PublicError, str, timestamp } from './util';
import { remoteHttpEnabled } from './outbound-policy';
import { planHealthProbeBatch } from './health-probe-scheduler';
import { markManualDisable } from './node-health-history';

export async function runtime(env: Env) {
  const st = await getSettings(env);
  const job = await env.DB.prepare("SELECT * FROM health_jobs WHERE state='running' LIMIT 1").first<any>();
  const last = timestamp(str(st.last_check));
  const cloud = env.CLOUD?.status(st);
  const effective = cloud ? Number(cloud.effective_check_interval_min) : st.check_interval_min;
  return { remote_http_enabled: remoteHttpEnabled(env), checking: Boolean(job), check_interval_min: effective, check_timeout_s: st.check_timeout_s,
    last_summary: st.last_summary || null, next_check_ts: effective > 0 ? Math.max(last + effective * 60, Number(cloud?.health_paused_until || 0) / 1000) : null,
    next_check: effective > 0 ? (last ? null : '下次调度时执行') : null,
    progress: job ? { done: job.done, total: job.total } : null, ...(cloud ? { cloud } : {}) };
}

export async function queueChecks(env: Env, reason: string, ids?: string[]) {
  const nodes = (await env.DB.prepare(ids
    ? 'SELECT id FROM nodes WHERE id IN (SELECT value FROM json_each(?))'
    : 'SELECT id FROM nodes').bind(...(ids ? [JSON.stringify(ids)] : [])).all()).results;
  if (!nodes.length) throw new PublicError('没有可检测的节点');
  if (env.CLOUD && reason === 'manual') {
    if (await env.DB.prepare("SELECT 1 FROM health_jobs WHERE state='running' LIMIT 1").first()) return { queued: false, checking: true };
    await env.CLOUD.reserveHealthQueue(nodes.length);
  }
  const jobId = id(), current = Math.floor(Date.now() / 1000), checkedAt = now();
  const result = await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO health_jobs(id,state,reason,created,updated_at,total) VALUES(?,'running',?,?,?,?)")
      .bind(jobId, reason, checkedAt, current, nodes.length),
    env.DB.prepare(`INSERT INTO health_items(job_id,node_id) SELECT ?,value FROM json_each(?)
      WHERE EXISTS(SELECT 1 FROM health_jobs WHERE id=? AND state='running')`).bind(jobId, JSON.stringify(nodes.map(n => n.id)), jobId),
    env.DB.prepare(`INSERT INTO settings(key,value)
      SELECT 'last_check',? WHERE EXISTS(SELECT 1 FROM health_jobs WHERE id=? AND state='running')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
      .bind(JSON.stringify(checkedAt), jobId),
  ]);
  if (!result[0].meta.changes) return { queued: false, checking: true };
  env.CLOUD?.invalidate('settings');
  return { queued: true, checking: true, job_id: jobId, total: nodes.length };
}

export async function planScheduledHealthChecks(env: Env, intervalMinutes: number, nowMs: number, budgetSlots: number) {
  const rows = (await env.DB.prepare(`SELECT id,status,last_check,history,fail_streak,disabled,pinned FROM nodes ORDER BY id LIMIT 5000`).all<any>()).results;
  return planHealthProbeBatch(rows.map(row => {
    const history = parseJSON<unknown>(row.history, null);
    const latest = Array.isArray(history) ? history.at(-1) : null;
    return { id: String(row.id), status: typeof row.status === 'string' ? row.status : null,
      checkedAtMs: timestamp(str(row.last_check)) * 1000, failStreak: Number.isSafeInteger(row.fail_streak) ? row.fail_streak : 0,
      disabled: Number(row.disabled) === 1, autoIsolated: latest?.auto_disabled === true && latest?.manual_disabled !== true,
      pinned: Number(row.pinned) === 1 };
  }), intervalMinutes, nowMs, budgetSlots);
}

export async function queueScheduledHealthChecks(env: Env, ids: string[]) {
  if (!ids.length) return { queued: false, checking: false };
  return queueChecks(env, 'auto', ids);
}

async function probe(node: NodeRecord, timeout: number): Promise<{ alive: boolean | null; ms: number | null; reason: string }> {
  // Workers expose outbound TCP, not UDP. Do not mark QUIC-only nodes dead using a TCP test.
  if (['hysteria', 'hysteria2', 'tuic'].includes(node.type)) return { alive: null, ms: null, reason: 'udp_unsupported' };
  if (node.port === 25) return { alive: null, ms: null, reason: 'platform_restricted' };
  return probeTcpHost(node.server, node.port, timeout, (hostname, port) => connect({ hostname, port }));
}

export async function advanceChecks(env: Env) {
  const current = Math.floor(Date.now() / 1000), token = id();
  const job = await env.DB.prepare(`UPDATE health_jobs SET lease_token=?,lease_until=?
    WHERE state='running' AND lease_until < ? RETURNING *`).bind(token, current + 45, current).first<any>();
  if (!job) return { advanced: false };
  let leaseReleased = false;
  try {
    const st = await getSettings(env);
    const items = (await env.DB.prepare(`SELECT node_id FROM health_items WHERE job_id=? AND done=0 ORDER BY node_id LIMIT ?`)
      .bind(job.id, Math.min(3, Math.max(1, st.check_concurrency))).all()).results;
    const nodes = (await env.DB.prepare('SELECT * FROM nodes WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(items.map(i => i.node_id))).all()).results.map(parseNode);
    const results = await Promise.all(nodes.map(async node => ({ node, result: await probe(node, st.check_timeout_s) })));
    let alive = 0, dead = 0, skipped = items.length - nodes.length, disabled = 0;
    const statements: D1PreparedStatement[] = [];
    for (const { node, result } of results) {
      const status = result.alive === null ? 'unknown' : result.alive ? 'alive' : 'dead';
      if (result.alive === null) skipped++; else if (result.alive) alive++; else dead++;
      const streak = result.alive === null ? node.fail_streak : result.alive ? 0 : node.fail_streak + 1;
      const autoDisable = result.alive === false && st.auto_disable_n > 0 && streak >= st.auto_disable_n && !node.disabled;
      if (autoDisable) disabled++;
      const latestHistory = node.history.at(-1) as any;
      const wasAutoDisabled = node.disabled && latestHistory?.auto_disabled === true && latestHistory?.manual_disabled !== true;
      const recovered = job.reason === 'auto' && result.alive === true && wasAutoDisabled;
      const history = result.alive === null ? node.history :
        [...node.history, { t: now(), ok: result.alive ? 1 : 0, ms: result.ms, reason: result.reason,
          ...(autoDisable || wasAutoDisabled && result.alive === false ? { auto_disabled: true } : {}),
          ...(wasAutoDisabled && !recovered && result.alive === true ? { auto_disabled: true } : {}),
          ...(recovered ? { auto_recovered: true } : {}) }].slice(-40);
      const staticSkip = result.alive === null && (result.reason === 'udp_unsupported' || node.port === 25);
      if (staticSkip && node.status === status && node.latency_ms === result.ms && node.fail_reason === result.reason) continue;
      statements.push(env.DB.prepare(`UPDATE nodes SET status=?,latency_ms=?,fail_reason=?,last_check=?,history=?,fail_streak=?,
        disabled=CASE WHEN ? THEN 1 WHEN ? THEN 0 ELSE disabled END WHERE id=? AND fingerprint=?
        AND EXISTS(SELECT 1 FROM health_jobs WHERE id=? AND state='running' AND lease_token=?)`)
        .bind(status, result.ms, result.reason || null, now(), JSON.stringify(history), streak, autoDisable ? 1 : 0,
          recovered ? 1 : 0, node.id, node.fingerprint, job.id, token));
    }
    statements.push(env.DB.prepare(`UPDATE health_items SET done=1 WHERE job_id=? AND node_id IN (SELECT value FROM json_each(?))
      AND EXISTS(SELECT 1 FROM health_jobs WHERE id=? AND state='running' AND lease_token=?)`).bind(job.id, JSON.stringify(items.map(i => i.node_id)), job.id, token));
    statements.push(env.DB.prepare(`UPDATE health_jobs SET done=done+?,alive=alive+?,dead=dead+?,skipped=skipped+?,newly_disabled=newly_disabled+?,updated_at=?,
      lease_token=CASE WHEN done+? < total THEN NULL ELSE lease_token END,
      lease_until=CASE WHEN done+? < total THEN 0 ELSE lease_until END
      WHERE id=? AND state='running' AND lease_token=? RETURNING *`).bind(items.length, alive, dead, skipped, disabled, current, items.length, items.length, job.id, token));
    const batch = await env.DB.batch(statements);
    const updated = batch[batch.length - 1].results[0] as any;
    if (updated && updated.done < updated.total) leaseReleased = true;
    if (updated && updated.done >= updated.total) {
      const summary = { alive: updated.alive, dead: updated.dead, skipped: updated.skipped, total: updated.total, newly_disabled: updated.newly_disabled, reason: updated.reason, at: now() };
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO settings(key,value) SELECT 'last_summary',?
          WHERE EXISTS(SELECT 1 FROM health_jobs WHERE id=? AND state='running' AND lease_token=?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(JSON.stringify(summary), job.id, token),
        env.DB.prepare("UPDATE health_jobs SET state='done',lease_token=NULL,lease_until=0 WHERE id=? AND state='running' AND lease_token=?").bind(job.id, token),
      ]);
      leaseReleased = true;
    }
    return { advanced: true, progress: updated ? { done: updated.done, total: updated.total } : null };
  } finally {
    if (!leaseReleased) await env.DB.prepare('UPDATE health_jobs SET lease_token=NULL,lease_until=0 WHERE id=? AND lease_token=?').bind(job.id, token).run();
  }
}
