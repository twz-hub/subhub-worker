import { readLimited } from './fetch';
import { InvalidUtf8Error } from './fetch';
import { API_JSON_LIMITS, assertJsonTextLimits } from './json-limits';
import { AppSignal, fail, PublicError } from './util';
import { canonicalApiPath } from './api-version';

export const SMALL_JSON_BODY_LIMIT = 8 * 1024;
export const SMALL_JSON_BODY_TIMEOUT_MS = 5_000;
const smallJsonPaths = new Set([
  '/api/login', '/api/register', '/api/setup',
  '/api/my/subscription/request', '/api/my/subscription/rotate', '/api/users/create', '/api/users/password', '/api/logout',
  '/api/me/password', '/api/me/sessions/revoke-all', '/api/me/sessions/revoke',
  '/api/security/revoke-sessions',
  '/api/subs/governance', '/api/ops/capacity-alerts',
  '/api/ops/capacity-alerts/idempotency/cleanup',
  '/api/subscriptions/signed-link/revoke-token',
  '/api/health/probe-fairness/emergency-recovery',
  '/api/health/probe-fairness/emergency-recovery/review',
  '/api/subs/changes/redrive-budget/subscriptions',
]);

export function isSmallJsonPost(request: Request): boolean {
  return request.method === 'POST' && smallJsonPaths.has(canonicalApiPath(new URL(request.url).pathname) || '');
}

function rejectBody(request: Request, message: string, status: number): Response {
  if (request.body && !request.body.locked) void request.body.cancel().catch(() => {});
  return fail(message, status);
}

export async function readSmallJsonBody(request: Request): Promise<{ text: string; data: Record<string, any> } | Response> {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return rejectBody(request, '请求必须为 application/json', 415);
  }
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) return rejectBody(request, '不允许跨站请求', 403);
  if (Number(request.headers.get('Content-Length')) > SMALL_JSON_BODY_LIMIT) {
    return rejectBody(request, '请求超过 8 KiB 限制', 413);
  }
  let text: string;
  try { text = await readLimited(request.body, SMALL_JSON_BODY_LIMIT, SMALL_JSON_BODY_TIMEOUT_MS, request.signal); }
  catch (error) {
    if (error instanceof AppSignal && error.code === 'REQUEST_BODY_TIMEOUT') return fail('请求体读取超时，请重试', 408);
    if (error instanceof AppSignal && error.code === 'REQUEST_CANCELLED') return fail('请求已取消，请重试', 408);
    if (error instanceof InvalidUtf8Error) return fail('请求 JSON 无效', 400);
    if (error instanceof PublicError) return fail('请求超过 8 KiB 限制', 413);
    return fail('请求 JSON 无效', 400);
  }
  let data: unknown;
  try {
    assertJsonTextLimits(text || '{}', API_JSON_LIMITS);
    data = JSON.parse(text || '{}');
  } catch (error) {
    return fail(error instanceof PublicError ? error.message : '请求 JSON 无效', 400);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('请求内容必须为 JSON 对象');
  return { text, data: data as Record<string, any> };
}

// Buffer small public/user bodies outside the queue; handlers still authorize them.
export async function prepareSmallJsonRequest(request: Request): Promise<Request | Response> {
  if (!isSmallJsonPost(request)) return request;
  const body = await readSmallJsonBody(request);
  if (body instanceof Response) return body;
  const headers = new Headers(request.headers);
  headers.delete('Content-Length');
  headers.delete('Transfer-Encoding');
  return new Request(request, { headers, body: body.text || '{}' });
}
