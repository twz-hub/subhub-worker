# 审计告警二期

`evaluateAuditAlerts` 对已有 DO 审计摘要作纯内存、只读聚合。默认关闭；策略最大统计窗口 7 天、失败/破坏性阈值最多 200、抑制最多 7 天。固定类型 `REPEATED_ADMIN_FAILURES` 将重复 HTTP 4xx/5xx 标为 alert；`REPEATED_DESTRUCTIVE_OPERATIONS` 对删除、清空、恢复和账号擦除等固定白名单动作标为 notice。没有用户名、账号 ID、IP、请求体、查询参数或具体目标。

输入会经 `normalizeAuditLog` 白名单再验证，最多 200 条且已有 7 天保留上限。抑制状态只包含上述两个规则的 `suppressedUntil` 时间戳，应持久化在 owning coordinator，不含操作历史或身份。策略 `enabled:false` 时不生成警报。不存在额外 D1 写入、自动封禁或回滚动作。

聚合来自本 coordinator 最近保留的管理员 API 操作，不是全量、不可抵赖审计；并发操作或DO状态未持久化可能导致遗漏。破坏性变化频次只反映固定路径调用次数，不表示数据实际损失。建议结合已有操作审计页面人工核实。
# API 接入

管理员可从 `GET/POST /api/audit/alerts/policy` 查询/替换 `{policy}`；`GET /api/audit/alerts` 评估当前有界审计摘要。策略默认关闭。有限抑制状态保存在 DO，触发评估的 GET 在新告警时可能产生一次 DO 状态持久化，不产生 D1 写入。接口不发送 webhook，也不自动封禁或回滚。
