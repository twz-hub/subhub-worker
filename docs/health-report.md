# 健康报告生成

管理员通过 `GET /api/health/report` 获取 JSON，或 `GET /api/health/report?format=text` 下载固定文件名 `subhub-health-report.txt` 的文本。支持 `/api/v1/health/report` 别名、统一鉴权及重型读限流；没有公开报告地址或自动通知。JSON 成功响应为 `{ok:true,...report}`。

查询 `days` 可为 1、7、14、30，默认 7；`limit` 为 1–100，默认 50；可用 `after` 继续分页，或 `ids` 精确选择最多 100 个节点。`ids` 不能与 `limit`、`after` 混用。`country` 使用两位大写国家码或 `OTHER`（未分类），`group` 是 0–40 字符精确分组名（空值选择未分组节点），`disabled=true|false` 选择节点是否已禁用；这些维度可与 `ids` 组合，在读取历史前应用于节点库存，所有条件取交集。重复或未知参数、无效格式均拒绝。JSON 的 `nextCursor` 是继续分页的节点 ID，不是完整库存统计。文本只含聚合结果；需更多分页时使用 JSON 契约。

管理员可按 `country`、`group` 和 `disabled` 将这些稳定筛选保存到健康报告档案。档案导入/导出包使用 `subhub.health-report-profiles.v1`，只携带 id、name 和规范化查询，不携带状态 revision 或时间戳。merge 只新增未冲突档案，replace 显式以包内容替换全部档案；两种操作都要求匹配状态 revision，在一个 DO transaction 中校验并原子提交。

报告复用健康趋势读取及 60 秒 DO 缓存，不发出探测或额外写库。每节点最多处理既有保留的 40 条样本，每条历史正文最多 65,536 字符，每页最多 100 节点，每报告最多 30 日桶。数据缺失、过期清理、重启前未记录等不能由报告补回。日桶使用 UTC。

`coverage.measurementAgeHours` reports the newest, median, and oldest valid TCP measurement ages on the selected page, rounded to one decimal hour. All are `null` when that page has no measured nodes. The median is the middle age, or the mean of the two middle ages for an even-sized page. These are evidence recency summaries, not a freshness threshold or health decision; text reports render the same summary.
The same object includes `p90`, the nearest-rank 90th percentile of valid
measurement ages on the selected page, rounded to one decimal hour. It is null
when no valid age is available and is descriptive only; the text report renders
the same value.

Phase 10 adds `coverage.measurementAgeBands`, a fixed aggregate count of measured
nodes with latest TCP evidence younger than one hour, from one to under 24 hours,
at least 24 hours old, or with an unusable evidence timestamp. Band boundaries
are exclusive at one and 24 hours respectively. The counts cover only the
selected page and do not affect status, recommendations, or health decisions;
the text report renders the same aggregate.

Phase 14 adds `coverage.samplesPerMeasuredNode` with the minimum, median, and
maximum retained TCP sample counts across measured nodes on the selected page.
The median averages the two middle counts for even-sized pages; all values are
null when no node is measured. This describes evidence volume only and does not
change the minimum-sample rule or report status.

稳定字段包括 `version:1`、`scope:selected_nodes_retained_tcp_health_report`、`generatedAt`、`window`、`status`、`coverage`、`statistics`、`forecast`、`dailyCoverage`、`dailyChange`、`buckets`、`recommendations`、`nextCursor` 和 `limits`。报告不返回节点列表、名称、端点、来源地址、连接详情或凭据。仅分页游标可能包含一个节点 ID。`coverage.completeInventory` 始终为 false，避免把选定页当成完整库存。`coverage.invalidSamplePercent` 是无效历史条目占有效、跳过与无效条目总数的百分比，保留一位小数；没有已分类条目时为 `null`。超大历史单独统计，不作为逐条无效样本计入分母。`statistics.medianLatencyMs` 仅使用成功样本中有效的延迟。

`forecast` 对当前所选页的逐节点 24 小时阻尼趋势预测做只读汇总，返回状态计数、按`none/low/medium/high`分组的confidence数量、可用预测数和等权平均预测成功率。置信档位仅由样本数确定，不是校准概率；数据不足、时间跨度不足或新鲜度门槛不满足的节点只计入`unknown`且通常confidence为`none`，不进入平均值。它不构成全库存预测或 SLA，仅用于辅助人工排查，不触发调度或自动处置。

`dailyChange` 仅在最近两个 UTC 日相邻且各自至少有一个有效样本与成功率时返回，包含日成功率百分点差和样本数差；否则为 `null`。它只比较保留历史，不插补缺失日、不表示全库存变化，也不触发自动处置。

`dailyCoverage` 在所选窗口中统计有样本的 UTC 日与空日，并报告所有窗口日是否均有样本。它基于当前页的保留证据，不代表全库存覆盖；空日不会被插补或判定为失败。

第十七期新增 `dailyCoverage.longestEmptyRunDays`，统计窗口内连续缺少有效 TCP 样本的最长 UTC 日数，包含窗口首尾和当天尚未结束的日桶。失败的有效测量也会中断空日序列。每天都有样本时为 0，全窗口无样本时等于窗口日数，最多 30。文本报告同步展示该值。连续空日仅描述所选页的采样缺口，不影响健康状态或建议。

第十九期在 `dailyCoverage` 中补充采样空档和全失败日期。JSON 和文本均按当前所选页的 UTC 日桶统计，日期格式为 `YYYY-MM-DD`。当天只统计到报告生成时刻，当日结果可能随新样本变化。

- `trailingEmptyDays` 从窗口末尾向前计数，表示截至生成时连续多少天没有有效 TCP 样本。当天已有样本时为 0。`latestSampledDay` 是窗口内最近有样本的日期。全窗口无样本时，前者等于 `windowDays`，后者为 `null`。
- `longestEmptyRun` 给出最长连续空档的首日 `from` 和末日 `through`，两端都计入 `longestEmptyRunDays`。并列时取最近一段，当前空档也参与比较。每天都有样本时返回 `null`。
- `allFailedDays` 统计至少有一次有效 TCP 测量且该日全部测量均失败的天数。`latestAllFailedDay` 是最近一个这样的日期，没有时为 `null`。判定使用实际失败数与样本数，避免成功率舍入为 0% 时误计。只有跳过或无效记录的日期计为空日。

以上统计复用趋势查询结果，不改变健康状态或建议。

## 二十期 节点成功率分布与完整日期比较

`statistics.perMeasuredNodeSuccessRatePercent` 统计所选页中有至少 3 次有效 TCP 测量的节点。`nodes` 为参与数，`mean` 给每个节点相等权重。`p20` 和 `p80` 取升序排列后向上取整的百分位名次。`median` 取中间值，偶数个节点时取中间两项的均值。先按原始成功次数和样本数计算，最后将百分比保留一位小数。没有合格节点时这四个比例均为 `null`。

`below50Nodes` 和 `below80Nodes` 分别统计成功率严格低于 50% 和 80% 的节点，前者包含在后者中。例如一个节点有 40 次成功，另一个节点有 3 次失败，按样本计算的 `statistics.successRatePercent` 为 93%，按节点等权计算的 `mean` 为 50%。原报告状态和建议继续使用原来的判定规则。

`completedPeriodComparison` 取截至昨天的两个相邻、等长的 UTC 时段。7、14、30 天窗口的每段分别有 3、6、14 天。排除今天和无法配对的最早一天。1 天窗口返回 `null`。

`previous` 和 `recent` 分别给出起止日 `from`、`through`，有测量的天数 `sampledDays`，总测量数 `samples`，成功数 `successes` 及按测量次数汇总的 `successRatePercent`。无样本的时段成功率为 `null`。两段每一天都至少有一次有效测量时，`complete` 为 `true`，`successRateDeltaPercentagePoints` 为近期减前期的显示成功率，保留一位小数。只要有一天缺测，变化量就为 `null`，仍可查看两段各自的统计。

JSON 和文本共用相同结果。两段的采样节点和样本量可能不同，数据仅来自本页保留历史。`complete` 只描述日期覆盖情况。

Phase 16 adds `dailyCoverage.sampledDayPercent`, the sampled-day share of this
bounded window, rounded to one decimal place (null for an empty window). The
text report carries the same percentage; it does not change completeness or
health status.
It also exposes `minimumSamplesPerSampledDay` and
`maximumSamplesPerSampledDay` for sampled days only; both are null when no day
has samples. The text report includes the same range. These bounded counts help
distinguish sparse from unevenly distributed evidence and do not affect status.
Phase 15 adds `medianSamplesPerSampledDay`, the median of those same sampled-day
counts (averaging the middle values for an even number of days). It is null
when no day has samples; the text report includes the same minimum/median/maximum
summary. This is descriptive only and does not affect report status.

每节点至少三个有效 TCP 测量才视为 measured；一页没有 measured 节点时 `status:unknown`，不能因为没有失败样本而声称健康。平台限制与 UDP 不支持样本计入 skipped，不视为测量成功。至少存在 measured 节点且页面总测量成功率低于 50% 时状态为 degraded；否则存在下降趋势为 notice，其余为 healthy。此状态只描述所选保留 TCP 证据，不保证协议握手、UDP 或实际客户端可用。

建议仅为固定代码：`COLLECT_MORE_OBSERVATIONS`、`REVIEW_FAILED_TCP_CHECKS`、`REVIEW_DECLINING_NODES`、`REVIEW_UNSUPPORTED_PROBES`、`REVIEW_HISTORY_COVERAGE`。不会自动禁用、修改节点或触发远程通知。
