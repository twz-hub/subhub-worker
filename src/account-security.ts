import type { Context, Handler } from './types';
import { fail, ok, randomHex } from './util';

function requireAdmin(ctx: Context): Response | null {
  if (!ctx.session) return fail('请先登录', 401);
  return ctx.session.role === 'admin' ? null : fail('需要管理员权限', 403);
}

const SECURITY_ROUTES: Record<string, Handler> = {
  'GET /api/security/summary': async ctx => {
    const denied = requireAdmin(ctx);
    if (denied) return denied;
    const current = Math.floor(Date.now() / 1000);
    const [accounts, attempts] = await ctx.env.DB.batch<any>([
      ctx.env.DB.prepare(`SELECT COUNT(*) AS accounts,
        SUM(CASE WHEN role='admin' THEN 1 ELSE 0 END) AS admins,
        SUM(CASE WHEN substr(password_sha,1,7)='pbkdf2$' THEN 1 ELSE 0 END) AS current_hashes,
        SUM(CASE WHEN length(password_sha)=64 AND password_sha NOT GLOB '*[^0-9a-f]*' THEN 1 ELSE 0 END) AS legacy_hashes
        FROM users`),
      ctx.env.DB.prepare(`SELECT
        SUM(CASE WHEN username GLOB 'ip:*' AND failures>=100 AND locked_until>? THEN 1 ELSE 0 END) AS locked_login_ips,
        SUM(CASE WHEN username GLOB 'login:*' AND failures>=10 AND locked_until>? THEN 1 ELSE 0 END) AS locked_login_pairs,
        SUM(CASE WHEN username GLOB 'register-attempt:*' AND failures>=30 AND locked_until>? THEN 1 ELSE 0 END) AS registration_throttles,
        MAX(CASE WHEN username='auth-work:login' AND locked_until>? THEN failures ELSE 0 END) AS password_work_reserved
        FROM login_attempts`).bind(current, current, current, current),
    ]);
    const accountRow = accounts.results[0] || {};
    const attemptRow = attempts.results[0] || {};
    return ok({
      accounts: {
        total: Number(accountRow.accounts || 0),
        administrators: Number(accountRow.admins || 0),
        pbkdf2_passwords: Number(accountRow.current_hashes || 0),
        legacy_sha256_passwords: Number(accountRow.legacy_hashes || 0),
      },
      protections: {
        password_min_length: 12,
        password_max_length: 256,
        pbkdf2_iterations: 100000,
        session_lifetime_days: 7,
        login_lockout_minutes: 5,
        login_ip_attempt_limit: 100,
        login_pair_attempt_limit: 10,
        locked_login_ips: Number(attemptRow.locked_login_ips || 0),
        locked_login_pairs: Number(attemptRow.locked_login_pairs || 0),
        registration_window_minutes: 5,
        registration_attempt_limit: 30,
        registration_throttles: Number(attemptRow.registration_throttles || 0),
      },
      session_model: 'signed-cookie-versioned',
      login_audit: {
        scope: 'active_reservation_windows',
        password_work_window_seconds: 60,
        password_work_limit: 60,
        password_work_reserved: Number(attemptRow.password_work_reserved || 0),
        password_work_throttled: Number(attemptRow.password_work_reserved || 0) >= 60,
        stores_rejected_request_history: false,
      },
    });
  },
  'POST /api/security/revoke-sessions': async ctx => {
    const denied = requireAdmin(ctx);
    if (denied) return denied;
    const userId = ctx.data.user_id;
    if (typeof userId !== 'string' || !/^[\w-]{1,128}$/.test(userId)) return fail('用户编号无效');
    if (userId === ctx.session?.id) return fail('不能撤销当前管理员会话；请使用退出登录或重置密码');
    const updated = await ctx.env.DB.prepare(`UPDATE users SET session_version=? WHERE id=? RETURNING id`)
      .bind(randomHex(), userId).first<{ id: string }>();
    if (!updated) return fail('用户不存在', 404);
    return ok({ revoked: true });
  },
};

export const accountSecurityRoutes = SECURITY_ROUTES;
