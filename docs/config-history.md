# Backend policy history and rollback

Configuration history version 1 covers only `distributionOrder`, `smartGroups`, `retention`, and `exportTemplate`. These are validated against their strict business-policy schemas. Passwords, sessions, signing keys, bearer tokens, subscription URLs, account records and Cloudflare settings are excluded. Node IDs and display prefixes in these policies remain administrator-only data.

The coordinator records a baseline revision 0 on the first actual change, then increments `revision` for each changed policy bundle. Identical submissions produce no history entry. History retains at most 20 snapshots and 120 KiB, dropping oldest snapshots first; availability of a historical revision is bounded, not a durable archival guarantee. Metadata listings expose only revision numbers and timestamps in epoch milliseconds.

Rollback requires both `targetRevision` and `expectedRevision`. The latter must match the current revision, and the current policies must match the latest snapshot. A missing or expired target, stale revision or malformed input is rejected before changing policies. A successful rollback copies the requested policy bundle into a new revision, preserving monotonic revisions; selecting the already-current policies is a no-op. Restoring a data-retention setting does not resurrect records already deleted by retention cleanup.

The pure module exports `normalizeConfigHistory`, `recordConfigChange`, `rollbackConfig`, and `configHistoryView`. The coordinator owns persistence and serialization of concurrent mutations. It must persist history alongside policy changes, invalidate distribution caches on rollback, and reset retention cleanup scheduling when the retention policy changes. This history does not use D1 or perform outbound requests.
# API 接入

`GET /api/config/history` 返回 `{ok:true,version:1,revision,entries:[{revision,at}]}`，不返回策略正文。`POST /api/config/rollback` 正文为 `{targetRevision,expectedRevision}`；版本不存在、预期版本过时或额外字段返回 400。接口均限管理员，支持 `/api/v1/` 别名，沿用统一限流。历史与四项策略在同一次 DO 批量存储中保存；没有新增 D1 写入。回滚只还原策略，不恢复已清理的数据。

