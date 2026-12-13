# API 错误与内部码

## 公开响应

`fail` 返回 JSON `{ok:false,error:<可展示文本>,...可选字段}`，默认 HTTP 400。当前没有为所有 API 提供统一公开 `code`；调用方不能假定 `error` 是机器码，也不应通过中文文案判断重试策略。优先按 HTTP 状态、`Retry-After`、`quota`、`auth`、`need_admin` 等明确字段处理。不同调用边界可能返回不同补充字段，并非每个同状态响应都具备它们。

| HTTP | 常见含义 | 调用方行为 |
| --- | --- | --- |
| 400 | 参数/JSON/解析/完整性校验错误 | 修正输入；不会自动开启出站或部分恢复 |
| 401 | 无有效会话 | 重新登录；可能有 auth/setup_required |
| 403 | 权限、Origin、订阅密钥/签名或出站策略拒绝 | 不盲目重试；管理员也不能绕过禁用的远程策略 |
| 404 | 未知接口或资源不存在 | 核对方法/路径及资源 ID |
| 405 | 已知路径方法错误、非 GET 订阅请求 | 使用路由表规定方法 |
| 408 | 请求体超时或取消 | 用户确认后重新提交，先检查状态避免重复操作 |
| 409 | 写租约占用、审批竞争、初始化/账号约束 | 刷新状态后重试或解决冲突 |
| 413 | 已知长度超限或小正文流式超限 | 缩小正文；普通流式/结构边界也可能为 400 |
| 415 | POST 非 application/json | 发送正确 Content-Type |
| 429 | 登录/导入/订阅限流或测活预算暂停 | 有 Retry-After 时遵守；部分预算响应只有 quota |
| 500 | 未分类意外异常 | 固定脱敏提示，不返回异常详情 |
| 503 | 数据库/用量保护、必需配置或 DO 功能缺失 | 检查配置/额度；不要自动部署或执行生产迁移 |

正文正常为最大 8 MiB；账号小正文 8 KiB；恢复 32 MiB。请求体解析阶段区分已知 Content-Length、流式大小、超时、JSON 结构，故不承诺所有超限只返回 413。错误响应沿统一安全头处理，API 不公开缓存。成功导出或 304 不用错误 JSON envelope。

## 集中 AppSignal 映射

下面是 `error-response.ts` 识别的**内部异常码**，不是公开 `code` 字段。除固定脱敏日志事件外不记录异常原文。

| 内部码 | HTTP | 公开补充/语义 |
| --- | --- | --- |
| `REMOTE_HTTP_DISABLED` | 403 | remote_http_enabled:false，部署策略禁止出站 |
| `CONFIG_SESSION_SECRET` | 503 | 会话签名配置缺失 |
| `REQUEST_BODY_TIMEOUT` | 408 | 正文超时 |
| `REQUEST_CANCELLED` | 408 | 请求取消 |
| `FREE_D1_BUDGET` | 503 | quota:true，应用用量保护 |
| `FREE_D1_QUOTA` | 503 | quota:true，D1 配额类拒绝 |
| `FREE_HEALTH_BUDGET` | 429 | quota:true，测活预算暂停 |
| `BUSY_DATA_WRITE` | 409 | 数据更新租约占用 |
| `DATABASE_OPERATION_FAILED` | 503 | 固定数据库提示及 database_operation_failed 日志事件 |
| `D1_COLUMN_NOTFOUND` | 503 | 同上，不能从响应获取列名 |
| `UNMETERED_D1_OPERATION` | 503 | 同上，阻断绕过计量的调用 |

`PublicError` 转为 HTTP 400，并保留由代码控制的验证消息；这不意味着允许把供应商 URL、凭证或任意远端异常包装成 PublicError。其他异常（包括没有集中映射的 AppSignal）统一 HTTP 500，正文固定，日志只写 `application_request_failed`。内部调度/同步观测另有固定小写 code，不能与 HTTP 公开字段或上述 AppSignal 混用。

## 重试与副作用

来源导入/预览/显式同步/预检共享正式 DO 的既有限流预算，429 通常附 `retry_after` 与 `Retry-After`。订阅 admission、登录等有自己的窗口；不能把不同限流窗口合并。应用预算恢复提示不等于 Cloudflare 账号总额度实时计量。

意外失败不保证请求没有执行任何动作；写后响应丢失、DO 保存失败及网络重试都须先查询现状。正文哈希命中、来源保留旧数据、审计记录、签名 nonce 与备份恢复各有专项语义，参见对应契约。日志和监控只保留脱敏固定事件；本地测试不是线上安全与计费保证。
