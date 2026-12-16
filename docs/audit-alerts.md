# 审计告警二期

`evaluateAuditAlerts` 对已有 DO 审计摘要作纯内存、只读聚合。默认关闭；策略最大统计窗口 7 天、失败/破坏性阈值最多 200、抑制最多 7 天。固定类型 `REPEATED_ADMIN_FAILURES` 将重复 HTTP 4xx/5xx 标为 alert；`REPEATED_DESTRUCTIVE_OPERATIONS` 对删除、清空、恢复和账号擦除等固定白名单动作标为 notice。没有用户名、账号 ID、IP、请求体、查询参数或具体目标。

新增 `FAILED_RATE_SPIKE` 对比两个紧邻等长窗口的 HTTP 5xx 比率。`trendWindowMs=0`（默认）表示关闭，启用时窗口为 60 秒至 3.5 天；`trendMinimumEntries=2..100` 限制每侧最少样本（保留日志最多 200 条，因此两侧门槛总和不可超过容量），`trendThresholdPercentagePoints` 限定当前失败率相对前窗的百分点上升阈值。返回的 `trendAssessment` 显示 `stable`、`alert`、`suppressed`、`incomplete` 或 `insufficient` 和两侧聚合计数/比率。保留 ID 缺口、序列截断证据不够或任一窗样本不足时 fail-closed，不发趋势告警。只按 outcome 为 `failed`（HTTP 5xx）的条数作分子，全部操作作分母；4xx 不作为失败率分子。旧 v1 策略没有趋势字段时补为关闭默认，升级不改变原有两类告警行为。

策略也可携带最多 8 条 `actionRules`。每项必须提供唯一规则 `id`、固定审计动作、`outcome=failed|rejected`、`threshold=1..200`、`windowMs=60000..604800000` 和 `severity=notice|alert`。规则只统计该动作、该结果且落入该窗口的保留事件；不会触发成功结果或非审计路由。命中后返回 `ACTION_FAILURE_THRESHOLD`，只包含安全的固定规则 ID/动作/结果及计数，不含请求正文或身份数据。规则按 ID 各自抑制，沿用策略级 `suppressMs`；删除规则时对应抑制条目在规范化时丢弃。旧策略缺少 `actionRules` 时按空数组兼容。

输入会经 `normalizeAuditLog` 白名单再验证，最多 200 条且已有 7 天保留上限。抑制状态只包含固定规则码及当前动作规则 ID 对应的 `suppressedUntil` 时间戳，应持久化在 owning coordinator，不含操作历史或身份。策略 `enabled:false` 时不生成警报。不存在额外 D1 写入、自动封禁或回滚动作。

聚合来自本 coordinator 最近保留的管理员 API 操作，不是全量、不可抵赖审计；并发操作或DO状态未持久化可能导致遗漏。破坏性变化频次只反映固定路径调用次数，不表示数据实际损失。建议结合已有操作审计页面人工核实。

## 持久告警历史

`GET /api/audit/alerts/history` 提供当前 coordinator 的脱敏告警事件账本。评估告警时，仅在固定告警键从未激活变为激活时追加；相同告警重复读取不重复写入，抑制期间告警暂时消失，之后重新激活可形成新事件。事件只保留告警码、规则 ID（如适用）、固定动作/结果和阈值/窗口计数，不保存审计正文、身份、请求参数或原始错误。告警历史与激活键写入 DO，不增加 D1 写入。

账本最多保留 128 项、64 KiB 或 30 天，较早项目优先淘汰且序号不回绕；响应的 `partial` 表示已因保留淘汰产生序号前缀缺失，不能据此推断丢失。损坏状态返回 `degraded:true`、空明细并拒绝覆盖，以免破坏证据。管理员可按 `code`、含首尾的 UTC 毫秒 `from`/`through` 与排他 `beforeId` 筛选，默认最多返回 50 项、最多 100 项，按 ID 倒序；`total` 统计过滤后的当前保留项，`nextBefore` 可继续向旧事件分页并绑定相同筛选条件。接口只读，不重新计算告警或追加审计事件。

管理员也可用 `GET /api/audit/alerts/history/export?format=json|ndjson|csv` 下载告警历史。可选 `code`、`fromAt`、`throughAt` 与列表接口使用相同告警码及含首尾 UTC 毫秒边界；不接受分页游标或页长，导出全部匹配的当前保留项目并按 ID 升序。JSON 返回完整 metadata 与 `entries`；NDJSON 首行是 metadata，随后每条匹配告警各占一行，空结果仍包含 metadata；CSV 含 BOM、CRLF 和覆盖所有告警类型的固定列，metadata 与事件行列宽一致。事件字段来自固定脱敏投影，不含请求正文、身份或错误详情。若账本状态损坏或输出超出大小限制，下载拒绝而不伪造空结果。附件使用 UTF-8 字节计算 SHA-256 与字节数。
# API 接入

管理员可从 `GET/POST /api/audit/alerts/policy` 查询/替换 `{policy}`；`GET /api/audit/alerts` 评估当前有界审计摘要；`GET /api/audit/alerts/history` 查询持久化告警事件。策略默认关闭。有限抑制状态和首次激活/再次激活事件保存在 DO，触发评估的 GET 在新告警时可能产生一次 DO 状态持久化，不产生 D1 写入。接口不发送 webhook，也不自动封禁或回滚。
