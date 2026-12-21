import type { Context, Handler, Session } from './types';
import { deviceCategory } from './device-sessions';
import { AppSignal, base64Decode, base64Encode, fail, id, json, now, ok, randomHex, safeEqual, sha256, str, textEncoder } from './util';
import { anonymousAdmissionPath } from './api-rate-limits';

const COOKIE = 'subhub_panel', HOST_COOKIE = '__Host-subhub_panel', TTL = 7 * 86400;
const ATTEMPT_WINDOW_SECONDS = 300;
const LOGIN_WORK_KEY = 'auth-work:login', LOGIN_WORK_LIMIT = 60, LOGIN_WORK_WINDOW_SECONDS = 60;
const REGISTRATION_MESSAGE = '注册请求已处理，请尝试登录；如无法登录，请更换用户名或联系管理员。';
const base64Url = (value: string) => base64Encode(value).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
function secret(ctx: Context) {
  const value = ctx.env.SESSION_SECRET;
  if (!value || value.length < 32 || value.startsWith('replace-')) throw new AppSignal('CONFIG_SESSION_SECRET');
  return value;
}
async function signature(value: string, key: string) {
  const cryptoKey = await crypto.subtle.importKey('raw', textEncoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, textEncoder.encode(value)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function hashPassword(password: string, salt = randomHex(16)) {
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: textEncoder.encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
  return `pbkdf2$${salt}$${[...new Uint8Array(bits)].map(v => v.toString(16).padStart(2, '0')).join('')}`;
}
const isLegacyPasswordHash = (hash: string) => /^[a-f0-9]{64}$/.test(hash);
const usesPbkdf2PasswordHash = (hash: string) => hash.startsWith('pbkdf2$') && hash.split('$')[1]?.length === 32;
async function verifyPassword(password: string, hash: string) {
  if (isLegacyPasswordHash(hash)) return safeEqual(await sha256(password), hash);
  const [, salt] = hash.split('$');
  return usesPbkdf2PasswordHash(hash) && salt?.length === 32 && safeEqual(await hashPassword(password, salt), hash);
}
function passwordValid(value: unknown) { return typeof value === 'string' && value.length >= 12 && value.length <= 256; }
function cookie(ctx: Context, value: string, age = TTL) {
  const secure = ctx.url.protocol === 'https:';
  return `${secure ? HOST_COOKIE : COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;
}
async function hasUsers(ctx: Context) { return Boolean(await ctx.env.DB.prepare('SELECT 1 FROM users LIMIT 1').first()); }

export async function getSession(ctx: Context): Promise<Session | null> {
  const name = ctx.url.protocol === 'https:' ? HOST_COOKIE : COOKIE;
  const values = ctx.request.headers.get('Cookie')?.split(';').map(v => v.trim())
    .filter(v => v.startsWith(name + '=')) || [];
  if (values.length !== 1) return null;
  const value = values[0].slice(name.length + 1);
  if (!value || value.length > 2048) return null;
  let data: any;
  try {
    // Authenticate one canonical payload/signature pair; never ignore trailing segments.
    const parts = /^([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/.exec(value);
    if (!parts) return null;
    const [, payload, sig] = parts;
    if (!safeEqual(await signature(payload, secret(ctx)), sig)) return null;
    const decoded = base64Decode(payload);
    if (!decoded || base64Url(decoded) !== payload) return null;
    data = JSON.parse(decoded);
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        typeof data.id !== 'string' || !data.id || data.id.length > 128 ||
        typeof data.version !== 'string' || !data.version || data.version.length > 128 ||
        !Number.isSafeInteger(data.exp) || data.exp <= Date.now() || data.exp > Date.now() + TTL * 1000 + 60000) return null;
    if (data.sid !== undefined && (typeof data.sid !== 'string' || !/^[a-f0-9]{32}$/.test(data.sid))) return null;
  } catch (error) {
    if (error instanceof AppSignal) throw error;
    return null;
  }
  const user = await ctx.env.DB.prepare('SELECT id,username,role,session_version FROM users WHERE id=?').bind(data.id).first<any>();
  if (!user || user.session_version !== data.version) return null;
  if (data.sid && !await ctx.env.CLOUD?.checkDeviceSession?.(user.id, user.session_version, data.sid)) return null;
  return { id: user.id, username: user.username, role: user.role, version: user.session_version, ...(data.sid ? { sid: data.sid } : {}) };
}
async function loginResponse(ctx: Context, user: any) {
  const createdAt = Date.now(), exp = createdAt + TTL * 1000;
  const sid = ctx.env.CLOUD?.registerDeviceSession ? randomHex(16) : undefined;
  if (sid && !await ctx.env.CLOUD!.registerDeviceSession!({ sid, userId: user.id, version: user.session_version,
    device: deviceCategory(ctx.request.headers.get('User-Agent')), createdAt, lastSeenAt: createdAt, expiresAt: exp })) {
    return fail('会话容量已满，请撤销旧设备后重试', 503);
  }
  const payload = base64Url(JSON.stringify({ id: user.id, version: user.session_version, exp, ...(sid ? { sid } : {}) }));
  return json({ ok: true, username: user.username, role: user.role }, 200, { 'Set-Cookie': cookie(ctx, payload + '.' + await signature(payload, secret(ctx))) });
}
const publicPaths = new Set(['/api/panel/status', '/api/me', '/api/login', '/api/setup', '/api/register']);
const readPaths = new Set(['/api/my/subscription', '/api/me/sessions', '/api/my/overview', '/api/my/nodes', '/api/my/subscription/check',
  '/api/audit/export-templates/execute']);
export async function authorize(ctx: Context): Promise<Response | null> {
  if (publicPaths.has(ctx.url.pathname)) return null;
  ctx.session = await getSession(ctx) || undefined;
  if (!ctx.session) {
    const retry = ctx.env.CLOUD?.admitApiRequest?.(ctx.request.method,
      anonymousAdmissionPath(ctx.request.method, ctx.url.pathname), '') ?? 0;
    if (retry > 0) {
      const response = fail('接口请求过于频繁，请稍后重试', 429, { retry_after: retry });
      response.headers.set('Retry-After', String(retry));
      return response;
    }
    return fail('请先登录', 401, { auth: true, setup_required: !await hasUsers(ctx) });
  }
  if (ctx.session.role === 'admin') return null;
  if (ctx.request.method === 'GET' && (readPaths.has(ctx.url.pathname) ||
      ['/api/rate-limits/alerts/report-subscriptions', '/api/rate-limits/alerts/report-subscriptions/delivery-audit']
        .includes(ctx.url.pathname) && ctx.url.searchParams.has('groupId'))) return null;
  if (ctx.request.method === 'POST' && ['/api/my/subscription/request', '/api/my/subscription/rotate', '/api/logout', '/api/me/password', '/api/me/sessions/revoke-all', '/api/me/sessions/revoke'].includes(ctx.url.pathname)) return null;
  return fail('需要管理员权限', 403, { need_admin: true });
}

interface Attempt { username: string; locked_until: number }
async function reserveAttempt(ctx: Context, username: string, limit = 10, windowSeconds = ATTEMPT_WINDOW_SECONDS): Promise<Attempt | null> {
  const current = Math.floor(Date.now() / 1000);
  // Reserve before password hashing: a conditional SQL write also limits concurrent isolates.
  return ctx.env.DB.prepare(`INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,1,?,?)
    ON CONFLICT(username) DO UPDATE SET
    failures=CASE WHEN locked_until <= ? THEN 1 ELSE failures+1 END,
    locked_until=CASE WHEN locked_until <= ? THEN ? ELSE locked_until END,updated_at=?
    WHERE locked_until <= ? OR failures < ?
    RETURNING username,locked_until`)
    .bind(username, current + windowSeconds, current, current, current,
      current + windowSeconds, current, current, limit).first<Attempt>();
}
async function attemptLimit(ctx: Context, key: string): Promise<Response> {
  const current = Math.floor(Date.now() / 1000);
  const attempt = await ctx.env.DB.prepare('SELECT locked_until FROM login_attempts WHERE username=?').bind(key).first<Attempt>();
  const retryAfter = Math.max(1, (attempt?.locked_until ?? current + ATTEMPT_WINDOW_SECONDS) - current);
  return json({ ok: false, error: '请求过于频繁，请稍后重试', retry_after: retryAfter }, 429,
    { 'Retry-After': String(retryAfter) });
}
async function releaseAttempts(ctx: Context, ...attempts: Attempt[]): Promise<void> {
  // Refund only this successful request; never erase concurrent attempts or a newer window.
  await ctx.env.DB.batch(attempts.map(attempt => ctx.env.DB.prepare(`UPDATE login_attempts SET failures=failures-1
    WHERE username=? AND locked_until=? AND failures>0`).bind(attempt.username, attempt.locked_until)));
}

export const authRoutes: Record<string, Handler> = {
  'GET /api/me/sessions': async ctx => {
    if (!ctx.session) return fail('请先登录', 401);
    return ok({ sessions: await ctx.env.CLOUD?.deviceSessions?.(ctx.session.id, ctx.session.version, ctx.session.sid) || [],
      managed: Boolean(ctx.env.CLOUD?.deviceSessions), currentSessionManaged: Boolean(ctx.session.sid),
      legacySessions: 'not_enumerable_use_revoke_all', limit: 20 });
  },
  'POST /api/me/sessions/revoke': async ctx => {
    if (!ctx.session) return fail('请先登录', 401);
    if (typeof ctx.data.id !== 'string' || !/^[a-f0-9]{32}$/.test(ctx.data.id)) return fail('会话编号无效');
    if (!ctx.env.CLOUD?.revokeDeviceSession) return fail('设备会话管理不可用', 503);
    if (!await ctx.env.CLOUD.revokeDeviceSession(ctx.session.id, ctx.session.version, ctx.data.id)) return fail('会话不存在', 404);
    return json({ ok: true, revoked: true }, 200, ctx.data.id === ctx.session.sid ? { 'Set-Cookie': cookie(ctx, '', 0) } : {});
  },
  'GET /api/panel/status': async ctx => ok({ protected: true, setup_required: !await hasUsers(ctx) }),
  'GET /api/me': async ctx => {
    const session = await getSession(ctx);
    if (!session) return fail('请先登录', 401, { auth: true, authenticated: false, protected: true, setup_required: !await hasUsers(ctx) });
    return ok({ id: session.id, authenticated: true, username: session.username, role: session.role, protected: true });
  },
  'POST /api/setup': async ctx => {
    secret(ctx);
    if (await hasUsers(ctx)) return fail('管理员已经初始化', 409);
    const ipKey = 'setup:' + (ctx.request.headers.get('CF-Connecting-IP') || 'local');
    if (!ctx.env.SETUP_TOKEN || ctx.env.SETUP_TOKEN.length < 32 || ctx.env.SETUP_TOKEN.startsWith('replace-')) return fail('尚未配置初始化令牌', 503);
    const reserved = await reserveAttempt(ctx, ipKey);
    if (!reserved) return attemptLimit(ctx, ipKey);
    if (!safeEqual(str(ctx.data.setup_token), ctx.env.SETUP_TOKEN)) return fail('初始化令牌不正确', 403);
    const username = str(ctx.data.username).trim();
    if (!/^[a-zA-Z0-9_-]{2,32}$/.test(username) || !passwordValid(ctx.data.password)) return fail('用户名需为 2–32 位字母、数字或下划线，密码需为 12–256 位');
    const user = { id: id(), username, role: 'admin', session_version: randomHex() };
    const result = await ctx.env.DB.prepare(`INSERT INTO users(id,username,password_sha,role,created,session_version)
      SELECT ?,?,?,'admin',?,? WHERE NOT EXISTS(SELECT 1 FROM users)`)
      .bind(user.id, username, await hashPassword(ctx.data.password), now(), user.session_version).run();
    if (!result.meta.changes) return fail('管理员已经初始化', 409);
    await releaseAttempts(ctx, reserved);
    return loginResponse(ctx, user);
  },
  'POST /api/register': async ctx => {
    secret(ctx);
    if (!await hasUsers(ctx)) return fail('请先由管理员完成初始化', 409, { setup_required: true });
    const ip = ctx.request.headers.get('CF-Connecting-IP') || 'local';
    const attemptKey = 'register-attempt:' + ip;
    if (!await reserveAttempt(ctx, attemptKey, 30)) return attemptLimit(ctx, attemptKey);
    if (typeof ctx.data.username !== 'string') return fail('用户名和密码必须为文本');
    const username = ctx.data.username.trim();
    if (!/^[a-zA-Z0-9_-]{2,32}$/.test(username) || !passwordValid(ctx.data.password)) {
      return fail('用户名需为 2–32 位字母、数字、下划线或连字符，密码需为 12–256 位');
    }
    // Every registration attempt consumes the same short quota, preventing a quota-boundary oracle.
    const user = { id: id(), username, role: 'user', session_version: randomHex() };
    const passwordHash = await hashPassword(ctx.data.password);
    await ctx.env.DB.prepare(`INSERT OR IGNORE INTO users(id,username,password_sha,role,created,session_version)
      SELECT ?,?,?,'user',?,? WHERE (SELECT COUNT(*) FROM users)<500`)
      .bind(user.id, username, passwordHash, now(), user.session_version).run();
    // Occupied and newly created names have the same result and never authenticate callers.
    return json({ ok: true, message: REGISTRATION_MESSAGE }, 202);
  },
  'POST /api/login': async ctx => {
    secret(ctx);
    if (typeof ctx.data.username !== 'string' || typeof ctx.data.password !== 'string') {
      return fail('用户名和密码必须为文本');
    }
    const username = ctx.data.username.trim().toLowerCase();
    const password = ctx.data.password;
    if (!await hasUsers(ctx)) return fail('请先初始化管理员', 401, { auth: true, setup_required: true });
    const ipKey = 'ip:' + (ctx.request.headers.get('CF-Connecting-IP') || 'local');
    const ipAttempt = await reserveAttempt(ctx, ipKey, 100);
    if (!ipAttempt) return attemptLimit(ctx, ipKey);
    if (!/^[a-z0-9_-]{2,32}$/.test(username)) return fail('用户名或密码不正确', 401);
    const pairKey = 'login:' + (ctx.request.headers.get('CF-Connecting-IP') || 'local') + ':' + username;
    const pairAttempt = await reserveAttempt(ctx, pairKey);
    if (!pairAttempt) {
      await releaseAttempts(ctx, ipAttempt);
      return attemptLimit(ctx, pairKey);
    }
    if (password.length > 256) {
      return fail('用户名或密码不正确', 401);
    }
    // Count every valid-shaped request equally, including unknown usernames, to avoid a budget oracle.
    if (!await reserveAttempt(ctx, LOGIN_WORK_KEY, LOGIN_WORK_LIMIT, LOGIN_WORK_WINDOW_SECONDS)) {
      await releaseAttempts(ctx, ipAttempt, pairAttempt);
      return attemptLimit(ctx, LOGIN_WORK_KEY);
    }
    let user = await ctx.env.DB.prepare('SELECT * FROM users WHERE username=?').bind(username).first<any>();
    if (!user) {
      await hashPassword(password);
      return fail('用户名或密码不正确', 401);
    }
    if (!await verifyPassword(password, user.password_sha)) {
      if (!usesPbkdf2PasswordHash(user.password_sha)) await hashPassword(password);
      return fail('用户名或密码不正确', 401);
    }
    if (user.session_version === '') {
      // Legacy rows use an empty default; initialize once without overwriting a concurrent reset.
      await ctx.env.DB.prepare("UPDATE users SET session_version=? WHERE id=? AND session_version='' AND password_sha=?")
        .bind(randomHex(), user.id, user.password_sha).run();
      const current = await ctx.env.DB.prepare('SELECT * FROM users WHERE id=?').bind(user.id).first<any>();
      if (!current || typeof current.session_version !== 'string' || !current.session_version ||
          (current.password_sha !== user.password_sha && !await verifyPassword(password, current.password_sha))) {
        return fail('用户名或密码不正确', 401);
      }
      user = current;
    }
    if (isLegacyPasswordHash(user.password_sha)) {
      try {
        const upgradedHash = await hashPassword(password);
        await ctx.env.DB.prepare('UPDATE users SET password_sha=? WHERE id=? AND password_sha=?')
          .bind(upgradedHash, user.id, user.password_sha).run();
      } catch {
        console.error('legacy_password_upgrade_failed');
      }
    }
    await releaseAttempts(ctx, ipAttempt, pairAttempt);
    return loginResponse(ctx, user);
  },
  'POST /api/logout': async ctx => {
    await ctx.env.DB.prepare('UPDATE users SET session_version=? WHERE id=?').bind(randomHex(), ctx.session!.id).run();
    return json({ ok: true }, 200, { 'Set-Cookie': cookie(ctx, '', 0) });
  },
  'GET /api/users': async ctx => ok({ users: (await ctx.env.DB.prepare('SELECT id,username,role,created FROM users ORDER BY created').all()).results }),
  'POST /api/users/create': async ctx => {
    const username = str(ctx.data.username).trim();
    if (!/^[a-zA-Z0-9_-]{2,32}$/.test(username) || !passwordValid(ctx.data.password)) return fail('用户名需为 2–32 位字母、数字或下划线，密码需为 12–256 位');
    const user = { id: id(), username, role: ctx.data.role === 'admin' ? 'admin' : 'user', created: now() };
    const result = await ctx.env.DB.prepare(`INSERT OR IGNORE INTO users(id,username,password_sha,role,created,session_version)
      SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM users)<500`)
      .bind(user.id, user.username, await hashPassword(ctx.data.password), user.role, user.created, randomHex()).run();
    return result.meta.changes ? ok({ user }) : fail('用户名已存在或账号数量已达上限（500）', 409);
  },
  'POST /api/users/password': async ctx => {
    if (!ctx.session) return fail('请先登录', 401);
    if (ctx.session.role !== 'admin') return fail('需要管理员权限', 403, { need_admin: true });
    if (!passwordValid(ctx.data.password)) return fail('密码需为 12–256 位');
    const user = await ctx.env.DB.prepare('SELECT * FROM users WHERE id=?').bind(str(ctx.data.id)).first<any>();
    if (!user) return fail('用户不存在', 404);
    await ctx.env.DB.prepare('UPDATE users SET password_sha=?,session_version=? WHERE id=?')
      .bind(await hashPassword(ctx.data.password), randomHex(), user.id).run();
    return ok();
  },
  'POST /api/me/password': async ctx => {
    if (!ctx.session) return fail('请先登录', 401);
    if (!passwordValid(ctx.data.password)) return fail('密码需为 12–256 位');
    if (typeof ctx.data.old_password !== 'string' || !ctx.data.old_password.length || ctx.data.old_password.length > 256) {
      return fail('旧密码不正确', 403);
    }
    const key = 'password:' + ctx.session.id;
    const reserved = await reserveAttempt(ctx, key);
    if (!reserved) return attemptLimit(ctx, key);
    // Bind the lookup to the authenticated subject, never to a supplied target id.
    const user = await ctx.env.DB.prepare('SELECT * FROM users WHERE id=?').bind(ctx.session.id).first<any>();
    if (!user || user.session_version !== ctx.session.version || !await verifyPassword(ctx.data.old_password, user.password_sha)) {
      return fail('旧密码不正确', 403);
    }
    const updated = await ctx.env.DB.prepare('UPDATE users SET password_sha=?,session_version=? WHERE id=? AND session_version=?')
      .bind(await hashPassword(ctx.data.password), randomHex(), user.id, ctx.session.version).run();
    if (!updated.meta.changes) return fail('登录状态已变化，请重新登录', 401);
    await releaseAttempts(ctx, reserved);
    return json({ ok: true }, 200, { 'Set-Cookie': cookie(ctx, '', 0) });
  },
  'POST /api/me/sessions/revoke-all': async ctx => {
    if (!ctx.session) return fail('请先登录', 401);
    await ctx.env.DB.prepare('UPDATE users SET session_version=? WHERE id=? AND session_version=?')
      .bind(randomHex(), ctx.session.id, ctx.session.version).run();
    return json({ ok: true }, 200, { 'Set-Cookie': cookie(ctx, '', 0) });
  },
  'POST /api/users/delete': async ctx => {
    if (str(ctx.data.id) === ctx.session!.id) return fail('不能删除当前登录账号');
    const result = await ctx.env.DB.prepare(`DELETE FROM users WHERE id=? AND (role != 'admin' OR (SELECT COUNT(*) FROM users WHERE role='admin') > 1)`)
      .bind(str(ctx.data.id)).run();
    return result.meta.changes ? ok() : fail('用户不存在或是最后一个管理员', 409);
  },
  'POST /api/users/wipe': async () => fail('云端面板必须保留管理员，不能关闭登录保护', 409),
};
