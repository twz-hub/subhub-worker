import type { Context, Handler } from './types';
import { fail, now, ok, randomHex } from './util';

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
    // Check the conditional write result so concurrent duplicates cannot report a discarded note as saved.
    const result = await ctx.env.DB.prepare(`INSERT INTO user_subscriptions(user_id,status,request_note,created,updated)
      SELECT id,'pending',?,?,? FROM users WHERE id=? AND role='user'
      ON CONFLICT(user_id) DO UPDATE SET status='pending',token=NULL,request_note=excluded.request_note,
        review_note='',updated=excluded.updated,reviewed_at=NULL
      WHERE user_subscriptions.status IN ('rejected','disabled')`)
      .bind((ctx.data.note || '').trim(), at, at, userId).run();
    const current = await subscriptionFor(ctx, userId);
    if (!current) return fail('账号不可用', 403);
    if (!result.meta.changes) {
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
    const updated = await ctx.env.DB.prepare(`UPDATE user_subscriptions SET status=?,token=?,review_note=?,updated=?,reviewed_at=?
      WHERE user_id=? AND status=? AND EXISTS(SELECT 1 FROM users WHERE id=? AND role='user') RETURNING *`)
      .bind(status, action === 'approve' ? 'uk-' + randomHex(24) : null, (note || '').trim(), at, at, userId, expected, userId)
      .first<SubscriptionAccess>();
    if (updated) return ok({ subscription: { user_id: userId, ...subscriptionView(updated, false) } });
    const latest = await subscriptionFor(ctx, userId);
    if (action === 'approve' && latest?.status === 'approved') {
      return ok({ subscription: { user_id: userId, ...subscriptionView(latest, false) } });
    }
    return fail('申请状态已变化，请刷新后重试', 409);
  },
};
