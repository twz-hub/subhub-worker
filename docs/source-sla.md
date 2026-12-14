# Source synchronization SLA

`evaluateSourceSla(rows, policy?, nowMs?)` is a deterministic report-only evaluator over existing Durable Object sync observations. It performs no remote fetch, database write, source disablement, retry, or scheduling change. The application API layer owns authentication and selecting current source IDs.

The default version-1 policy requires at least five observed attempts, allows a failure rate up to 50%, and marks the last successful sync stale after seven days. A failure rate strictly above the allowed threshold or a last successful sync strictly older than the stale bound is a breach. Policy bounds are 60 seconds through 30 days, one through 100 attempts, and a failure rate between zero and one. Unknown keys and malformed policies are rejected.

A candidate policy may include `sourceOverrides`, keyed by source ID, with at most 100 entries. Each override must set at least one of `staleAfterMs`, `minimumAttempts`, or `maximumFailureRate`; each supplied threshold uses the same bounds as the corresponding global threshold. Unknown override keys, malformed IDs, and overrides that do not match a source in the evaluated rows are rejected. Overrides affect only that source's candidate evaluation and preview attribution; they are not persisted and do not trigger synchronization, retries, or scheduling changes.

Disabled sources remain `unknown`. The minimum attempt count gates failure-rate findings. An enabled source below that count remains `unknown` unless its last recorded success is already stale, in which case the stale finding takes precedence. A source with no successful observation cannot be declared stale because there is no reliable retained start boundary for its service expectation. Hash-hit ratios do not affect SLA. Output contains source IDs, bounded counters, fixed finding codes, and policy. Provider URLs, names, error text, traffic headers and credentials are omitted.

If retained observations report successes but have no usable `lastSyncAt` (including a timestamp later than report generation), the source is also `unknown` with `dataQuality: "missing_success_timestamp"`; it is not silently counted as within SLA. Independently observable failure-rate breaches still take precedence and remain `breached`. This is a conservative compatibility rule for incomplete/legacy telemetry; it does not rewrite observation state.

Each source also reports additive `latestAttempt: { at, ageMs, outcome, errorCode }` evidence. `outcome` is `success` only when the retained latest attempt and latest successful sync timestamps agree, and `failure` only when a supported fixed error code is timestamped at the latest attempt; inconsistent, missing, or future attempt evidence is `unknown` (with `at` and `ageMs` null for a future/missing attempt). `ageMs` is the non-negative elapsed age at report generation for valid evidence. The optional error code is limited to the existing fixed sync error codes. This field is diagnostic only: a recent failed attempt does not bypass the minimum-attempt threshold or change cumulative SLA status/findings.

The underlying counters are cumulative over retained DO observations, not a reconstructed rolling SLA window. Each source reports additive `observationWindowMs`, the elapsed time from a valid non-future `observedSince` to report generation; missing or future start evidence yields `null`. It describes the age of retained cumulative evidence, not a rolling measurement window, and does not affect eligibility or findings. This is an operational summary for triage, not a contractual uptime guarantee or platform availability measurement. Alerts never imply automatic remediation.

Each source also reports `attemptsBelowMinimum`, the non-negative gap between its retained attempts and the policy's `minimumAttempts`. A value of zero means only that the attempt-count gate is met; it does not imply that the source is enabled, has usable timestamps, or meets the SLA. The field is diagnostic and does not change status or findings.

Each source also reports `staleInMs`, the non-negative time remaining before its last successful sync crosses the configured stale threshold. It is `null` when no usable success timestamp exists and zero both at the exact boundary and after it; consumers must use the finding/status to distinguish those cases. The stale breach remains strict (`staleMs > staleAfterMs`), and this countdown does not change evaluation or scheduling.

Each source also reports `lastHashHitAgeMs`, the elapsed age of the latest unchanged-body sync hit. It is `null` when no valid non-future hit timestamp exists. This diagnostic does not alter cumulative attempts, success rate, SLA status, or findings.

Phase 10 adds `failureRateMarginPercentagePoints`: the configured maximum failure
rate minus the observed cumulative failure rate, expressed in percentage points
and rounded to one decimal place. A negative value means the observed rate is
above the policy threshold. A rounded zero can mask a small difference, so
check `findings` to identify a breach. It is `null` when there are no attempts. The margin is a
diagnostic only and does not change the SLA decision.

Phase 11 adds `successAgeMs`, the elapsed age of a valid latest-success timestamp
at report generation. It is `null` when no usable non-future success timestamp
exists. This mirrors existing freshness evidence in a direct numeric form and
does not alter stale findings or status.

Phase 12 adds `staleOverdueMs`, the non-negative elapsed time beyond the
configured stale threshold. It is zero before or exactly at the boundary and
positive only after the strict stale breach; it is `null` without a usable
success timestamp. Use the finding/status to distinguish a zero from a breach;
this diagnostic does not change evaluation or scheduling.

Phase 13 adds `failureCountHeadroom`, the integer difference between failures
allowed at the current attempt count and observed failures. Phase 20 uses the
largest count satisfying `count / attempts <= maximumFailureRate`, matching
the SLA comparison at decimal boundaries such as 29 failures in 100 attempts
under a 29% limit. It is `null` with no attempts and negative when current
observations exceed the allowance. It does not project future attempts or alter
SLA evaluation.

Phase 14 adds `hashHitPercent`, the percentage of successful syncs that matched
an unchanged body, rounded to one decimal place. It is `null` when there are no
successful syncs and is bounded to 0–100% by the normalized observation counts.
It is diagnostic only and does not affect failure-rate calculation, SLA status,
or findings.

Phase 15 adds `staleThresholdAt`, the absolute timestamp at which the latest
usable successful sync reaches the configured stale threshold. It is `null`
when no usable non-future success timestamp exists. The existing breach remains
strictly after this instant; the timestamp is display/planning context only and
does not change findings, scheduling, or SLA status.

Phase 16 adds `summary.staleSuccesses`, the count of sources with the fixed
`SLA_SYNC_SUCCESS_STALE` finding. It is a bounded subset of `summary.breached`
and separates freshness breaches from failure-rate breaches without exposing
additional source data or changing per-source evaluation.

Phase 17 adds `summary.failureRateBreaches`, the count of sources with the
fixed `SLA_SYNC_FAILURE_RATE_EXCEEDED` finding. A source may be counted in both
breach summaries when both findings apply; the fields are diagnostic and do
not change per-source evaluation.

Phase 18 adds `summary.sourcesMissingSuccessTimestamp`. It counts sources
with at least one retained success and no usable non-future `lastSyncAt`.
The count includes disabled sources and sources below the minimum attempt
count. It can overlap with `failureRateBreaches` and does not change
per-source status or findings.

Phase 19 adds `sources[].unknownReason` and `summary.unknownReasons`. Each
`unknown` source counts once, under the first applicable reason in table order.

| Reason | Condition |
| --- | --- |
| `disabled` | Automatic synchronization is disabled. |
| `insufficient_attempts` | Retained attempts fall below `minimumAttempts`. |
| `missing_success_timestamp` | A retained success lacks a usable timestamp. |

The three counts always sum to `summary.unknown`, including on an empty report.
Both `within_sla` and `breached` sources have `unknownReason: null`. A breach
takes precedence even if a separate data-quality issue exists.

`summary.staleWithin24Hours` counts current `within_sla` sources whose retained
success would become stale in the next 24 hours if no new success arrives and
the policy and enabled state stay unchanged. `summary.nextStaleThresholdAt` is
the earliest `staleThresholdAt` in this group in Unix milliseconds, or `null`
if the count is zero. A source needs at least one recorded success and a usable
timestamp. The first stale millisecond is `staleThresholdAt + 1`. A threshold
equal to `generatedAt` counts, while one exactly 24 hours later falls outside
the projection. The window ends at the latest valid report time if earlier.
These summaries do not change findings or schedule a sync.

## 二十期 达标所需的连续成功次数

`sources[].consecutiveSuccessesToMeetSla` 表示从报告生成时刻起，至少需要多少次连续同步成功才能达到 `within_sla`。已达标时返回 `0`。估算假设策略和启用状态保持不变，所有新增尝试均在 `generatedAt` 成功，正文未变化也算成功。首次成功即可更新缺失或陈旧的成功时间。

估算同时检查最少尝试次数和累计失败率上限。按默认策略，尚无观测的来源需要成功 5 次。若此前 5 次中失败 4 次，再成功 3 次后失败率恰为 50%，达到要求。计算沿用实际 SLA 的浮点除法和比较规则，直接比较 `failures / (attempts + 新增成功次数)` 与上限。报告不发起同步，也不更改计数或调度。

估算为 `null` 时，`recoveryUnavailableReason` 按下表顺序说明原因。有数值时原因为 `null`。

| 原因 | 条件 |
| --- | --- |
| `disabled` | 自动同步未启用。 |
| `zero_failure_tolerance` | 上限为零且已经出现失败。再多成功也无法清除累计失败次数。 |
| `counter_limit` | 达标所需的累计尝试数超过 `Number.MAX_SAFE_INTEGER`。 |

`summary.recovery` 只统计已启用且尚未达标的来源。`oneSuccess` 和 `multipleSuccesses` 分别统计需要一次和至少两次成功的来源。`zeroFailureTolerance` 与 `counterLimit` 分别统计后两种无法估算的情况。四项之和等于 `summary.enabledSources - summary.withinSla`。

## 二十一期 连续失败违约预测

`sources[].consecutiveFailuresToBreach` 表示在策略和启用状态不变时，触发累计失败率违约所需的最少连续失败次数。尝试次数必须达到 `minimumAttempts`，且累计失败率严格大于 `maximumFailureRate`。当前已满足这两个条件的来源返回 `0`。成功记录是否陈旧不影响这项预测。

例如，默认策略下 5 次尝试中有 2 次失败。下一次失败后累计失败率为 3/6，恰好达到上限。再失败一次才会以 4/7 触发违约，因此预测值为 `2`。`summary.withinSlaOneFailureFromBreach` 只统计当前 `within_sla` 且预测值为 `1` 的来源。

停用来源、失败率上限为 100% 或所需累计尝试数超出安全整数范围时，预测值为 `null`，`failureProjectionUnavailableReason` 依次对应 `disabled`、`no_finite_breach` 和 `counter_limit`。有数值时原因为 `null`。预测不改变 `status`、`findings`、同步计数或调度。

## 二十二期 下一次同步影响

`sources[].nextAttemptProjection` 分别展示若下一次同步成功或失败时的投影 `status` 与固定 `findingCodes`。一次成功假设最新成功时间更新为 `generatedAt`，并计为成功；一次失败只增加失败尝试，保留当前成功时间。计算沿用同一策略门槛、严格大于的失败率/陈旧比较，以及“违约优先于证据未知”的状态顺序。失败投影遇到已有成功但缺少可用成功时间时仍可能为 `unknown`。停用来源返回 `null`，原因为 `disabled`；尝试计数已达 `Number.MAX_SAFE_INTEGER` 返回 `null`，原因为 `counter_limit`。可用投影时原因为 `null`。

`summary.nextAttempt.successWouldMeetSla` 统计当前未达标、下一次成功后预计达标的已启用来源；`failureWouldBreach` 统计当前未违约、下一次失败后预计违约的已启用来源。来源可同时计入两项，例如当前证据未知但一次成功可修复缺失时间，同时下一次失败会越过失败率阈值。`counterLimit` 汇总无法推演的已启用来源。投影只基于现有累计观测，不会执行同步、修改计数、改变 SLA 判定或安排调度。

二十三期新增 `summary.nextAttemptProjections`，分别按 `success` 和 `failure` 假设汇总逐源投影。`projectedSources` 是可推演来源数；`unavailable.disabled` 与 `unavailable.counterLimit` 统计对应原因，三项之和等于 `summary.sourceCount`。`byStatus` 固定统计 `within_sla`、`breached`、`unknown`，三项之和等于 `projectedSources`。`byFinding` 固定统计来源中出现 `SLA_SYNC_FAILURE_RATE_EXCEEDED` 和 `SLA_SYNC_SUCCESS_STALE` 的来源数；两码可能重叠，因此各码计数之和可能超过投影违约来源数。摘要不暴露来源 ID，也不改变逐源推演。

## 二十四期 最近尝试与累计状态

新增 `summary.latestAttemptOutcomesByStatus`，以当前累计 SLA 状态 (`within_sla`、`breached`、`unknown`) 为行，以 `latestAttempt.outcome` (`success`、`failure`、`unknown`) 为列。每个来源只进入一个格子，各行之和分别等于 `summary.withinSla`、`summary.breached` 和 `summary.unknown`；全部格子之和等于 `summary.sourceCount`。该交叉表能区分累计违约但最近一次已成功，或累计达标但最近一次失败等不同排查情形。最近结果仍按 `latestAttempt` 的现有可信证据规则推导，缺少或不一致时归入 `unknown`。计数包括停用来源，且不改变 SLA 状态、finding、重试或同步调度。

## 二十五期 下一次同步新增与解除的违约

`summary.nextAttemptFindingChanges` 分别按下一次同步 `success` 和 `failure` 统计两类固定违约码的变化。`introduced` 统计当前没有该码、投影后出现该码的来源数，`cleared` 统计当前有该码、投影后消失的来源数。停用和计数已达安全整数上限的来源无法推演，不计入任何变化。对每个码，可推演来源中的当前数量加上新增数再减去解除数，等于 `summary.nextAttemptProjections` 中对应场景的 `byFinding` 数量。

一个来源可同时解除两个违约码，也可能解除陈旧违约后仍因失败率过高而保持 `breached`。达到最少尝试次数时，即使下一次同步成功也可能新增失败率违约。例如默认策略下，前四次只成功一次，第五次成功后累计失败率为 3/5，状态从 `unknown` 变为 `breached`。这些计数只用于排查，不会执行同步或调整调度。

## 二十六期 达标来源的两类风险

`summary.withinSlaRisk` 将当前 `within_sla` 的来源分成四组。`oneFailureOnly` 只命中下一次失败将触发失败率违约的条件，`staleWithin24HoursOnly` 只命中若无新成功记录则未来 24 小时内将陈旧的条件，`both` 同时命中两项，`neither` 两项均未命中。陈旧阈值恰好在 24 小时后时，届时尚未严格超时，因此不计入近期陈旧。

四组之和等于 `summary.withinSla`。`both` 已同时计入 `withinSlaOneFailureFromBreach` 和 `staleWithin24Hours`，统计至少命中一项的来源数可直接用 `withinSla` 减去 `neither`。两项预测独立计算。若计数已达上限，无法推演下一次失败，仍按陈旧条件计入 `staleWithin24HoursOnly` 或 `neither`。分组仅用于排查，不改变同步调度或 SLA 判定。

## 二十七期 达标来源的未来 24 小时风险交叉表

`summary.withinSlaRecoveryWindow` 在当前 `within_sla` 来源中，仅纳入成功次数大于零且最近成功时间有效、尚未过期的来源。`summary.recoveryWindowEligibleSources` 等于此四项之和；缺少成功或可用时间的达标来源不计入该子集。`failureOnly` 表示下一次连续失败会越过累计失败率门槛，但首次陈旧时间不在 24 小时窗口；`staleOnly` 表示无新成功时窗口内首次陈旧，但一次失败不会违约；`both` 同时满足两项；`neither` 两项均不满足，包含陈旧阈值在窗口之后才首次越过的有效来源。

陈旧判断仍严格使用年龄大于阈值。为覆盖恰在 24 小时边界上仍有效、在下一个毫秒才失效的来源，风险窗口包含至 `generatedAt + 86,400,001` 毫秒（含）。`firstStaleAt` 与 `firstStaleInMs` 给出该窗口内最早的预计陈旧边界和距生成时刻的毫秒数；首次陈旧时间晚于此边界的来源仍纳入有效子集，但只归入 `neither`。没有符合窗口的来源时两个时间字段均为 `null`。时间值超出平台可表示范围的来源不纳入有效子集。该交叉表仅帮助安排后续同步，不改变状态或调度。

## 二十七期 策略变更预览

管理员可向 `POST /api/subs/sla/preview` 提交一份完整的候选策略。以下示例将陈旧阈值设为一天，要求至少十次尝试，允许的最大失败率为 25%。

```json
{ "version": 1, "staleAfterMs": 86400000, "minimumAttempts": 10, "maximumFailureRate": 0.25 }
```

与 `GET /api/subs/sla` 一样，按 ID 升序读取前 100 个来源。以同一组观测和同一 `generatedAt` 比较默认策略 `baseline` 和候选策略 `candidate`，各自返回策略和 `withinSla`、`breached`、`unknown` 数量。`changes` 按来源 ID 列出判定状态、未知原因或违约码有变化的来源，附 `before`、`after`、新增/清除的 `introducedFindings` 与 `clearedFindings`，以及影响该来源判定的 `relevantPolicyDimensions`（固定为 `staleAfterMs`、`minimumAttempts`、`maximumFailureRate` 的子集）。归因通过每次只应用一个变化维度并与基线比较确定；只有该维度单独就改变该来源判定时才列入。多个维度可同时独立相关；若变化只在多个阈值联合作用时出现，则不强行归因。只有阈值余量变化时不会列入。`enabledSources` 为零时所有来源仍停用，变更列表为空。

接口沿用原有策略边界，拒绝查询参数、缺失或多余字段。`dryRun` 恒为真，不保存策略，不触发同步。只读预览使用重负载限流额度。

## 二十八期 达标来源的失败违约距离

`summary.withinSlaFailureBreachDistance` 将 `within_sla` 来源按再连续失败多少次会越过失败率门槛分组：`oneFailure`、`twoFailures`、`threeOrMoreFailures`，另列 `noFiniteBreach`（策略不可能通过有限失败达到失败率阈值）与 `counterLimit`（计数上限无法安全投影）。五项之和等于 `summary.withinSla`。此为累计窗口的数学投影，不预测失败发生、时间或来源可用性，不改变 SLA 判定或同步。

## 三十期 来源级下一步建议

每个 `sources[]` 项新增 `recommendedAction`，按该来源当前 `status`、未知原因及固定违约码给出一个操作建议，而不是额外的汇总计数。停用来源建议 `review_sync_configuration`，不表示启用远程抓取；样本不足建议 `collect_minimum_attempts`；缺少最近成功时间建议 `verify_success_observation`；仅陈旧违约建议 `sync_stale_source`；失败率违约且有恢复路径建议 `continue_successful_syncs`，同时陈旧与失败率违约建议 `sync_and_review_failures`。失败容忍度为零且已有失败时建议 `review_failure_tolerance`；符合 SLA 的来源建议 `continue_monitoring`。

建议同时带 `consecutiveSuccessesToRecover`：存在失败率违约时复用当前策略下的最少连续成功数；陈旧且无失败率违约时表示刷新成功记录所需的一次成功；未知、已达标或无有限恢复路径时为 `null`。这是固定码的排障指引，不触发同步、不修改策略或调度。

# API 接入

`GET /api/subs/sla` 为管理员只读摘要。启用状态仅在部署远程开关精确为 `true` 且 `auto_sync_min>0` 时成立；这不会打开开关。响应提供累计窗口及 fixed finding code，不返回来源名称、地址或错误正文。
