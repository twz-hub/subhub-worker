import type { Context, Handler } from './types';
import { fail, now, ok, PublicError, randomHex, sha256, textEncoder } from './util';
import { parseSubscriptionAccessHistoryQuery, querySubscriptionAccessLedger, readSubscriptionAccessLedger,
  serializeSubscriptionAccessHistory, SUBSCRIPTION_ACCESS_LEDGER_LIMITS, SUBSCRIPTION_ACCESS_LEDGER_SQL_VALID,
  subscriptionAccessLedgerSchemaInstalled,
  subscriptionAccessLedgerGuardIsValid, subscriptionAccessLedgerGuardStatement,
  subscriptionAccessLedgerInsertStatement, subscriptionAccessLedgerPruneStatement,
  subscriptionAccessLedgerReturnedRow, SubscriptionAccessHistoryCursorError } from './subscription-access-ledger';

interface SubscriptionAccess {
  user_id: string;
  status: 'pending' | 'approved' | 'rejected' | 'disabled';
  token: string | null;
  request_note: string;
  review_note: string;
  created: string;
  updated: string;
  reviewed_at: string | null;
}

function requireRole(ctx: Context, role: 'user' | 'admin') {
  if (!ctx.session) return fail('请先登录', 401);
  if (ctx.session.role !== role) return fail(role === 'admin' ? '需要管理员权限' : '仅普通用户可申请订阅', 403);
  return null;
}

function validNote(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === 'string' && value.length <= 500);
}

function subscriptionView(row: SubscriptionAccess | null, includeToken = true) {
  return {
    status: row?.status || 'none',
    request_note: row?.request_note || '',
    review_note: row?.review_note || '',
    created: row?.created || null,
    updated: row?.updated || null,
    reviewed_at: row?.reviewed_at || null,
    ...(includeToken && row?.status === 'approved' ? { token: row.token } : {}),
  };
}

async function userExists(ctx: Context, userId: string) {
  return ctx.env.DB.prepare("SELECT id FROM users WHERE id=? AND role='user'").bind(userId).first();
}

async function subscriptionFor(ctx: Context, userId: string) {
  return ctx.env.DB.prepare(`SELECT s.* FROM user_subscriptions s JOIN users u ON u.id=s.user_id
    WHERE s.user_id=? AND u.role='user'`).bind(userId).first<SubscriptionAccess>();
}

export const subscriptionAccessRoutes: Record<string, Handler> = {
  'GET /api/my/subscription': async ctx => {
    const denied = requireRole(ctx, 'user');
    if (denied) return denied;
    const throttled = await ctx.env.CLOUD?.subscriptionDownload?.('user:' + ctx.session!.id, false);
    if (throttled) return throttled;
    if (!await userExists(ctx, ctx.session!.id)) return fail('账号不可用', 403);
    return ok({ subscription: subscriptionView(await subscriptionFor(ctx, ctx.session!.id)) });
  },
  'POST /api/my/subscription/request': async ctx => {
    const denied = requireRole(ctx, 'user');
    if (denied) return denied;
    if (!validNote(ctx.data.note)) return fail('申请说明必须为不超过 500 字符的文本');
    const userId = ctx.session!.id;
    const throttled = await ctx.env.CLOUD?.subscriptionDownload?.('user:' + userId, false);
    if (throttled) return throttled;
    if (!await userExists(ctx, userId)) return fail('账号不可用', 403);
    const at = now();
    const previous = await subscriptionFor(ctx, userId);
    const reapplication = previous?.status === 'rejected' || previous?.status === 'disabled';
    const ledgerInstalled = await subscriptionAccessLedgerSchemaInstalled(ctx.env.DB);
    const ledgerGuard = ledgerInstalled ? ` AND ${SUBSCRIPTION_ACCESS_LEDGER_SQL_VALID}` : '';
    const statements = ledgerInstalled ? [subscriptionAccessLedgerGuardStatement(ctx.env.DB)] : [];
    statements.push(ctx.env.DB.prepare(`INSERT INTO user_subscriptions(user_id,status,request_note,created,updated)
      SELECT id,'pending',?,?,? FROM users WHERE id=? AND role='user'${ledgerGuard}
      ON CONFLICT(user_id) DO UPDATE SET status='pending',token=NULL,request_note=excluded.request_note,
        review_note='',updated=excluded.updated,reviewed_at=NULL
      WHERE ?=1 AND user_subscriptions.status=?${ledgerGuard} RETURNING user_id,status`)
      .bind((ctx.data.note || '').trim(), at, at, userId, reapplication ? 1 : 0, previous?.status ?? 'pending'));
    if (ledgerInstalled) statements.push(
      subscriptionAccessLedgerInsertStatement(ctx.env.DB, { userId, event: reapplication ? 'reapplied' : 'requested',
        previousStatus: previous?.status ?? null, status: 'pending', actorId: userId, actorRole: 'user', at }),
      subscriptionAccessLedgerPruneStatement(ctx.env.DB));
    const results = await ctx.env.DB.batch(statements);
    if (ledgerInstalled && !subscriptionAccessLedgerGuardIsValid(results[0])) return fail('订阅授权历史账本损坏，拒绝更改', 503);
    const writeResult = results[ledgerInstalled ? 1 : 0];
    const current = await subscriptionFor(ctx, userId);
    if (!current) return fail('账号不可用', 403);
    if (!subscriptionAccessLedgerReturnedRow(writeResult)) {
      return fail(current.status === 'pending' ? '申请正在审核中，无法重复提交' :
        current.status === 'approved' ? '订阅已开通，无需重复申请' : '申请状态已变化，请刷新后重试', 409);
    }
    return ok({ subscription: subscriptionView(current) });
  },
  'GET /api/subscription-requests': async ctx => {
    const denied = requireRole(ctx, 'admin');
    if (denied) return denied;
    const rows = await ctx.env.DB.prepare(`SELECT s.user_id,u.username,s.status,s.request_note,s.review_note,
      s.created,s.updated,s.reviewed_at FROM user_subscriptions s JOIN users u ON u.id=s.user_id
      WHERE u.role='user' ORDER BY CASE s.status WHEN 'pending' THEN 0 ELSE 1 END,s.updated DESC,s.user_id`).all();
    return ok({ requests: rows.results });
  },
  'POST /api/subscription-requests/review': async ctx => {
    const denied = requireRole(ctx, 'admin');
    if (denied) return denied;
    const { user_id: userId, action, note } = ctx.data;
    if (typeof userId !== 'string' || !userId || userId.length > 128) return fail('用户编号无效');
    if (!['approve', 'reject', 'disable'].includes(action)) return fail('审核操作无效');
    if (!validNote(note)) return fail('审核说明必须为不超过 500 字符的文本');
    const current = await subscriptionFor(ctx, userId);
    if (!current) return fail('订阅申请不存在', 404);
    if (action === 'approve' && current.status === 'approved') {
      return ok({ subscription: { user_id: userId, ...subscriptionView(current, false) } });
    }
    const expected = action === 'disable' ? 'approved' : 'pending';
    if (current.status !== expected) return fail('申请状态已变化，请刷新后重试', 409);
    const status = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'disabled';
    const at = now();
    const ledgerInstalled = await subscriptionAccessLedgerSchemaInstalled(ctx.env.DB);
    const ledgerGuard = ledgerInstalled ? ` AND ${SUBSCRIPTION_ACCESS_LEDGER_SQL_VALID}` : '';
    const statements = ledgerInstalled ? [subscriptionAccessLedgerGuardStatement(ctx.env.DB)] : [];
    statements.push(ctx.env.DB.prepare(`UPDATE user_subscriptions SET status=?,token=?,review_note=?,updated=?,reviewed_at=?
        WHERE user_id=? AND status=? AND EXISTS(SELECT 1 FROM users WHERE id=? AND role='user')
          ${ledgerGuard} RETURNING *`)
      .bind(status, action === 'approve' ? 'uk-' + randomHex(24) : null, (note || '').trim(), at, at, userId, expected, userId));
    if (ledgerInstalled) statements.push(
      subscriptionAccessLedgerInsertStatement(ctx.env.DB, { userId, event: action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'disabled',
        previousStatus: expected, status, actorId: ctx.session!.id, actorRole: 'admin', at }),
      subscriptionAccessLedgerPruneStatement(ctx.env.DB));
    const results = await ctx.env.DB.batch(statements);
    if (ledgerInstalled && !subscriptionAccessLedgerGuardIsValid(results[0])) return fail('订阅授权历史账本损坏，拒绝更改', 503);
    const updated = subscriptionAccessLedgerReturnedRow(results[ledgerInstalled ? 1 : 0]) as unknown as SubscriptionAccess | null;
    if (updated) return ok({ subscription: { user_id: userId, ...subscriptionView(updated, false) } });
    const latest = await subscriptionFor(ctx, userId);
    if (action === 'approve' && latest?.status === 'approved') {
      return ok({ subscription: { user_id: userId, ...subscriptionView(latest, false) } });
    }
    return fail('申请状态已变化，请刷新后重试', 409);
  },
  'GET /api/subscription-requests/history': async ctx => {
    const denied = requireRole(ctx, 'admin');
    if (denied) return denied;
    if (!await subscriptionAccessLedgerSchemaInstalled(ctx.env.DB)) return fail('订阅授权历史账本尚未迁移', 503);
    let query;
    try { query = parseSubscriptionAccessHistoryQuery(ctx.url.searchParams); }
    catch (error) {
      if (error instanceof PublicError) return fail(error.message, 400);
      throw error;
    }
    const results = await ctx.env.DB.batch([
      ctx.env.DB.prepare(`SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name='user_subscription_access_events'),0) AS sequence,
        (SELECT COUNT(*) FROM user_subscription_access_events) AS retainedCount`),
      ctx.env.DB.prepare(`SELECT revision,schema_version,user_id,event_code,previous_status,status,actor_id,actor_role,occurred_at
        FROM user_subscription_access_events ORDER BY revision LIMIT ${SUBSCRIPTION_ACCESS_LEDGER_LIMITS.entries + 1}`),
    ]);
    const metaRows = (results[0] as { results?: unknown[] })?.results;
    const rows = (results[1] as { results?: unknown[] })?.results;
    const read = readSubscriptionAccessLedger(metaRows?.[0], rows ?? []);
    if (read.degraded) return fail('订阅授权历史账本损坏，拒绝读取', 503);
    let history;
    try { history = querySubscriptionAccessLedger(read, query); }
    catch (error) {
      if (error instanceof SubscriptionAccessHistoryCursorError) return fail(error.message, 409);
      throw error;
    }
    const generatedAt = now();
    const output = serializeSubscriptionAccessHistory(history, query.format, generatedAt);
    if (textEncoder.encode(output.body).byteLength > 131072) return fail('订阅授权历史导出超过大小上限', 503);
    const digest = await sha256(output.body);
    const headers = new Headers({ 'Content-Type': output.contentType, 'Cache-Control': 'no-store, private',
      'X-Subhub-Subscription-Access-History-SHA256': digest,
      'X-Subhub-Subscription-Access-History-Bytes': String(textEncoder.encode(output.body).byteLength),
      'X-Subhub-Subscription-Access-History-Sequence': String(history.sequence),
      'X-Subhub-Subscription-Access-History-Partial': String(history.partial) });
    if (query.format !== 'json') headers.set('Content-Disposition', `attachment; filename="${output.filename}"`);
    return new Response(output.body, { headers });
  },
};
