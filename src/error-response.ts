import { AppSignal, fail, PublicError } from './util';
import { REMOTE_HTTP_DISABLED_MESSAGE } from './outbound-policy';

export function errorResponse(error: unknown): Response {
  if (error instanceof AppSignal) {
    if (error.code === 'REMOTE_HTTP_DISABLED') return fail(REMOTE_HTTP_DISABLED_MESSAGE, 403, { remote_http_enabled: false });
    if (error.code === 'CONFIG_SESSION_SECRET') return fail('服务尚未配置会话密钥', 503);
    if (error.code === 'REQUEST_BODY_TIMEOUT') return fail('请求体读取超时，请重试', 408);
    if (error.code === 'REQUEST_CANCELLED') return fail('请求已取消，请重试', 408);
    if (error.code === 'FREE_D1_BUDGET' || error.code === 'FREE_D1_QUOTA') return fail('今日应用用量保护已触发，请在下一次北京时间 08:01 后重试；后台任务将保留进度', 503, { quota: true });
    if (error.code === 'FREE_HEALTH_BUDGET') return fail('今日巡检预算已用完，云端将在预算恢复后继续；可以先查看现有结果', 429, { quota: true });
    if (error.code === 'BUSY_DATA_WRITE') return fail('数据正在更新，请稍后重试', 409);
    if (['DATABASE_OPERATION_FAILED', 'D1_COLUMN_NOTFOUND', 'UNMETERED_D1_OPERATION'].includes(error.code)) {
      console.error('database_operation_failed');
      return fail('数据库操作失败，请确认已应用迁移或检查云端配额', 503);
    }
  }
  if (error instanceof PublicError) return fail(error.message, 400);
  console.error('application_request_failed');
  return fail('操作失败，请稍后重试', 500);
}
