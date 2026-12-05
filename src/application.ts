import type { Context, Env } from './types';
import { apiRoutes, subscriptionResponse } from './api';
import { authRoutes, authorize } from './auth';
import { subscriptionAccessRoutes } from './subscription-access';
import { accountSecurityRoutes } from './account-security';
import { healthAnalyticsRoutes } from './health-analytics';
import { subscriptionToolRoutes } from './subscription-tools';
import { AppSignal, fail, PublicError, secureHeaders } from './util';
import { errorResponse } from './error-response';
import { INBOUND_BODY_TIMEOUT_MS, MAX_BODY, readLimited } from './fetch';
import { BACKUP_MAX_BODY, parseBackup } from './backup-format';
import { API_JSON_LIMITS, assertJsonTextLimits } from './json-limits';
import { ensureIdentity } from './identity';
import { isSmallJsonPost, readSmallJsonBody } from './request-body';

const routes = { ...apiRoutes, ...authRoutes, ...subscriptionAccessRoutes, ...accountSecurityRoutes, ...healthAnalyticsRoutes, ...subscriptionToolRoutes };
const methods = new Map<string, string[]>();
for (const route of Object.keys(routes)) {
  const [method, path] = route.split(' ');
  methods.set(path, [...(methods.get(path) || []), method]);
}

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const ctx: Context = { request, url, env, data: {} };
  if (url.pathname.startsWith('/sub/')) {
    if (request.method !== 'GET') return fail('方法不允许', 405);
    return subscriptionResponse(ctx);
  }
  const route = routes[request.method + ' ' + url.pathname];
  if (!route) return fail(methods.has(url.pathname) ? '方法不允许' : '接口不存在', methods.has(url.pathname) ? 405 : 404);
  if (request.method === 'POST') {
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return fail('请求必须为 application/json', 415);
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return fail('不允许跨站请求', 403);
  }
  const authError = await authorize(ctx);
  if (authError) return authError;
  if (ctx.session) await ensureIdentity(env);
  if (ctx.session?.role === 'admin' && ['/api/restore', '/api/backup', '/api/backups/download'].includes(url.pathname)) env.CLOUD?.invalidate();
  if (request.method === 'POST') {
    if (isSmallJsonPost(request)) {
      const body = await readSmallJsonBody(request);
      if (body instanceof Response) return body;
      ctx.data = body.data;
    } else {
      const limit = url.pathname === '/api/restore' ? BACKUP_MAX_BODY : MAX_BODY;
      const label = `${limit / 1024 / 1024} MiB`;
      if (Number(request.headers.get('Content-Length')) > limit) return fail(`请求超过 ${label} 限制`, 413);
      try {
        const text = await readLimited(request.body, limit, INBOUND_BODY_TIMEOUT_MS, request.signal) || '{}';
        if (url.pathname === '/api/restore') ctx.data = parseBackup(text);
        else { assertJsonTextLimits(text, API_JSON_LIMITS); ctx.data = JSON.parse(text); }
      }
      catch (error) {
        if (error instanceof AppSignal && error.code === 'REQUEST_BODY_TIMEOUT') throw error;
        if (error instanceof PublicError) return fail(error.message, 400);
        return fail(`请求 JSON 无效或超过 ${label} 限制`, 400);
      }
      if (!ctx.data || typeof ctx.data !== 'object' || Array.isArray(ctx.data)) return fail('请求内容必须为 JSON 对象');
    }
  }
  return route(ctx);
}

export function secureResponse(response: Response, requestUrl?: string | URL): Response {
  const headers = secureHeaders(response.headers, requestUrl);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function applicationFetch(request: Request, env: Env): Promise<Response> {
  let response: Response;
  try { response = await handle(request, env); }
  catch (error) { response = errorResponse(error); }
  return secureResponse(response, request.url);
}
