# 评分解释与显式历史快照

管理员评分解释复用 `healthTrends` 的有界节点选择与 TCP 历史，不能通过未经验证的地区结果覆盖评分。`GET /api/health/scores` 复用 `days/limit/after/ids` 参数，经集中管理员鉴权，将实际当前节点传给历史读取。响应包含解释及 `history` 历史，缺 DO 时 history 为 null，不伪造持久历史。解释由 `explainHealthScores` 生成固定白名单，不包含节点名称、服务器、来源 URL、凭证或原始错误。

健康趋势先将 TCP 成功率百分比四舍五入到一位小数，再取整得到分数。`method.expression` 按此顺序显示 `round(round(successes / samples * 1000) / 10)`。例如 11 次中成功 5 次，`successRatePercent` 为 45.5，分数为 46。十九期修正了公式说明，实际分数不变。

三十一期每节点新增 `scoreDerivation`，显示实际使用的 `numerator=successes`、`denominator=samples`、未舍入成功率、趋势报告中的一位小数成功率、最终整数分数和从一位小数到整数分数的舍入差。`roundingRule` 固定为非负 `Math.round` 半入上取整。样本不足时原始/舍入成功率和分数相应为 `null`，样本数与成功数仍提供可核对分母/分子；不改变现有评分阈值、快照或趋势逻辑。

每节点至多使用最近 40 条保留历史。至少 3 个有效 TCP 样本才评分，解释码为 `RETAINED_TCP_SUCCESS_PERCENTAGE`，否则分数为 `null`，解释码为 `INSUFFICIENT_MEASURED_SAMPLES`。延迟和地区观测不影响分数。UDP 或平台跳过的样本和损坏记录按健康趋势原规则排除。趋势解释为早晚成功率比较，至少需要 6 个样本，否则返回 `INSUFFICIENT_TREND_SAMPLES`。这些分数仅描述保留的测量结果，不能保证协议连通性或未来可靠性。

## 十九期 选定页的快照对比

`GET /api/health/scores?days=7&limit=50` 返回当前页的 `snapshotSummary` 和每节点的 `snapshotComparison`。若 `nextCursor` 有值，下一页用同一 `days` 和 `limit` 并传入 `after=<nextCursor>`。末页和显式 `ids` 查询返回 `nextCursor: null`。

每个节点只与同一 ID、同一窗口天数的最近一条较早快照比较。按快照的 `observedThrough` 与本次 `generatedAt` 比较，跳过相同或更晚的报告，避免用缓存报告与自身比较。若最近一次样本不足，仍与该次比较，不向前寻找更早的分数。窗口可以重叠，样本会自然移出窗口。

- `previousObservedThrough` 为上次报告的 Unix 毫秒时间，`previousScore` 和 `previousSamples` 是当时的分数和实测样本数。`sampleDelta` 是当前样本数减去上次样本数，可为负数。
- `observationIntervalMs` 是当前 `generatedAt` 与 `previousObservedThrough` 之间的实际经过毫秒数。采集间隔可能大于一小时；该值只描述两份报告的时间间隔，不插值或年化分数变化。
- 新写入快照另保存评分分子/分母对应的成功数和失败数；`evidenceDelta` 返回两者的计数差及成功率百分点差，任一侧样本数为零时率差为 `null`。旧 v1 快照没有成功/失败计数时仍可用于分数比较，但 `evidenceDelta` 为 `null`，不会从取整分数反推历史证据。
- 两次均有分数时，`scoreDelta` 是当前整数分数减去上次整数分数，`state` 为 `higher`、`lower` 或 `unchanged`。它与同一报告内比较早晚样本的 `trend` 分开计算。
- 任何一次缺少分数时，`scoreDelta` 为 `null`。`newlyScored` 表示本次才有分数，`noLongerScored` 表示本次已无法评分，`bothUnscored` 表示两次都无法评分。缺少评分不计为降分。
- 没有符合条件的快照时，`snapshotComparison` 为 `null`，该节点计入 `snapshotSummary.noBaseline`。其余节点按 `state` 同名字段计数，七项之和等于当前页节点数。无法读取协调器历史时，`history`、`snapshotSummary` 和各节点的 `snapshotComparison` 均为 `null`。

对比复用本次读取的显式快照，不新增历史查询、快照写入或探测。若恢复数据后复用节点 ID，快照无法验证两次是否为同一端点。

## 二十期 多快照范围与连续变化

`nodes[].snapshotHistory` 使用每个节点已保留的最多 10 条快照。只计入同一节点 ID、同一窗口天数且 `observedThrough` 严格早于当前报告 `generatedAt` 的快照。其他窗口和当前缓存报告的快照均跳过。

- `priorSnapshots` 是符合上述条件的快照总数。`scoredSnapshots` 是其中有分数的条数，包含零分。`minimumScore` 与 `maximumScore` 给出这些历史分数的范围，不计当前分数。
- `consecutiveDrops` 和 `consecutiveGains` 从当前分数开始，沿时间倒序逐对比较，统计最近连续下降或上升的步数。遇到持平、方向反转或任意一端缺分就停止。步数为 0 至 10，最多一个方向非零。快照间隔可以不同，步数不表示持续时长。
- 无法读取历史时，`snapshotHistory` 为 `null`。已读取但无匹配快照时，`priorSnapshots` 为 0。有快照但全部缺分时，`priorSnapshots` 大于 0 且 `scoredSnapshots` 为 0。这两种情况下，分数范围均为 `null`，连续变化均为 0。

例如同一窗口从早到晚的历史分数为 100、缺分、83、75，当前分数为 67。最近连续下降 2 步，历史最低分为 75，最高分为 100。该摘要复用本次查询的历史，不触发快照采集。

### 筛选连续降分的节点

`GET /api/health/scores?days=7&limit=50&minDrops=2` 只在 `nodes` 和 `history.nodes` 返回最近至少连续下降两步的节点。`minDrops` 可选，接受 1 到 10 的十进制整数。重复传入、前导零和越界值均返回 400。筛选需要协调器提供快照服务，服务不可用时返回 503。快照采集接口不接受此参数。

筛选在选页后进行。`filter.selectedNodes` 是当前页检查数，`filter.matchingNodes` 是本页命中数，`filter.minDrops` 回显所用阈值。`snapshotSummary` 和 `nextCursor` 仍对应筛选前的整页。即使本页没有命中，只要 `nextCursor` 有值就可用它作为 `after` 查询下一页，保留相同的窗口和阈值。省略 `minDrops` 时返回原有整页，无 `filter` 字段。

## 保留样本与历史快照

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

每节点最多每小时一条，无论所选窗口如何；至多 100 个节点、每节点 10 条、总共 500 条，最长 30 天。节点名额已满时跳过新节点，不淘汰现存节点以伪造采样成功；历史容量不足时按时间保留较新记录，低频节点可能失去旧证据。没有快照不代表故障。新快照保存 nodeId、score、samples、successes、failures、coverage、at、observedThrough、windowDays；成功与失败数须精确相加等于样本数，评分须与证据相符。旧 v1 快照缺少 successes/failures 时仍可用于分数比较，但明确不提供证据差值。不同窗口的样本分数不可直接当作同一时间序列比较。`scoreSnapshotReport` 只读取当前请求选中的真实节点，不改变状态；删除节点历史必须由查询层过滤。

`normalizeScoreSnapshots` 仅恢复版本 1 白名单字段，剔除过期、未来、损坏及小时内重复样本，超大全局持久状态安全归零。状态为 DO 元数据，新增 D1 写为零，跨 JSON/DO 重启可恢复。本轮可选业务元数据备份不包含评分快照；业务恢复也不会回拨这些观测。备份范围见 `metadata-backup.md`。
