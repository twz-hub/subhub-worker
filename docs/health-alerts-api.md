# 健康异常规则契约

每条规则的只读 `evaluations` 提供 `matchedNodes` 与 `matchedPercent`：前者是当前所选页中证据有效且匹配阈值的节点数；后者以该规则的可评估节点数为分母，保留一位小数。没有可评估节点时百分比为 `null`。这两个聚合字段不暴露节点标识，不改变事件恢复、抑制或通知行为。

Phase 10 adds `oldestEligibleEvidenceAgeMs` to each rule evaluation: the age
at evaluation time of the oldest latest-TCP measurement among eligible nodes.
It is null when no node has eligible evidence. Eligibility still uses the
existing 24-hour freshness boundary; this aggregate does not alter rule matches,
recovery, suppression, or notifications and reveals no node identity.

Phase 11 adds `medianEligibleEvidenceAgeMs`, the median age in milliseconds of
eligible selected nodes' latest TCP evidence (the arithmetic mean of the two
middle ages is rounded to the nearest millisecond for even counts). It is null
when no node is eligible. This bounded summary describes only the selected page
and does not affect alert decisions or notification behavior.
Phase 12 adds `p90EligibleEvidenceAgeMs`, the nearest-rank 90th-percentile age
in milliseconds over that same eligible selected-page evidence. It is null when
no node is eligible and is diagnostic only.
Phase 13 adds `freshEligiblePercent`, the percentage of eligible nodes whose
latest TCP evidence is less than one hour old, rounded to one decimal place. It
is null when no node is eligible. This does not change the existing 24-hour
eligibility boundary or alert decisions.
Phase 14 adds `freshEligibleNodes`, the exact bounded count represented by
`freshEligiblePercent`. It is zero when no eligible evidence is fresh and does
not alter eligibility or alert decisions.
Phase 15 adds `matchedSelectedPercent`, the percentage of all nodes on the
selected page that currently match the rule (one decimal place, null for an
empty selection). Unlike `matchedPercent`, its denominator includes nodes with
unknown evidence; this is contextual only and does not change matching.

### Phase 28 – candidate policy preview

`POST /api/health/alerts/preview` accepts the same exact configuration shape
as `health_alert_rules` and evaluates it against the default bounded trend
selection without persisting the candidate policy or incident state. The
response is explicitly marked `preview`, contains no dispatchable
`notifications`, and cannot consume or advance the Durable Object suppression
window. Use the existing `GET /api/health/alerts?preview=1` to inspect the
saved policy without consuming incident state.

每个活动告警还提供 `suppressionRemainingMs`：当前规则处于抑制窗口内时，显示到下一次允许通知的剩余毫秒数；未抑制时为 `null`。它只说明现有窗口，不更改通知时间或事件状态。
Phase 16 adds `suppressionUntil`, the UTC instant when the active suppression
window ends. It is null when notification is not suppressed or the deadline
exceeds the supported date range. In the latter case `suppressed` and
`suppressionRemainingMs` still describe the window.

Phase 17 adds four fixed counts to `evaluations[].unknownReasons`.
`insufficient_samples`, `unusable_evidence_time`, `insufficient_successes`, and
`metric_unavailable`. These mutually exclusive counts partition `unknownNodes`
and sum to the number of selected nodes not eligible for that rule. An empty
selection has all-zero reason counts. Each node is attributed to the first
failed eligibility check, so the values explain coverage gaps without changing
matching, recovery, suppression, or notification behavior. The summary exposes
neither node identity nor raw measurements.

管理员设置字段 `health_alert_rules` 默认 `{"enabled":false,"rules":[]}`。规则不开启时不产生异常通知，不改变测活频率或 D1 写入策略。规则基于 `/api/health/trends` 的有界 TCP 保留历史，不代表完整协议连通性或供应商 SLA。

配置示例：

```json
{"health_alert_rules":{"enabled":true,"rules":[{"id":"low-rate","metric":"success-rate-below","threshold":70,"minSamples":6,"suppressSeconds":900}]}}
```

最多 8 条规则，ID 为小写字母开头、至多 32 位字母数字/下划线/连字符且不可重复。对象仅接受已知字段。`minSamples` 为 3–40 的整数；`suppressSeconds` 为 60–86400 的整数。三个 metric：

每条规则可选 `minMatchedPercent`（0–100），限制本次选择中需命中规则的节点占比才开启或维持告警事件。分母是本次选择的全部节点（包括证据未知节点），因此证据不完整会保守地降低命中占比；不设置时保持原有“至少一个节点命中即触发”行为。该门槛同时用于确认恢复：仅当所选节点证据完整且命中占比低于门槛时关闭事件并发出恢复码。原始 `matchedNodes` 仍报告逐节点阈值命中数，不等同于规则级事件是否触发。修改该字段会重置同 ID 规则的现有事件状态。

Phase 30 adds optional `recoveryThreshold` hysteresis. While an incident is
active, it remains `recovery_pending` until complete eligible evidence crosses
the recovery boundary; no recovery notification is emitted while it remains on
the incident side of that boundary. For `success-rate-below`, recovery must be
strictly greater than the trigger threshold and at most 100. For
`latency-above`, it must be nonnegative and strictly lower than the trigger
threshold. For `decline-at-least`, it must be positive and strictly lower than
the trigger magnitude. Omitting the field preserves immediate recovery at the
original trigger boundary. Changing it resets the incident signature. This
changes incident lifecycle only; it does not alter threshold matching,
evidence eligibility, suppression duration or measurement scheduling.

| metric | 比较 | threshold |
| --- | --- | --- |
| `success-rate-below` | 有效历史成功百分比严格小于阈值 | 0–100 |
| `latency-above` | 成功测量的中位延迟严格大于阈值；成功样本数也须达到 minSamples | 0–120000 ms |
| `decline-at-least` | 历史后半组比前半组成功率下降至少阈值百分点 | 大于 0、至多 100；minSamples 至少 6 |

UDP 不支持、平台限制和无效历史不参与测量，样本不足不触发规则。每次评估至多 100 个所选节点，返回规则级汇总、固定告警码与抑制信息，不返回节点 ID、名称、端点或凭证。抑制状态最多 8 项，按规则 ID 保存配置签名与上次通知时间。规则修改后窗口重新计时。状态通过 Durable Object 存储跨重启恢复，只有状态改变时才应持久化，不新增 D1 行写。webhook/外部通知仍默认关闭，告警评估本身不发送消息。

管理员 `GET /api/health/alerts` 复用健康趋势的 days/limit/after/ids 有界选择，返回 enabled/evaluatedAt/nodeCount/evaluations/active/notifications。每条 `evaluations` 按规则汇总所选页中可评估、证据未知和匹配的节点数、占比及证据年龄。`unknownReasons` 按样本不足、测量时间不可用、成功样本不足、指标不可用的顺序为每个未知节点记录首个原因，四项之和等于 `unknownNodes`。空页时各项计数为 0，百分比为 `null`。

`complete` 仅在选择非空且所有所选节点均可评估时为 `true`。最新 TCP 测量时间须不晚于评估时刻且距评估时刻不超过 24 小时。陈旧、未来或缺少有效时间的证据视为未知，不触发新告警，也不能单独据此关闭活动事件。规则开启时需要正式 DO 协调器，避免无持久状态时反复通知。规则按需评估，不另建后台扫描。

默认选择前 50 个节点。同一规则的抑制窗口跨节点选择共享，因此恢复仅表示当前所选观测窗口中未再匹配。活动事件持续未恢复时遵守 `suppressSeconds`，只有当前所选页证据完整并且无节点匹配时才会关闭既有事件。空选择或证据不足保持原活动状态，不发出虚假恢复通知。有效证据充足且所选观测恢复后输出固定恢复码（延迟规则为 `HEALTH_LATENCY_RECOVERED`，成功率规则为 `HEALTH_SUCCESS_RATE_RECOVERED`），随后同一规则再次命中可立即通知。历史 v1 DO 状态按活动事件迁移，避免升级瞬间重复通知。

## 十八期 · 逐规则事件状态

`active` 仅列出本次匹配的规则。即使 `active` 为空，仍可能有尚未确认恢复的事件。管理员可查看 `evaluations[].incidentStatus` 来区分以下情况。

| `incidentStatus` | 当前所选页的评估结果 |
| --- | --- |
| `opened` | 本次命中，开启新事件。已恢复后再次命中也属于此类。 |
| `ongoing` | 同一事件继续命中。`active[].suppressed` 和 `notify` 区分抑制和再次通知。 |
| `recovery_pending` | 已有活动事件，本次无命中但页为空或证据不全。保留原事件，等待完整证据。 |
| `recovered` | 本次证据完整且无命中，关闭此前活动事件并生成恢复码。 |
| `clear` | 证据完整且无命中，无活动事件需要关闭。 |
| `unknown` | 无活动事件，本次无命中且页为空或证据不全。 |

`incidentLastNotifiedAt` 记录该事件最近一次未受抑制的问题通知时间（UTC ISO 8601）。抑制、等待恢复和本次确认恢复均保留原时间。`clear`、`unknown` 返回 `null`。相同通知码在 `notifications` 中合并，每条规则独立记录时间。该时间无法证明外部消息投递成功。

`incidentResetByRuleChange` 只在同 ID 的旧活动事件因规则参数变化被舍弃的当次评估为 `true`。新规则独立计算状态和通知时间，旧事件不会生成恢复码。规则关闭时 `evaluations` 为空。以上字段复用现有 DO 状态，不增加持久化字段或 D1 写入。

监控只有显式 `SUBHUB_MONITOR_HEALTH_ALERTS_ENABLED=true` 且提供管理员会话时才调用该 API，只转发固定通知码。轮询消费抑制窗口，投递失败不会撤销已消费窗口。

## 十九期 · 预览告警与恢复

管理员可用 `GET /api/health/alerts?preview=1&days=7&ids=node-a,node-b` 试算一次正式评估。预览沿用当前规则、协调器中的事件和抑制时间，以及同一节点选择的趋势缓存。它不会开启或关闭事件，也不会消费或延长通知抑制窗口。普通请求（省略 `preview`）和 `preview=0` 保留正式评估行为；为避免跨站触发正式评估，这两种请求若带有不匹配的 `Origin` 或非 `same-origin`/`none` 的 `Sec-Fetch-Site` 会被拒绝。`/api/v1/health/alerts` 同样支持这两种用法。

- `preview` 为 `true` 时，`notifications` 固定为空数组，`active[].notify` 固定为 `false`。`wouldNotify` 列出预计生成的问题或恢复码，相同码只出现一次。`active[].wouldNotify` 表示对应的命中规则是否会生成问题通知。
- `evaluations[]` 显示假设此刻正式评估后的事件状态和通知时间。例如，活动事件在所选页证据完整且全部恢复时，预览显示 `recovered` 并列出预计恢复码。下一次正式评估仍会读取原活动事件，并根据当时的证据重新判定。
- `preview` 只接受单个 `0` 或 `1`，空值、重复值和其他值均返回 400。启用规则时，缺少协调器预览能力将返回 503。关闭规则时可返回空预览。两种请求均按原规则计入重型读取限额。

## 二十期 · 接近告警阈值的节点

正式评估和预览均返回 `evaluations[].thresholdApproach`，只统计所选页中证据可用、当前未命中该规则的节点。管理员可以据此判断是否有节点接近阈值，无需逐个核对测量记录。

- `margin` 取规则阈值的 10%，最小为 1。成功率和下降幅度的单位为百分点，延迟的单位为毫秒。
- `approachingNodes` 统计与告警边界的距离小于或等于 `margin` 的节点。成功率阈值为 80% 时，80% 到 88% 均计入。延迟恰好等于阈值时也计入。下降幅度等于阈值时已经命中规则，排除在外。
- `closestGap` 是所有可评估且未命中节点的最小距离，可能大于 `margin`。没有这类节点时返回 `null`。

距离和 `margin` 四舍五入到小数点后六位再比较。提示只反映本次观测，未预测变化方向。实际规则按原精度判断，提示不触发告警，不改变恢复、抑制或通知状态。

## 二十一期 · 抑制结束时的测量有效性

正式评估和预览在 `active[].suppressionEndProjection` 中估算，若没有新测量，当前命中规则的节点在抑制窗口结束时还有多少符合 24 小时时效要求。

- `afterMs` 是距窗口结束的毫秒数。已抑制的规则使用剩余时间，新通知或预览中预计通知的规则使用完整的 `suppressSeconds × 1000`。
- `matchedEvidenceValid` 统计届时最新 TCP 测量年龄仍小于或等于 24 小时的命中节点数。`matchedEvidenceExpired` 统计届时超过 24 小时的命中节点数。两项之和为当前的 `matchedNodes`。

这项估算只检查当前所选页的证据时间。它不会重算滚动历史窗口内的样本数或指标，也不会触发测量或安排通知。全部命中证据即将过期时，可优先复测。证据过期本身无法确认事件恢复。

## 二十二期 · 命中告警的测量年龄

`active[].matchedEvidenceAgeMs` 汇总当前命中节点最新 TCP 测量的年龄，按该告警命中节点单独统计。`oldest` 是最大年龄；`median` 是中位数（偶数样本取中间两值平均并四舍五入到毫秒）；`p90` 使用 nearest-rank P90。至少有一个命中节点时三个值均为非负毫秒数。此摘要只用于判断当前告警证据的陈旧程度，不改变证据有效性门槛、规则状态、抑制或通知。

## 二十三期 · 整体告警态势

正式评估和预览均返回顶层 `summary`，按本次实际启用的规则汇总：`rules` 是规则数；`matchedRules` 是当前命中规则数；`matchedRuleNodePairs` 是逐规则命中节点数之和，同一节点匹配多条规则会多次计入；`unknownRules` 与 `recoveryPendingRules` 分别统计对应事件状态的规则数；`suppressedRules` 和 `notifyingRules` 分别统计当前活动且受抑制或可通知的规则数；`notificationCodes` 是合并重复码后的通知码数量。

预览中的 `summary.notificationCodes` 表示假设正式评估时将生成的通知码数，可与 `wouldNotify.length` 核对。预览的 `notifications` 仍为空且不会消费状态。摘要最多覆盖 8 条配置规则，仅描述当前选中节点与保留证据，不改变事件、抑制或投递行为。

## 二十四期 · 跨规则受影响节点数

正式评估与预览的 `summary.nodeImpact` 统计当前所选页中最多 100 个节点。每个节点在以下四项中只计一次，合计等于 `nodeCount`。

- `matched` 至少命中一条规则。即使其他规则证据不足，或命中规则正在抑制期，也计入此项。
- `unknownWithoutMatch` 没有命中，且至少一条规则证据不足。
- `clear` 所有启用规则都能评估且均未命中。
- `unevaluated` 规则关闭或规则列表为空时，全部所选节点计入此项。

`multipleRules` 是 `matched` 中命中至少两条规则的节点数，不重复加入合计。例如，某一个节点同时命中三条规则，`matched` 和 `multipleRules` 各增加 1，`matchedRuleNodePairs` 增加 3。跨规则统计只在当前请求中进行，不记录节点标识，也不跨页合并。

## 二十五期 · 未来一小时的证据过期风险

正式评估与预览的 `evaluations[].evidenceExpiry` 只统计当前页中该规则可评估的节点。假设没有新测量，`withinHour` 表示未来一小时内最新 TCP 证据将超过 24 小时的节点数，`matchedWithinHour` 是其中当前命中规则的节点数。`firstInMs` 表示距首条证据过期的毫秒数，即使超过一小时也会返回。没有可评估节点时，两项计数为 0，`firstInMs` 为 `null`。

证据恰满 24 小时仍有效，再过 1 毫秒才过期。因此当前年龄恰好 23 小时的证据不计入 `withinHour`。此估算仅考虑证据时效，不预测滚动窗口中的样本变化。可据此安排复测，证据过期不会自动确认恢复或触发通知。

## 二十六期 · 未知证据的补测估算

正式评估和预览的 `evaluations[].retestPlan` 估算当前规则未知节点至少需要新增多少条有效测量，才达到规则的样本数或成功数门槛。`minimumMeasurements` 是可估算节点的建议测量总数；`byMinimum` 按每节点所需测量数分组，`unestimatedNodes` 表示无法由现有汇总证据安全估算的未知节点。三者仅为计划提示，不会排队或触发探测。

- 一般规则的最低门槛是 `minSamples`；延迟规则需要至少 `minSamples` 条成功样本，因此按当前成功数估算额外测量数。下降规则需要至少 6 条样本以支持两侧各 3 条的趋势，并遵守更高的配置门槛。
- 估算假设现有样本仍保留，补测能产生当前有效样本，延迟补测均成功并带有延迟值。实际滚动窗口、40 条历史上限和测量失败可能增加所需次数。规则之间可共享样本，不能直接将各规则的需求相加。
- 超过 24 小时时，至少建议新增一条当前测量。计数仍不足则返回达到计数门槛所需的较大数量。没有样本时从零开始估算。有样本但时间缺失、无效或来自未来，历史超出大小限制，计数损坏，或评估因指标不可用而中止时，计入 `unestimatedNodes`。
- `byMinimum` 按 `measurements` 升序排列，每组的 `nodes` 表示需要该次数的节点数。各组节点数加上 `unestimatedNodes` 等于 `unknownNodes`。补测建议不改变 `incidentStatus`、抑制、正式通知或预览语义。响应不含节点标识、测量值或探测目标。

## 二十七期 · 命中阈值的超出幅度

正式评估与预览的 `evaluations[].matchedThresholdExcess` 汇总当前命中规则节点超过阈值的幅度，按规则原单位提供 `max`、`median` 和 nearest-rank `p90`：成功率规则使用百分点，延迟规则使用毫秒，下降规则使用百分点。它仅包含本次可评估且命中的节点；无匹配节点时为 `null`。各统计值保留六位小数。该摘要帮助比较命中程度，不改变严格阈值判定、incident 状态、抑制或通知，不暴露节点身份。

## 二十八期 · 持久告警渠道路由

Worker secret `ALERT_CHANNEL_POLICY_JSON` 可提供 `alert-channels-v2.md` 定义的渠道策略；secret 缺失时策略默认关闭。策略解析失败返回 503，响应不会包含 secret 内容。管理员正式调用本接口时，仅把 `notifications` 中的固定码交给渠道路由，身份粒度为“渠道 ID + 告警码”，不包含节点或规则标识。`channelRouting` 返回路由动作、优先级和目标是否已配置，不返回目标地址或内部状态键。

启用渠道后，DO 在单个 storage transaction 中读取、校验、路由并提交最多 416 个内部状态项，覆盖 26 个固定告警码与 16 个渠道的组合，最近接受的项目优先保留。损坏状态 fail-closed 并返回 503，不会将其重置为空。`preview=1` 对相同持久状态执行只读计划，不改变去重或抑制窗口。路由计划不执行网络投递：`send` 只表示规划器接受该路由，不能作为投递成功证明。
