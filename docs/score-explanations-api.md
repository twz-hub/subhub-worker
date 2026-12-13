# 评分解释与显式历史快照

管理员评分解释复用 `healthTrends` 的有界节点选择与 TCP 历史，不能通过未经验证的地区结果覆盖评分。`GET /api/health/scores` 复用 `days/limit/after/ids` 参数，经集中管理员鉴权，将实际当前节点传给历史读取。响应包含解释及 `history` 历史，缺 DO 时 history 为 null，不伪造持久历史。解释由 `explainHealthScores` 生成固定白名单，不包含节点名称、服务器、来源 URL、凭证或原始错误。

分数仍是 `round(successes / samples * 100)`：每节点至多最近 40 条保留历史，至少 3 个有效 TCP 样本才评分，否则为 null，固定解释码 `INSUFFICIENT_MEASURED_SAMPLES`。有样本时为 `RETAINED_TCP_SUCCESS_PERCENTAGE`。延迟不影响分数，地区观测不影响分数。UDP/平台跳过、损坏记录按健康趋势原规则排除。趋势解释为早晚成功率比较，至少 6 个样本，否则 `INSUFFICIENT_TREND_SAMPLES`。这些保留样本分数不是 SLA、完整协议连通性或未来可靠性承诺。

Phase 14 adds `nodes[].samplesUntilScored`, the bounded number of additional
measured TCP samples needed to reach the existing three-sample scoring
minimum. It is zero once a score is available and does not alter score or
trend calculations.

Phase 15 adds `nodes[].samplesUntilTrend`, the bounded number of additional
measured TCP samples needed to reach the existing six-sample early/late trend
comparison minimum. It is zero once the trend comparison is available and
does not alter trend calculations.

Phase 16 adds `nodes[].measuredSampleSharePercent`, the one-decimal share of
valid measured TCP samples among the retained entries classified as measured,
skipped, or invalid. It is null when there are no such entries or the source
history was oversized, because omitted history prevents a reliable denominator.
This is explanatory coverage only and does not affect scoring.

Phase 17 adds `nodes[].invalidSampleSharePercent`, the one-decimal share of
invalid entries among that same classified retained-history denominator. It is
null when no classified entries are available or history is oversized. This is
a data-quality explanation only and does not affect scoring.

Phase 18 adds `nodes[].skippedSampleSharePercent`, the share of skipped entries
among the same classified samples. Empty or oversized histories return null.
The three shares round independently to one decimal place, so their sum can
differ slightly from 100%. Skipped entries remain excluded from scoring.

快照必须由管理员显式 `POST /api/health/scores/snapshot` 触发，而不是 GET 副作用。正文必须为空对象 `{}`，节点/窗口选择沿 URL 查询 `days/limit/after/ids` 参数。应用读取最新有界健康报告，再调用 `captureScoreSnapshots`，将返回 state 保存进 DO；无 DO 返回 503，不回退 D1。响应 `captured/skipped` 表示本次采样数量。报告采样时间不得比提交时刻旧超过 5 分钟，也不能来自未来；报告缓存命中时快照的 `observedThrough` 仍保留真实报告生成时间，不虚构新测量。

每节点最多每小时一条，无论所选窗口如何；至多 100 个节点、每节点 10 条、总共 500 条，最长 30 天。节点名额已满时跳过新节点，不淘汰现存节点以伪造采样成功；历史容量不足时按时间保留较新记录，低频节点可能失去旧证据。没有快照不代表故障。快照只存 nodeId、score、samples、coverage、at、observedThrough、windowDays；不同窗口的样本分数不可直接当作同一时间序列比较。`scoreSnapshotReport` 只读取当前请求选中的真实节点，不改变状态；删除节点历史必须由查询层过滤。

`normalizeScoreSnapshots` 仅恢复版本 1 白名单字段，剔除过期、未来、损坏及小时内重复样本，超大全局持久状态安全归零。状态为 DO 元数据，新增 D1 写为零，跨 JSON/DO 重启可恢复。本轮可选业务元数据备份不包含评分快照；业务恢复也不会回拨这些观测。备份范围见 `metadata-backup.md`。
