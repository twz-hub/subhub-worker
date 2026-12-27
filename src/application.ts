import type { Context, Env, Handler } from './types';
import { apiRoutes, subscriptionResponse } from './api';
import { authRoutes, authorize } from './auth';
import { subscriptionAccessRoutes } from './subscription-access';
import { accountSecurityRoutes } from './account-security';
import { healthAnalyticsRoutes } from './health-analytics';
import { subscriptionToolRoutes } from './subscription-tools';
import { userPortalRoutes } from './user-portal';
import { AppSignal, fail, PublicError, secureHeaders, sha256 } from './util';
import { errorResponse } from './error-response';
import { INBOUND_BODY_TIMEOUT_MS, MAX_BODY, readLimited } from './fetch';
import { BACKUP_MAX_BODY, parseBackup } from './backup-format';
import { API_JSON_LIMITS, assertJsonTextLimits } from './json-limits';
import { ensureIdentity } from './identity';
import { isSmallJsonPost, readSmallJsonBody } from './request-body';
import { isAuditedAction } from './audit-log';
import { API_VERSION, canonicalApiRequest } from './api-version';

const routes = { ...apiRoutes, ...authRoutes, ...subscriptionAccessRoutes, ...accountSecurityRoutes, ...healthAnalyticsRoutes, ...subscriptionToolRoutes, ...userPortalRoutes };
const methods = new Map<string, string[]>();
for (const route of Object.keys(routes)) {
  const [method, path] = route.split(' ');
  methods.set(path, [...(methods.get(path) || []), method]);
}

export const isApplicationRoute = (path: string) => methods.has(path);

function methodNotAllowed(path: string, allowed = methods.get(path)): Response {
  const response = fail('方法不允许', 405);
  if (allowed?.length) response.headers.set('Allow', allowed.join(', '));
  return response;
}

const preparedBodies = new WeakMap<Request, Record<string, any>>();
const admittedRequests = new WeakMap<Request, { env: Env; owner: string }>();
const rateLimitedAdminAuditActions = new Set([
  'GET /api/subscription-requests/history',
  'POST /api/subscription-requests/review',
  'GET /api/backups/protections',
  'GET /api/backups',
  'POST /api/backups/protections',
  'GET /api/subs/sync/staged/history/export',
  'GET /api/subs/sync/history/export',
  'POST /api/subs/sync/preview',
  'POST /api/subs/sync/circuit/repair',
  'POST /api/rate-limits/alerts/report-subscriptions/retry-policy',
  'POST /api/rate-limits/alerts/report-subscriptions',
  'POST /api/export/plans/history/retention-alerts/batch',
  'POST /api/export/plans/history/retention-profiles',
  'POST /api/export/plans/history/retention-profiles/import',
  'POST /api/export/plans/history/retention-alert-strategies',
  'POST /api/export/plans/history/retention-alert-strategies/apply',
  'POST /api/export/plans/history/retention-integrity/scheduler',
  'POST /api/export/plans/history/retention-integrity/run',
  'POST /api/export/plans/history/retention-integrity/recover',
  'POST /api/audit/filter-presets/restore',
  'POST /api/subscriptions/signed-link/revoke-token',
]);

function recordAdminAudit(env: Env, action: string, status: number) {
  try {
    void Promise.resolve(env.CLOUD?.recordAdminAudit?.({ action, status }))
      .catch(() => console.error('audit_record_deferred'));
  } catch { console.error('audit_record_deferred'); }
}

async function prepareApiDispatch(request: Request, env: Env): Promise<{ ctx: Context; route: Handler } | Response> {
  const url = new URL(request.url);
  const ctx: Context = { request, url, env, data: {} };
  const route = routes[request.method + ' ' + url.pathname];
  if (!route) return methods.has(url.pathname) ? methodNotAllowed(url.pathname) : fail('接口不存在', 404);
  if (request.method === 'POST') {
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return fail('请求必须为 application/json', 415);
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return fail('不允许跨站请求', 403);
  }
  const authError = await authorize(ctx);
  if (authError) {
    if (ctx.session && env.CLOUD?.recordApiSecurityOutcome && (authError.status === 403 || authError.status === 404)) {
      env.CLOUD.recordApiSecurityOutcome(await sha256('api-owner:' + ctx.session.id), authError.status);
    }
    return authError;
  }
  if (env.CLOUD?.admitApiRequest) {
    const owner = ctx.session ? await sha256('api-owner:' + ctx.session.id) : '';
    const admitted = admittedRequests.get(request);
    if (!admitted || admitted.env !== env || admitted.owner !== owner) {
      const retry = env.CLOUD.admitApiRequest(request.method, url.pathname, owner);
      if (retry > 0) {
        const action = request.method + ' ' + url.pathname;
        if (ctx.session?.role === 'admin' && rateLimitedAdminAuditActions.has(action) && isAuditedAction(action)) {
          recordAdminAudit(env, action, 429);
        }
        const response = fail('接口请求过于频繁，请稍后重试', 429, { retry_after: retry });
        response.headers.set('Retry-After', String(retry));
        return response;
      }
      admittedRequests.set(request, { env, owner });
    }
  }
  return { ctx, route };
}

async function readRequestBody(request: Request, pathname: string): Promise<Record<string, any> | Response> {
  if (isSmallJsonPost(request)) {
    const body = await readSmallJsonBody(request);
    return body instanceof Response ? body : body.data;
  }
  const limit = pathname === '/api/restore' ? BACKUP_MAX_BODY : MAX_BODY;
  const label = `${limit / 1024 / 1024} MiB`;
  if (Number(request.headers.get('Content-Length')) > limit) return fail(`请求超过 ${label} 限制`, 413);
  try {
    const text = await readLimited(request.body, limit, INBOUND_BODY_TIMEOUT_MS, request.signal) || '{}';
    const data = pathname === '/api/restore' ? parseBackup(text) : (assertJsonTextLimits(text, API_JSON_LIMITS), JSON.parse(text));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('请求内容必须为 JSON 对象');
    return data;
  } catch (error) {
    if (error instanceof AppSignal && ['REQUEST_BODY_TIMEOUT', 'REQUEST_CANCELLED'].includes(error.code)) throw error;
    if (error instanceof PublicError) return fail(error.message, 400);
    return fail(`请求 JSON 无效或超过 ${label} 限制`, 400);
  }
}

export async function preauthorizeApplicationRequest(request: Request, env: Env): Promise<Response | null> {
  try {
    const canonical = canonicalApiRequest(request);
    if (canonical instanceof Response) return secureResponse(canonical, request.url);
    request = canonical;
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith('/sub/')) return secureResponse(methodNotAllowed(pathname, ['GET']), request.url);
    const dispatch = await prepareApiDispatch(request, env);
    return dispatch instanceof Response ? secureResponse(dispatch, request.url) : null;
  } catch (error) {
    return secureResponse(errorResponse(error), request.url);
  }
}

export async function prepareApplicationRequestBody(request: Request): Promise<Response | null> {
  try {
    const canonical = canonicalApiRequest(request);
    if (canonical instanceof Response) return secureResponse(canonical, request.url);
    request = canonical;
    const data = await readRequestBody(request, new URL(request.url).pathname);
    if (data instanceof Response) return secureResponse(data, request.url);
    preparedBodies.set(request, data);
    return null;
  } catch (error) {
    return secureResponse(errorResponse(error), request.url);
  }
}

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (request.signal.aborted) return cancelledRequestResponse(request);
  if (url.pathname.startsWith('/sub/')) {
    if (request.method !== 'GET') return methodNotAllowed(url.pathname, ['GET']);
    const ctx: Context = { request, url, env, data: {} };
    return subscriptionResponse(ctx);
  }
  const dispatch = await prepareApiDispatch(request, env);
  if (request.signal.aborted) return cancelledRequestResponse(request);
  if (dispatch instanceof Response) return dispatch;
  const { ctx, route } = dispatch;
  const action = request.method + ' ' + url.pathname;
  const record = async (response: Response) => {
    if (ctx.session && env.CLOUD?.recordApiSecurityOutcome) {
      const owner = await sha256('api-owner:' + ctx.session.id);
      env.CLOUD.recordApiSecurityOutcome(owner, response.status);
    }
    if (ctx.session?.role === 'admin' && isAuditedAction(action)) {
      recordAdminAudit(env, action, response.status);
    }
    return response;
  };
  try {
  if (ctx.session) await ensureIdentity(env);
  if (request.signal.aborted) return record(cancelledRequestResponse(request));
  if (ctx.session?.role === 'admin' && ['/api/restore', '/api/backups/restore', '/api/backup', '/api/backups/download', '/api/backups/refresh'].includes(url.pathname)) env.CLOUD?.invalidate();
  if (request.method === 'POST') {
    const data = preparedBodies.get(request) ?? await readRequestBody(request, url.pathname);
    if (data instanceof Response) return record(data);
    ctx.data = data;
  }
  if (request.signal.aborted) return record(cancelledRequestResponse(request));
  return record(await route(ctx));
  } catch (error) { return record(errorResponse(error)); }
}

export function secureResponse(response: Response, requestUrl?: string | URL): Response {
  const headers = secureHeaders(response.headers, requestUrl);
  if (requestUrl && /^\/api(?:\/|$)/.test(new URL(requestUrl).pathname)) headers.set('X-Subhub-API-Version', API_VERSION);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function cancelledRequestResponse(request: Request): Response {
  return secureResponse(fail('请求已取消，请重试', 408), request.url);
}

export async function applicationFetch(request: Request, env: Env): Promise<Response> {
  let response: Response;
  try {
    const canonical = canonicalApiRequest(request);
    response = canonical instanceof Response ? canonical : await handle(canonical, env);
  }
  catch (error) { response = errorResponse(error); }
  return secureResponse(response, request.url);
}
