# 告警去重预览

管理员通过 `POST /api/alerts/dedup/preview` 预览最多 200 条、最近七天内的事件。请求体示例如下。

```json
{
  "version": 1,
  "nowMs": 1760000240000,
  "policy": { "dedupeSeconds": 30, "cooldownSeconds": 120, "escalationThreshold": 3, "escalationWindowSeconds": 300 },
  "events": [
    { "sourceId": "source-a", "code": "WORKER_UNAVAILABLE", "occurredAt": 1760000000000, "severity": "alert" },
    { "sourceId": "source-a", "code": "WORKER_UNAVAILABLE", "occurredAt": 1760000020000, "severity": "alert" },
    { "sourceId": "source-a", "code": "WORKER_UNAVAILABLE", "occurredAt": 1760000060000, "severity": "alert" },
    { "sourceId": "source-a", "code": "WORKER_UNAVAILABLE", "occurredAt": 1760000130000, "severity": "alert" }
  ]
}
```

`nowMs` 和 `occurredAt` 均使用 Unix 毫秒时间。`sourceId` 以小写字母开头，后续只允许小写字母、数字、下划线或短横线，总长最多 64 个字符。`code` 取已有 `ALERT_CHANNEL_CODES` 中的固定告警码。可选的 `fingerprint` 为 64 位十六进制字符串，忽略大小写。同来源、告警码和指纹的事件属于同一事件流。

时间窗为 0–604800 的整数秒，升级门槛为 2–200 的整数。按事件时间处理，时间相同则按输入顺序处理。每条事件只命中一种动作。

1. 同一事件流与前一条间隔不超过 `dedupeSeconds` 时合并为 `deduplicated`。连续合并时，`mergedIntoIndex` 指向整组首事件，其他动作该字段为 `null`。
2. 若距上次普通或升级通知不足 `cooldownSeconds`，则返回 `suppressed`。合并或抑制均不重置冷却。
3. 其余事件在 `escalationWindowSeconds` 窗口内达到 `escalationThreshold` 时返回 `escalate`，否则返回 `notify`。窗口包括两个端点和所有合并、抑制的事件。普通通知取窗口内最高输入级别，升级沿 `notice → alert → critical` 上升一级并封顶。事件过期后不再影响级别。

`decisions` 按原输入顺序返回从零开始的 `index`、`action`、`mergedIntoIndex`、事件到达时的冷却剩余毫秒数 `cooldownRemainingMs`、升级窗口内事件数 `windowEvents` 和通知建议级别 `severity`（合并和抑制时为 `null`）。示例依次得到 `notify`、`deduplicated`、`suppressed`、`escalate`，第三条仍需冷却 60 秒，第四条建议 `critical`。`totals` 与 `byCode` 分别汇总总体和各告警码的流数、事件数及四类动作计数，`byCode` 另含历史建议的最高级别。不会返回来源 ID 或事件指纹。输入校验失败时使用固定错误，不回显输入。

`dryRun` 恒为 `true`，不发送通知或持久化事件状态。每次调用只根据本次输入中的事件模拟冷却和升级。跨请求模拟时，调用方需提供相应的历史事件。
