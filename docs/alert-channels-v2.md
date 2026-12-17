# 告警渠道二期

`routeAlertChannels` 是纯路由规划器：它根据固定告警码、渠道优先级和有限的去重/抑制窗口生成路由计划，不发起网络请求、不读取或写入 D1/DO，也不保存 webhook、邮件地址或事件指纹原文。策略 `enabled` 默认关闭；即使配置了渠道，关闭时也不会生成路由。

渠道类型目前为 `webhook`、`email`、`log`。Webhook 仅接受 HTTPS 且拒绝用户信息和 fragment；邮件仅接受有限格式的地址；日志渠道必须显式使用 `endpoint: null`。目标字符串只参与配置校验，报告中的 `configured` 仅为布尔值。

策略最多 16 个渠道、每个渠道最多 24 个固定告警码；优先级 0–100，事件最多 100 条。相同渠道、告警码和可选 64 位事件指纹在 `dedupeSeconds` 内标记为 `deduplicated`；窗口结束但仍在 `suppressSeconds` 内标记为 `suppressed`。状态只包含 16 位内部键和时间戳，最多 384 项，可覆盖 16 个渠道与全部固定告警码组合；超过最长 7 日窗口的条目会清理，其余容量按最近接受时间优先保留。持久状态读取采用严格校验；损坏状态返回服务不可用，不会被归一化为空后覆盖。

可在 Worker secret `ALERT_CHANNEL_POLICY_JSON` 设置版本 1 的 JSON 策略。secret 缺失时使用默认关闭策略；配置不合法时健康告警请求 fail-closed。Webhook 目标只作为配置接受并校验，不会从 API 返回，也不会发起 HTTP、邮件或其他网络投递。

管理员正式调用 `GET /api/health/alerts` 时，只有其 `notifications` 中的固定告警码进入渠道路由；健康告警的该入口按“渠道 ID + 告警码”去重，不携带节点 ID、规则 ID 或原始历史。启用策略时，协调器在单个 DO storage transaction 中读取当前状态、规划并提交差量，因而可跨请求、重启及同一协调器竞争保持去重。`preview=1` 使用同一状态只读规划，不写入状态；纯 `POST /api/alerts/channels/preview` 继续只使用请求中的候选策略和事件，不触碰 DO。

导出历史命名保留档案的每日 dry-run 也使用同一渠道路由状态和事务去重。`EXPORT_RETENTION_ANOMALY` 表示档案预计删除量突增或当前导出历史为空，`EXPORT_RETENTION_EVALUATION_FAILED` 在连续三次评估失败后触发，`EXPORT_RETENTION_RECOVERED` 表示异常消失或评估恢复。事件可带固定白名单 `details`（档案 ID、问题码、计数、趋势或连续失败数）；不包含档案包、节点、订阅或密钥。该评估路径只产生路由计划并持久化其抑制状态，不调用外部投递。

返回值只包含渠道 ID、固定告警码、类型、优先级、动作和是否已配置目标，不包含 endpoint、fingerprint、URL 查询参数或事件正文。健康告警响应不返回内部状态键。`notifications` 和 `send` 表示待交给后续投递器的路由计划，不能解释为已经投递成功；本次接入没有启用任何外部投递。
