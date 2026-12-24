import { fail } from './util';

export const API_VERSION = '1';
const canonicalRequests = new WeakMap<Request, Request>();
const versionPrefix = /^\/api\/v(?:\d|%)/i;

export function canonicalApiPath(path: string): string | null {
  if (!versionPrefix.test(path)) return path;
  if (!path.startsWith('/api/v1/')) return null;
  const suffix = path.slice('/api/v1'.length);
  if (!/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(suffix)) return null;
  const canonical = '/api' + suffix;
  return versionPrefix.test(canonical) ? null : canonical;
}

export function canonicalApiRequest(request: Request): Request | Response {
  const cached = canonicalRequests.get(request);
  if (cached) return cached;
  const url = new URL(request.url);
  const path = canonicalApiPath(url.pathname);
  if (path === null) {
    const response = fail('接口版本或路径不支持', 404);
    response.headers.set('X-Subhub-API-Version', API_VERSION);
    return response;
  }
  if (path === url.pathname) return request;
  url.pathname = path;
  const normalized = new Request(url, request);
  canonicalRequests.set(request, normalized);
  return normalized;
}
