import assert from 'node:assert/strict';
import test from 'node:test';
import { authorize } from '../src/auth.ts';
import type { Context } from '../src/types.ts';
import { errorResponse } from '../src/error-response.ts';
import { AppSignal, PublicError } from '../src/util.ts';

test('unknown application errors are generic 500 responses without internal details', async () => {
  const response = errorResponse(new Error('SENTINEL_INTERNAL_DETAIL token=private-value'));
  const body = await response.json() as { error: string };
  assert.equal(response.status, 500);
  assert.equal(body.error, '操作失败，请稍后重试');
  assert.doesNotMatch(JSON.stringify(body), /SENTINEL_INTERNAL_DETAIL|private-value/);
});

test('explicit public errors retain the established client validation response', async () => {
  const response = errorResponse(new PublicError('请输入有效的订阅地址'));
  const body = await response.json() as { error: string };
  assert.equal(response.status, 400);
  assert.equal(body.error, '请输入有效的订阅地址');
});

test('database operation failures return a fixed service error', async () => {
  const response = errorResponse(new AppSignal('DATABASE_OPERATION_FAILED'));
  const body = await response.json() as { error: string };
  assert.equal(response.status, 503);
  assert.equal(body.error, '数据库操作失败，请确认已应用迁移或检查云端配额');
});

test('quota and data lock errors retain their specific status and public messages', async () => {
  const quota = errorResponse(new AppSignal('FREE_D1_BUDGET'));
  const platformQuota = errorResponse(new AppSignal('FREE_D1_QUOTA'));
  const locked = errorResponse(new AppSignal('BUSY_DATA_WRITE'));
  const quotaBody = await quota.json() as { quota: boolean };
  const platformQuotaBody = await platformQuota.json() as { quota: boolean };
  const lockedBody = await locked.json() as { error: string };
  assert.equal(quota.status, 503);
  assert.equal(quotaBody.quota, true);
  assert.equal(platformQuota.status, 503);
  assert.equal(platformQuotaBody.quota, true);
  assert.equal(locked.status, 409);
  assert.equal(lockedBody.error, '数据正在更新，请稍后重试');
});

test('unauthenticated protected requests hit shared API admission before probing users', async () => {
  let admissions = 0, userProbes = 0;
  const env = { DB: { prepare(sql: string) { return { async first() {
    if (sql === 'SELECT 1 FROM users LIMIT 1') userProbes++;
    return null;
  } }; } }, CLOUD: { admitApiRequest() { admissions++; return admissions === 2 ? 17 : 0; } } } as any;
  const context = (): Context => {
    const url = new URL('https://panel.example.invalid/api/users');
    return { request: new Request(url), url, env, data: {} };
  };
  assert.equal((await authorize(context()))?.status, 401);
  const limited = await authorize(context());
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '17');
  assert.equal(userProbes, 1);
});
