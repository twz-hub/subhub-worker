# 管理员操作审计

审计记录来自已鉴权管理员的固定白名单操作：节点/来源修改、设置、密钥、恢复、账号管理、签名链接签发/撤销及业务备份下载。登录、注册、普通用户、未知接口、正文预览及后台测活不记录。鉴权前拒绝不算管理员操作；请求体在 coordinator 前置阶段被拒绝的请求也不保证有记录。

记录只包含递增 `id`、UTC `at`、固定 `action`（方法和静态路径）、HTTP `status`、`outcome: success|rejected|failed` 和固定 `actor: admin`。不保存用户名、账户 ID、IP、查询字符串、节点/来源名称、URL、token、nonce、请求体、响应体或原始错误。所有管理员共享 actor，不能据此追责具体账号；`success` 表示 HTTP 状态小于 400，不等于业务内容必然变化。

当前 coordinator 在 DO 中持久化审计状态，最多保留 200 条且最长 7 天，读取和追加时清理过期记录，无需单独调度。审计不增加 D1 写入，业务备份不包含这些记录。`GET /api/audit` 查询本身不产生记录。`GET /api/audit/export` 与业务备份下载属于白名单操作，管理员导出后会新增一条操作记录，后续查询的匹配数可能因此变化。各 coordinator 的记录彼此独立。

管理员 `GET /api/audit` 接受 `limit=1..100`（默认 50）、`before=<递增ID>`、`since=<UTC 毫秒时间>`、`action=<固定审计动作>` 和 `outcome=success|rejected|failed`。未知参数、重复参数和白名单外的值会被拒绝。普通用户和匿名请求不能读取。无 coordinator 时返回 503。

十七期新增 `since`，与[审计导出](audit-export.md)共用时间和动作筛选规则。`GET /api/audit?since=2026-12-12T12:00:00.000Z&outcome=failed&limit=10` 返回指定时刻及之后的失败记录，每页最多 10 条。时间必须是有效的 UTC 时间，精确到三位毫秒并以 `Z` 结尾。未来时间、空值和无效日历日期均返回 400。只有显式传入 `since` 时，响应的 `filters` 才包含该字段，否则仍只包含 `action` 和 `outcome`。

顶层 `matchingEntries` 是当前保留记录中同时符合 `since`、`action` 和 `outcome` 的条数，在应用 `before` 和 `limit` 前计算。`retention` 始终统计全部保留记录，最老记录按事件时间 `at` 确定。响应按审计 ID 倒序分页。继续翻页时沿用相同筛选条件，把 `nextCursor` 作为下一次的 `before`，仅获取 ID 小于游标的匹配项。每次请求都读取当前保留窗口，新增或过期记录可能改变总数，分页无法恢复已清理的记录。

Phase 12 adds `retention.retainedEntries` and `retention.capacityPercent` to the
response. They report the current normalized, unfiltered retained entry count
and its percentage of the fixed 200-entry cap, rounded to one decimal place.
This is bounded retention-pressure context, not a completeness signal; the
seven-day expiry and pagination behavior are unchanged.

Phase 13 adds `retention.expiringWithin24Hours`, the count of currently
retained entries whose seven-day expiry is within the next 24 hours. It is
bounded by the same 200-entry cap and reports retention turnover context only;
it does not extend, reorder, or otherwise change retention.

Phase 14 adds `retention.oldestEntryAgeMs`, the age of the oldest currently
retained entry at response time, clamped to zero for clock skew and null when
the log is empty. It describes retained-window span only and does not change
retention or pagination.

Phase 15 adds `retention.expiringByOutcome`, a fixed-key breakdown of entries
within 24 hours of the seven-day expiry by `success`, `rejected`, and `failed`.
Its counts sum to `expiringWithin24Hours`; it exposes no identities and does
not change expiry or pagination.

Phase 16 adds `retention.nextExpiryAt`, the UTC expiry instant of the oldest
entry currently within the next-24-hour expiry window. It is null when no
retained entry is due to expire within that window and does not change cleanup.

这是有界运维留痕，不是不可篡改、不可抵赖或完整安全审计。记录处理异常只输出固定 `audit_record_deferred`，不得使已完成业务变成失败响应；DO 持久化整体失败仍沿用既有失败行为。原始错误不进入审计；异常响应沿应用已有错误脱敏逻辑处理。
