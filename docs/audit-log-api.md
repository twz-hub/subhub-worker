# 管理员操作审计

审计记录来自已鉴权管理员的固定白名单操作：节点/来源修改、设置、密钥、恢复、账号管理、签名链接签发/撤销、业务备份下载及恢复点保护登记查询/变更。登录、注册、普通用户、未知接口、其他正文预览及后台测活不记录。鉴权前拒绝不算管理员操作；请求体在 coordinator 前置阶段被拒绝的请求也不保证有记录。

记录只包含递增 `id`、UTC `at`、固定 `action`（方法和静态路径）、HTTP `status`、`outcome: success|rejected|failed` 和固定 `actor: admin`。不保存用户名、账户 ID、IP、查询字符串、节点/来源名称、URL、token、nonce、请求体、响应体或原始错误。所有管理员共享 actor，不能据此追责具体账号；`success` 表示 HTTP 状态小于 400，不等于业务内容必然变化。

`GET /api/backups/protections` 和 `POST /api/backups/protections` 记录固定路径及最终 HTTP 状态；请求中的备份名、内容 SHA-256、保护期限和正文均不进入审计。被通用 admission 拒绝的 429 也按固定路径记录。管理员需结合有界保护登记 API 查看当前保护状态，审计本身不声称某次保护覆盖了哪个备份。

当前 coordinator 在 DO 中持久化审计状态，最多保留 200 条；缺省最多 7 天，管理员可显式缩短到 3 天或 1 天。读取、追加与维护时清理过期记录，无需单独调度。审计不增加 D1 写入，业务备份不包含这些记录。`GET /api/audit` 查询本身不产生记录。`GET /api/audit/export` 与业务备份下载属于白名单操作，管理员导出后会新增一条操作记录，后续查询的匹配数可能因此变化。各 coordinator 的记录彼此独立。

## 审计保留策略

管理员可用 `GET /api/audit/retention-policy` 查看当前版本、TTL 与保留计数。附加 `maxAgeDays=1|3|7` 只生成 dry-run 预览，返回当前序列号、拟删除数、应用后预计保留数及是否不可逆。通过 `POST /api/audit/retention-policy` 应用预览时，必须提交 `{expectedRevision,maxAgeDays,expectedSequence,expectedPrunedEntries,confirmed:true}`；策略修订、审计序列或拟删除数有变化时返回 409，要求重新预览。更新会在单次 DO 事务中持久化策略与裁剪后的审计状态。缩短保留会立即永久移除过期项，增加 TTL 不会恢复已删除记录；审计链仍校验其保留后缀和全局锚点。策略不改变 200 条容量上限，也独立于监控数据的 `GET/POST /api/retention` 策略。

管理员 `GET /api/audit` 接受 `limit=1..100`（默认 50）、`before=<递增ID>`、`after=<递增ID>`、`around=<保留审计ID>`、含首尾的 `idFrom`/`idThrough=<正安全整数>` 历史序号范围、`since=<UTC 毫秒时间>`、`until=<UTC 毫秒时间>`、`action=<固定审计动作>`、`status=100..599` 和 `outcome=success|rejected|failed`。未知参数、重复参数、零/超出安全整数及逆序范围会被拒绝。历史范围与动作/状态/时间筛选先取交集，再应用游标分页和统计；只作用于当前保留样本，不恢复已经淘汰的记录。普通用户和匿名请求不能读取。无 coordinator 时返回 503。

查询与导出可用 `method=GET|POST|ALARM` 按已记录操作的方法取交集。方法条件作用于完整匹配集，再计算分页、摘要和导出，filters 中回显规范方法名；它不改变固定动作白名单，也不会暴露未记录的请求路径。

查询和导出可加 `failureRunMin=1..200`、`failureRunMax=1..200`，从筛选前的完整保留序列找出相邻审计 ID 的连续 HTTP 5xx 段，再把符合长度条件的记录与其他筛选取交集。只给 `failureRunMax` 时 `failureRunMin` 默认 2；未提供两项时不应用该筛选。HTTP 4xx、其他非失败事件和 ID 缺口会中断一段，缺口两侧不会拼成连续段。随后应用的动作/时间/状态筛选可使返回子集不再连续，这是因为段识别始终按筛选前的证据完成。匹配数、分页及导出 filters 均使用同一筛选结果。

管理员可用 `GET /api/audit/filter-presets` 读取有界预设状态；首次读取返回空 v1 状态。`POST /api/audit/filter-presets` 直接接收变更命令。例如：

```json
{"action":"create","expectedStateRevision":0,"id":"failed-imports","name":"导入失败","filters":{"action":"POST /api/nodes/import","outcome":"failed","lookbackDays":3}}
```

`filters` 至少指定一个固定审计动作、HTTP 状态、操作结果或 `lookbackDays=1..7`。状态最多有 24 项，编号限制为 64 个 ASCII 字母/数字/下划线/短横线，名称最多 80 个字符。`create`、`update`、`delete` 都要求 `expectedStateRevision`；修改/删除还要求该项的 `expectedRevision`。状态版本或项版本冲突返回 409；找不到目标返回 404；损坏状态返回 503 并拒绝覆盖。变更事务只写 DO 存储，不写 D1；管理员变更请求会按固定路径追加到普通管理员审计日志。

在 `GET /api/audit` 或 `GET /api/audit/export` 加 `presetId=<编号>` 可应用预设筛选。预设是查询时展开的只读 URL 选择器，不修改预设、审计记录或导出格式。相同的显式筛选可重复指定，值冲突返回 400；预设相对窗口不能与显式 `since` 同用。预设更新后，相同 `presetId` 使用最新的预设内容。

查询与[审计导出](audit-export.md)共用时间和动作筛选规则。`GET /api/audit?since=2026-12-12T12:00:00.000Z&outcome=failed&limit=10` 返回指定时刻及之后的失败记录，每页最多 10 条。十八期新增 `until`，可单独使用，也可与 `since` 合用。两端均包含指定毫秒，相等时只选该毫秒。时间必须是有效的 UTC 时间，精确到三位毫秒并以 `Z` 结尾。未来时间、空值、无效日历日期和起点晚于终点均返回 400。查询响应的 `filters` 仅在显式传入时包含对应的时间字段。

顶层 `matchingEntries` 是当前保留记录中同时符合 `since`、`until`、`action` 和 `outcome` 的条数，在应用 ID 游标与 `limit` 前计算。`retention` 始终统计全部保留记录，最老记录按事件时间 `at` 确定。响应按审计 ID 倒序分页。继续翻页时沿用相同筛选条件，把 `nextCursor` 作为下一次的 `before`，仅获取 ID 小于游标的匹配项。每次请求都读取当前保留窗口，新增或过期记录可能改变总数，分页无法恢复已清理的记录。

二十七期新增 `after` 递增 ID 游标，可从已知审计事件之后检查较新的操作，例如从告警记录的事件 ID 开始核查后续结果。`after` 为排他下界，与 `before` 上界同时使用时要求 `after < before`；分页仍按 ID 倒序返回，`nextCursor` 仍可作为下一页的 `before`。`matchingEntries` 与 `matchingSummary` 继续描述时间/动作/结果筛选后的完整保留匹配集，不受 ID 游标和页大小影响。审计窗口会随容量和时限淘汰变化，`after` 不会恢复已过期记录。

二十八期新增 `around` 事件定位游标，方便从已知事件 ID 检查前后相邻的操作。该 ID 必须仍在当前保留窗口内，并符合 `since`、`until`、`action`、`outcome` 筛选；否则返回固定 400。`around` 与 `before`、`after` 互斥。返回页始终包含锚点，尽量向两侧均匀扩展到 `limit` 条，并保持 ID 倒序；靠近窗口边缘时用另一侧补齐。若该窗口仍有更旧匹配记录，`nextCursor` 可继续用作 `before`。匹配总数和汇总不受锚点窗口影响，且请求只读、不增加审计记录。

二十二期新增顶层 `matchingSummary`，便于下载前核对与 `matchingEntries` 对应的全部匹配记录。即使当前页为空，汇总仍按应用 `before` 和 `limit` 之前的样本计算。`byAction`、`byStatus`、`byOutcome`、`byUtcDay` 分别按固定动作、HTTP 状态码、操作结果和 UTC 日期统计。`longestFailureRun` 按筛选后审计 ID 升序查找最长连续失败，长度相同时取第一段，无失败时为 `null`。若事件时间乱序，起止时间也可能倒序。

二十三期增加 `matchingSummary.byActionOutcome`，按固定动作名升序提供每种动作的 `success`、`rejected`、`failed` 与 `total` 数量。各行结果数量之和等于该行 `total`；每种结果列汇总等于 `byOutcome` 对应值，所有 `total` 之和等于 `matchingEntries`。这有助于在导出前定位具体失败操作类型。仅包含当前匹配样本中出现的动作，不暴露身份或请求详情。

二十四期新增 `matchingSummary.longestFailureRunByAction`，按动作名升序列出每种动作最长的一段连续失败，便于识别穿插在其他操作之间的重复失败。每项包含 `action`、次数 `count`、首尾记录时间 `from` 和 `through`。仅列出有失败记录的动作，无失败时返回 `[]`。

计算采用筛选后、分页前的记录，按审计 ID 升序统计。同一动作的成功或拒绝会中断该动作的连续失败，其他动作不影响计数。长度相同时保留第一段，时间戳可能倒序。使用 `outcome=failed` 会过滤掉全部成功和拒绝记录，使同一动作的所有匹配失败合并为一段。要检查连续性，请省略该筛选条件。

二十五期新增 `matchingSummary.failureRunOutcomesByAction`，按动作名升序列出出现过失败的动作。每段连续失败只计一次。下一条同动作记录为成功时计入 `followedBySuccess`，为拒绝时计入 `followedByRejection`。若该动作在匹配样本中以失败结束，`trailing` 给出末段的 `count`、`from` 和 `through`，否则为 `null`。其他动作不会中断连续失败。

二十六期新增 `matchingSummary.longestFailureRunElapsedByAction`，按动作名升序列出事件时间跨度最大的连续失败段。每项包含 `count`、事件时间范围 `from`、`through` 和 `elapsedMs`。跨度取该段所有事件时间的最早与最晚值；跨度相同时保留按审计 ID 升序遇到的第一段，单个失败事件跨度为零。审计 ID 定义连续段，事件时间可能乱序，因此该字段只描述观测到的时间范围，不代表请求耗时或故障持续时间。查询过滤和分页语义不变。

统计沿用筛选后、分页前的审计 ID 顺序。`outcome=failed` 会隐藏后续成功和拒绝，各动作只剩一段末尾失败。单凭匹配样本无法判断操作是否为同一次请求的重试，也无法确认故障是否已恢复。

用相同筛选条件导出时，去掉 `before` 和 `limit`。保留记录不变时，JSON 和 NDJSON 的 `summary` 均与 `matchingSummary` 一致。查询不会冻结审计窗口，两次请求之间可能有新增、到期或淘汰的记录。

Phase 12 adds `retention.retainedEntries` and `retention.capacityPercent` to the
response. They report the current normalized, unfiltered retained entry count
and its percentage of the fixed 200-entry cap, rounded to one decimal place.
This is bounded retention-pressure context, not a completeness signal; expiry
continues to follow the configured audit TTL and pagination behavior is unchanged.

Phase 13 adds `retention.expiringWithin24Hours`, the count of currently
retained entries whose configured-TTL expiry is within the next 24 hours. It is
bounded by the same 200-entry cap and reports retention turnover context only;
it does not extend, reorder, or otherwise change retention.

Phase 14 adds `retention.oldestEntryAgeMs`, the age of the oldest currently
retained entry at response time, clamped to zero for clock skew and null when
the log is empty. It describes retained-window span only and does not change
retention or pagination.

Phase 15 adds `retention.expiringByOutcome`, a fixed-key breakdown of entries
within 24 hours of the configured-TTL expiry by `success`, `rejected`, and `failed`.
Its counts sum to `expiringWithin24Hours`; it exposes no identities and does
not change expiry or pagination.

Phase 16 adds `retention.nextExpiryAt`, the UTC expiry instant of the oldest
entry currently within the next-24-hour expiry window. It is null when no
retained entry is due to expire within that window and does not change cleanup.

## 十八期 到期前导出

`retention.expiringByAction` 按固定动作名升序列出 `{ action, count }`，各项数量之和等于 `expiringWithin24Hours`。只列出有记录的动作。`retention.expiringThrough` 是这些记录中最晚的事件时间 `at`，包含恰好在 24 小时后到期的记录。无待到期记录时分别返回 `[]` 和 `null`。

十九期新增 `retention.expiryByAction`，按动作名升序列出所有当前保留动作及 `{ action, retained, expiringWithin24Hours, nextExpiryAt }`。`nextExpiryAt` 是该动作最早单条记录按当前策略 TTL 计算的过期时刻，即 `at + maxAgeDays * 24h`。未来 24 小时到期计数按保留记录计算，完整覆盖时间乱序及当前游标页之外的记录。它提供到期时刻估算，不冻结后续淘汰顺序。

二十期新增 `retention.recentActivity`，统计查询时刻往前 24 小时内仍保留的操作。`entries` 为总数，`byOutcome` 固定包含三类结果，`byAction` 按固定动作名升序。统计覆盖最多 200 条保留记录，不受筛选、游标或分页影响。操作频繁时，较早的记录可能已被淘汰。

`recentActivity.since` 和 `recentActivity.until` 为包含两端的 UTC 毫秒时间，可直接用作 `GET /api/audit/export` 的同名参数。保留记录不变时，导出的 `count`、`summary.byOutcome` 和 `summary.byAction` 分别与这三项统计一致。两次请求间仍可能发生容量淘汰，时间范围不会冻结记录。

二十一期新增 `retention.sequenceGaps`，按审计 ID 升序扫描当前规范化保留项，仅统计相邻保留 ID 之间的间隔。`adjacentGapCount` 为存在间隔的相邻对数量；`omittedIdCount` 为这些 ID 差中间的 ID 数量总和；`largestGap` 为最大的相邻 ID 差（没有间隔时为 `null`）。不推断第一个保留 ID 之前或最后一个之后的间隔。该摘要不受查询筛选、游标或分页影响，且只描述最多 200 条当前保留记录。间隔可能由当前 TTL 淘汰、容量截断或非审计操作造成，不能证明日志丢失或完整性。

审计查询和导出还可用 `gap=before|after|either` 选取内部序号缺口两侧的保留事件。`gapMinMissing` 和 `gapMaxMissing` 可共同形成包含两端的缺失序号数量范围，也可分别使用；只给最大值时最小值默认为 1。两者均要求正十进制安全整数，最大值不能小于最小值，且必须搭配 `gap`。比如 `gap=either&gapMinMissing=2&gapMaxMissing=5` 仅选取恰好缺少 2–5 个 ID 的相邻保留事件。缺口基于筛选前的全部保留样本识别，再与时间、动作、状态、结果及 ID 范围求交集；因此其他条件不会拼造缺口。该筛选不判断缺失原因，也不推断首条或末条记录之外的序号。

若 `expiringThrough` 有值，可将它作为 `GET /api/audit/export?until=<时间>` 的截止时间。只传 `until` 且保留记录未变时，导出的 `summary.byAction` 与 `retention.expiringByAction` 一致。可叠加 `action` 只下载一种操作。`nextExpiryAt` 表示全局最早清理时间；`expiryByAction[].nextExpiryAt` 表示对应动作最早清理时间，用作全局截止时间会选到其他记录。两次请求间仍可能发生过期或容量淘汰。

这是有界运维留痕，不是不可篡改、不可抵赖或完整安全审计。记录处理异常只输出固定 `audit_record_deferred`，不得使已完成业务变成失败响应；DO 持久化整体失败仍沿用既有失败行为。原始错误不进入审计；异常响应沿应用已有错误脱敏逻辑处理。
