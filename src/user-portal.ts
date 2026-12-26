import type { Context, Handler } from './types';
import { renderExport, selectExportNodes } from './export-preflight';
import type { SubscriptionTarget } from './subscription-distribution';
import { countryLabel } from './parser';
import { exportNodes, getSettings } from './store';
import { fail, now, ok, PublicError, randomHex, validCalendarDate } from './util';
import { SUBSCRIPTION_ACCESS_LEDGER_SQL_VALID, subscriptionAccessLedgerGuardIsValid, subscriptionAccessLedgerGuardStatement,
  subscriptionAccessLedgerInsertStatement, subscriptionAccessLedgerPruneStatement, subscriptionAccessLedgerSchemaInstalled,
  subscriptionAccessLedgerReturnedRow } from './subscription-access-ledger';

interface PortalAccount {
  id: string;
  username: string;
  role: 'user';
  created: string;
  status: string | null;
  request_note: string | null;
  review_note: string | null;
  requested_at: string | null;
  updated: string | null;
  reviewed_at: string | null;
}

interface PublishedNode {
  id: string;
  name: string;
  type: string;
  country: string;
  status: string;
  latency_ms: number | null;
  last_check: string | null;
}

const statuses = new Set(['unknown', 'checking', 'alive', 'dead']);
const formats = new Set(['clash', 'singbox', 'base64']);
export const USER_PORTAL_MAX_NODES = 5_000;
const subscriptionRequired = () => fail('订阅尚未开通或已停用，请先申请并等待管理员审核', 403,
  { code: 'SUBSCRIPTION_REQUIRED' });

async function account(ctx: Context, approved = false): Promise<PortalAccount | Response> {
  if (!ctx.session) return fail('请先登录', 401);
  if (ctx.session.role !== 'user') return fail('此功能仅供普通用户使用', 403);
  const throttled = await ctx.env.CLOUD?.subscriptionDownload?.('user:' + ctx.session.id, false);
  if (throttled) return throttled;
  // Approval and the live account role are intentionally outside shared inventory caches.
  const row = await ctx.env.DB.prepare(`SELECT u.id,u.username,u.role,u.created,s.status,s.request_note,s.review_note,
    s.created AS requested_at,s.updated,s.reviewed_at FROM users u LEFT JOIN user_subscriptions s ON s.user_id=u.id
    WHERE u.id=? AND u.role='user'`).bind(ctx.session.id).first<PortalAccount>();
  if (!row) return fail('账号不可用', 403);
  return approved && row.status !== 'approved' ? subscriptionRequired() : row;
}

function latestCheck(nodes: PublishedNode[]): string | null {
  let latest: string | null = null, latestMs = -Infinity;
  for (const node of nodes) {
    if (!node.last_check || !validCalendarDate(node.last_check)) continue;
    const normalized = node.last_check.replace(' ', 'T').replace('t', 'T').replace(/z$/, 'Z');
    const ms = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(normalized) ? normalized : normalized + '+08:00');
    if (Number.isFinite(ms) && ms > latestMs) { latest = node.last_check; latestMs = ms; }
  }
  return latest;
}

function summarize(nodes: PublishedNode[]) {
  const counts = { total: nodes.length, alive: 0, dead: 0, unknown: 0, checking: 0 };
  const countries = new Map<string, number>(), types = new Map<string, number>();
  for (const node of nodes) {
    counts[node.status as 'alive' | 'dead' | 'unknown' | 'checking']++;
    countries.set(node.country, (countries.get(node.country) || 0) + 1);
    types.set(node.type, (types.get(node.type) || 0) + 1);
  }
  const order = (left: [string, number], right: [string, number]) => right[1] - left[1] || left[0].localeCompare(right[0]);
  return { ...counts,
    countries: [...countries].sort(order).map(([country, count]) => ({ country, count })),
    types: [...types].sort(order).map(([type, count]) => ({ type, count })),
    last_check: latestCheck(nodes),
  };
}

async function inventory(ctx: Context) {
  const load = async () => {
    const settings = await getSettings(ctx.env);
    const rows = await ctx.env.DB.prepare(`SELECT id,name,type,country,status,latency_ms,last_check FROM nodes
      WHERE disabled=0 AND (?=0 OR status<>'dead') ORDER BY pinned DESC,created,id LIMIT ?`)
      .bind(settings.exclude_dead_in_sub ? 1 : 0, USER_PORTAL_MAX_NODES + 1).all<PublishedNode>();
    if (rows.results.length > USER_PORTAL_MAX_NODES) return null;
    const nodes = rows.results.map(row => ({
      id: String(row.id), name: String(row.name), type: String(row.type), country: String(row.country),
      status: statuses.has(row.status) ? row.status : 'unknown',
      latency_ms: typeof row.latency_ms === 'number' && Number.isFinite(row.latency_ms) && row.latency_ms >= 0 ? row.latency_ms : null,
      last_check: typeof row.last_check === 'string' ? row.last_check : null,
    }));
    return { nodes, summary: summarize(nodes) };
  };
  return ctx.env.CLOUD ? ctx.env.CLOUD.memo('my-inventory', 300_000, load) : load();
}

function boundedInteger(value: string | null, fallback: number, min: number, max: number): number | null {
  if (value === null) return fallback;
  if (!/^(?:0|[1-9]\d*)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function nodeFilters(params: URLSearchParams) {
  const allowed = ['q', 'country', 'status', 'sort', 'offset', 'limit', 'ids'];
  for (const key of allowed) if (params.getAll(key).length > 1) return null;
  const q = (params.get('q') || '').trim().toLowerCase(), country = params.get('country') || '';
  const status = params.get('status') || '', sort = params.get('sort') || 'default';
  const offset = boundedInteger(params.get('offset'), 0, 0, 5000), limit = boundedInteger(params.get('limit'), 50, 1, 100);
  if (q.length > 100 || country.length > 16 || status && !statuses.has(status) ||
    !['default', 'name', 'latency'].includes(sort) || offset === null || limit === null) return null;
  let ids: Set<string> | null = null;
  if (params.has('ids')) {
    const raw = params.get('ids')!;
    const values = raw === '' ? [] : raw.split(',');
    if (values.length > 100 || values.some(value => !/^[\w-]{1,128}$/.test(value))) return null;
    ids = new Set(values);
  }
  return { q, country, status, sort, offset, limit, ids };
}

async function compatibility(ctx: Context, target: SubscriptionTarget) {
  const load = async () => {
    const settings = await getSettings(ctx.env);
    let inventory;
    try { inventory = await exportNodes(ctx.env, USER_PORTAL_MAX_NODES); }
    catch (error) {
      if (!(error instanceof PublicError) || !['节点数量超过导出处理上限', '节点详情超过导出处理上限'].includes(error.message)) throw error;
      return { target, eligible: 0, exported: 0, skipped: 0, groups: 0, ready: false,
        checked_at: now(), issues: ['线路目录超过个人工作台处理上限，请联系管理员。'] };
    }
    const nodes = selectExportNodes(inventory, target, settings, ctx.env.CLOUD?.exportTemplate?.(), ctx.env.CLOUD?.smartGroups?.());
    const eligible = nodes.length;
    let exported = 0, groups = 0;
    const issues: string[] = [];
    try {
      const { info } = renderExport(nodes, target, settings, { clashDownload: target === 'clash' });
      exported = info.proxy_count;
      groups = info.group_count;
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      issues.push('线路配置暂时无法生成，请联系管理员检查。');
    }
    const skipped = Math.max(0, eligible - exported);
    if (!eligible) issues.push('当前没有可发布的线路，请联系管理员。');
    else if (!exported && !issues.length) issues.push('当前线路不支持此格式，请选择其他订阅格式。');
    if (skipped && exported) issues.push('有 ' + skipped + ' 条线路无法完整转换，已从此格式中跳过。');
    return { target, eligible, exported, skipped, groups, ready: exported > 0, checked_at: now(), issues };
  };
  return ctx.env.CLOUD ? ctx.env.CLOUD.memo('my-check-' + target, 300_000, load) : load();
}

export const userPortalRoutes: Record<string, Handler> = {
  'GET /api/my/overview': async ctx => {
    const owner = await account(ctx);
    if (owner instanceof Response) return owner;
    const published = owner.status === 'approved' ? await inventory(ctx) : undefined;
    if (owner.status === 'approved' && published === null) return fail('线路目录超过个人工作台处理上限，请联系管理员。', 503);
    const { id, username, role, created } = owner;
    return ok({ profile: { id, username, role, created }, subscription: {
      status: owner.status || 'none', request_note: owner.request_note || '', review_note: owner.review_note || '',
      created: owner.requested_at, updated: owner.updated, reviewed_at: owner.reviewed_at,
    }, inventory: published?.summary || null });
  },
  'GET /api/my/nodes': async ctx => {
    const owner = await account(ctx, true);
    if (owner instanceof Response) return owner;
    const filters = nodeFilters(ctx.url.searchParams);
    if (!filters) return fail('线路筛选参数无效，分页每次最多 100 条，收藏最多 100 条');
    const published = await inventory(ctx);
    if (!published) return fail('线路目录超过个人工作台处理上限，请联系管理员。', 503);
    const matches = published.nodes.filter(node =>
      (!filters.ids || filters.ids.has(node.id)) && (!filters.country || node.country === filters.country) &&
      (!filters.status || node.status === filters.status) && (!filters.q ||
        [node.name, node.type, node.country, countryLabel(node.country)[1]].some(value => value.toLowerCase().includes(filters.q))));
    if (filters.sort === 'name') matches.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    if (filters.sort === 'latency') matches.sort((a, b) =>
      (a.latency_ms ?? Infinity) - (b.latency_ms ?? Infinity) || a.id.localeCompare(b.id));
    return ok({ nodes: matches.slice(filters.offset, filters.offset + filters.limit), total: published.nodes.length,
      filtered: matches.length, offset: filters.offset, limit: filters.limit, summary: published.summary });
  },
  'GET /api/my/subscription/check': async ctx => {
    const owner = await account(ctx, true);
    if (owner instanceof Response) return owner;
    const target = ctx.url.searchParams.get('target') ?? 'clash';
    let invalidParameter = false;
    ctx.url.searchParams.forEach((_value, key) => { if (key !== 'target' || ctx.url.searchParams.getAll(key).length !== 1) invalidParameter = true; });
    if (invalidParameter || !formats.has(target)) return fail('订阅格式无效');
    return ok({ check: await compatibility(ctx, target as SubscriptionTarget) });
  },
  'POST /api/my/subscription/rotate': async ctx => {
    const owner = await account(ctx, true);
    if (owner instanceof Response) return owner;
    const previous = ctx.data.expected_token;
    if (typeof previous !== 'string' || !/^uk-[a-f0-9]{48}$/.test(previous)) return fail('当前订阅链接无效，请刷新后重试');
    const token = 'uk-' + randomHex(24), updated = now();
    const ledgerInstalled = await subscriptionAccessLedgerSchemaInstalled(ctx.env.DB);
    const ledgerGuard = ledgerInstalled ? ` AND ${SUBSCRIPTION_ACCESS_LEDGER_SQL_VALID}` : '';
    const statements = ledgerInstalled ? [subscriptionAccessLedgerGuardStatement(ctx.env.DB)] : [];
    statements.push(ctx.env.DB.prepare(`UPDATE user_subscriptions SET token=?,updated=?
      WHERE user_id=? AND status='approved' AND token=?
      AND EXISTS(SELECT 1 FROM users WHERE id=? AND role='user' AND session_version=?)
      ${ledgerGuard} RETURNING token,updated`)
      .bind(token, updated, owner.id, previous, owner.id, ctx.session!.version));
    if (ledgerInstalled) statements.push(
      subscriptionAccessLedgerInsertStatement(ctx.env.DB, { userId: owner.id, event: 'rotated', previousStatus: 'approved',
        status: 'approved', actorId: owner.id, actorRole: 'user', at: updated }),
      subscriptionAccessLedgerPruneStatement(ctx.env.DB));
    const results = await ctx.env.DB.batch(statements);
    if (ledgerInstalled && !subscriptionAccessLedgerGuardIsValid(results[0])) return fail('订阅授权历史账本损坏，拒绝更改', 503);
    const changed = subscriptionAccessLedgerReturnedRow(results[ledgerInstalled ? 1 : 0]) as unknown as { token: string; updated: string } | null;
    return changed ? ok(changed) : fail('订阅链接或开通状态已变化，请刷新后重试', 409);
  },
};
