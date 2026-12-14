import { evaluateHealthAlertNode, type HealthAlertRules } from './health-alerts';
import type { buildHealthTrends } from './health-trends';
import { NODE_POOL_LIMITS } from './node-pool-optimizer';
import { evaluateSourceSla, SOURCE_SLA_LIMITS, type SourceSlaInput } from './source-sla';
import { parseJSON, PublicError, timestamp } from './util';

const dayMs = 86_400_000;
type AuditInput = {
  nowMs: number;
  subscriptions: Array<SourceSlaInput & { node_ids: string | null }>;
  nodes: Array<{ id: string; last_check: string | null }>;
  backup: { retained: number; created: string | null; lastSuccessAt?: number; lastErrorAt?: number };
  alertRules: HealthAlertRules;
  alertNodes: ReturnType<typeof buildHealthTrends>['nodes'];
};

const pool = { method: 'GET', path: '/api/nodes/pool-plan?limit=100&wrap=0' };
const sla = { method: 'GET', path: '/api/subs/sla' };
const alerts = { method: 'GET', path: '/api/health/alerts?preview=1&limit=100' };
const drill = { method: 'POST', path: '/api/backups/recovery-plan', body: { version: 1 } };
type Finding = { code: string; count: number; severity: 'info' | 'warning' | 'critical';
  repair: string; suggestion: typeof pool | typeof drill };

export function buildCrossDomainAudit({ nowMs, subscriptions, nodes, backup, alertRules, alertNodes }: AuditInput) {
  if (subscriptions.length > SOURCE_SLA_LIMITS.sources || nodes.length > NODE_POOL_LIMITS.nodes || alertNodes.length > 100) {
    throw new PublicError('跨域一致性审计超出库存上限');
  }
  const sources = evaluateSourceSla(subscriptions, undefined, nowMs).sources;
  const references = new Map(subscriptions.map(row => [row.id, row.node_ids]));
  const inventory = new Set(nodes.map(node => node.id));
  const fresh = new Set(nodes.filter(node => {
    const measured = timestamp(node.last_check ?? '') * 1000;
    return measured > 0 && measured <= nowMs && nowMs - measured <= dayMs;
  }).map(node => node.id));
  const created = timestamp(backup.created ?? '') * 1000;
  const latestBackupAgeMs = backup.retained && created > 0 && created <= nowMs ? nowMs - created : null;
  const referenced = new Set<string>();
  let missing = 0, breachedWithoutFreshNodes = 0, successWithoutNodes = 0, syncedAfterBackup = 0;
  for (const source of sources) {
    const ids = parseJSON<unknown>(references.get(source.sourceId) ?? '', null);
    if (!Array.isArray(ids) || ids.length > NODE_POOL_LIMITS.nodes ||
        ids.some(id => typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id))) {
      throw new PublicError('订阅节点引用损坏或超限，请先核对订阅');
    }
    let inPool = false, hasFresh = false;
    for (const id of new Set<string>(ids)) {
      if (!inventory.has(id)) { missing++; continue; }
      referenced.add(id);
      inPool = true;
      if (fresh.has(id)) hasFresh = true;
    }
    if (source.status === 'breached' && !hasFresh) breachedWithoutFreshNodes++;
    if (source.status === 'within_sla' && !inPool) successWithoutNodes++;
    if (latestBackupAgeMs !== null && source.lastSuccessAt !== null && source.lastSuccessAt >= created + 1000) syncedAfterBackup++;
  }
  const rules = alertRules.enabled ? alertRules.rules : [];
  let alertEvidenceGaps = 0, outsidePool = 0;
  for (const node of alertNodes) {
    if (!inventory.has(node.id)) outsidePool++;
    else if (fresh.has(node.id) && rules.some(rule => evaluateHealthAlertNode(rule, node, nowMs).matched === null)) alertEvidenceGaps++;
  }
  const findings: Finding[] = [];
  function add(code: string, count: number, severity: Finding['severity'], repair: string, suggestion: Finding['suggestion']) {
    if (count) findings.push({ code, count, severity, repair, suggestion });
  }
  add('SUBSCRIPTION_NODE_REFERENCE_MISSING', missing, 'warning', '对照订阅来源和库存，核验原始正文后重新导入缺失节点。', sla);
  add('NODE_WITHOUT_SUBSCRIPTION', inventory.size - referenced.size, 'info', '对照池计划核实手工节点归属，保留仍需使用的独立节点。', pool);
  add('NODE_POOL_CHECK_STALE', inventory.size - fresh.size, 'warning', '按池计划分批补测，复查最近测活时间。',
    { method: 'GET', path: pool.path + '&maxAgeMinutes=1440' });
  add('SLA_BREACH_WITHOUT_FRESH_POOL', breachedWithoutFreshNodes, 'critical', '复核违约来源，补测关联节点并检查备用来源。', sla);
  add('SLA_SUCCESS_WITHOUT_POOL_NODES', successWithoutNodes, 'warning', '检查达标来源的导入结果，核对过滤条件并修复关联。', sla);
  add('SLA_OBSERVATION_UNKNOWN', sources.filter(source => source.enabled && source.status === 'unknown').length,
    'info', '核对采样次数和最近成功时间，积累有效观测后再判断。', sla);
  add('SLA_SUCCESS_AFTER_BACKUP', syncedAfterBackup, 'info', '核实快照后的同步是否改变了内容，按需补做备份。', sla);
  if (!backup.retained) add('BACKUP_NOT_FOUND', 1, 'critical', '创建并留存快照，在隔离环境验证恢复。', drill);
  else if (latestBackupAgeMs === null) add('BACKUP_TIME_INVALID', 1, 'warning', '检查快照时间与时区，确认可恢复的最近版本。', drill);
  else if (latestBackupAgeMs > 7 * dayMs) add('BACKUP_STALE', 1, 'warning', '检查备份调度，补做快照并在隔离环境演练。', drill);
  if (backup.lastErrorAt !== undefined && backup.lastErrorAt <= nowMs && backup.lastErrorAt > (backup.lastSuccessAt ?? -1)) {
    add('BACKUP_LAST_RUN_FAILED', 1, 'warning', '排查最近自动备份失败原因，修复后复查留存快照。', drill);
  }
  add('POOL_WITHOUT_ALERT_COVERAGE', rules.length ? 0 : nodes.length, 'info', '核实是否需要健康规则，先预览再决定是否启用。', alerts);
  add('ALERT_SAMPLE_OUTSIDE_POOL', outsidePool, 'warning', '待趋势缓存刷新后重新核对节点库存。', alerts);
  add('ALERT_EVIDENCE_GAP', alertEvidenceGaps, 'warning', '查看规则未知原因，补齐有效样本后重新预览。', alerts);
  return { version: 1, generatedAt: new Date(nowMs).toISOString(), scope: 'bounded_read_only_cross_domain_audit',
    counts: { subscriptions: subscriptions.length, nodes: nodes.length, freshNodes: fresh.size, retainedBackups: backup.retained,
      alertRules: rules.length, alertNodes: alertNodes.length, unsampledNodes: nodes.length - (alertNodes.length - outsidePool) },
    latestBackupAgeMs, findings };
}
