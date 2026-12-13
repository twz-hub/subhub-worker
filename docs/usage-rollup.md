# 用量统计后端契约

统计仅覆盖本应用观测到的用量，不代表 Cloudflare 账户配额、剩余额度或账单。UTC 日桶最多保留最近 30 天，只使用 Durable Object 元数据持久化，不增加 D1 写入。

`UsageRollup` 为 `{version:1,days:[{day,requests,rows_read,rows_written}]}`。`day` 是 UTC `YYYY-MM-DD`；非法日期、未来日期、30 天窗口外记录及未知字段丢弃。计数仅接受非负安全整数。同日重复桶按各字段最大值归一化，避免损坏状态重复累加。

`recordUsageSnapshot(state,snapshot,requestDelta,now)` 接收 D1 guard 的当日累计值，各 D1 计数取最大值；相同快照重复记录不会重复计费。`requestDelta` 只在请求经过协调器分发时增加；闹钟不增加请求数。`/healthz`、静态请求、未进入协调器的请求均不在该请求统计内。持久化中断、未经过计量包装器的 SQL 及应用外操作可能产生观测缺口。

`usageRollupView(state,days,now)` 输出 `version`、`scope:this_application_observed`、`generatedAt`、`coverage`、有界 `days`、`totals` 和每日 `softLimits`。查询窗口默认为 7 天，上限 30 天；未知日期不补零。`coverage.observedDays` 明示观测桶数量，首日及当日可能仅覆盖部分时间。`softLimits` 是本应用每日读写软预算，不能与跨日 `totals` 直接相除来推断账户使用率。

`GET /api/usage?days=7` 为管理员只读 API，days 接受 1–30 的整数，默认为 7；沿用全局鉴权、版本别名与读限流；不返回用户、来源、节点、Token 或请求 URL。DO 持久键为 `usage-history`。
