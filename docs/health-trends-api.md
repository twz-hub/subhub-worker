# 健康趋势 API 契约

`GET /api/health/trends` 是管理员只读接口。普通用户及匿名调用沿用集中鉴权拒绝，不因缓存命中绕过权限。接口只读取节点 ID 和有界历史投影，不返回名称、服务器、端口、来源 URL、凭证或原始错误文本，不写 D1。

参数均可选且不允许重复：`days=1|7|14|30`（默认 7），`limit=1..100`（默认 50），`after=<节点ID>`（按 ID 升序分页）。也可用 `ids=id1,id2` 选择至多 100 个互异节点，此时不能组合 `after` 或 `limit`。ID 限制为 1–128 位字母、数字、下划线或连字符。未知参数返回固定校验错误。不存在的 ID 不返回占位项。`nextCursor` 非空时继续分页；汇总只针对当前返回页，绝不是全库总计。

响应 `version:1`、`scope:selected_nodes_retained_tcp_observations`，包含 `generatedAt`、UTC 日范围 `window`、固定评分定义 `scoring`、`nodes`、`summary`、逐 UTC 日 `buckets`、`nextCursor` 和 `limits`。查询至多取 101 行（分页额外一行判断下一页），每节点最多解析最近 40 条历史，最多 30 个桶。SQL 对超过 65,536 字符的历史以空数组代替，`coverage.historyOversized` 明示历史缺失。DO 可缓存 60 秒，`generatedAt` 表示采样时间；常规节点/测活变更沿现有缓存失效路径处理，DO 重启可冷读。

节点输出只有 `id`、有效样本计数 `samples/successes/failures`、`successRatePercent`、成功延迟的下中位数 `medianLatencyMs`、`score`、`coverage`、`trend` 和 `prediction`。`score` 是保留 TCP 测量历史成功率四舍五入到 0–100，至少 3 个有效样本才产生分数，否则为 `null`、coverage.state 为 `insufficient`。`prediction` 是仅供排序/提示的 24 小时保守展望：至少 6 个样本且早晚两组各至少 3 个样本时才可能输出 `stable`、`improving` 或 `declining`；样本首末时间还须跨度至少 1 小时，且最新有效观测不早于报告时间 24 小时。`evidenceSpanHours` 是首末有效样本跨度，`largestEvidenceGapHours` 是有效时间排序后相邻样本间的最大间隔，`latestEvidenceAgeHours` 是最新有效观测距报告时间的年龄；三者均四舍五入至 0.1 小时，只提供相对时长、不透露绝对时间或改变门槛。少于两个有效样本时最大间隔为`null`。无观测时年龄为`null`。过期观测返回 `unknown`、置信度 `none`、预测值 `null`、依据 `stale_evidence`；短于一小时的密集样本簇返回相同的 unknown/null，依据 `insufficient_time_span`。新鲜、跨度足够且样本充分时，以 `confidence`（仅按样本数）和 `projectedSuccessRatePercent`（对近期成功率最多施加 ±15 个百分点的阻尼趋势）说明依据；样本或有效趋势不足仍是 `unknown`/`null`，依据 `insufficient_samples`。预测计算本身不将数据标为当前探活成功，也不会触发探测或写库；这不是完整协议连通性、供应商 SLA 或可用性保证，未检查、UDP 不支持、平台限制都不能推导成功。

`coverage` 包含有效/跳过/无效历史数量、首末有效测量 UTC 时间和超大历史标记。`udp_unsupported`、`platform_restricted` 历史不参与评分；无效时间、未来时间、非布尔/0/1结果不参与统计。旧无时区时间按北京时间解释，带时区时间按其时区处理。只考虑所选 UTC 日范围内保留历史，缺样本日返回零计数和 null 比率/延迟，不能解释为故障。

`trend` 将按时间排序的有效历史等分为早晚两组；每组至少 3 个样本后比较成功率，差值为 `deltaPercentagePoints`，达到 +10 为 `improving`，达到 -10 为 `declining`，其余 `stable`；样本不足为 `insufficient`，差值为 null。不能用该趋势比较不同采样密度的绝对服务质量。历史最多 40 条，因此窗口覆盖不足是正常现象。

`prediction` 使用同一个早晚分组差值，但将其乘以 0.25 并限制在 ±15 个百分点内，避免短暂波动造成过度预测。预测要求首末样本至少跨一小时，避免同一短时探测簇被解释为可外推趋势。超过 24 小时的最后有效样本会阻止外推，`basis` 返回 `stale_evidence`；跨度不足返回 `insufficient_time_span`；其余依据固定为 `damped_recent_trend` 或 `insufficient_samples`。`horizonHours` 固定为 24；字段是确定性报告值，不代表未来一定成功，也不改变测活调度或节点状态。

`tests/health-trends.test.ts` 使用真实内存 SQLite 验证投影、分页、选择、超大历史保护、零写和脱敏，并覆盖评分/跳过/边界校验。最终 API 路由授权由应用集中管理员路由策略约束。
