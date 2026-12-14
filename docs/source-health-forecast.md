# 来源健康预测二期

`sourceHealthForecastReport(rows, nowMs?)` 为已有同步观测生成确定性、仅供分诊的健康展望。最多100个来源，使用固定失败率阈值及最近一次成功/失败时间；不足3次尝试时风险为 `unknown`。输出包含 low/moderate/high 风险、观测样本置信度、最近失败是否晚于最近成功及固定 finding codes。

每个来源的 `staleInMs` 是距离固定7天陈旧阈值剩余时间的只读诊断：缺少有效成功时间时为 `null`，达到边界或超过边界时为 `0`。风险判定仍在成功年龄严格大于7天时才标陈旧，因此倒计时为0本身不意味着已经触发陈旧风险。

每个来源的 `lastErrorAgeMs` 是相对于报告生成时间的最近错误年龄，仅当错误时间有效且不晚于生成时间时返回非负毫秒数；没有错误时间或时间在未来时为 `null`。此字段只帮助面板判断错误证据的新旧，不改变失败率、风险或趋势判定，也不反射错误文本。

Phase 11 adds `severeStaleInMs`, the non-negative time remaining until the
fixed 14-day severe-staleness threshold. It is `null` without a valid success
timestamp and zero at or beyond the boundary. The high-risk boundary remains
strictly older than 14 days; this countdown does not alter risk or findings.

Phase 12 adds `confidenceSamplesToNext`, the bounded number of additional
attempts before the next sample-count confidence tier: `none` to `low` needs
one attempt, `low` to `medium` reaches five cumulative attempts, and `medium`
to `high` reaches ten. It is `null` once confidence is already high. This is a
sample-count explanation only, not a calibration or prediction guarantee.

Phase 13 adds `failureRateToHighRiskMarginPoints`, the percentage-point
distance from the fixed 50% failure-rate high-risk boundary. It is `null` when
there are no attempts, zero at the boundary, and negative above it. It describes
only the failure-rate criterion; other conditions can still produce high risk,
and the field does not change risk or findings.

Phase 14 adds `consecutiveFailuresToHighRisk`, the minimum number of
hypothetical consecutive failed attempts (with no intervening successes) that
would bring the cumulative failure rate to the fixed 50% boundary. It is `null`
with no attempts and zero when already at or above that boundary. This bounded
counterfactual is not a prediction and does not change the current risk or
finding codes.

Phase 15 adds `lastAttemptAgeMs`, the non-negative age of the latest valid
attempt relative to report generation time. It is `null` if the timestamp is
missing, invalid, or in the future. Unlike `successAgeMs`, it includes a recent
failed attempt and does not affect risk or trend classification.

Phase 16 adds `consecutiveFailuresToElevatedRisk`, the minimum number of
hypothetical consecutive failed attempts needed to reach the fixed 25%
elevated failure-rate boundary using cumulative counts. It is `null` when there
are no attempts and zero when the current rate is already at or above that
boundary. This counterfactual does not change risk or findings.

Phase 17 adds `observationSpanMs`, the age of the cumulative observation
window (`now - observedSince`). It is `null` when there are no attempts, the
window start is missing/invalid, or the start is in the future. This context
does not imply a rolling window or change confidence, risk, or trend.

Phase 18 adds `attemptsPerObservedDay`, the cumulative number of attempts per
elapsed observation day, rounded to two decimal places. It is `null` when the
window start is unknown/invalid/future or the elapsed span is zero. This is
historical cadence context—not a rolling rate or expected future schedule—and
does not change confidence, risk, or trend.

当前持久数据只保存累计计数和最后尝试/成功/错误时间，没有逐次趋势序列。故 `trend` 仅表示失败是否晚于成功，不是统计趋势；高 confidence 只说明尝试样本数较多，不是预测准确度。该工具没有模型训练、概率承诺、外部探测、重试、来源停用或写入行为。

响应只暴露来源 ID、有限计数、固定代码和时间/风险字段；来源名称、URL、流量、错误文本及凭据不会被反射。无效对象安全回落为空观测；重复 ID 或超出上限整体拒绝。

管理员 `GET /api/subs/forecast` 返回最多100个现存来源的只读风险展望，不接受查询参数，不改变来源启停或调度。

## 十九期 累计失败率回落

每个来源的 `consecutiveSuccessesToClearHighFailureRate` 和 `consecutiveSuccessesToClearElevatedFailureRate` 分别表示累计失败率严格低于 50% 和 25% 还需要的最少连续成功次数。假设 4 次同步中有 2 次失败，接下来连续成功 1 次时失败率降至 40%，连续成功 4 次时恰好为 25%，连续成功 5 次才低于 25%。

已低于相应阈值时返回 `0`。规范化后尝试次数为零，或跨过该阈值所需的累计尝试次数超过 `Number.MAX_SAFE_INTEGER` 时，对应字段返回 `null`。尝试只有 1 或 2 次时仍计算这两个值，风险仍为 `unknown`。

`summary.highRiskBelowHighFailureRate` 统计风险为 `high` 且累计失败率已低于 50% 的来源数。最近失败后没有成功记录，或最后成功已超过 14 天，都可能造成这种情况。同一来源只计一次。这些字段仅供排查，不改变风险、趋势、置信度或同步调度。

## 二十期 下一次同步的风险情景

管理员可通过 `GET /api/subs/forecast` 查看 `sources[].nextAttemptRisk`，判断一次成功能否让某个来源脱离高风险。两个情景都假设在报告生成时刻 `generatedAt` 追加一次尝试，彼此独立，沿用当前的风险阈值。

- `ifSuccess` 假设同步成功，包括正文哈希未变化的成功。尝试数和成功数各增一，成功时间更新，最近错误清除。
- `ifFailure` 假设同步失败。尝试数和失败数各增一，成功时间不变。没有有效成功时间或新失败严格晚于最近成功时，最近失败会触发高风险。若最近成功也发生在该毫秒，则只按累计失败率判定。

两个情景都先检查样本数。追加后不足 3 次仍为 `unknown`。例如当前 4 次中有 2 次失败，成功一次会将失败率降至 40%，`ifSuccess` 为 `moderate`。若当前 3 次中有 2 次失败，成功一次后失败率仍为 50%，`ifSuccess` 仍为 `high`。累计尝试数已达 `Number.MAX_SAFE_INTEGER` 时，整个 `nextAttemptRisk` 返回 `null`。

`summary.highRiskClearedByOneSuccess` 统计当前为 `high` 且假设成功一次后变为 `low` 或 `moderate` 的来源数。`summary.unknownRatedOnNextAttempt` 统计当前为 `unknown` 且两种结果都足以判定风险的来源数。`summary.nextAttemptUnavailable` 单独统计无法安全增加计数的来源。情景计算不发起同步，不修改观测、调度或当前风险。实际尝试发生的时间不同，风险也可能不同。
