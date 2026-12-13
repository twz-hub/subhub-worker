# 管理员操作审计

审计记录来自已鉴权管理员的固定白名单操作：节点/来源修改、设置、密钥、恢复、账号管理、签名链接签发/撤销及业务备份下载。登录、注册、普通用户、未知接口、正文预览及后台测活不记录。鉴权前拒绝不算管理员操作；请求体在 coordinator 前置阶段被拒绝的请求也不保证有记录。

记录只包含递增 `id`、UTC `at`、固定 `action`（方法和静态路径）、HTTP `status`、`outcome: success|rejected|failed` 和固定 `actor: admin`。不保存用户名、账户 ID、IP、查询字符串、节点/来源名称、URL、token、nonce、请求体、响应体或原始错误。所有管理员共享 actor，不能据此追责具体账号；`success` 表示 HTTP 状态小于 400，不等于业务内容必然变化。

状态存于当前 coordinator 的 DO，最多保留 200 条且最长 7 天，过期在读取/追加时清理，不为清理单独调度。新增 D1 写入为零；备份不包含 DO 审计记录。GET 不产生审计记录。DO 状态必须由 owning coordinator 持久化以支持跨重启；不同实例或对象不是集中审计系统。

管理员 `GET /api/audit` 接受 `limit=1..100`（默认 50）、`before=<递增ID>`、`action=<固定审计动作>` 和 `outcome=success|rejected|failed`，未知、重复或不在审计白名单中的参数拒绝。过滤先于最新优先分页，游标仍为匹配项的递增 ID；响应额外回显非敏感且已校验的 `filters`。继续分页时必须沿用相同 `action`/`outcome` 过滤条件；更换过滤条件后旧游标不再代表同一结果集。分页游标之前被保留策略删除的记录不会恢复，序列号允许有缺口。普通用户和匿名请求不能读取。无 coordinator 时应返回 503 而不是虚构空日志。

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
