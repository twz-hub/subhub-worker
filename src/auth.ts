import type { Context, Handler, Session } from './types';
import { AppSignal, base64Decode, base64Encode, fail, id, json, now, ok, randomHex, safeEqual, sha256, str, textEncoder } from './util';

const COOKIE = 'subhub_panel', HOST_COOKIE = '__Host-subhub_panel', TTL = 7 * 86400;
const REGISTRATION_WINDOW_SECONDS = 86400;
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
async function verifyPassword(password: string, hash: string) {
  if (isLegacyPasswordHash(hash)) return safeEqual(await sha256(password), hash);
  const [, salt] = hash.split('$');
  return hash.startsWith('pbkdf2$') && salt?.length === 32 && safeEqual(await hashPassword(password, salt), hash);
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
  try {
    const [payload, sig] = value.split('.');
    if (!sig || !safeEqual(await signature(payload, secret(ctx)), sig)) return null;
    const data = JSON.parse(base64Decode(payload) || '{}');
    if (!Number.isFinite(data.exp) || data.exp < Date.now() || data.exp > Date.now() + TTL * 1000 + 60000) return null;
    const user = await ctx.env.DB.prepare('SELECT id,username,role,session_version FROM users WHERE id=?').bind(data.id).first<any>();
    if (!user || user.session_version !== data.version) return null;
    return { id: user.id, username: user.username, role: user.role, version: user.session_version };
  } catch (error) {
    if (error instanceof AppSignal && error.code.startsWith('FREE_D1_')) throw error;
    return null;
  }
}
async function loginResponse(ctx: Context, user: any) {
  const payload = base64Encode(JSON.stringify({ id: user.id, version: user.session_version, exp: Date.now() + TTL * 1000 })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return json({ ok: true, username: user.username, role: user.role }, 200, { 'Set-Cookie': cookie(ctx, payload + '.' + await signature(payload, secret(ctx))) });
}
const publicPaths = new Set(['/api/panel/status', '/api/me', '/api/login', '/api/setup', '/api/register']);
const readPaths = new Set(['/api/my/subscription']);
export async function authorize(ctx: Context): Promise<Response | null> {
  if (publicPaths.has(ctx.url.pathname)) return null;
  ctx.session = await getSession(ctx) || undefined;
  if (!ctx.session) return fail('请先登录', 401, { auth: true, setup_required: !await hasUsers(ctx) });
  if (ctx.session.role === 'admin') return null;
  if (ctx.request.method === 'GET' && readPaths.has(ctx.url.pathname)) return null;
  if (ctx.request.method === 'POST' && ['/api/my/subscription/request', '/api/logout', '/api/users/password'].includes(ctx.url.pathname)) return null;
  return fail('需要管理员权限', 403, { need_admin: true });
}

interface Attempt { username: string; locked_until: number }
async function reserveAttempt(ctx: Context, username: string): Promise<Attempt | null> {
  const current = Math.floor(Date.now() / 1000);
  // Reserve before password hashing: a conditional SQL write also limits concurrent isolates.
  return ctx.env.DB.prepare(`INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,1,?,?)
    ON CONFLICT(username) DO UPDATE SET
    failures=CASE WHEN locked_until <= ? THEN 1 ELSE failures+1 END,
    locked_until=CASE WHEN locked_until <= ? THEN ? ELSE locked_until END,updated_at=?
    WHERE locked_until <= ? OR failures < 10
    RETURNING username,locked_until`)
    .bind(username, current + 300, current, current, current, current + 300, current, current).first<Attempt>();
}
async function reserveRegistration(ctx: Context, key: string): Promise<Attempt | null> {
  const current = Math.floor(Date.now() / 1000);
  return ctx.env.DB.prepare(`INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,1,?,?)
    ON CONFLICT(username) DO UPDATE SET failures=1,locked_until=?,updated_at=?
    WHERE locked_until <= ? RETURNING username,locked_until`)
    .bind(key, current + REGISTRATION_WINDOW_SECONDS, current, current + REGISTRATION_WINDOW_SECONDS,
      current, current).first<Attempt>();
}
async function releaseRegistration(ctx: Context, attempt: Attempt): Promise<void> {
  try {
    await ctx.env.DB.prepare('DELETE FROM login_attempts WHERE username=? AND locked_until=?')
      .bind(attempt.username, attempt.locked_until).run();
  } catch { console.error('registration_reservation_release_failed'); }
}
async function releaseAttempts(ctx: Context, ...attempts: Attempt[]): Promise<void> {
  // Refund only this successful request; never erase concurrent attempts or a newer window.
  await ctx.env.DB.batch(attempts.map(attempt => ctx.env.DB.prepare(`UPDATE login_attempts SET failures=failures-1
    WHERE username=? AND locked_until=? AND failures>0`).bind(attempt.username, attempt.locked_until)));
}

export const authRoutes: Record<string, Handler> = {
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
    if (!reserved) return fail('尝试过于频繁，请 5 分钟后再试', 429);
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
    if (!await reserveAttempt(ctx, 'register-attempt:' + ip)) return fail('注册尝试过多，请 5 分钟后再试', 429);
    const username = str(ctx.data.username).trim();
    if (!/^[a-zA-Z0-9_-]{2,32}$/.test(username) || !passwordValid(ctx.data.password)) {
      return fail('用户名需为 2–32 位字母、数字、下划线或连字符，密码需为 12–256 位');
    }
    if (await ctx.env.DB.prepare('SELECT 1 FROM users WHERE username=?').bind(username).first()) return fail('用户名已存在', 409);
    if (Number((await ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>())?.n) >= 500) {
      return fail('账号数量已达上限，请联系管理员', 409);
    }
    const registration = await reserveRegistration(ctx, 'register:' + ip);
    if (!registration) return fail('此 IP 注册过于频繁，请 24 小时后再试', 429);
    const user = { id: id(), username, role: 'user', session_version: randomHex() };
    let result: { meta: { changes: number } };
    try {
      const passwordHash = await hashPassword(ctx.data.password);
      result = await ctx.env.DB.prepare(`INSERT OR IGNORE INTO users(id,username,password_sha,role,created,session_version)
        SELECT ?,?,?,'user',?,? WHERE (SELECT COUNT(*) FROM users)<500`)
        .bind(user.id, username, passwordHash, now(), user.session_version).run();
    } catch (error) {
      await releaseRegistration(ctx, registration);
      throw error;
    }
    if (!result.meta.changes) {
      await releaseRegistration(ctx, registration);
      return fail('用户名已存在或账号数量已达上限', 409);
    }
    // Successful registrations also consume the IP allowance to bound public signup writes.
    return loginResponse(ctx, user);
  },
  'POST /api/login': async ctx => {
    secret(ctx);
    const username = str(ctx.data.username).trim().slice(0, 32).toLowerCase();
    const password = str(ctx.data.password);
    if (!await hasUsers(ctx)) return fail('请先初始化管理员', 401, { auth: true, setup_required: true });
    const ipKey = 'ip:' + (ctx.request.headers.get('CF-Connecting-IP') || 'local');
    const ipAttempt = await reserveAttempt(ctx, ipKey);
    if (!ipAttempt) return fail('登录尝试过多，请 5 分钟后再试', 429);
    if (!/^[a-z0-9_-]{2,32}$/.test(username)) return fail('用户名或密码不正确', 401);
    const user = await ctx.env.DB.prepare('SELECT * FROM users WHERE username=?').bind(username).first<any>();
    if (!user || password.length > 256 || !await verifyPassword(password, user.password_sha)) {
      return fail('用户名或密码不正确', 401);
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
    await releaseAttempts(ctx, ipAttempt);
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
    const result = await ctx.env.DB.prepare('INSERT OR IGNORE INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
      .bind(user.id, user.username, await hashPassword(ctx.data.password), user.role, user.created, randomHex()).run();
    return result.meta.changes ? ok({ user }) : fail('用户名已存在', 409);
  },
  'POST /api/users/password': async ctx => {
    if (!passwordValid(ctx.data.password)) return fail('密码需为 12–256 位');
    const user = await ctx.env.DB.prepare('SELECT * FROM users WHERE id=?').bind(str(ctx.data.id)).first<any>();
    if (!user) return fail('用户不存在', 404);
    if (ctx.session!.role !== 'admin' && (ctx.session!.id !== user.id ||
        typeof ctx.data.old_password !== 'string' || ctx.data.old_password.length > 256 ||
        !await verifyPassword(ctx.data.old_password, user.password_sha))) return fail('旧密码不正确', 403);
    await ctx.env.DB.prepare('UPDATE users SET password_sha=?,session_version=? WHERE id=?')
      .bind(await hashPassword(ctx.data.password), randomHex(), user.id).run();
    return ok();
  },
  'POST /api/users/delete': async ctx => {
    if (str(ctx.data.id) === ctx.session!.id) return fail('不能删除当前登录账号');
    const result = await ctx.env.DB.prepare(`DELETE FROM users WHERE id=? AND (role != 'admin' OR (SELECT COUNT(*) FROM users WHERE role='admin') > 1)`)
      .bind(str(ctx.data.id)).run();
    return result.meta.changes ? ok() : fail('用户不存在或是最后一个管理员', 409);
  },
  'POST /api/users/wipe': async () => fail('云端面板必须保留管理员，不能关闭登录保护', 409),
};
