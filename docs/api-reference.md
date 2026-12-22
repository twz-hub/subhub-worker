# API 路由与权限清单

此表对应 `application.ts` 实际合并的七个路由表，不是未来计划。`tests/api-contract-docs.test.mjs` 对完整方法/路径集合及权限分类做静态回归；功能语义、权限与脱敏仍由各模块的运行时测试保障。

## 通用契约

- `public` 表示无需面板会话进入处理器，不代表一定成功：初始化需要 setup token，注册依赖已有管理员，登录需要凭证，`/api/me` 无有效会话返回 401。
- `session` 表示管理员或普通用户有效会话；`user` 还要求普通用户角色，管理员不能代替用户申请个人订阅；`admin` 表示管理员会话。
- GET 查询和 POST JSON 均先经过路由与集中鉴权；POST 要求 `Content-Type: application/json`，明确的异站 Origin 被拒绝。普通 API 最大正文 8 MiB，账号小正文路径 8 KiB，恢复备份 32 MiB；超限响应依处理阶段为 400 或 413，不承诺所有超限统一状态。
- JSON 成功通常为 `{ok:true,...}`，失败通常为 `{ok:false,error:"可展示消息",...}`；没有统一公开 `code` 字段。导出、备份下载、订阅正文不是该 JSON envelope。
- 面板/API 响应保持私有不存储。订阅按客户端 UA/显式 target 选择格式，每次检查原授权，再处理 ETag 和 304；304 无正文。ETag 并不授予访问权。
- 新增 DO 功能在缺少协调器时可返回 503。只读 API 仍可能经统一身份入口执行旧数据迁移，不能把 HTTP GET 当作绝对零数据库写承诺。
- 下表列出 canonical 路径；`/api/v1/*` 是同一路由的版本别名，在鉴权、限流与正文处理前规范化，API 响应带 `X-Subhub-API-Version: 1`。未知版本返回 404，不跳转；详见 `api-versioning.md`。

## 监控方案预览

- `GET /api/health/trends` 与 `GET /api/health/report` 可用 `from=YYYY-MM-DD&through=YYYY-MM-DD` 精确选择首尾包含的 UTC 日期窗口，需同时提供且最多 30 天、不能超过当前 UTC 日；它与 `days` 互斥。可选 `country=AA|OTHER`（两位大写国家码或未分类节点）、精确 `group=<节点分组>`（0–40 字符，空值选择未分组节点）和 `disabled=true|false` 先在库存查询阶段取交集，再计算趋势与报告；三者可与 `ids` 组合。窗口内统计仅使用这些选中节点的保留 TCP 测活样本，旧日期窗口会按完整日参与周期比较，当前日仍按部分日处理。缺省的 `days=1|7|14|30`、节点选择和游标分页行为不变。管理员可通过 `GET /api/health/report/profiles` 按名称/ID 的 `q`、查询条件 `days`/`country`/`group`/`disabled`、`sortBy=id|name|createdAt|updatedAt`、`order=asc|desc`、`offset`、`limit` 查询最多 24 个档案。`POST /api/health/report/profiles` 使用 `create|update|delete|import` 和全局/条目乐观版本管理；`import` 需带 `mode=merge|replace` 与严格 v1 bundle，merge 遇编号冲突整批拒绝，replace 显式替换全部档案。`GET /api/health/report/profiles/export` 下载不含内部 revision/时间戳的规范化 JSON 档案包，附 SHA-256 和 UTF-8 字节数。档案仅保存稳定的日期窗口、可选节点 IDs/分页大小和 country/group/disabled 筛选，`GET /api/health/report?profileId=<id>` 每次按当前保留数据重算，不能再叠加手动选择条件；可保留单个 `format=json|text`。档案变更进入管理员审计日志，版本冲突返回 409，损坏存储拒绝覆盖。
- `GET /api/ops/consistency-audit` 有界读取最多 100 个订阅和 5,000 个节点，关联 SLA 观测、订阅节点引用、24 小时测活、备份清单/调度器状态和最多 100 个节点的告警证据。超出库存不会静默截断；告警范围为趋势 API 选出的首批节点。只返回固定问题码、数量、修复说明和固定请求建议，不返回节点/来源标识。快照时间使用应用统一的上海本地时间解析；没有可读时间与没有快照分别报告。建议只读请求可复核数据，恢复演练建议指向合成数据 dry-run，不自动执行修复。
- `POST /api/subs/sla/preview` 接受完整版本 1 候选 SLA 策略，在同一观测快照比较当前默认和候选门槛。按来源仅列出状态、未知原因或固定违约码发生改变的差异，不保存策略或同步来源。
- `GET /api/nodes/pool-plan` 可选 `maxAgeMinutes`（1–43200）筛选超过测活年龄的库存，或配合更大的 `maxStaleMinutes`（不高于 43200）将结果限制在有界陈旧窗口内；`pinned=only|exclude` 只选或排除固定节点。筛选可与优先级及游标组合。缺省筛选保持原有行为；以请求时刻计算年龄边界，恰在下限仍视为新鲜，恰在陈旧上限仍符合。
- 管理员 `GET /api/backups` 可选 `limit=1..14` 与 `before=<nextBefore>` 编码游标进行稳定 keyset 分页；默认一页 14 条，覆盖策略允许的最多 7 个活动保护点加 7 个未保护点。响应保留兼容字段 `backups`/`recoveryPoints`，并增加全库 `retained`、`limit` 和 `nextBefore`。顺序为 `created DESC,name DESC`，游标绑定最后一条的两个排序键；移除游标对应行不会阻断后续页，新增的较新恢复点需从第一页查看。每个页面的每个恢复点仍执行完整性/恢复预检，损坏项目以固定原因列出而不隐藏；未知、重复、超范围、非法游标参数返回 400。路由使用 heavy 限流并以固定动作记录管理员审计，不记录游标、备份名或摘要。
- `POST /api/backups/restore-preview` 接受 `{ "name": "subhub-auto-20261214.json" }`，只允许选择 `/api/backups` 中的服务端备份名。端点校验备份完整性后，用正式恢复共用的业务规范化和引用合并逻辑报告脱敏影响，并返回 `contentSha256` 与 `targetSha256`：后者绑定当前会被替换的节点、订阅、令牌、设置及正在运行的健康任务。端点不写业务库、不应用可选元数据；目标投影只用于哈希，不返回原始库存字段。缺摘要、显式清空或跳过无效数据均需复核，预览也不保证后续事务可成功。
- `POST /api/backups/restore` 接受 `{ "name": "subhub-auto-20261214.json", "confirmed": true, "expectedSha256": "<contentSha256>", "expectedTargetSha256": "<targetSha256>" }`，在数据写锁内复核预览的备份正文和目标状态；任一变化都要求重新预览，目标变化返回 409 且不写入。两项哈希都须来自 `/api/backups/restore-preview`。原始上传 `POST /api/restore` 仍是即时、明确提交的覆盖操作；可选 `?metadata=1` 在同一数据写锁内执行 D1 恢复、DO 元数据目标比对与事务提交，并且只在恢复后 D1 指纹仍相同时执行单批次补偿，避免覆盖并发目标变化。
- `POST /api/backups/refresh` 仅接受 `{ "confirmed": true }`，在写锁内生成或刷新当天滚动快照。每日自动调度频率不变；若当天数据变更需要立即推进恢复点，可由管理员显式调用。相同内容不会写库，校验损坏的既有快照会失败关闭。
- 管理员 `GET /api/backups/protections` 返回有界恢复点保护登记、全局 revision、每条记录 revision、保护/到期时间及绑定正文 SHA-256；活动保护必须仍指向相同、可完整校验的备份，否则返回 503。管理员 `POST /api/backups/protections` 仅接受明确确认的 `protect|release` 命令与全局/条目 `expectedStateRevision`、`expectedRevision`：保护命令另需 `expiresInDays=1..90`；新建条目的 expected revision 为 0，重新保护过期条目使用读取到的旧 revision。陈旧状态或条目、并发变更和活动保护达 7 项均返回 409。记录在 D1 中绑定精确内容摘要，状态通过触发器 revision 与单语句条件更新守卫；损坏状态或摘要漂移 fail-closed。`POST /api/backups/delete` 遇活动保护返回 409。自动清理最多保留 7 个未保护最新恢复点及全部（最多 7 个）活动保护；若当天滚动快照已保护而新内容不同，另存完整内容 SHA-256 后缀的新名字并在刷新响应中返回该名字，绝不原位覆盖保护内容。过期保护在自动清理时清除。审计只记录固定路由和 HTTP 状态，不记录备份名、摘要或期限。
- `POST /api/backups/compare` 接受 `{ "left": "subhub-auto-20261214.json", "right": "subhub-auto-20261215.json" }`，只读校验两个服务端恢复点的正文、分块和 SHA-256，再按节点身份、订阅源、令牌、设置与可选元数据输出脱敏的增删改计数。不会返回节点标识、订阅 URL、令牌、设置值、元数据值或备份正文；两个名称必须不同且均来自有界服务端备份名。可选 `format=json|ndjson|csv` 下载同一比较报告，附 `X-Subhub-Backup-Comparison-SHA256` 与 `X-Subhub-Backup-Comparison-Bytes`；损坏、缺块、摘要不符或恢复结构无效均失败关闭，不产生写入。
- 管理员可用 `POST /api/backups/compare/evidence/preview` 对相同的 `{left,right}` 备份名称创建只读证据计划，再通过 `POST /api/backups/compare/evidence/apply` 提交 `{left,right,action:"apply",confirmed:true,expectedRevision,expectedChainRevision,expectedChainHead,fingerprint,entry}`。应用端会重新读取并验证两个恢复点，以当前 SHA-256 和重新计算的脱敏摘要重建计划；恢复点、摘要、证据 revision 或链头变化均返回 409。旧 v1 证据状态可继续读取，原先未封链的历史明确返回 `partial/legacy_unsealed`；封链后新追加的主状态带 `chainVersion:1`，丢失链、链头或初始化标记时不会降级为 legacy。账本最多保留 128 条/96 KiB，链记录最多 128 条/32 KiB；条目正文、链记录、独立链头和初始化标记在同一 DO 事务写入。证据仅含源内容 SHA-256、字节数、完整性模式、分区聚合计数、趋势 delta 与固定异常码，不保存备份名、时间文本、节点/来源/令牌标识、设置值或正文。管理员 `GET /api/backups/compare/evidence/verify` 提供只读完整性报告：`verified` 表示保留链全部匹配，`partial` 表示存在未封链旧前缀或有界历史淘汰，`invalid` 表示正文、链记录或独立链头不匹配；报告给出固定原因码、首个错误序号、保留范围、expected/computed head 和最多 128 条 `{sequence,previousDigest,digest}` proof。管理员历史 JSON 查询与 JSON/NDJSON/CSV 下载均先验证链，无效状态返回 503；响应 `integrity` 为 `verified|partial`，`integrityReasons` 为固定原因码数组，`partial` 在存在 legacy 前缀或淘汰时为 `true`。SHA-256 链用于检测部分状态损坏或内容不一致，不是签名；可同时改写全部同存储状态的特权写入者不在其认证能力范围内。异常链状态阻止预览/追加并以 503 失败关闭。管理员 `GET /api/backups/compare/evidence?limit=50&before=<sequence>&compareSequence=<sequence>&format=json|ndjson|csv` 查询倒序分页历史、相邻趋势与指定序号比较；下载最多一页并附 `X-Subhub-Backup-Comparison-Evidence-SHA256`、`-Bytes` 与 `-Sequence`。阈值固定为变化总量至少 5 且相对上一条增长至少 1.5 倍，或两侧净字节差扩大至少 2 倍；首次零变化、旧完整性格式会分别标为 `empty_history`、`integrity_legacy`。每次应用在同一 DO 事务比较当前异常与上条证据，产生固定 `BACKUP_COMPARISON_ANOMALY`/`BACKUP_COMPARISON_RECOVERED` 码，复用渠道持久去重/抑制状态；响应仅报告路由计划，不启用外部投递。损坏或超限证据/渠道状态返回 503 且拒绝覆盖，历史淘汰通过 `partial` 明示。
- 管理员 `GET /api/backups/compare/evidence/attestation` 在一次协调器存储快照中导出最多 128 条脱敏证据、对应链记录、锚点、独立链头和 marker；JSON 包最大 256 KiB，响应附整体字节 SHA-256、UTF-8 字节数、revision、链头、`verified|partial` 完整性和 `signed|unsigned_legacy` 认证状态。可选 Worker secret `BACKUP_COMPARISON_EVIDENCE_SIGNING_KEYS` 接受严格 JSON `{version:1,current:{id,privateKeyPkcs8,publicKeySpki},grace:[{id,publicKeySpki}]}`：私钥与 SPKI 是标准 Base64 PKCS#8/SPKI P-256 密钥，当前公私钥必须配对，最多 4 把旧公钥处于 grace；轮换时将新密钥设为 current 并把仍受信任的旧公钥保留在 grace。Worker 每次导出以 ECDSA-P256-SHA256 签名域分离的快照摘要、链头、revision、key ID 与公钥指纹；私钥只由 Worker secret 提供，不存入 Durable Object、证据状态或附件以外的持久记录。未配置 secret 时仍导出兼容旧包但明确为 `unsigned_legacy`；配置损坏/配对不符 fail-closed 返回 503。`GET /api/backups/compare/evidence/attestation/keys` 仅返回版本化公钥清单，不含私钥；清单必须通过可信渠道传递并在验签端 pin 指纹，不能仅信任同一 API 返回的清单。
- 管理员可 POST `{ "attestation": <验证包> }` 至 `/api/backups/compare/evidence/attestation/verify` 做无写入复核；有签名配置时以当前与 grace 公钥校验签名，返回 `authenticity=verified|unknown_key|invalid|unsigned_legacy` 及签名 key 元数据。校验包自摘要及每条保留链记录，损坏返回 `integrity=invalid`，旧未封链前缀/淘汰锚点返回 `partial` 与固定原因码。离线可运行 `node --import tsx scripts/verify-backup-comparison-attestation.mjs --attestation <file> --keys <trusted-manifest.json> --pin <64位小写SHA-256公钥指纹>`；签名包必须提供来自可信渠道的公钥清单及独立 pin，提供了 `--keys`/`--pin` 却遇到缺失签名会失败，防止静默降级。验证真正的旧 unsigned 包必须显式加 `--allow-unsigned`；由于 unsigned 包本身无认证元数据，即使摘要正确也无法区分旧包与被剥除签名的包，故该模式只验证完整性，不建立来源信任。退出码 `0` 表示完整性 verified 且签名已 pin 验证或用户显式允许 unsigned，`2` 表示可验证但历史 partial，`1` 表示输入损坏、未知/未 pin signer、缺失必需签名或无效签名。离线 JSON 输出仅包含完整性摘要、固定原因码和 signer 元数据。导出和复核均不含备份名、正文、节点/订阅/令牌标识或设置值；无签名的旧 SHA-256 仍只是可移交的一致性证明，不能认证能重算整个包的攻击者。
- 查询参数 `compareSequence` 的逐条 current/prior 对照同时包含在 JSON `comparison`、NDJSON `type=comparison` 记录和 CSV `comparison` JSON 单元中；CSV 每条证据行还保留完整 `trend` 对象，避免导出丢失 delta 与 ratio。
- `POST /api/backups/recovery-plan` 保留纯预览。`POST /api/backups/recovery-drill` 创建合成恢复演练，需显式确认后逐步推进；可用稳定 UUID `requestId` 对创建请求幂等去重，同一 ID 配不同计划会拒绝。推进建议发送 `{action:"advance",id,expectedNextStep:<当前 nextStep>}`；游标与步骤转移在同一存储事务内校验，重复提交紧邻前一成功/失败步骤的相同游标返回已保存状态而不再执行，陈旧或超前游标返回 409 且不写入。省略 `expectedNextStep` 的旧 `{action:"advance",id}` 形状仍兼容，但不具备安全重试语义。创建只接受字符串 UUID 请求编号；数值时间戳仅是内部兼容调用参数，必须为非负安全整数。`GET /api/backups/recovery-drill?id=...` 保持按 ID 查询；不带 `id` 时按最近创建顺序列出最多 16 条保留演练，支持 `limit=1..16`、状态 `phase` 和 `before=<UUID>` 稳定游标分页。响应提供 `retained`、筛选后的 `total`、`entries` 和 `nextBefore`；游标被淘汰后返回 409，未知 ID 返回 404。索引、演练状态和幂等映射必须完整一致；索引缺失但仍有演练记录、孤立映射或其他损坏状态时返回 503，查询、幂等重放、确认或推进均不返回部分状态或覆盖数据。确认与单步推进在存储事务内重新校验并提交；模拟步骤失败会记为演练失败，存储写入错误则向调用方失败且不伪装成模拟失败。检查、恢复、检查点和回滚均仅操作内存合成目标，不读取备份或修改业务库；最多保留 16 次。
- 新增管理员 `GET /api/backups/recovery-drill/events?id=<UUID>&format=json|ndjson|csv` 导出演练步骤时间线（`format` 缺省为 `json`，重复/未知参数返回 400）。JSON 含版本、固定 scope、演练 ID、当前 phase、`completeness=complete|partial`、`eventCount` 和按 sequence 升序的事件；NDJSON 首行为 `type=summary` 的相同摘要字段，后续每行一个 `type=event` 事件；CSV 使用 UTF-8、CRLF 与固定列 `recordType,version,scope,drillId,currentPhase,completeness,eventCount,sequence,at,action,phase,stepId,rollbackPoint`，首行为 header、第二行为 summary、后续为事件。所有格式事件字段一致，时间为 UTC Unix 毫秒，动作仅为 `created|confirmed|step_succeeded|step_failed`，回滚点仅为 `restore_transaction|before_synthetic_restore|null`。下载总是返回附件，并附 `X-Subhub-Recovery-Drill-Timeline-SHA256`（正文 UTF-8 SHA-256）和 `X-Subhub-Recovery-Drill-Timeline-Bytes`（正文 UTF-8 字节数）；未知演练返回 404，协调器不可用或持久状态损坏返回 503。新演练从创建起保存版本化、有界的事件时间线；既有无时间线状态不会伪造历史，导出标为 `partial`，只从首次观测到的确认/推进事件开始记录。事件和对应演练状态在同一 Durable Object 事务中提交，写入失败不留孤立事件。导出仅包含合成演练 ID、计划步骤 ID 和固定状态，不含节点、订阅、备份内容或密钥；最多 8 个事件对应一条最多 6 步的计划。
- `POST /api/alerts/dedup/preview` 保留纯预览，响应除逐事件决定外还返回按首个输入索引定位的脱敏聚合组，含事件索引、首末时间、重复/抑制数和严重度；不会包含来源 ID 或指纹。定时监控 webhook 发送路径另按告警码执行有状态同码合并、冷却和升级；成功通知启用时必须配置队列文件，否则失败关闭。默认通知仍关闭。
- 管理员 `GET|POST /api/health/alert-subscriptions` 管理最多 32 个告警订阅。更新或删除使用全局和条目 revision。订阅仅保存名称、启用状态、允许的告警码和最低严重度，不接受发送目标或凭据。正式 `GET /api/health/alerts` 持久化每次匹配的订阅状态 revision、按码和严重度分组的匹配数、未匹配数及命中订阅 ID。没有待通知事件时记录空决定集。`preview=1` 不写匹配审计。订阅路由只做规则匹配，不发送网络通知。
- `GET /api/health/alerts` 可使用 Worker secret `ALERT_CHANNEL_POLICY_JSON` 启用渠道路由。正式事件的渠道去重状态在 DO 事务中持久化，按渠道 ID 和固定告警码隔离；`preview=1` 只读同一状态。策略缺失时默认关闭；损坏状态或无 DO 能力返回 503。`channelRouting` 不含目标地址或内部状态键；路由结果只表示计划，不会发送外部 HTTP 或邮件。
- 管理员 `GET /api/health/alerts/inbox` 查询持久化健康告警事件，支持 `beforeId`、`code`、`status`、UTC `from`/`through` 和 `limit` 游标筛选。健康告警报告的逐规则 `evaluations` 含固定 `code` 与 `incidentStatus`；`policyResets` 明确报告 `alerts_disabled`、`rule_removed` 或 `rule_changed` 及固定规则 ID/告警码，不含节点数据。真实 `GET /api/health/alerts` 评估会在 DO 事务中原子提交抑制状态与收件箱事件；规则停用、移除或签名变更会以 `policy_changed` 终态关闭旧事件，不会伪装成 `recovered`，事件保留有界 `policyChanges` 原因明细。若同码规则仍为 `ongoing` 或 `recovery_pending`，共享事件保持打开；策略关闭后的同码告警会创建新事件 ID。既有 v1 收件箱在真实评估时无损迁移为 v2，含迁移字段的状态仍有界，损坏状态 fail-closed 返回 503。重复评估更新最近出现时间、次数和匹配节点计数并推进事件及收件箱 revision。固定恢复码按逐规则评估状态关闭事件，不会将仍处于 `recovery_pending` 的规则误标恢复。`preview=1` 不写收件箱。最多保留 64 条事件，只存固定告警码、严重度、时间、计数、状态和有界处置审计，不存节点/订阅标识或密钥；容量满时不会淘汰活动事件。
- `GET /api/health/alerts/inbox` 的 `from`/`through` 是含首尾 UTC 毫秒时间窗，筛选事件首次出现的 `firstSeenAt`；新参数 `lastSeenFrom`/`lastSeenThrough` 同样为含首尾 UTC 毫秒时间窗，筛选最近一次真实告警评估的 `lastSeenAt`。两组均可独立使用或组合（组合时取交集），以便查询近期仍活跃但最初发生较早的事件；时间必须是精确 ISO UTC 格式，重复参数或倒序时间窗返回 400。
- 管理员 `GET /api/health/alerts/inbox/export?format=json|ndjson|csv` 导出与收件箱相同筛选语义的一页脱敏快照；`format` 缺省为 `json`，`limit` 缺省为 100（收件箱最多 64 条，因此默认覆盖全部保留事件），可用 `beforeId` 续导出较小页。JSON 返回 `version/scope/generatedAt/revision/sequence/partial/total/filters/entries/nextBefore`；NDJSON 首行 `type=summary`，后续为 `type=incident`；CSV 使用 UTF-8、CRLF 和固定列，所有格式仅含固定告警码、状态、时间、计数、策略重置原因计数和有界处置动作/时间/角色，不含规则 ID、节点、订阅、正文或密钥。下载附 `X-Subhub-Health-Alert-Inbox-SHA256`、`X-Subhub-Health-Alert-Inbox-Bytes`、`X-Subhub-Health-Alert-Inbox-Sequence` 与 `X-Subhub-Health-Alert-Inbox-Revision`，并记录管理员审计；损坏收件箱返回 503。该端点归入 recovery 限流类，导出始终为只读，不改变事件 revision。
- 管理员 `GET /api/health/alerts/inbox/audit` 将每条收件箱处置/恢复事件扁平化查询，支持 `before` 稳定游标、`incidentId`、`action`、`actor`、含首尾 UTC `from`/`through` 和 `limit=1..100`；结果按事件时间、事件 ID 和事件序号倒序，行字段 `revision` 表示该事件所属收件箱事件当前 revision，且不返回规则 ID、节点、订阅或正文。游标为 `revision:at:id:auditIndex`，绑定收件箱全局 revision；收件箱变化后旧游标返回 409，避免审计截断或重排造成重复/遗漏。损坏状态返回 503。
- 管理员 `GET /api/health/alerts/inbox/audit/export?format=json|ndjson|csv` 导出上述有界审计页；三种格式共享 `version/scope/generatedAt/revision/sequence/partial/total/filters/rows/nextBefore` 契约，NDJSON 首行 `type=summary`、后续为 `type=audit`，CSV 使用 UTF-8、CRLF 和固定列 `id/code/action/actor/at/status/incidentRevision/auditIndex/cursor`。下载附 `X-Subhub-Health-Alert-Inbox-Audit-SHA256`、`X-Subhub-Health-Alert-Inbox-Audit-Bytes`、`X-Subhub-Health-Alert-Inbox-Audit-Sequence` 与 `X-Subhub-Health-Alert-Inbox-Audit-Revision`；这些是传输完整性摘要而非签名证明。归入 recovery 限流类且只读，收件箱审计达到单事件有界历史上限时 `partial` 保守为 true。
- 管理员 `GET /api/health/alerts/inbox/integrity?format=json|ndjson|csv` 校验收件箱原始持久状态而不改写存储。报告固定检查状态 schema/字节容量、序列连续性、事件 revision、游标一致性及审计时间顺序/状态对齐/索引边界，给出 `integrity=verified|partial|invalid` 和固定 `reasons`；容量淘汰或单事件审计环截断只标记 `partial`，schema、revision、时间或状态损坏返回 503 并附脱敏报告。缺省 `format` 返回 JSON，指定格式下载有界 JSON/NDJSON/CSV，附 `X-Subhub-Health-Alert-Inbox-Integrity-SHA256`、`X-Subhub-Health-Alert-Inbox-Integrity-Bytes` 和完整性状态头。报告只含计数、固定码、序列和校验布尔值，不含规则 ID、节点、订阅、正文或密钥；该摘要用于发现意外损坏，不是签名证明。接口只读并归入 recovery 限流类。
- 管理员 `POST /api/health/alerts/inbox/actions` 支持单事件 `acknowledge`、`snooze`（1 分钟至 7 日）和明确 `confirmed:true` 的 `resolve`；也支持 `{action:"batch",expectedStateRevision,items:[...]}` 在一次 DO 事务原子处置 1–64 个不同事件。每项提交各自 `expectedRevision`；`resolve` 项必须有 `confirmed:true`，`snooze` 项须有 `until`。批量请求先对原状态完整预检，再只递增一次全局 revision，所有变更事件 revision 等于该新值；任一版本冲突/无效状态均不写入，缺失事件返回 404，版本冲突返回 409。单项旧形状与响应保持兼容。静默只影响收件箱的事件状态，不抑制独立的渠道路由或外部通知计划；静默到期后下次真实告警评估重新打开事件。处置和自动恢复均留在事件的有界状态历史中。此收件箱仅供审阅，不触发外部投递。
- 管理员 `GET /api/health/alert-subscriptions/audit` 按 `beforeId` 和 `limit=1..50` 倒序翻页。含首尾 `from`、`through` 限定 UTC 时间，`code`、`subscriptionId` 和 `result=matched|unmatched` 必须命中同一条分组决定才返回该次完整匹配。账本最多保留最近 128 次或 64 KiB，淘汰后标记 `partial`。损坏时查询返回 `degraded` 和空记录并拒绝覆盖。`GET /api/health/alert-subscriptions/audit/export` 接受相同筛选和 `format=json|ndjson|csv`，不接受分页参数，按 ID 升序导出所有保留命中记录，附 SHA-256、字节数和账本序号。
- `POST /api/nodes/pool-fairness` 保留争抢情境模拟。实际同步选源支持 `equal_share`、`weighted_share`、`proportional_demand` 与 `priority_first`；权重优先策略只重排已到期且预算可承受的来源，不绕过同步间隔或写预算。管理员 `POST /api/settings` 的策略变更会记录审计事件。
- `GET /api/export/yaml`、`GET /api/export/singbox` 与 `GET /api/export/links` 可选 `readyOnly=1`，只输出该格式诊断为无损且必需凭证齐全的节点；响应头给出固定原因的排除数量。缺省导出行为不变，不适用于订阅分发路径。
- 管理员 `GET /api/overview/protocol-distribution` 只统计最多 5000 个 `disabled=0` 节点，返回 `{total,protocols:[{type,count,share}]}`；协议名去空白并转小写，空值归为 `unknown`，列表按数量降序、协议名升序排列，占比按 0.001 精度四舍五入。它只读节点协议类型，不返回节点标识或连接详情。
- `GET /api/audit/export` 支持精确 `status=100..599`、`statusClass=2xx|3xx|4xx|5xx`、`method=GET|POST|ALARM`、固定动作/`actionPrefix`、结果和时间筛选；也可用 `actions`（最多 8 个审计动作）、`outcomes`（最多 3 个结果）和 `statuses`（最多 10 个 HTTP 状态）做有界 OR 集合筛选。每个集合内部取 OR，不同字段间取 AND，且集合字段不能与相同维度的精确单值字段并用；集合还会与动作前缀、方法、状态类别和其他条件取交集。空集合、未知/重复项、重复参数或越界返回 400。`idFrom`/`idThrough` 可按含首尾的审计序号收窄历史样本，并与其他筛选取交集。`failureRunMin`/`failureRunMax` 可筛选至少或至多指定数量的相邻保留 5xx 失败段，范围为 1–200；只给最大值时最小值默认为 2，最大值须不小于最小值。筛选在其他条件及分页之前按保留日志中的相邻 ID 连续失败段计算，不将失败段以外的记录拼接起来。可选 `expiring=24h` 导出按当前审计保留 TTL 将在 24 小时内到期的记录，不延长保留期。`scope=full`（默认）返回元数据、统计和记录，`scope=summary` 仅返回元数据与统计，`scope=entries` 仅返回元数据和脱敏记录，`scope=statistics` 返回不含明细的聚合行；统计默认结构不变，可用 `groupBy=action,status,outcome` 指定最多 3 个互异维度组合（`day` 可替代任一维，最多三维），例如 `groupBy=action,status,day`。对不含 `outcome` 的分组可加 `includeOutcomeRates=true`，逐组导出 success/rejected/failed 数量及百分率；该选择仅适用于 grouped statistics scope，并随续页游标绑定。JSON、NDJSON 与 CSV 均保持对应结构。元数据 `exportEvidence` 以 `integrity=verified|partial|invalid`、预期序号、保留序号范围、缺失序号区间和被拒绝的保留记录数说明证据覆盖情况；证据不完整或无效时，分页的 `partial` 也会置为 `true`。下载响应带 `X-Subhub-Audit-SHA256`（正文 UTF-8 字节的小写 SHA-256）和 `X-Subhub-Audit-Bytes`，客户端可在落盘后复核完整附件。可选 `pageSize=1..100` 返回绑定格式、序号范围、分组和筛选指纹的 base64url `cursor`，续页期间检测快照漂移、筛选变化和序列缺口；CSV 每页列宽固定。`GET /api/audit` 使用相同集合、序号范围、失败段、方法、`statusClass` 与 `actionPrefix`，先执行范围和交集筛选，再做游标分页及匹配统计。
- 管理员 `GET /api/audit/export-templates` 查询最多 24 个持久化导出模板；`POST /api/audit/export-templates` 接受 `create|update|delete`，以 `expectedStateRevision` 保护整体状态，更新/删除还须提交模板 `expectedRevision`。旧版模板读取时历史为空且权限按 `admin` 处理。更新会保留最多 16 个不可变历史定义；`GET /api/audit/export-templates/rollback-preview?id=<id>&targetRevision=<revision>&fields=name,filters,output,access` 预览恢复哪些字段，`fields` 可省略以选择全部字段。`POST /api/audit/export-templates/rollback` 提交预览返回的 `fingerprint` 与 `confirmed:true`，再次在 DO 事务中校验后生成新修订，不能绕过模板当前状态更改。权限从 `admin` 放宽为 `authenticated-summary` 时另需 `allowAccessExpansion:true`；输出必须仍限汇总范围。预览变化返回 409，损坏状态拒绝覆盖。

  模板固定 `format=json|ndjson|csv`、`scope=full|summary|entries|statistics`、可选最多 3 个 `groupBy` 维度和 `includeOutcomeRates`，并可保存固定动作/前缀、结果、HTTP 状态/类别与 1–7 日相对窗口。权限缺省为 `admin`；管理员可显式设置 `access=authenticated-summary`，但仅允许 `summary|statistics`，禁止暴露单条审计记录。`GET /api/audit/export-templates/execute?id=<id>` 要求登录；普通认证用户仅能执行显式授权的汇总模板。可选 `revision=<revision>` 下载仍在 16 版历史窗口内的不可变定义；普通用户还必须同时满足模板当前版和所选版本均明确授权汇总访问，已撤销的权限不会被历史版本恢复。执行只接受 `action`、`actionPrefix`、`outcome`、`status`、`statusClass`、`lookbackDays` 作为额外收窄条件；它们与选定版本条件取交集，冲突或未知参数拒绝，调用方不能覆盖模板格式、范围、分组或权限。下载响应沿用审计附件 SHA-256/字节数响应头，并用 `X-Subhub-Audit-Template-Id` 与 `X-Subhub-Audit-Template-Revision` 标明选定模板版本。

  每次成功创建、更新、删除或回滚会与模板版本在同一 DO 事务追加最多 256 条字段级审计；仅记录模板 ID、状态/模板 revision、动作、目标回滚 revision 和变化字段名，不记录名称、过滤器或输出正文。变更 `access` 时额外记录 `accessBefore`/`accessAfter`，创建/删除分别以 `null` 表示不存在的一侧；未变更权限的旧记录可不含这两个字段。管理员 `GET /api/audit/export-templates/audit` 支持 `templateId`、`action=create|update|delete|rollback`、含首尾 UTC `from`/`through`、`beforeId` 与 `limit=1..50`；`GET /api/audit/export-templates/audit/export` 导出全部匹配保留记录，支持 `format=json|ndjson|csv` 并返回 SHA-256、UTF-8 字节数与账本序号。损坏审计状态会拒绝后续模板变更，防止审计缺口。
  模板字段审计的列表与导出可另按 `accessBefore=admin|authenticated-summary|none`、`accessAfter=admin|authenticated-summary|none` 及 `permissionChanged=true|false` 过滤；`none` 表示权限侧不存在（创建前或删除后）。字段条件按 AND 组合并回显在 filters 与 CSV manifest 行，不含权限迁移数据的旧记录仍可用 `permissionChanged=false` 查询。
- 管理员 `GET /api/audit/retention-policy` 查看审计留存版本、TTL 和当前保留计数；加 `maxAgeDays=1|3|7` 生成 dry-run。每个候选 TTL 附 `simulation`，默认给出 30 天逐日投影，可用 `horizonDays=1..30` 调整；只允许搭配 `maxAgeDays` 使用。投影只模拟当前保留条目的到期，明确采用 `existing_entries_only` 假设，不估算新日志写入、不修改状态，也不恢复先前已删除条目。`format=json|ndjson|csv` 下载含 manifest/逐日投影的同一 dry-run 结果；未指定 format 时保留原 JSON 响应。应用必须通过 `POST /api/audit/retention-policy` 提交带 `expectedRevision`、`expectedSequence`、`expectedPrunedEntries` 与 `confirmed:true` 的预览确认，数据变化或版本过期返回 409。TTL 更新和被裁剪审计状态在单次 DO 事务内提交；缩短 TTL 永久删除条目，增加 TTL 不恢复已删除数据。该配置独立于监控历史的 `/api/retention`。投影定义见 [audit-retention-simulation.md](audit-retention-simulation.md)。
- 管理员 `GET /api/audit/retention-policy/audit` 查询独立的策略变更审计账本；可用 `beforeId`/`limit=1..50` 倒序续页，并按 `maxAgeDays` 或含首尾 `from`/`through` UTC 时间筛选。每个记录包括策略 revision、旧/新 TTL、确认时的日志序号、裁剪前/裁剪数/保留数，不保留请求正文、账号标识或凭据；固定保留最近 128 次成功策略变更。损坏账本读时降级为空并标记 `degraded`，同时拒绝新的策略更新，避免失去审计记录。
- 管理员 `GET /api/audit/retention-policy/audit/export` 导出全部保留策略变更账本，支持 `format=json|ndjson|csv`（默认 JSON）及 `maxAgeDays`、含首尾 `from`/`through` 筛选；固定字段、不含凭据，响应含 SHA-256、字节数和账本序号。
- 管理员 `GET /api/audit/retention-policy/audit/verify` 校验账本完整性。旧版未封账记录明确标为 `unsealed`，新修订记录在策略事务中原子保存 64 位 SHA-256 摘要；校验计数、序号、连续 TTL 转换、当前策略和摘要，异常状态报告固定原因并使账本查询/导出失败关闭，阻止新策略提交。
- 管理员 `GET /api/audit/retention-policy/audit/repair-preview` 只读检查账本修复资格。只有独立 checkpoint 自身通过 v2 摘要/结构校验且策略 revision/TTL 与当前策略一致，才允许恢复；缺少、损坏或策略漂移的检查点以及已验证主账本均不能修复，也不会合成丢失记录。`POST /api/audit/retention-policy/audit/repair` 提交 `{expectedPolicyRevision,fingerprint,confirmed:true}`，在 DO 事务中复核预览输入并仅原子恢复主账本及摘要，不改当前策略。每次成功留存策略封账在同一事务更新恢复检查点。
- 管理员 `GET /api/audit/export-templates/diff?id=<id>&fromRevision=<n>&toRevision=<n>` 比较当前版或仍保留历史版的 name、filters、output、access，返回固定字段顺序的 before/after 差异；缺失、过期或损坏模板不会被猜测补齐。
- 管理员 `POST /api/health/scores/snapshot-retention` 用 `action=preview`、`maxAgeDays=7|14|30` 和 `keepPerNode=1..10` 预览一次性清理。先移除达到时限的快照，再按节点保留最新的指定条数。`action=apply` 须提交相同策略、`fingerprint` 和 `confirmed=true`。指纹绑定全部快照和清理结果，快照变化或跨过期边界导致计划变化时返回 409，损坏存储返回 503。清理只更新 DO 快照，不修改健康历史或定时保留策略。
- 管理员 `GET /api/health/scores/snapshot-delta-alerts` 查询带 revision 的规则和持久事件状态；`POST` 使用 `{action:"configure",expectedRevision,config:{enabled,rules}}` 原子替换配置。每条规则固定 `id`、`metric=score-drop|success-rate-drop`、`windowDays=1|7|14|30`、下降阈值/恢复阈值、最低样本、最大证据年龄/间隔及重报静默秒数，最多 8 条。管理员 `POST /api/health/scores/snapshot-delta-alerts/evaluate` 对同节点同窗口的最近两份有效快照做显式评估，在单个 DO 事务持久事件状态；打开、提醒和恢复通知通过既有告警订阅规则匹配。旧快照没有成功率证据、样本不足、证据过旧或观察间隔过大时状态为 `unknown`，不推断告警。
- 管理员 `GET /api/health/scores/snapshot-comparison` 导出指定或全部保留评分快照的同节点、同窗口比较，支持 `ids`、`days=1|7|14|30`、成对的 `currentBefore`/`previousBefore` UTC 截止和 `format=json|ndjson|csv`。无可比基线和旧版快照缺少成功/失败计数均显式标明，不从整数评分反推成功率；下载附 SHA-256 和 UTF-8 字节数。
- `GET /api/health/alerts` 正式匹配使用独立的 `alert_match` 预算，每账户每分钟至多 12 次、全局至多 120 次；窗口和公平性状态持久化，与常规读取及重型请求配额隔离。限流响应含 `Retry-After`。此预算仅限健康告警评估/匹配请求。
- 管理员 `GET /api/rate-limits/report` 查询协调器显式捕获的限流窗口快照，可用 `category`、含首尾 UTC `from`/`through`、`beforeId` 与 `limit=1..50` 筛选和倒序续页；每个快照固定记录所有限流类别的全局窗口与脱敏 owner 汇总，不保存 owner key。`POST /api/rate-limits/report` 仅接受 `{action:"capture",confirmed:true,expectedSequence}`，用预期序号防止并发覆盖并最多保留 128 份；管理员 `GET /api/rate-limits/report/export` 按全部筛选匹配记录导出 JSON/NDJSON/CSV，响应含 SHA-256 与 UTF-8 字节数。损坏快照状态会阻止新捕获。
- 管理员 `GET /api/rate-limits/report/trends` 将最近保留的限流快照按 UTC 15 分钟、1 小时、6 小时或 24 小时桶汇总，可按类别和含首尾 UTC `from`/`through` 限定。各桶返回样本覆盖、平均/极值利用率、相对前一观测的变化、限流窗口计数差和窗口重置标记、公平/全局压力转换及被阻止 owner 观察量差；窗口重置时不跨窗计算请求数差。该趋势仅基于人工捕获的最多 128 个快照，不推算未捕获区间，也不包含 owner 标识。
- 管理员 `GET /api/rate-limits/alerts` 查询限流预警配置、当前 incident 和历史完整性；默认关闭。`POST /api/rate-limits/alerts` 以 `{action:"configure",expectedRevision,config}` 乐观版本配置最多 8 条类别规则。每条规则可用利用率、全局/owner/公平阻止数和全局压力定义 warning、critical 与恢复阈值，触发条件按任一配置项匹配，恢复要求所有配置项回落，提醒间隔为 60–86400 秒；可设置 `silenceUntil` UTC 毫秒时间戳（最多静默未来 30 日），在静默截止前继续评估/记录事件但不对外发通知。每次成功配置只将静默截止发生变化的规则写入独立有界账本；配置和账本同一 DO 事务提交。管理员 `GET /api/rate-limits/alerts/silence-audit` 按规则、类别、含首尾 UTC `from`/`through` 与 `beforeId` 筛选，`limit=1..50` 倒序续页；最多保留 128 次变更，损坏状态标记 `degraded` 并隐藏记录。`GET /api/rate-limits/alerts/silence-audit/report` 按规则/类别与 UTC 时间聚合日报或周报，汇总开始、延长、结束次数和申请静默时长；`granularity=day|week` 默认日桶。可用 `format=json|ndjson|csv` 导出 manifest 与分组，附件返回 SHA-256 和 UTF-8 字节数（此摘要不是 HMAC 签名）。配置更新会评估尚未消费的既有快照；关闭期间仍推进报表检查点。每次确认捕获快照会在同一 DO 事务评估新样本，并与快照一并持久化 incident 与 `opened|escalated|reminder|recovered` 历史；事件额外记录实际发送或静默状态。管理员 `GET /api/rate-limits/alerts/history` 支持 `ruleId`、`category`、`kind`、含首尾 UTC `from`/`through`、`beforeId` 与 `limit=1..50`；历史最多保留 256 条，损坏状态或报表序列缺口不会被当作成功评估。`GET /api/rate-limits/alerts/escalations/report` 支持可选 `ruleId`、`category` 与含首尾 UTC `from`/`through`，汇总开立、升级、提醒、恢复数及可配对事件的升级/恢复时长，并标明历史截断覆盖。
- 管理员 `GET/POST /api/rate-limits/alerts/report-subscriptions` 管理最多 8 个每日或每周 UTC 升级报表订阅，使用全局 `expectedStateRevision` 和条目 `expectedRevision` 乐观并发；`subscribe`、`update`、`unsubscribe` 均验证固定策略字段。DO Alarm 到期后生成上个完整日或周的快照报告，持久保留每订阅最近 12 期及迟到跳过周期数，重启后可续行；结果仅保存在协调器 inbox，不发送邮件或 Webhook。投递审计状态 v3 兼容读取 v1/v2，固定记录成功批次、计划周期、生成/跳过数、分组、覆盖范围及汇总计数，最多保留 128 次；管理员 `GET /api/rate-limits/alerts/report-subscriptions/delivery-audit` 支持 `subscriptionId`、`groupId`、含首尾 UTC `from`/`through`、`beforeId` 与 `limit=1..50`，可分页查询或用 `format=json|ndjson|csv` 下载签名附件。订阅列表支持 `?groupId=<id>`；`update-many` 先完整校验最多 8 个条目及其 revision，再一次提交。管理员 `GET/POST /api/rate-limits/alerts/report-subscriptions/retry-policy` 查询/更新指数退避策略；每次失败、恢复和耗尽均持久化，超过最大次数后停止自动尝试。`{action:"retry-now",expectedRevision}` 仅在存在失败或耗尽任务时复位退避，由订阅调度重试已到期工作；没有到期工作时不会制造即时循环。损坏状态拒绝更新，版本冲突返回 409。
- `GET /api/audit/filter-presets` 查询协调器持久化的最多 24 个审计筛选预设及损坏降级标记；可组合 `q`（ID/名称不区分大小写子串）、`action`、受审计动作白名单约束的 `actionPrefix`、`outcome`、`status`、`statusClass` 与 `lookbackDays` 做交集筛选。`action` 与 `actionPrefix`、`status` 与 `statusClass` 可组合，但必须彼此一致。管理员 `POST /api/audit/filter-presets` 以 `create|update|delete` 管理预设，提交全局 `expectedStateRevision`，更新/删除还需提交当前预设 `expectedRevision`。预设只存固定审计动作/前缀、结果、HTTP 状态/类别与 1–7 日相对窗口，不保存审计正文；旧预设状态及 v1 导入/分享包缺少新筛选字段时规范化为空值，不丢失版本。状态及版本校验通过同一 DO 存储事务提交，版本冲突返回 409，损坏状态拒绝覆盖。`GET /api/audit` 和 `/api/audit/export` 支持最多 24 个唯一、可重复的 `presetId=<id>`：筛选字段按 AND 交集应用，同一前缀取更具体的兼容值、冲突条件返回 400，多相对窗口采用最窄窗口；显式 `since` 的冲突保护保持不变。管理员变更操作会进入既有管理员审计日志。
- 管理员 `GET /api/audit/coverage` 返回版本化审计覆盖矩阵（仅固定动作、HTTP 方法、读/变更类别和记录保证，不含请求参数、正文、账号或凭据）。矩阵列出所有会写入管理员审计日志的固定路由，并声明成功/失败状态均记录、`/api` 与 `/api/v1` 别名共享规范动作、限流拒绝可被记录以及当前有界留存上限。查询不接受参数，非管理员返回 401/403；该端点本身只读，不写入审计日志。
- 管理员 `GET /api/audit/filter-presets/history?id=<id>` 查询单个预设保留的有界修订快照和当前状态版本；历史不包含审计正文。`POST /api/audit/filter-presets/restore` 接受 `{action:"restore",id,expectedStateRevision,expectedRevision,targetStateRevision}`，将选定历史快照恢复为新修订；恢复不存在的预设时 `expectedRevision` 必须为 `null`。全局/条目版本不匹配返回 409，历史不可用或损坏时拒绝覆盖。
- `GET /api/audit/filter-presets/statistics` 逐预设实际应用当前固定筛选和相对时间窗到保留审计记录，返回匹配数量、HTTP 状态/结果分布、实际统计窗口及最近匹配的脱敏动作元数据。可组合 `q`、`minMatchingEntries`、`minSuccessEntries`、`minRejectedEntries`、`minFailedEntries`、`outcome`、`statusClass`、`status=100..599` 筛选预设；三个结果类别阈值分别对成功、拒绝和失败记录数做 AND 下限筛选，均为 0–999 整数。`minStatusEntries=1..200` 需同时指定 `status`，仅保留在该统计窗口内至少出现指定次数的预设；精确状态若与 `statusClass` 冲突则拒绝。所有条件取交集，新增条件只在显式传入时回显于 `filters`。`since`/`until` 提供含首尾的 UTC 毫秒 ISO 时间边界，并与各预设时间窗取交集。显式 `format=json|ndjson|csv` 下载同一结果（NDJSON 首行为元数据，后续逐预设一行），附 SHA-256/字节数。不会把统计持久化或更改预设 revision。
- `GET /api/audit/filter-presets/shares` 返回限时、限次的预设分享管理快照 `{stateRevision,degraded,expired,historyPartial,shares}`；条目仅含分享编号、时间、使用次数、撤销状态、包内预设数及条目 revision，不返回令牌或预设包。支持 `q`（分享 ID 十六进制前缀）、`status=active|revoked|exhausted`、`minRemainingUses`、`expiresWithinMinutes`、`createdFrom`/`createdThrough` 含首尾创建时间、`usedCountMin`/`usedCountMax` 使用次数范围、`lastAction=created|redeemed|revoked|updated` 和 `lastActivityFrom`/`lastActivityThrough` 含首尾最后活动时间，所有条件取交集；最后动作时间相同或相关历史已被截断时无法确认最后动作，匹配请求 fail-closed 并通过 `historyPartial` 标记事件历史不完整；过期分享从条目列表省略但以 `expired` 计数提示。管理员 `POST /api/audit/filter-presets/shares` 创建分享，仅在创建响应返回一次明文令牌和新 `stateRevision`。`POST /api/audit/filter-presets/shares/update` 可用 `{action:"update",expectedStateRevision,expectedRevision,shareId,expiresAt?,maxUses?}` 更新有效分享的截止时间或使用上限，至少指定一项；`expiresAt` 为 Unix 毫秒且不超过创建后七天，`maxUses` 不小于已兑换数。双 revision 冲突返回 409；过期、撤销、耗尽或无变化的分享不能更新。状态及 `updated` 生命周期事件通过同一 DO transaction 保存，响应仅返回脱敏视图。`POST /api/audit/filter-presets/shares/revoke` 可执行单项撤销，或提交 `{action:"revoke-many",expectedStateRevision,confirmed:true,shares:[{shareId,expectedRevision}]}` 批量撤销；批量命令限制 1–32 项、编号唯一且必须确认，所有状态/条目 revision 和目标都先校验，再在一个 DO transaction 中更新。任一目标缺失、过期或版本冲突会整批拒绝，不会部分撤销；重复提交需使用新快照 revision，所有目标已撤销时返回无变更结果。创建、兑换和撤销响应提供当前 `stateRevision`，方便后续乐观并发。`POST /api/audit/filter-presets/shares/redeem` 以令牌原子兑换可移植预设包并递增使用次数。令牌只存 SHA-256，兑换过期、撤销、耗尽或重复请求均拒绝；分享状态与生命周期审计在同一 Durable Object 事务中提交。
- 管理员 `GET /api/audit/filter-presets/shares/export` 沿用分享列表的全部交集筛选，默认下载 JSON，或指定 `format=csv`；CSV 只含固定脱敏管理列并防公式注入。两种格式最多导出 32 条，不包含明文令牌、令牌哈希或预设包，响应附 SHA-256 与 UTF-8 字节数。
- 管理员 `GET /api/audit/filter-presets/shares/statistics?days=7&shareId=optional&format=json` 汇总已持久化的分享创建、兑换、撤销和更新事件，返回零填充 UTC 日序列及按分享分组结果；可选 `shareId` 精确筛选，`createdFrom`/`createdThrough` 可用完整 UTC 毫秒 ISO 时间戳按分享创建时间做含首尾筛选，两个边界都可选且范围取交集；创建筛选对当前/前一事件窗口和创建 cohort 使用相同分享集合。若创建筛选遇到缺失分享记录，相关范围保守标为 `partial`。`action=created|redeemed|revoked|updated` 只统计指定生命周期事件，`groupBy=day|action|shareId` 可组合最多三个维度输出可解释分组。`days` 为 1–30。`compare=previous` 比较当前窗口之前、精确等长的 UTC 时间区间；当前窗口及对比窗口均返回日期和 ISO 时间边界。动作与创建筛选同样应用于前窗比较，任一窗口历史不完整时省略差值。额外的 `cohort=created` 按 UTC 创建日统计分享数、至少兑换过一次的去重分享数和转化率，并对完整成熟创建日按分享去重计算首次兑换延迟样本数及 p50/p90 毫秒；没有兑换时样本数为 0、分位数为空。仅当 cohort 日结束后已超过最大七天 TTL 且相关事件历史完整时计算转化率和延迟，未成熟、账本截断、关联歧义、缺失或不一致历史以 `partial` 和空值保守标示。`cohort=created&compare=previous` 额外比较前后相邻、等长的 UTC 创建日窗口；窗口摘要只纳入成熟 cohort，任一窗口存在未成熟、截断或不一致证据时不返回差值。`cohort` 仍与 `action`、`groupBy` 互斥，`shareId` 可用于精确筛选。事件仅含随机分享 ID、动作、时间、剩余次数和更新后期限，不保存令牌、预设包或兑换者。账本有界保留 1024 项，历史截断或从 v1 升级时的未知历史会标记 `partial`；`format=json|ndjson|csv` 下载附件并附 SHA-256 与 UTF-8 字节数，CSV metadata 保留查询筛选、分组和窗口，cohort 明细也按对应格式导出。
- 管理员 `POST /api/audit/filter-presets/shares/update` 也接受 `{action:"update-many",expectedStateRevision,confirmed:true,shares:[{shareId,expectedRevision,expiresAt?,maxUses?}]}`，限制 1–32 项且分享编号唯一；所有目标必须通过状态/条目 revision、有效期、使用上限和实际变更预检后才在一次 DO 事务中更新。失败不会部分修改，成功时每项 revision 加一、全局 revision 只加一，并返回脱敏 `shares` 视图及新 `stateRevision`。
- `GET /api/audit/filter-presets/export` 下载不含本地 revision/时间戳的有界 v1 预设包；可用重复 `id=<preset-id>` 选择子集，并叠加名称/ID 子串 `q`、动作、`actionPrefix`、结果、HTTP 状态/`statusClass` 与相对窗口筛选，所有筛选取交集；也可指定 `format=json|csv`。未知/重复 ID、非法动作前缀、互相矛盾的动作/状态条件和重复筛选均拒绝。CSV 使用固定列、BOM、CRLF 与标准引号转义；所有格式响应提供正文 SHA-256 与 UTF-8 字节数。`POST /api/audit/filter-presets/import` 以 `{mode:"merge"|"replace",expectedStateRevision,bundle}` 原子导入。导入包最多 24 项、16 KiB，只允许固定筛选字段；merge 遇编号冲突或 replace 遇版本冲突均拒绝，不会部分写入。
- `POST /api/audit/filter-presets` 支持 `{action:"update-many",expectedStateRevision,confirmed:true,presets:[{id,expectedRevision,name?,filters?}]}`，限制 1–24 个唯一预设且每项必须实际变更；全量预检通过后一次递增全局 revision，并为每项追加更新历史。目标缺失、版本冲突、非法筛选或 no-op 会拒绝整批，不会部分写入。
- `GET /api/audit/export?scope=proof` 下载保留管理员审计链证明，支持 JSON、NDJSON 与 CSV；证明只包含固定链字段、锚点、全局头和完整性标记，不包含请求正文或凭证。协调器先校验持久化链、保留日志对应关系和截断边界；损坏链仍以 `integrity:"invalid"` 明确导出，结构非法或叠加筛选直接拒绝。`completeRetainedSet` 仅表示当前保留样本已完整覆盖，不代表历史无缺失。
- 管理员 `GET /api/audit/export/verify` 不接受查询参数，直接校验持久化原始审计日志，不依赖会丢弃坏记录的规范化视图；报告覆盖预期/观察序号、当前保留区间、缺口区间、保留期过期条数及拒绝的记录 ID，给出 `verified|partial|invalid` 完整性状态且不改写存储。响应同时绑定当前审计保留策略 revision、`maxAgeDays`/TTL 和策略降级状态；保留 TTL 变化立即影响过期证据判定。
- 管理员 `GET /api/audit/export/integrity-report` 汇集原始日志覆盖、哈希链全局头与保留账本三个独立检查的完整结果；总体状态仅在各检查均完整验证时为 `verified`，任一失效为 `invalid`，未封存/截断为 `partial`。支持 `format=json|ndjson|csv`，指定格式返回带签名的完整性报告附件；查询只读，不修复或改写证据。
- 管理员 `POST /api/audit/export/verify/batch` 接受 `{items:[{id,log}]}`，一次校验 1–20 份审计日志证据；ID 唯一且限定为字母/数字/点/下划线/连字符，序列化请求上限 128 KiB。每项返回脱敏完整性报告与批次 verified/partial/invalid 计数，不回写日志；所有项目使用同一当前保留策略窗口，并在批次响应绑定策略 revision、TTL 与降级状态。
- 管理员审计证据附件（管理员操作日志、导出模板审计、保留账本、审计告警历史、告警订阅匹配审计、限流报表订阅投递审计、协商归档、导出规则审计、配置回滚审计和重投订阅审计）响应附 `X-Subhub-Audit-SHA256`、UTF-8 字节数、文件名、HMAC 算法/版本、key id 与签名；趋势/统计分析下载不属于该证据附件范围。管理员 `POST /api/audit/export/signature/verify` 可直接接受签名元数据，校验服务端是否签过声明的摘要、字节数与文件名；也可提交 `{signature:<签名元数据>,content:<UTF-8 正文字符串>}` 同时比较所持正文的 SHA-256/UTF-8 字节数，返回独立的 `contentIntegrity=verified|mismatch|not_provided`。签名 `valid` 表示 HMAC 元数据认证，不等同于正文一致；请同时检查 `valid` 与 `contentIntegrity`。每次签名发行及验签会以不含正文/密钥的固定事件写入最多 256 条的持久化轮换账本。管理员 `GET /api/audit/export/signature/rotation-report` 支持 `keyId`、含首尾 UTC `from`/`through`、`granularity=day|week`，按 key 和时间桶统计新签、验签有效/无效、current/grace/unknown disposition 与正文匹配/不匹配/未提供次数；有界截断明确标为 `partial`。默认从 `SESSION_SECRET` 派生单个当前 `HMAC-SHA-256` 密钥；配置 `AUDIT_EXPORT_SIGNING_KEYS` 可独立提供 JSON keyring：`{"current":{"id":"<16位小写十六进制 fingerprint>","secret":"<至少32 UTF-8字节且为密码学随机值>"},"grace":[{"id":"<fingerprint>","secret":"<旧密钥>"}]}`。新附件只由 `current` 签名；验签接受当前密钥及最多 4 个 `grace` 旧密钥，fingerprint 必须与密钥匹配且 ID 不可重复，移出 grace 后旧附件返回 `valid:false` 与 `keyDisposition=unknown`。显式配置 keyring 时不要求 `SESSION_SECRET`；keyring 无效或无法提供可用密钥时请求以 503 失败。详情见 [audit-export-signatures.md](audit-export-signatures.md)。
- 轮换预告由非密钥配置 `AUDIT_EXPORT_SIGNING_ROTATION_SCHEDULE` 提供 `{version:1,warningBeforeMs,grace:[{keyId,expiresAt}]}`，`warningBeforeMs` 为 60 秒至 90 日，`grace` 最多四个唯一 key ID/到期时间。到预告时间后写入 DO 持久化管理员收件箱，不将 key/secret 写入状态，也不触发外部 Webhook。管理员查询 `GET /api/audit/export/signature/rotation-notices`，通过 `POST /api/audit/export/signature/rotation-notices/ack` 提交 `{id}` 确认；已失效状态返回 409。
- `GET /api/subs/conflicts/trends?days=7&sourceId=optional` 按 UTC 日聚合保留的来源内容变更，报告冲突、增删改名及关联变化的趋势和来源分布。窗口为 1–30 日，最多处理 100 条通知；历史不足时标记 `partial`，不返回来源正文或节点标识之外的敏感字段。`compare=previous` 额外比较前一相邻等长 UTC 窗口，任一窗口不完整时不返回差值；`format=csv|jsonl` 下载脱敏趋势附件，JSON 默认响应不变。
- `GET /api/config/rollback/audit` 查询最近 30 日配置回滚成功及拒绝记录，支持状态、UTC 时间范围、目标/期望/结果版本、拒绝原因和排他 `before` 分页；`resultingRevision=none`、`reason=none` 筛选拒绝/无拒绝原因的记录。`format=jsonl` 下载脱敏 NDJSON 并带完整性摘要。记录仅保留目标/期望/结果版本与固定拒绝原因，不保存策略正文。
- `GET /api/export/validation-rules` 查询有界校验规则和存储降级状态；`POST /api/export/validation-rules` 支持 `create|update|enable|disable|delete`，每次修改通过规则 revision 乐观并发校验。规则可强制格式白名单、预期身份集、最大节点数、拒绝有损兼容及拒绝重复连接。规则状态从 v1/v2 安全迁移到 v3，旧规则默认保留重复连接兼容行为。
- `GET /api/export/validation-rules/audit` 提供降序分页、状态/动作/规则编号/时间筛选；规则变更和成功或拒绝审计同事务持久化，只保存动作、编号、revision 与固定拒绝原因。`format=json|ndjson` 下载当前页并带附件完整性头。
- `POST /api/export/plans` 返回单页脱敏导出执行计划；阻断、未验证节点不能执行，有损节点需显式确认。后续请求可提交上页 `nextCursor` 及对应 `nextOffset`；游标绑定格式与筛选后节点 ID/顺序，变化时要求从第一页重新预检。`POST /api/export/plans/execute` 在导出前重读库存和策略并重验当前页指纹，变化后失败关闭；附件含 UTF-8 大小和 SHA-256。
- `POST /api/export/validate` 可选 `ruleId` 应用已启用规则，校验规则版本与违反约束一同返回；不传 `ruleId` 时保留原校验行为。
- `POST /api/export/validate` 的每次校验会在协调器事务中追加脱敏统计事件，仅保留规则编号/revision、格式、有效状态和固定规则违反码；未指定规则的校验记在 `default`。校验正文、节点、地址和凭证不落入统计。管理员 `GET /api/export/validation/statistics?days=7&ruleId=optional&valid=invalid&violation=RULE_NODE_LIMIT` 返回 1–30 日 UTC 日聚合和实际保留样本；`valid=all|valid|invalid`、`violation=<固定违反码>`、`exportFormat=<导出格式>` 和 `ruleRevision=<正整数>` 可叠加筛选。也可用成对的 `from`/`through` UTC 毫秒 ISO 时间戳作含首尾精确筛选，覆盖最多 30 个 UTC 日期并与 `days` 互斥；`compare=previous` 在精确查询时比较之前等长时长的窗口。所有筛选同步约束当前/前窗、日聚合、问题列表和下载格式；当前或上一窗口历史不完整时省略差值。报告的 `issues` 按实际违反次数和受影响样本列出固定问题，`nextActions` 给出对应可执行的规则/导出处理动作；支持 JSON、NDJSON、CSV，明确指定 `format` 时下载附件并含 UTF-8 字节数及 SHA-256。最多保留 512 项或 30 日。
- `POST /api/export/plans/execute` 会在发放附件前，将成功执行或已知格式的拒绝尝试事务追加到有界执行记录。仅保存格式、结果类别、选择数量、字节数、耗时和固定拒绝码，不保存计划、节点 ID 或导出正文。管理员 `GET /api/export/plans/history?days=30&exportFormat=singbox&status=completed` 查询 1–90 日趋势及排他游标分页；也可同时提交完整 UTC 时间戳 `from=2026-06-19T11:00:00.000Z&through=2026-06-20T10:00:00.000Z` 做含首尾的精确窗口筛选，必须同时提供并与 `days` 互斥，最多覆盖 90 个 UTC 日期；`compare=previous` 在精确窗口下比较同样时长的前一窗口。可用 `exportFormat` 选择单格式，或用逗号分隔的 `exportFormats=clash,singbox` 选择多个格式；多值按规范格式顺序返回、重复项拒绝，且不可与 `exportFormat` 并用。格式条件可与状态、结果、拒绝原因、耗时及选择数/字节区间组合，筛选一致作用于明细、比较、日聚合和按格式统计。`scope=full|summary|statistics` 分别返回明细及趋势、仅总体结果、或仅聚合投影；统计范围可用 `groupBy=status|outcome|day|format|reason|durationBand|byteBand` 的一个至三个不同维度组合，系统按固定维度顺序归一化组合，复合键不受客户端参数顺序影响。`durationBand` 采用固定耗时分桶，`byteBand` 采用固定大小分桶并将拒绝尝试归为 `unavailable`，不会暴露计划或节点明细。拒绝原因统计将完成项归入 `completed` 并保留固定拒绝码。`compare=previous` 比较相邻等长 UTC 窗口的尝试/成功/拒绝、选择量、字节及平均耗时；任一窗口样本可能不完整时省略差值。`format=json|ndjson|csv` 下载同筛选报告及 UTC 日聚合，CSV 统计行显式列出参与分组的维度。最多保留 512 项、128 KiB 或 90 日，淘汰/过期样本会标记 `partial`。
- 管理员 `POST /api/export/plans/history/prune` 对执行历史做事务化前缀清理。可先提交 `{action:"preview",throughId}` 按 ID 预览，也可提交 `{action:"preview",before:"2026-06-01T00:00:00.000Z"}` 预览严格早于完整 UTC 毫秒时间戳的记录前缀；时间模式只清除 ID 连续前缀中满足年龄边界的记录，不跳过中间较新的记录。新的联合模拟接受 `{action:"preview",retention:{maxAgeDays:30,maxEntries:100}}`，至少指定一个条件；年龄条件严格早于固定评估时刻减去天数，数量条件保留当前最新 N 条，两种条件的删除前缀取并集。v3 计划报告固定 `evaluatedAt`、两项条件分别命中的数量、最终前缀边界，以及所有导出格式的当前/删除/保留数量；格式统计只描述同一个连续前缀的影响，不会创建格式间缺口。用完全相同的策略提交 `{action:"apply",asOf:plan.retention.evaluatedAt,expectedSequence,fingerprint,confirmed:true}` 确认，预览与应用共享计划指纹。数量/年龄无命中时仍返回可确认的零变更模拟。旧 `throughId`/`before` 请求形状保持 v2 语义。所有模式仅允许一种选择器；损坏状态、并发追加或预览后内容变化拒绝。清理不重置 sequence，既有记录仍按 `partial` 显示缺口；每次尝试进入管理员审计日志。
- 导出历史命名保留档案通过 `GET /api/export/plans/history/retention-profiles` 查询，并以 `POST` `{action:"create",expectedStateRevision:0,name:"Recent",policy:{maxAgeDays:30,maxEntries:100},spikeThreshold:{minimumRemovals:5,minimumDelta:5,increasePercent:50}}` 创建，或 `{action:"update",expectedStateRevision,expectedRevision,id,policy?,name?,spikeThreshold?}` 更新，或 `{action:"delete",expectedStateRevision,expectedRevision,id,confirmed:true}` 显式确认删除。`spikeThreshold` 可省略并兼容默认值；范围为 `minimumRemovals=1..512`、`minimumDelta=1..512`、`increasePercent=1..1000`，更新传 `null` 清除自定义值并恢复默认。阈值参与档案 revision、版本差异、回滚与评估快照；告警与趋势复用同一个判定函数。档案名先按 NFKC 规范化、去首尾空白后作不区分大小写唯一比较，最多 80 个 Unicode 字符；最多存 32 档案。全局 `expectedStateRevision` 与单项 `expectedRevision` 均必需，过期返回 409。档案只保留 ID、名称、版本/时间元数据、受限 `maxAgeDays`/`maxEntries` 和受限阈值，不接受节点、导出正文或凭证字段；缺失旧存储按空 v1 状态读取，旧档案缺阈值按默认处理，损坏、超限状态返回 503 且写操作不覆盖原值。
- 档案每次 CRUD 或导入覆盖在同一个 DO 事务中追加到独立、有版本的档案历史。`GET /api/export/plans/history/retention-profiles/history?id=retention-1&limit=25&before=100` 按反向序号分页返回快照、策略摘要、可选阈值、固定 `source` 和字段变化；`compareSequence=<sequence>` 可同时与当前档案比较。最多保留 256 个事件及每档最近 16 个版本，旧 v1 档案在首次变更时安全补一条基线；删除写 tombstone，快照仅含档案字段，不含执行内容、节点或密钥。`POST /api/export/plans/history/retention-profiles/rollback` 使用 `{action:"rollback",confirmed:true,id,sequence,expectedStateRevision,expectedHistoryRevision,expectedRevision}` 回滚到保留的非删除版本；删除后的档案可从其历史恢复，回滚会分配高于所有保留版本的新 revision 并追加 `rollback` 事件，因此还能再次回滚。状态、历史和条目 revision 同时绑定；陈旧值返回 409、缺失版本返回 404、损坏/超限状态返回 503，名称冲突拒绝整个事务。
- 管理员 `GET /api/export/plans/history/retention-profiles/export` 下载规范排序的 v1 JSON 档案包，投影 `schema`/`version`/`scope`、档案 ID、名称、保留策略、创建/更新时间和存在时的 `spikeThreshold`；附件附 `X-Subhub-Retention-Profile-Bundle-SHA256` 与 UTF-8 字节数。旧包可省略阈值；导入旧包覆盖时保留目标档案已有的自定义阈值，新包显式携带阈值时才更新该项。档案导入经 `POST /api/export/plans/history/retention-profiles/import` 两阶段处理：先提交 `{action:"preview",confirmed:true,expectedStateRevision,bundle:"<JSON bundle string>",conflictStrategy:"reject|skip|overwrite|rename"}`，再将响应的 `asOf`、`fingerprint` 与同一包/策略提交为 `{action:"apply",confirmed:true,expectedStateRevision,asOf,fingerprint,bundle,conflictStrategy}`。预览列出逐条来源到目标映射、新增/更新/跳过/重命名/冲突 IDs、问题及 `canApply`；档案 ID 或经 NFKC 规范化且不区分大小写的名称碰撞均视为冲突，`reject` 整批拒绝冲突、`skip` 跳过冲突项、`overwrite` 递增现有 revision、`rename` 分配新 ID 和确定性唯一名称。最多 32 档案、32 KiB UTF-8、固定字段白名单；超限、损坏、名称/ID 双重指向不同档案、容量超限或任何预检问题均不能部分写入。应用绑定全局 state revision、预览时刻及 SHA-256 指纹，变化返回 409。档案包不含导出执行记录、节点、订阅或密钥。
- 管理员 `POST /api/export/plans/history/retention-profiles/integrity` 对待导入的 JSON 文本执行只读完整性校验，正文先计算 SHA-256/UTF-8 字节数，再按同一 v1 字段白名单、NFKC 名称、档案数量/包大小上限解析；响应固定给出 `verified|invalid`、schema/version/scope、档案计数和最多 8 个不含正文的原因码，损坏输入也不会写入档案状态，并通过 `X-Subhub-Retention-Profile-Bundle-SHA256` 与 `X-Subhub-Retention-Profile-Bundle-Bytes` 回显证据。
- 管理员 `POST /api/export/plans/history/retention-alerts/batch` 批量处置评估异常：先提交 `{action:"preview",confirmed:true,expectedRevision,operation:"resolve",selection:[{code:"EXPORT_RETENTION_ANOMALY",profileId,issue:"remove_spike|empty_history"}|{code:"EXPORT_RETENTION_EVALUATION_FAILED",profileId:null,issue:null}]}`，再原样提交指纹执行 `{action:"apply",...fingerprint}`。预览绑定当前告警快照和处置记录 revision，逐项返回命中/缺失、处置前后计数；应用在同一 DO 事务移除选中 incident、必要时清零连续失败计数，保存有界回滚记录，并将恢复事件交给既有渠道去重/抑制路由。`POST /api/export/plans/history/retention-alerts/rollback-preview` 提交 `{action:"rollback-preview",confirmed:true,expectedRevision,operationId}` 预览指定处置的回滚；确认回滚仍走批量端点 `{action:"rollback",...fingerprint}`。处置/回滚均拒绝陈旧 revision、重复选择、损坏状态或部分写入，载荷只含固定告警码、档案 ID、计数和渠道动作。
- 导出历史评估告警处置策略通过 `GET|POST /api/export/plans/history/retention-alert-strategies` 管理最多 16 个具名模板；创建/更新/删除均要求全局 `expectedStateRevision`，更新/删除另需条目 revision，删除必须 `confirmed:true`。名称先做 NFKC/首尾空白规范化后按不区分大小写去重；匹配条件只允许固定告警码、异常问题、连续失败下限和删除量上限，回滚模板绑定正整数处置记录编号，预览时会校验该记录仍在有界历史中。`POST .../retention-alert-strategies/preview` 绑定策略/处置 revision 返回稳定 fingerprint、选中/跳过原因及最多 32 项选择；resolve 模板只选取匹配的活动告警，rollback 模板按指定处置记录生成底层实际回滚预览，不要求目标告警当前仍活动。应用把相同 fingerprint 提交到 `.../apply`，复用既有告警处置原子事务和渠道去重，策略变更或告警变化返回 409，损坏状态返回 503。
- `GET /api/export/plans/history/retention-alert-audit` 查询告警处置审计的有界分页，可按 `operation=resolve|rollback` 和 UTC 毫秒时间范围筛选；`GET .../retention-alert-audit/download?format=json|ndjson|csv` 下载同一脱敏投影并使用审计附件签名，响应附 SHA-256/UTF-8 字节数/序号及最近保留档案包完整性快照。审计只保存操作编号、时间、处置类型和前后计数，不含节点、订阅、正文或密钥。
- 保留包完整性巡检由 `GET|POST /api/export/plans/history/retention-integrity/scheduler` 管理有界间隔、启用状态和乐观 revision；`POST .../retention-integrity/run` 可手动触发一次带租约的只读巡检。协调器 Alarm 在到期时自动执行，结果以 verified/invalid/failed、摘要、字节数、巡检时档案数、问题数和最多 32 条历史持久化；失败采用指数退避，租约过期会先按原巡检编号固化一次 failed 结果再决定是否重试，停用调度也可通过 `POST .../retention-integrity/recover` 的 preview→apply 回收过期租约。回收指纹绑定租约、调度 revision、失败时刻和退避结果，损坏状态 fail-closed 且不覆盖档案或调度状态。
- `GET /api/export/plans/history/retention-integrity/history` 将完整性巡检历史投影为脱敏、倒序分页报告；支持 `status=verified|invalid|failed`、含首尾的 UTC 毫秒 `from`/`through`、`beforeId` 游标和 `limit=1..32`。报告返回 sequence、容量淘汰导致的 `partial`、各状态计数、最新结果和 `nextBefore`，不返回档案正文、节点、订阅或密钥。`GET .../history/download?format=json|ndjson|csv` 导出同一筛选结果，格式共享字段契约并附 SHA-256、UTF-8 字节数和序号；损坏调度状态返回 503 且不降级为伪造空历史。
- 将保存档案用于清理时，`POST /api/export/plans/history/prune` 的唯一选择器可改为 `{action:"preview",retentionProfile:{id,revision}}`。v4 预览仍复用同一连续前缀模拟、拒绝保护和 `byFormat` 统计；应用提交预览返回的 `retentionProfile`、`asOf`、`expectedSequence`、`fingerprint` 及 `confirmed:true`。档案 ID/revision 与导出历史快照同时进入指纹，并在同一个 DO storage transaction 内复读；档案更新或删除、历史追加/改变均使旧预览失败为 409。一次性 v3 `retention` 与旧 v2 `throughId`/`before` 请求形状和指纹语义不变。
- 持有命名档案时，协调器 Alarm 每个 UTC 日执行一次只读 dry-run；档案新增/更新/导入后也会在当日刷新一次。管理员可用 `POST /api/export/plans/history/retention-evaluations/run` 立即幂等重算当日快照；该操作只写评估账本，不删除、截断或改写执行历史。`GET /api/export/plans/history/retention-evaluations?days=30` 返回最近 1–30 个已记录 UTC 日快照。报告契约固定为 `schema="subhub.export-retention-evaluations.v1"`、`version`、`historyLimitDays`、`reportCount` 与 `reports[]`；每日报告含固定 `day`/`asOf`、每档案的 `profileId`/`profileName`/`profileRevision`/策略、评估时有效的 `spikeThreshold`、历史 `sequence`/`partial`、`currentCount`/`removeCount`/`retainedCount`/`throughId`、逐格式 `byFormat[{format,currentCount,removeCount,retainedCount}]` 和 `trend`。趋势与上次已存 UTC 日评估比较相同 profile ID，包含 `previousDay`、前版本及删除/保留数量 delta；新档案无前次数据时为 `null`。历史最多保留 30 个日桶且不超过 128 KiB，空间不足时淘汰最旧日；损坏/超限输入读取失败为 503 且拒绝覆盖。加 `format=json|ndjson|csv` 可下载同一契约投影并附 `X-Subhub-Retention-Evaluation-SHA256` 与 UTF-8 字节数；CSV 每行对应一个档案日快照，`spikeThreshold` 与 `byFormat` 是 JSON 单元格，NDJSON 每行是一个带 `type:"evaluation"` 的日快照。所有响应只含档案参数和聚合数量，不包含订阅、节点、密钥或导出内容。评估报告的异常与恢复会在同事务写入固定 `EXPORT_RETENTION_ANOMALY`、`EXPORT_RETENTION_EVALUATION_FAILED`、`EXPORT_RETENTION_RECOVERED` 告警码及既有渠道的持久去重/抑制状态；突增使用该快照的 `spikeThreshold`（旧档案缺省为 `5/5/50`）、档案指向空历史，或连续 3 次评估失败时触发。事件仅带档案 ID、固定 issue、计数/趋势或连续失败数，不包含档案包或敏感数据；报告返回 `alerts` 和不代表已发送的 `channelRouting` 计划。渠道策略仍默认关闭，不新增外部投递；异常消失或评估恢复会产生固定恢复码。
- 管理员 `GET /api/export/plans/history/retention-evaluations/trends?profileId=retention-1&days=30&format=json|ndjson|csv` 返回单档案按 UTC 日排列的趋势点、逐格式影响、相对上次评估的删除/保留差值，以及异常码新增/解除。每点给出当日阈值、基线版本/日期、所需增量和判定，规则为 `removeCount>=minimumRemovals && delta>=max(minimumDelta,ceil(previousRemoveCount*increasePercent/100))`；阈值取当日评估快照而非当前配置，便于历史结果保持可复现。若字节上限淘汰了基线日，首个保留点会按它持久化的 `trend` 报告基线，且标记 `historyTruncated`；不以其他档案或不相干日期补齐。未指定 `format` 返回 JSON；显式选择 JSON/NDJSON/CSV 时下载并附 `X-Subhub-Retention-Trend-SHA256` 与 `X-Subhub-Retention-Trend-Bytes`。只投影档案 ID、版本、计数和固定异常码，不含导出历史明细或凭证。
- 管理员 `GET /api/audit/trends?bucket=day&periods=7&compare=previous` 按 UTC 小时、完整日或周（周一开始）返回审计操作总量、结果、HTTP 状态及动作维度；固定 `action`/`outcome`/`status` 单值筛选可改用有界逗号集合 `actions`（最多 8 个有效动作）、`outcomes`（最多 3 个结果）和 `statuses`（最多 10 个 100–599 状态）。集合内取 OR，集合间与 `actionPrefix`、`statusClass` 等筛选取 AND；同维单值与集合不可并用，参数重复、未知、空值、重复项和越界均返回 400。小时窗口为 1–24 小时、日窗口为 1–7 日、周窗口为 1–4 周；小时按整点对齐并零填充。`seriesBy=action|outcome|status` 生成最多 12 条最活跃维度的逐桶轨迹，`seriesLimit=1..12` 可收窄数量；比较报告按相同维度对齐前后窗口，部分历史不提供 delta。三种导出格式均保留分解元数据及逐桶行。相邻等长窗口比较只有在两个窗口均落于七日/200 条审计保留覆盖内且历史未截断/损坏时提供逐桶及总体差值；`format=json|ndjson|csv` 下载相同脱敏聚合并附 SHA-256 与字节数。
- 趋势比较支持 `deltaDirection=increase|decrease|unchanged` 与可选 `minDelta=1..200`（仅用于增/减方向），按对齐周期的总事件差筛选系列；完整窗口下分解轨迹也只包含命中周期，但总体计数和 delta 保持全窗口值。比较覆盖不完整时保留全部周期并标记筛选未应用，不会误把不完整证据过滤成零命中。趋势档案可保存和执行相同比较条件，并可在档案列表按方向/阈值筛选。
- 管理员 `GET /api/audit/trends/profiles` 查询最多 32 个持久化趋势筛选档案及降级状态；支持 `q`、重复但唯一的 `profileId`（最多 32 个）、`revisionMin`/`revisionMax` 版本范围、`bucket`、动作单值/集合/前缀、结果单值/集合、状态/状态类别、`periods`、`compare`、`seriesBy`/`seriesLimit` 与创建/更新时间范围交集筛选，集合按与已存查询约束有交集匹配，动作前缀按可能兼容的前缀交集匹配；`compare=previous|none` 分别筛选启用或未启用前期比较。排序及分页保持稳定，按 `sortBy=id|name|createdAt|updatedAt`、`order=asc|desc` 排序并以 `offset`/`limit` 分页。`POST /api/audit/trends/profiles` 以 `{action:"create"|"update"|"delete"|"import",id?,name?,query?,expectedStateRevision,expectedRevision?,mode?,conflictStrategy?,confirmed?,bundle?}` 管理档案；创建/更新会校验趋势查询参数，包括可选的 `seriesBy`/`seriesLimit`，版本冲突返回 409，损坏状态拒绝覆盖。`GET /api/audit/trends/profiles/export?format=json|ndjson|csv` 下载不含本地 revision/时间戳的规范化 v1 档案定义包，固定排序且附 SHA-256/UTF-8 字节数；包限 32 个档案、64 KiB。NDJSON 使用首条 metadata 加逐档 profile 行，可以作为字符串 bundle 经导入预览/应用接口往返导入。`POST /api/audit/trends/profiles/import/preview` 接受 `{mode:"merge"|"replace",expectedStateRevision,bundle,conflictStrategy?,confirmed?}`，返回逐档 `plannedImports`、新增/覆盖/跳过/重命名/删除/冲突编号、重命名映射、问题及 `canApply`。对旧调用默认采用 `reject`，merge 编号冲突仍整批拒绝；merge 可选 `skip`（只跳过冲突项）、`overwrite`（保留档案创建时间并递增其 revision）或 `rename`（为冲突项分配确定性且不占用的导入 ID）。跳过全部项目会因无变更不可应用。`replace` 仍必须 `confirmed:true`，且只接受默认 `reject` 策略；全局 revision 在同一 DO 事务内检查后原子提交，预览和应用共享同一计划规则。名称可重复，档案以 ID 区分。档案不持久化计算时间边界或审计记录；`GET /api/audit/trends?profileId=<id>` 按当前时刻重新计算所存筛选，不可同时传手动筛选参数，仍可指定下载格式。`GET /api/audit/trends/profiles/statistics?days=1..7&trendDirection=rising` 为每档附带最近 UTC 日桶 `dailyTrend`（默认七天），每桶含独立 `partial`，并返回窗口、合计和覆盖信息；可选 `trendDirection=rising|falling|stable|unknown` 让统计仅保留对应方向档案，阈值 `thresholdPercentagePoints=0..100` 可与方向同传（缺省为 0）。方向按至少两个完整日桶的 `failed` outcome 比率首尾百分点变化判定；有 partial 桶、无完整样本或首尾分母为零时归为 `unknown`，并在结果中给出可解释判定和原因。`days` 及趋势条件不会改变档案原查询窗口下的顶层匹配数/结果分布。
- 管理员 `GET /api/audit/trends/profiles/statistics` 将最多 32 个档案的固定筛选实际应用于当前保留审计记录，逐档返回匹配条数、状态/结果分布、失败率 `failureRatePercentage`（无匹配时为 `null`）、最近匹配的脱敏事件元数据及原始保留覆盖的 `partial`、缺口和损坏标记。可用 `minFailureRatePercentage=0..100` 筛选失败率，并通过 `sortBy=failureRate&order=asc|desc` 排序；无样本的 `null` 失败率稳定排在有值项之后。该比率按当前保留的匹配事件计算，数据不完整时须结合 `partial` 解读。只读计算最多检查 200 条审计记录；不持久化快照或更改档案 revision，不返回审计请求正文。
- 档案统计同时返回 `reliabilityScore`：仅把请求 `days` 覆盖范围内已结束、逐日完整的 UTC 日桶汇总，评分为成功数/总操作数的百分比，保留两位小数。至少有 3 个完整日且样本不少于 10 条时才给分；样本 10–49 条标记 `confidence=medium`，50 条以上为 `high`，不足时 `score=null` 并给出 `insufficient_complete_days`、`insufficient_samples` 或 `no_samples` 原因。`minReliabilityScore=0..100` 只保留有评分且不低于阈值的档案；`sortBy=reliabilityScore&order=asc|desc` 排序，无评分档案排在已评分项之后。评分是有限保留审计样本的操作成功率，不代表总体服务 SLA；各 JSON/NDJSON/CSV 视图均保留评分与样本/覆盖置信依据。
- 管理员 `GET /api/audit/trends/profiles/comparisons` 按 `q`、参与档案 `profileId` 过滤并以 `offset`/`limit` 稳定分页，`POST` 同路径以 `{action:"create"|"update"|"delete",expectedStateRevision,id?,name?,leftId?,rightId?,expectedRevision?}` 管理最多 32 个命名比较对；每对绑定两个不同的档案编号，更新与删除同时检查全局及逐项 revision，存储损坏时拒绝覆盖。`POST` 还支持 `{action:"delete-many",expectedStateRevision,confirmed:true,comparisons:[{id,expectedRevision}]}` 一次删除最多 32 个唯一目标；所有比较和逐项 revision 先完整预检，再以一个状态 revision 原子删除，缺失、冲突、重复、无效或未确认项目会拒绝整批，避免部分删除。档案删除后比较定义仍保留，但运行时会按档案缺失返回 404，允许之后重建相同编号继续使用。
- `POST /api/audit/trends/profiles/comparisons` 也支持 `{action:"update-many",expectedStateRevision,confirmed:true,comparisons:[{id,expectedRevision,name?,leftId?,rightId?}]}`；最多 32 项，逐项检查乐观版本与有效变化，先完整预检再以一个状态 revision 原子提交，任何缺失、冲突、无效、重复或无变化项目均拒绝整批。批量更新或删除都会检查状态 revision 尚可递增，避免在整数上限处覆盖存储。
- 管理员 `GET /api/audit/trends/profiles/compare?leftId=<id>&rightId=<id>&days=7&metric=failed&format=json&view=full` 将两个不同的持久档案筛选应用于同一个 1–7 日 UTC 窗口；也可将两侧编号替换为 `comparisonId=<已保存比较编号>`。成对可选的 `fromDay`/`throughDay` 可含首尾收窄近期窗口内的 UTC 日期，范围外日期拒绝；档案本身的时间桶、比较和分解配置不覆盖共同窗口。逐日返回两侧样本数、所选 `success|rejected|failed` 比例及 left-minus-right 百分点差，只有两侧该日审计覆盖完整且都有样本时才给差值；否则保留两侧可用计数、指出哪侧不完整/无样本并将 delta 置空。汇总差值只用完整、非空的两侧窗口，报告列出持久档案 revision、固定筛选和覆盖情况以便重建；档案缺失返回 404，存储损坏返回 503。`profileDiff` 按 `bucket/periods`、动作、结果、状态、比较和分解字段说明两档案的定义差异；集合条件同时列出 left-only、right-only 和 shared 值，并标明差异是否实际应用于本次共同窗口计算（比较窗口会覆盖档案自己的 bucket/periods、compare 和 breakdown 配置）。`view=full|summary|periods` 在 JSON、NDJSON、CSV 三种格式使用同一投影：`full` 保持完整响应，`summary` 保留总体摘要、两侧汇总及 `profileDiff`，不返回日序列，`periods` 保留逐日比较行及 `profileDiff`，但去掉两侧总计和趋势评估；`exportManifest` 明示省略项与行数，证据不完整时仍保留 `partial` 和空 delta。CSV 固定列 `profile_diff` 提供相同结构并安全转义，附件附 SHA-256/UTF-8 字节数。
- 比较端点可选 `groupBy=outcome|status|action`，对每个日期输出分组的左右计数和差值；部分/不完整日期仍返回观察计数，但分组差值保持 `null`。`windowGroups` 另按所选窗口先合计左右原始计数，再计算总体分组差；`groupMetric=rate` 时从左右窗口合计分母计算总体分组率差，不对每日率取平均。该总体分组沿用 `groupKeys`/`minGroupCount`，不完整窗口保留观测计数但将差值置为 `null`。完整与 summary 投影在 JSON/NDJSON 中携带窗口分组，CSV metadata 行的 `group_statistics` 列携带窗口结果、逐日行同列携带逐日结果；`view=periods` 仅保留逐日分组，不包含窗口级分组。
- 趋势档案列表另支持含首尾的 `periodsMin`/`periodsMax` 与 `seriesLimitMin`/`seriesLimitMax` 范围筛选；周期精确值不能与周期范围混用，seriesLimit 范围须同时指定匹配的 `seriesBy`，未显式保存 limit 的旧档案按默认值 8 比较。档案统计支持重复但唯一的 `profileId`（最多 32 项）、`minMatchingEntries=0..200` 和 `partial=partial|complete` 交集筛选；显式 `format=json|ndjson|csv` 下载已筛选的日桶与统计投影，NDJSON 首行为带筛选条件的元数据，CSV 固定列且防公式注入，响应附 SHA-256 与 UTF-8 字节数。省略 `format` 时仍返回原 JSON API 包装。
- `GET /api/ops/capacity-alerts/idempotency/cleanup?shareStats=1` 返回仍有效模板分享的访问次数、最近成功访问时间及失败访问次数；对有效分享携带覆盖或附加参数的拒绝请求也会计为失败。统计与分享状态分开持久化，过期或撤销分享自动从结果中剔除，不记录请求者或报告正文。
- `GET /api/ops/capacity-alerts/idempotency/cleanup?shareTrend=1&days=7` 返回有效分享最近 1–30 个 UTC 日的成功与失败访问次数，保留每个分享及合计日序列。旧版统计、损坏历史或被有界保留淘汰的时间段标记 `partial`；可用 `shareId` 限定单个分享。
- `POST /api/ops/consistency-repair` 的 `action: "plan"` 创建限时、加密的 dry-run 计划；确认应用必须提交原计划令牌及 `confirmed: true`。仅移除订阅中指向不存在节点的引用，更新前核对原快照，使用数据写锁和条件写，并记录管理员审计；库存变化或计划过期时必须重新生成计划。
- `POST /api/nodes/failed-cleanup` 的 `action: "plan"` 支持 `minFailStreak`、`minDeadHours`、`maxDeletes`、`includePinned`、`includeManual` 配置并返回有界 dry-run 候选。仅超过失败次数与失效时间阈值、未被订阅引用的 `dead` 节点可列入计划；相同身份组会保留一个稳定节点。`action: "apply"` 必须携带计划 token 和 `confirmed: true`，五分钟内使用写锁、订阅引用摘要与节点快照条件删除；任何变化都要求重新生成计划。返回候选 ID 仅限管理员，计划令牌加密封装快照，不包括节点凭证或指纹。
- `POST /api/retention` 保留 `{policy:{mode:"standard"|"compact"}}` 更新策略；管理员也可提交 `{action:"plan"}` 获取有界 dry-run 摘要和有效期内 digest，再用 `{action:"apply",confirmed:true,digest}` 执行，或用 `{action:"rollback",confirmed:true,digest}` 在 24 小时内回滚最近一次执行。计划最多扫描 50 个节点，回滚快照上限 96 KiB；响应不包含历史正文。调度器也会先持久化并审计计划，再于下一次 alarm 条件执行；并发数据变化会阻止整个批次提交。
- `GET /api/ops/capacity-alerts?days=30` 返回 D1 读写用量、活动告警、最近 1–30 个 UTC 日的告警聚合和自适应阈值建议。活动告警的 `scaleRecommendations` 取应用软预算、当前用量及最近 30 日用量 P90 中的最大值，增加 20% 后按读 10 万行、写 1000 行向上取整。至少观测 3 个 UTC 日才采用 P90 并给出阈值建议。扩容需人工复核，不会自动调整 Cloudflare 账户额度、付费设置或部署。
- `POST /api/ops/capacity-alerts` 接受 `{action:"acknowledge",id}`、`{action:"silence",id,minutes}` 或 `{action:"resume",id}`，其中 `id` 为事件编号。静默最长七天，严重升级会清除确认和静默。事件开启、升级、恢复、扩容目标变化和管理员操作均写入处置记录。目标不变时重复查询不会重复记账。协调器将 v1 状态迁移至 v2，持久保留最近 256 条记录，`executions` 返回其中最新 100 条。读取响应包含持久单调递增的 `revision`；处置请求可回传 `expectedRevision`，版本过期时返回 HTTP 409 和 `currentRevision`，拒绝并发覆盖。
- 版本冲突时 `guidance.code` 为 `CAPACITY_REVISION_STALE`。按 `retry.method` 和 `retry.path` 调用 `GET /api/ops/capacity-alerts` 刷新。`guidance.retryable` 为 `true` 表示冲突时原操作仍适用，复核最新目标后将新响应的 `revision` 填入 `retry.expectedRevisionField` 指定的 `expectedRevision`，保留必要的显式确认。若为 `false`，操作已完成、目标已失效或参数不再适用，请按 `retry.instruction` 重新选择，勿直接重放。冲突不会提交处置变更。
- 五种容量处置均可用请求头 `Idempotency-Key` 或 JSON 字段 `idempotencyKey`，二选一。键长 8–128 个字符，以英文字母或数字开头，其余可含英文字母、数字、点、下划线、冒号和短横线。每次新操作建议生成一个 UUID。按管理员账户隔离，`/api` 和 `/api/v1` 共用。协调器只保存键的摘要，首次成功将处置和响应原子写入，响应头为 `Idempotency-Replayed: false`。验证失败、版本冲突和写入失败均不占键。
- 请求超时后用相同键和原参数（含 `expectedRevision` 和所需确认）重试。命中时先于版本校验返回首次成功的响应，`Idempotency-Replayed: true`，不再执行处置或延长静默。该响应可能早于后续回滚，最新状态请另行 GET。同键改参数返回 HTTP 409 和 `guidance.code=CAPACITY_IDEMPOTENCY_CONFLICT`。协调器最多保留最近 32 个成功键，24 小时到期，重放不续期。过期和淘汰后按新请求处理，建议始终带版本号。已登记的有效回执丢失或校验失败时返回 500 并停止重放。
- 协调器根据索引里最早的到期时间安排闹钟。重启会恢复清理时间，D1 配额暂停期间仍可清理。到期时用同一存储事务删除过期响应并更新索引，最后一条过期后删除索引及旧版本留下的空槽。失败后从一分钟开始指数退避，最长一小时。即使闹钟尚未触发，过期回执也不会重放，新的带键处置会在写入前清理过期槽位。
- 管理员 `GET /api/ops/capacity-alerts/idempotency/cleanup` 只读取指标和索引。`alarm` 与 `request` 分别统计定时和写入前清理的累计成功事务数、失败次数和过期回执数。回执删除和成功计数同事务提交。失败计数及闹钟退避单独保存，存储整体不可用时可能只保留在内存中。`lastExpired` 是上次尝试实际回收的过期索引项数，`maxDelayMs` 是成功回收的最长逾期时间。`active`、`overdue`、`oldestOverdueMs`、`nextExpiryAt` 和 `nextCleanupAt` 反映当前积压和最早清理时间。索引损坏时 `indexValid` 为 `false`，数量为 `null`，保留槽位等待修复。响应不含键、摘要或处置内容。
- `backlogAlert` 给出当前级别、触发原因、首次记录时间和阈值。满足任一条件即预警，包括连续失败 2 次、最早逾期 5 分钟，或最早逾期至少 1 分钟且积压至少 8 条。对应的严重阈值是连续失败 4 次、最早逾期 1 小时，或最早逾期至少 1 分钟且积压至少 24 条。索引损坏直接判为严重。查询时已经超限但尚未执行清理，`openedAt` 可以为 `null`。
- 清理任务在开始积压、升级、定时提醒和成功清空积压时发出 `capacity_cleanup_backlog` 日志。`backlogEvents` 按新到旧保留最近 24 次事件，含触发途径、时间、原因和持续时间。持续失败不会重复打开同一告警。迟到的首次清理若已达阈值且一次成功，会在同一事务中记录 `opened` 和 `recovered`。事务回滚时不发恢复通知。
- `escalationPolicy` 为当前升级策略。管理员可向 `POST /api/ops/capacity-alerts/idempotency/cleanup` 提交 `{"expectedRevision":0,"escalateAfterMinutes":15,"reminderMinutes":60,"maxReminders":3}`，示例为初始配置。`expectedRevision` 填 GET 返回的 `escalationPolicy.revision`，版本不符返回 409。策略变更后版本递增，重复提交当前版本的相同设置保持原版本。请求写入管理员审计。
- 警告持续 `escalateAfterMinutes` 分钟（整数 1–1440）自动升为严重，原因 `warning_timeout`。严重阈值仍可提前触发升级。此后每隔 `reminderMinutes` 分钟（整数 5–1440）记录一次 `reminder`，原因 `critical_reminder`。每次积压最多提醒 `maxReminders` 次（整数 0–6），设为 0 只关闭提醒。`timer` 记录策略版本、间隔分钟数和提醒序号，0 表示定时升级。
- `backlogAlert.nextEscalationAt` 是下次升级或提醒时间，无计划时为 `null`。新策略按最近一次实际事件重新计算期限。闹钟迟到只发一次，清理同时到期时优先清理，恢复后不再提醒。单独执行升级或提醒不会增加清理次数或改变清理退避。
- `GET /api/ops/capacity-alerts/idempotency/cleanup?effectDays=7` 额外返回 `escalationEffect`。可选天数 1–30，含今天，按 UTC 的告警开启日选取。最多复盘最近 24 条事件，包含尚未恢复的周期。新周期从 `ordinal:0` 开始，按序号和开启时间配对。缺少开头或中间断链的记录不参与统计，`excludedEvents` 给出排除的可见事件数。出现排除或保留上限可能截断窗口时 `partial` 为 `true`。
- `compare=previous` 可与 `effectDays` 一起请求等长的前一 UTC 窗口，额外返回 `escalationComparison`。当前窗口和上期窗口分别固定在各自的截止时刻，不使用截止时刻之后的恢复事件；报告包含两期完整统计、按完整策略快照配对的变化、`currentDecided`/`previousDecided` 分母和恢复率百分点差值。窗口有断链、截断或其他 `partial` 限制时只返回原始报告，`change` 与按策略变化为 `null`。`compare` 只能取 `previous`，不能单独出现或重复。
- `format=csv` 可与 `effectDays` 和 `compare=previous` 一起请求对比报告下载，例如 `GET /api/ops/capacity-alerts/idempotency/cleanup?effectDays=7&compare=previous&format=csv`。响应为禁止缓存的 UTF-8 CSV 附件，固定包含总体及按策略的 `scope`、策略快照、`status`、指标、当前值、上期值和差值列；不完整窗口的差值留空，策略或事件标识不会超出脱敏报告。`format` 不能单独使用，也不能用于改变 JSON 报告。
- CSV 下载可加 `template=full`（默认，全部 34 个指标）、`template=overview`（开启、活动、恢复、定时与阈值升级、提醒、可判定数和恢复率）或 `template=latency`（五组耗时的样本数、p50、p95 和最大值）。各模板共用列定义、分组和窗口规则。
- 用 `template=custom&metrics=timers.recoveryPercent,recoveryMs.p95,opened` 按指定顺序选择 1–12 个完整报告 `metric` 列中的名称。区分大小写，不能重复。系统在末尾补上缺少的 `timers.decided` 和各耗时的 `.samples`，每类分母只出现一次。仅自定义模板接受 `metrics`，模板参数仅适用于 CSV 对比下载。
- 管理员在同一清理接口 `POST` 提交 `{"action":"share_template","effectDays":7,"template":"overview","ttlMinutes":1440}` 创建站内分享。`template` 可选上述四种模板，`custom` 必须提供与 CSV 相同的 `metrics`。`ttlMinutes` 为 1–10080 的整数，默认 24 小时，最多同时保留 16 个有效分享。响应包含 `share` 和可复制的相对路径 `downloadPath`。只保存模板定义、窗口、编号及有效期。
- 管理员访问 `downloadPath` 时按当前数据生成 CSV。`GET /api/ops/capacity-alerts/idempotency/cleanup?shares=1` 列出有效分享，也可加 `template=overview|full|latency|custom` 或 `expiringMinutes=1–10080` 筛选即将到期项。提交 `{"action":"revoke_template","shareId":"..."}` 立即撤销，重复撤销返回 `revoked:false`；`extend_template` 需提交 `shareId`、`expectedExpiresAt` 和 `extendMinutes`，`rotate_template` 用相同乐观到期时间校验换发新编号，`revoke_templates` 则以 `targets` 和 `confirmed:true` 原子批量撤销。过期时间从创建起最多七天，版本冲突返回 409。编号格式不合法返回 400，已过期、撤销或找不到有效分享返回 404。链接本身不授予访问权限。
- `overall` 分别统计开启时已严重、按阈值升级、定时升级及升级前恢复的次数。`recoveryMs`、`toCriticalMs`、`afterCriticalMs` 给出从开启到恢复、从警告到严重、从严重到恢复的耗时，包含样本数、p50、p95 和最大值。`byPolicy` 按当时的策略版本及配置归组，跨版本为 `mixed`，缺少历史配置为 `unknown`。更新当前策略不改写历史。
- `timers` 统计定时升级和提醒。若下一次事件是恢复，计入 `followedByRecovery`，若是再次提醒，计入 `followedByReminder`。`recoveryRate` 为前者占两者之和的比例，无可判定样本时为 `null`。尚无后续事件的 `pending` 及同一时刻恢复的 `coincidentRecoveries` 单列。`latenessMs` 统计相对计划时刻的延迟，`afterNoticeMs` 统计最后一次通知到后续恢复的时长。这些数据描述事件顺序，无法证明提醒导致恢复。
- `POST /api/ops/capacity-alerts` 接受 `{action:"apply_scale",id,limit,confirmed:true}`。`id` 和 `limit` 必须分别匹配当前活动建议的 `executionId` 与 `applicableLimit`。读写软预算默认分别为每日 400 万行和 4.5 万行，允许提升至最多 470 万行和 8.5 万行以预留应急空间。每种资源同时只允许一个生效目标，保存在 `targets` 中，重启或 UTC 换日后继续生效。该操作只调整本应用的 D1 用量保护，已经暂停的后台任务仍遵循原定恢复时间。
- `{action:"rollback",id,confirmed:true}` 使用执行编号。指定 `targets[].executionId` 将该资源恢复至调整前的预算，即使告警已恢复或操作记录已轮出也可撤销。指定活动事件的 `lastActionId` 可撤销最近一次确认、静默或恢复，沿用原绝对到期时间。事件升级、恢复、相关静默到期、原记录被淘汰或已有更新操作时拒绝过期撤销。撤销一次有效，结果通过 `sourceExecutionId` 关联原处置，预算回滚另记 `fromLimit` 和 `toLimit`。
- 上述 POST 均拒绝查询参数并要求管理员鉴权；执行类接口使用恢复速率预算和协调器数据写锁，受统一 JSON 限制。跨域修复只返回受影响计数，令牌加密封装内部计划数据。

## 完整路由表

| Method | Path | 权限 | 用途 |
| --- | --- | --- | --- |
| GET | /api/subs/forecast | admin | 保留同步观测风险展望 |
| POST | /api/subs/failover/preview | admin | 来源故障转移只读建议 |
| POST | /api/alerts/channels/preview | admin | 告警渠道路由只读预览，不投递 |
| GET | /api/nodes/pool-plan | admin | 只读有界节点池批次规划 |
| POST | /api/nodes/pool-fairness | admin | 多订阅节点池配额公平性模拟 |
| GET | /api/ops/consistency-audit | admin | SLA、节点池、备份及告警跨域一致性审计 |
| POST | /api/nodes/failed-cleanup | admin | 配置失效节点清理 dry-run 并确认条件清理 |
| POST | /api/ops/consistency-repair | admin | 生成并确认应用订阅缺失节点引用修复计划 |
| POST | /api/backups/recovery-plan | admin | 合成数据隔离恢复演练计划，不执行 |
| GET | /api/backups/recovery-drill | admin | 查询单次演练或列出保留的恢复演练 |
| GET | /api/backups/recovery-drill/events | admin | 导出演练步骤时间线 JSON、NDJSON 或 CSV |
| POST | /api/backups/recovery-drill | admin | 创建、确认或推进合成恢复演练 |
| POST | /api/backups/restore-preview | admin | 校验已存备份并预检业务恢复影响 |
| POST | /api/backups/restore | admin | 按备份与目标快照双哈希确认并恢复已存备份 |
| POST | /api/backups/refresh | admin | 明确确认生成或刷新当天滚动备份 |
| POST | /api/alerts/dedup/preview | admin | 同源告警去重、抑制与升级预览 |
| GET | /api/subs/sla | admin | 已观测订阅同步 SLA 摘要 |
| POST | /api/subs/sla/preview | admin | 对比默认与候选 SLA 策略，不保存 |
| GET | /api/nodes/tag-rules | admin | 查询默认关闭的节点标签规则 |
| POST | /api/nodes/tag-rules | admin | 更新节点标签规则 |
| GET | /api/nodes/tag-rules/preview | admin | 有界只读节点规则标签预览 |
| GET | /api/export/manifest | admin | 有界分页导出增量清单 |
| GET | /api/audit/alerts/policy | admin | 查询审计告警策略 |
| POST | /api/audit/alerts/policy | admin | 更新审计告警策略 |
| GET | /api/audit/alerts | admin | 查询审计告警及抑制状态 |
| GET | /api/audit/alerts/history | admin | 查询持久化脱敏审计告警历史 |
| GET | /api/audit/alerts/history/export | admin | 导出完整保留告警历史（JSON/NDJSON/CSV） |
| GET | /api/audit/filter-presets | admin | 查询持久化审计筛选预设 |
| GET | /api/audit/filter-presets/history | admin | 查询指定预设的有界修订历史 |
| GET | /api/audit/filter-presets/statistics | admin | 查询预设对保留审计记录的匹配统计 |
| GET | /api/audit/filter-presets/shares | admin | 查询预设分享状态（不含令牌） |
| GET | /api/audit/filter-presets/shares/export | admin | 下载脱敏分享管理列表 JSON/CSV |
| GET | /api/audit/filter-presets/shares/statistics | admin | 查询预设分享生命周期趋势（不含令牌或预设包） |
| POST | /api/audit/filter-presets/shares | admin | 创建限时限次预设分享 |
| POST | /api/audit/filter-presets/shares/update | admin | 以乐观版本调整预设分享期限或使用上限 |
| POST | /api/audit/filter-presets/shares/revoke | admin | 撤销预设分享 |
| POST | /api/audit/filter-presets/shares/redeem | admin | 原子兑换预设分享令牌 |
| POST | /api/audit/filter-presets | admin | 以乐观版本管理审计筛选预设 |
| POST | /api/audit/filter-presets/restore | admin | 以乐观版本恢复历史预设修订 |
| GET | /api/audit/filter-presets/export | admin | 下载脱敏审计筛选预设包 |
| POST | /api/audit/filter-presets/import | admin | 原子导入审计筛选预设包 |
| GET | /api/config/compare | admin | 比较非密钥配置快照策略 |
| GET | /api/subs/conflicts/preview | admin | 来源共享归属及同步字段策略只读预览 |
| GET | /api/subs/conflicts/trends | admin | 来源内容变更冲突趋势 |
| GET | /api/health/report | admin | 有界脱敏健康报告 JSON 或文本 |
| GET | /api/health/report/profiles | admin | 查询持久化健康报告档案 |
| GET | /api/health/report/profiles/export | admin | 下载脱敏健康报告档案 JSON 包 |
| POST | /api/health/report/profiles | admin | 以乐观版本管理健康报告档案 |
| GET | /api/subs/anomalies | admin | 保留同步观测的异常检测 |
| GET | /api/nodes/history/replay | admin | 有界测活历史时间点回放 |
| GET | /api/rate-limits | admin | 限流类别使用量及公平保留容量 |
| GET | /api/rate-limits/report | admin | 分页查询持久化限流窗口快照 |
| GET | /api/rate-limits/report/export | admin | 导出 JSON/NDJSON/CSV 限流窗口报表 |
| GET | /api/rate-limits/report/trends | admin | 比较捕获快照的限流趋势 |
| GET | /api/rate-limits/alerts | admin | 查询限流预警配置、incident 与历史完整性 |
| POST | /api/rate-limits/alerts | admin | 乐观版本更新限流预警规则 |
| GET | /api/rate-limits/alerts/history | admin | 分页查询限流预警与升级历史 |
| GET | /api/rate-limits/alerts/escalations/report | admin | 汇总限流预警升级与恢复报表 |
| GET | /api/rate-limits/alerts/silence-audit | admin | 分页查询限流预警静默变更审计 |
| GET | /api/rate-limits/alerts/silence-audit/report | admin | 查询或导出限流静默日报/周报 |
| GET | /api/rate-limits/alerts/report-subscriptions | admin | 查询定期限流升级报表订阅与保留结果（普通用户需带已授权 groupId） |
| GET | /api/rate-limits/alerts/report-subscriptions/delivery-audit | admin | 分页查询或导出报表订阅投递审计（普通用户需带已授权 groupId） |
| GET | /api/rate-limits/alerts/report-subscriptions/retry-policy | admin | 查询定期限流报表投递重试策略与状态 |
| POST | /api/rate-limits/alerts/report-subscriptions/retry-policy | admin | 配置投递退避策略或确认立即重试 |
| GET | /api/rate-limits/alerts/report-subscriptions/dead-letters | admin | 查询限流报表投递死信 |
| GET | /api/rate-limits/alerts/report-subscriptions/dead-letters/audit | admin | 查询限流报表死信处置审计 |
| POST | /api/rate-limits/alerts/report-subscriptions/dead-letters/retry | admin | 确认重投到期的报表死信 |
| POST | /api/rate-limits/alerts/report-subscriptions/dead-letters/discard | admin | 确认丢弃报表死信 |
| GET | /api/rate-limits/alerts/report-groups/permissions | admin | 查询报表组读取授权 |
| GET | /api/rate-limits/alerts/report-groups/permissions/audit | admin | 查询报表组授权变更审计 |
| POST | /api/rate-limits/alerts/report-groups/permissions | admin | 授予或撤销报表组读取权限 |
| POST | /api/rate-limits/alerts/report-subscriptions | admin | 乐观版本管理定期限流升级报表订阅 |
| POST | /api/rate-limits/report | admin | 以预期序号确认捕获限流报表 |
| GET | /api/subs/quality | admin | 来源同步质量预测，有界脱敏 |
| GET | /api/nodes/dedup-preview | admin | 库存身份重复与端点冲突只读预览 |
| GET | /api/nodes/dedup-plan-v2 | admin | 跨来源去重字段冲突只读计划 |
| GET | /api/export/compatibility | admin | 有界导出格式字段兼容预览与无损格式分配 |
| GET | /api/export/preflight | admin | 按当前分发策略分页导出并回读校验节点连接字段 |
| POST | /api/export/plans | admin | 为单页导出生成可执行预检计划 |
| POST | /api/export/plans/execute | admin | 重验计划并执行单页脱敏导出 |
| GET | /api/export/plans/history | admin | 查询或导出脱敏执行记录及趋势 |
| POST | /api/export/plans/history/prune | admin | 预览并确认事务化清理导出执行历史 |
| GET | /api/export/plans/history/retention-profiles | admin | 查询持久化导出历史保留策略档案 |
| GET | /api/export/plans/history/retention-profiles/history | admin | 查询、比较持久化保留策略档案版本 |
| POST | /api/export/plans/history/retention-profiles/rollback | admin | 乐观版本校验并原子回滚保留策略档案 |
| GET | /api/export/plans/history/retention-profiles/export | admin | 下载不含秘密的规范化保留档案包 |
| POST | /api/export/plans/history/retention-profiles/integrity | admin | 只读校验待导入保留档案包完整性 |
| POST | /api/export/plans/history/retention-profiles | admin | 以乐观版本管理导出历史保留档案 |
| POST | /api/export/plans/history/retention-profiles/import | admin | 预览并原子应用保留档案导入 |
| POST | /api/export/plans/history/retention-alerts/batch | admin | 批量处置或回滚导出历史评估异常 |
| POST | /api/export/plans/history/retention-alerts/rollback-preview | admin | 预览导出历史评估异常处置回滚 |
| GET | /api/export/plans/history/retention-alert-audit | admin | 查询导出历史评估告警处置审计 |
| GET | /api/export/plans/history/retention-alert-audit/download | admin | 下载导出历史评估告警处置审计 |
| GET | /api/export/plans/history/retention-alert-strategies | admin | 查询导出历史评估告警处置策略模板 |
| POST | /api/export/plans/history/retention-alert-strategies | admin | 管理导出历史评估告警处置策略模板 |
| POST | /api/export/plans/history/retention-alert-strategies/preview | admin | 预览导出历史评估告警处置策略 |
| POST | /api/export/plans/history/retention-alert-strategies/apply | admin | 应用导出历史评估告警处置策略 |
| GET | /api/export/plans/history/retention-integrity/scheduler | admin | 查询保留包完整性巡检调度 |
| POST | /api/export/plans/history/retention-integrity/scheduler | admin | 配置保留包完整性巡检调度 |
| POST | /api/export/plans/history/retention-integrity/run | admin | 手动运行保留包完整性巡检 |
| POST | /api/export/plans/history/retention-integrity/recover | admin | 预览或确认回收过期巡检租约 |
| GET | /api/export/plans/history/retention-integrity/history | admin | 查询保留包完整性巡检历史报告 |
| GET | /api/export/plans/history/retention-integrity/history/download | admin | 下载保留包完整性巡检历史报告 |
| GET | /api/export/plans/history/retention-evaluations | admin | 查询或下载定期保留策略 dry-run 评估 |
| GET | /api/export/plans/history/retention-evaluations/trends | admin | 比较单个保留档案的评估趋势与异常变化 |
| POST | /api/export/plans/history/retention-evaluations/run | admin | 立即运行只读保留策略评估 |
| POST | /api/export/validate | admin | 校验导出正文格式、解析结果与连接身份一致性 |
| GET | /api/export/validation/statistics | admin | 查询或导出校验规则结果统计 |
| GET | /api/export/validation-rules | admin | 查询有界导出校验规则 |
| POST | /api/export/validation-rules | admin | 管理具名导出校验规则 |
| GET | /api/export/validation-rules/audit | admin | 查询或下载导出规则变更审计 |
| POST | /api/export/profiles/migrate | admin | 将受支持的旧版导出档案规范迁移至 v2 |
| POST | /api/export/profiles/negotiate | admin | 按客户端声明协商协议与传输能力，预览或下载兼容配置 |
| GET | /api/export/profiles/audit | admin | 分页查询脱敏的导出能力协商结果和降级原因 |
| GET | /api/export/profiles/audit/archive | admin | 分页查询已归档的导出能力协商审计 |
| GET | /api/export/profiles/audit/archive/export | admin | 下载脱敏的协商审计归档，支持 JSON、NDJSON 和 CSV |
| GET | /api/distribution/template | admin | 查询声明式导出模板 |
| POST | /api/distribution/template | admin | 更新声明式导出模板 |
| GET | /api/config/history | admin | 非密钥策略版本摘要 |
| POST | /api/config/rollback | admin | 乐观版本校验回滚策略 |
| GET | /api/config/rollback/audit | admin | 配置回滚操作审计及导出 |
| GET | /api/usage | admin | 应用观测的有界每日用量 |
| GET | /api/ops/observability | admin | 请求慢操作与 D1 容量阈值告警 |
| POST | /api/ops/observability | admin | 配置有界慢请求和容量预警阈值 |
| GET | /api/ops/capacity-alerts | admin | 查询 D1 容量告警事件、历史聚合和阈值建议 |
| POST | /api/ops/capacity-alerts | admin | 处置 D1 容量告警、应用软预算建议或撤销处置 |
| GET | /api/ops/capacity-alerts/idempotency/cleanup | admin | 查询幂等清理、策略效果、分享模板和报告 |
| POST | /api/ops/capacity-alerts/idempotency/cleanup | admin | 管理清理策略和限时对比模板分享 |
| GET | /api/overview/protocol-distribution | admin | 启用节点的协议分布计数与占比 |
| GET | /api/panel/status | public | 初始化状态 |
| GET | /api/me | public | 当前会话，无会话 401 |
| POST | /api/setup | public | 初始化管理员 |
| POST | /api/register | public | 注册普通账号 |
| POST | /api/login | public | 登录 |
| POST | /api/logout | session | 注销 |
| POST | /api/me/password | session | 修改本人密码 |
| POST | /api/me/sessions/revoke-all | session | 撤销本人会话 |
| GET | /api/me/sessions | session | 本人有界设备会话列表 |
| POST | /api/me/sessions/revoke | session | 撤销本人单设备会话 |
| GET | /api/my/subscription | user | 个人订阅状态 |
| POST | /api/my/subscription/request | user | 申请个人订阅 |
| GET | /api/my/overview | user | 本人申请状态与获批后的发布汇总 |
| GET | /api/my/nodes | user | 获批用户的有界线路目录 |
| GET | /api/my/subscription/check | user | 获批用户的实际格式兼容检查 |
| POST | /api/my/subscription/rotate | user | 使用旧密钥校验并重置本人订阅链接 |
| GET | /api/users | admin | 账号列表 |
| POST | /api/users/create | admin | 新建账号 |
| POST | /api/users/password | admin | 重设账号密码 |
| POST | /api/users/delete | admin | 删除账号 |
| POST | /api/users/wipe | admin | 固定 409，禁止关闭登录保护 |
| GET | /api/subscription-requests | admin | 订阅申请列表 |
| POST | /api/subscription-requests/review | admin | 审批或停用个人订阅 |
| GET | /api/subscription-requests/history | admin | 分页查询或导出个人订阅授权生命周期账本 |
| GET | /api/security/summary | admin | 安全汇总 |
| POST | /api/security/revoke-sessions | admin | 撤销账号会话 |
| GET | /api/summary | admin | 库存/流量/运行汇总 |
| GET | /api/runtime | admin | 用量与调度状态 |
| GET | /api/version | admin | API 当前版本与兼容前缀 |
| GET | /api/protocols/matrix | admin | 实际协议转换兼容矩阵 |
| GET | /api/health/probe-decisions | admin | 查询来源轮转测活调度决策 |
| GET | /api/health/probe-fairness | admin | 查询探测公平性指标与长期饥饿告警 |
| POST | /api/health/probe-fairness/emergency-recovery | admin | 确认当前回退决策并提前结束已满足恢复条件的探测权重冷却 |
| GET | /api/health/probe-fairness/emergency-recovery/review | admin | 查询复盘、标签趋势、异常变化、校准效果和回滚预览 |
| POST | /api/health/probe-fairness/emergency-recovery/review | admin | 更新复盘标签、配置灵敏度或回滚自动校准 |
| GET | /api/health/budget | admin | 测活排队及执行保守预算模型 |
| GET | /api/audit | admin | 有界脱敏审计记录 |
| GET | /api/audit/coverage | admin | 查询固定管理员审计覆盖矩阵 |
| GET | /api/audit/retention-policy | admin | 查看审计保留 TTL 或预览裁剪影响 |
| POST | /api/audit/retention-policy | admin | 确认应用版本保护的审计留存策略 |
| GET | /api/audit/retention-policy/audit | admin | 分页查询策略变更审计账本 |
| GET | /api/audit/retention-policy/audit/export | admin | 导出完整匹配的策略变更审计账本 |
| GET | /api/audit/retention-policy/audit/verify | admin | 校验策略变更账本摘要和连续性 |
| GET | /api/audit/retention-policy/audit/repair-preview | admin | 只读预览账本 checkpoint 修复资格 |
| POST | /api/audit/retention-policy/audit/repair | admin | 确认从已验证 checkpoint 原子恢复账本 |
| GET | /api/audit/chain/verify | admin | 现场校验全链或指定上界的审计链与保留记录 |
| GET | /api/audit/export | admin | JSON/NDJSON/CSV 保留审计导出 |
| GET | /api/audit/export/verify | admin | 校验原始审计日志证据覆盖情况 |
| GET | /api/audit/export/integrity-report | admin | 汇总审计证据、哈希链和保留账本校验 |
| POST | /api/audit/export/verify/batch | admin | 批量校验审计日志证据 |
| POST | /api/audit/export/signature/verify | admin | 校验导出附件签名 |
| GET | /api/audit/export/signature/rotation-report | admin | 查询签名密钥轮换与正文完整性报表 |
| GET | /api/audit/export/signature/rotation-notices | admin | 查询签名密钥轮换预告收件箱 |
| POST | /api/audit/export/signature/rotation-notices/ack | admin | 确认签名密钥轮换预告 |
| GET | /api/audit/export-templates | admin | 查询持久化审计导出模板 |
| GET | /api/audit/export-templates/audit | admin | 分页查询模板字段级变更审计 |
| GET | /api/audit/export-templates/audit/export | admin | 导出匹配模板变更审计 |
| GET | /api/audit/export-templates/diff | admin | 比较模板当前或保留历史版本 |
| GET | /api/audit/export-templates/rollback-preview | admin | 预览字段级模板回滚和权限变化 |
| POST | /api/audit/export-templates | admin | 以乐观版本管理审计导出模板 |
| POST | /api/audit/export-templates/rollback | admin | 指纹确认应用模板回滚 |
| GET | /api/audit/export-templates/execute | user | 按模板权限下载审计附件（普通用户仅限汇总） |
| GET | /api/audit/trends | admin | UTC 审计日/周趋势与相邻窗口报告下载 |
| GET | /api/audit/trends/profiles | admin | 查询持久化审计趋势筛选档案 |
| GET | /api/audit/trends/profiles/export | admin | 下载便携审计趋势档案包 |
| POST | /api/audit/trends/profiles/import/preview | admin | 预览审计趋势档案包导入 |
| POST | /api/audit/trends/profiles | admin | 以乐观版本管理审计趋势筛选档案 |
| GET | /api/audit/trends/profiles/statistics | admin | 查询档案对保留审计记录的实际匹配统计 |
| GET | /api/audit/trends/profiles/batch-statistics | admin | 去重聚合多个档案的审计匹配 |
| GET | /api/audit/trends/profiles/comparisons | admin | 查询命名审计趋势档案比较 |
| POST | /api/audit/trends/profiles/comparisons | admin | 以乐观版本管理命名趋势比较 |
| GET | /api/audit/trends/profiles/compare | admin | 比较并导出两个趋势档案的共同窗口 |
| GET | /api/subs/changes/delivery | admin | 查询来源变更通知投递状态 |
| GET | /api/subs/changes/redrive-budget | admin | 查询死信重投全局预算、来源配额与熔断状态 |
| GET | /api/subs/changes/redrive-budget/report | admin | 按 UTC 日查询死信重投效果及相邻周期的成功率变化 |
| GET | /api/subs/changes/redrive-budget/subscriptions | admin | 读取重投订阅、解决记录和脱敏规则审计 |
| POST | /api/subs/changes/redrive-budget/subscriptions | admin | 管理重投订阅、解决冲突、审计规则和摘要模板 |
| GET | /api/subs/changes/dead-letters | admin | 分页查询来源变更死信 |
| POST | /api/subs/changes/dead-letters/replay | admin | 确认重投来源变更死信或重试回执 |
| POST | /api/subs/changes/dead-letters/discard | admin | 确认丢弃来源变更死信 |
| GET | /api/nodes | admin | 面板节点投影 |
| GET | /api/nodes/full | admin | 完整节点详情，含敏感连接字段 |
| GET | /api/nodes/link | admin | 单节点分享链接 |
| GET | /api/countries | admin | 国家统计 |
| POST | /api/nodes/preview-import | admin | 预览解析/重复项 |
| POST | /api/nodes/import | admin | 导入正文或受开关保护的来源 |
| GET | /api/nodes/import/statistics | admin | 查询或下载脱敏导入批次统计 |
| POST | /api/nodes/import/statistics/prune | admin | 预览并确认事务化清理导入批次统计 |
| POST | /api/nodes/delete | admin | 删除节点 |
| POST | /api/nodes/clear | admin | 清空节点 |
| POST | /api/nodes/test | admin | 创建测活任务 |
| POST | /api/health/advance | admin | 测活推进入口，云端限制手动推进 |
| POST | /api/nodes/rename | admin | 改名 |
| POST | /api/nodes/set-group | admin | 单节点分组 |
| POST | /api/nodes/batch-group | admin | 批量分组 |
| POST | /api/nodes/batch-disable | admin | 批量禁用状态 |
| POST | /api/nodes/toggle-pin | admin | 切换置顶 |
| POST | /api/nodes/pin | admin | 设置置顶 |
| POST | /api/nodes/toggle-disable | admin | 切换禁用 |
| GET | /api/health/trends | admin | 有界保留历史评分/趋势 |
| GET | /api/health/scores | admin | 评分解释与有界历史快照 |
| GET | /api/health/scores/snapshot-comparison | admin | 导出历史快照比较附件 |
| GET | /api/health/scores/snapshot-delta-alerts | admin | 查询快照差异告警规则和持久事件 |
| POST | /api/health/scores/snapshot-delta-alerts | admin | 以乐观版本管理差异告警规则 |
| POST | /api/health/scores/snapshot-delta-alerts/evaluate | admin | 持久评估快照差异并匹配告警订阅 |
| POST | /api/health/scores/snapshot | admin | 显式保存 DO 评分快照 |
| POST | /api/health/scores/snapshot-retention | admin | 预览并确认应用评分快照留存计划 |
| GET | /api/health/alerts | admin | 按需规则评估，可能消费 DO 抑制窗口 |
| POST | /api/health/alerts/preview | admin | 候选健康告警策略只读预览，不消费事件抑制状态 |
| GET | /api/health/alerts/inbox | admin | 游标查询持久化健康告警事件 |
| GET | /api/health/alerts/inbox/export | admin | 导出脱敏健康告警收件箱快照 |
| GET | /api/health/alerts/inbox/audit | admin | 分页查询健康告警收件箱扁平审计历史 |
| GET | /api/health/alerts/inbox/audit/export | admin | 导出健康告警收件箱扁平审计历史 |
| GET | /api/health/alerts/inbox/integrity | admin | 校验健康告警收件箱持久状态完整性 |
| POST | /api/health/alerts/inbox/actions | admin | 版本保护的确认、静默与原子批量处置 |
| GET | /api/health/alert-subscriptions | admin | 查询告警订阅规则 |
| POST | /api/health/alert-subscriptions | admin | 以乐观版本管理告警订阅规则 |
| GET | /api/health/alert-subscriptions/audit | admin | 分页筛选告警订阅匹配决策审计 |
| GET | /api/health/alert-subscriptions/audit/export | admin | 导出保留的告警订阅匹配审计 |
| GET | /api/health/regional | admin | 管理员报告的多地区结果聚合 |
| POST | /api/health/regional | admin | 手动提交结果，不启动探针 |
| GET | /api/analytics/health | admin | 面板健康分析 |
| GET | /api/analytics/probes | admin | 按日、国家或原因聚合保留的节点探测结果 |
| GET | /api/subs | admin | 来源列表 |
| GET | /api/subs/status | admin | 来源同步观测 |
| GET | /api/subs/governance | admin | 来源质量等级、自动暂停及恢复状态 |
| POST | /api/subs/governance | admin | 预览重复来源并确认合并 |
| GET | /api/subs/labels | admin | 来源分组/标签 |
| POST | /api/subs/labels | admin | 更新 DO 来源元数据 |
| POST | /api/subs/preflight | admin | 手动正文预检 |
| POST | /api/subs/sync/preview | admin | 预览已保存来源同步差异 |
| POST | /api/subs/sync | admin | 正文/受开关保护的远程同步 |
| GET | /api/subs/sync/history | admin | 查询普通与分片同步尝试历史 |
| GET | /api/subs/sync/history/export | admin | 导出脱敏订阅同步尝试历史 |
| GET | /api/subs/changes | admin | 查询协调器保留的来源正文变更通知 |
| GET | /api/subs/sync/staged | admin | 分片正文同步状态 |
| GET | /api/subs/sync/staged/history | admin | 查询脱敏分片同步终态历史 |
| GET | /api/subs/sync/staged/history/export | admin | 导出脱敏分片同步终态历史 |
| POST | /api/subs/sync/circuit/repair | admin | 预览或确认修复损坏的同步熔断状态 |
| POST | /api/subs/sync/staged | admin | 创建分片正文同步任务 |
| POST | /api/subs/sync/staged/cancel | admin | 取消分片正文同步 |
| POST | /api/subs/update | admin | 更新来源名称/URL |
| POST | /api/subs/delete | admin | 删除来源 |
| GET | /api/subs/tools | admin | 来源分组工具投影 |
| GET | /api/subs/export | admin | 来源筛选导出 |
| POST | /api/subscriptions/signed-link | admin | 签发可选到期包装 |
| POST | /api/subscriptions/signed-link/revoke | admin | 撤销包装 nonce |
| POST | /api/subscriptions/signed-link/revoke-token | admin | 预览并批量撤销令牌的签名包装 |
| GET | /api/settings | admin | 设置与密钥是否已配置标记 |
| POST | /api/settings | admin | 校验并保存设置 |
| GET | /api/distribution/order | admin | 地区/运营商排序策略 |
| POST | /api/distribution/order | admin | 更新地区/运营商排序策略 |
| GET | /api/distribution/groups | admin | 智能分组策略 |
| POST | /api/distribution/groups | admin | 更新智能分组策略 |
| GET | /api/retention | admin | 数据保留策略与 TTL |
| POST | /api/retention | admin | 更新数据保留策略、预览/执行/回滚历史清理 |
| GET | /api/tokens | admin | 管理员分发密钥，敏感 |
| POST | /api/tokens/create | admin | 新建分发密钥 |
| POST | /api/tokens/delete | admin | 撤销分发密钥 |
| GET | /api/preview | admin | 导出预览 |
| GET | /api/export/yaml | admin | Clash/Mihomo YAML |
| GET | /api/export/singbox | admin | sing-box JSON |
| GET | /api/export/links | admin | plain/Base64 分享链接 |
| GET | /api/backup | admin | 当前完整业务备份，敏感 |
| POST | /api/restore | admin | 恢复业务数据 |
| GET | /api/backups | admin | 分页查询并预检恢复点 |
| GET | /api/backups/protections | admin | 查询绑定内容摘要的到期恢复点保护 |
| POST | /api/backups/protections | admin | 明确确认保护或释放恢复点 |
| GET | /api/backups/download | admin | 完整性校验后下载 |
| POST | /api/backups/compare | admin | 两个恢复点的脱敏差异预览或下载 |
| POST | /api/backups/compare/evidence/preview | admin | 预览重新校验的脱敏比较证据追加计划 |
| POST | /api/backups/compare/evidence/apply | admin | 重验恢复点并原子追加比较证据 |
| GET | /api/backups/compare/evidence | admin | 分页查询或下载脱敏比较证据与趋势 |
| GET | /api/backups/compare/evidence/verify | admin | 校验证据哈希链与独立链头 |
| GET | /api/backups/compare/evidence/attestation | admin | 导出同快照证据链验证包 |
| GET | /api/backups/compare/evidence/attestation/keys | admin | 导出不含私钥的证据签名公钥清单 |
| POST | /api/backups/compare/evidence/attestation/verify | admin | 无写入校验证据链移交包 |
| POST | /api/backups/delete | admin | 删除自动备份 |
| GET | /api/clash/status | admin | 受出站开关保护的控制器状态 |
| POST | /api/clash/sync | admin | 受出站开关保护的延迟同步 |
| POST | /api/sample/load | admin | 加载合成示例 |

## 导入批次统计

管理员 `GET /api/nodes/import/statistics` 查询最近 1–90 个 UTC 日内成功提交的导入批次，可用 `kind`、`sourceType=manual|subscription` 和 `outcome=clean|skipped|errors` 组合筛选；也可用必成对的 `from=YYYY-MM-DD&through=YYYY-MM-DD` 指定含首尾 UTC 日范围（最多 90 日且不得晚于当前 UTC 日），与 `days` 互斥；`offset`/`limit=1..100` 对明细分页。可选 `compare=previous` 比较之前紧邻的等长 UTC 窗口，当前筛选同步应用于两窗；响应分列两窗批次/节点数量、差值及按相对日对齐的趋势。任一窗口保留覆盖不完整时保留窗口完整性说明，将不可靠计数设为 `null` 并省略差值。批量查看时可用响应 `nextCursor` 代替 offset 续页：游标绑定 UTC 窗口、过滤、比较方式和页长，并固定首次查询的序号快照，续页期间新增的导入批次不会插入或改变当前结果。游标只能配合默认 JSON 查询，不能与 `offset`、`format` 或 `download=1` 组合；每次续页应保留原窗口和筛选条件。游标校验和仅检测意外损坏，不是认证凭据；清理或保留淘汰使快照失效时，接口要求重新开始查询。每批次按 errors 优先、其次 skipped、否则 clean 分类，返回按批次、协议种类、来源类别、结果类别和 UTC 日期聚合的 added/skipped/total/errorCount，`summary.byOutcome` 提供稳定结果投影，`coverage`/`partial` 标示前缀淘汰、序号缺口、尾部缺失是否影响查询窗口。统计状态最多保留 512 条或 90 日。`format=json|ndjson|csv` 或 `download=1` 下载完整筛选窗口，格式默认 JSON；比较数据由 JSON 报告/NDJSON 元数据承载，CSV 增加 metadata 与 daily 行，附件均提供 SHA-256 和 UTF-8 字节数。批次记录只含导入时间、格式、来源类别和数量，不含节点名、端点、订阅 URL、令牌或导入正文。若节点事务已提交但协调器统计记录失败，导入成功响应会明确返回 `statistics_recorded:false`，不会把持久化统计失败伪装为导入失败。

管理员 `POST /api/nodes/import/statistics/prune` 以 `{action:"preview",throughId}` 生成保留前缀清理计划，再以 `{action:"apply",throughId,expectedSequence,fingerprint,confirmed:true}` 确认。预览指纹覆盖完整状态；新增批次、过期清理、状态内容变化、损坏账本、空范围或序号冲突都会拒绝应用。单次 DO 事务校验并提交，sequence 不重置，避免旧 ID 重用；每次尝试进入管理员审计日志。

## 同步变更通知

## 签名订阅链接

管理员 `POST /api/subscriptions/signed-link/revoke-token` 接受两阶段 `{action:"preview",token}` 与 `{action:"apply",token,confirmed:true,expectedRevision,expectedCount}`。预览返回所选 bearer token 对应的活动签名包装数、固定格式分布、最近到期边界及状态 revision，不回显 token、nonce 或 token 摘要；应用只撤销预览时匹配的注册包装。全局 revision 或匹配数量变化（包括新签发/撤销及链接到期）返回 409 并带最新预览，不作部分变更。状态容量最多 1024 条；持久状态只保存 nonce、签发/到期时间、格式和 bearer token 的 SHA-256 摘要，不保存原 token。旧 v1 nonce/expiry 状态继续可验证，但因没有历史 token 关联而标为不可归属，不会被错误匹配或批量撤销。损坏或超限状态返回 503 且不覆盖；请求正文不进入管理员审计，操作按 recovery 类限流。详见 [signed-subscriptions.md](signed-subscriptions.md)。

## 个人订阅授权生命周期

管理员 `GET /api/subscription-requests/history?userId=<id>&event=requested|reapplied|approved|rejected|disabled|rotated&beforeRevision=<n>&limit=50&format=json|ndjson|csv` 读取或导出个人订阅授权变化。所有筛选均可选；重复、未知或非法参数返回 400，`limit` 范围为 1–100，缺省 50。事件 revision 是全局递增且不可重用的游标，按 revision 倒序返回；`beforeRevision` 必须是上一页返回且命中当前筛选的 revision，否则返回 409。JSON 响应含 `version/scope/generatedAt/sequence/partial/coverage/total/filters/entries/nextBeforeRevision`；NDJSON 首行是 `type=summary`，后续为 `type=event`；CSV 使用 UTF-8、CRLF 和固定列。响应附 `X-Subhub-Subscription-Access-History-SHA256`、`-Bytes`、`-Sequence` 与 `-Partial`。API 默认重型请求限流，`/api` 与 `/api/v1` 共用配额，限流响应带 `Retry-After`。

账本最多保留 256 个成功的申请、重申、批准、拒绝、停用和链接轮换事件，序列化状态硬限为 128 KiB；淘汰旧前缀后 `partial=true`，`coverage=since_ledger_migration` 说明旧表时期无法还原的变化不在账本内。记录只包含 revision、用户/操作者 opaque ID、固定事件码、前后状态、角色和时间，不含申请/审核说明、订阅 token、用户名或个人订阅正文。每条事件以 schema version 1 持久化；读取会检查容量、revision 连续性、尾序号及事件转移约束。损坏或超限账本返回 503，不会被读、写或清理操作覆盖。请求/重申、审核状态变更和链接轮换仅在底层条件更新实际成功时与账本行在同一 D1 batch 原子提交；重复申请、幂等重复批准和旧 token 冲突不会伪造事件。管理员历史请求自身进入固定动作审计，参数与导出正文不写入 API 审计。

分片同步任务以版本化持久状态保留，新任务在接收时固定正文哈希，解析页和指纹检查点在继续处理与最终提交前复核。读取到损坏任务头时，状态、入队和取消接口返回 `503`；后台若发现正文分片或检查点与其摘要不符，会保留原任务并中止该步，不发布任何部分节点。现存 v1 任务可继续处理；新任务使用 v2 完整性字段。

`GET /api/subs/sync/staged/history?limit=20&beforeId=<job-id>&sourceId=<source-id>` 按终态写入顺序倒序分页，`limit` 为 1–32，默认 20；`sourceId` 可选且只接受来源 ID 字符集，筛选后再应用 `beforeId` 排他游标，游标不属于筛选来源或已被淘汰时返回 409。未带 `sourceId` 的旧请求形状保持兼容。最近 32 条完成、失败、取消或过期任务以版本化摘要保留；淘汰旧记录后 `partial` 为 `true`。摘要仅含任务/来源 ID、终态、时间、已处理/总数、固定失败码和结果计数，不含正文、节点、订阅 URL、流量头或凭证。缺失历史状态表示空历史；历史结构损坏时返回 503，不会在查询或新任务入队时覆盖。

`GET /api/subs/sync/staged/history/export?format=json|ndjson|csv&limit=32&beforeId=<job-id>&sourceId=<source-id>` 导出同一筛选和游标语义的脱敏历史页，默认 `format=json`、`limit=20`。JSON 含 `version/scope/generatedAt/partial/total/filters/entries/nextBeforeId`；NDJSON 首行为 `type=summary`，后续为 `type=history`；CSV 使用 UTF-8、CRLF 和固定列。导出最多 32 条、最多 128 KiB；端点受 recovery 类 60 秒固定窗口限制，每个管理员 30 次、全局 120 次。`/api` 与 `/api/v1` 别名共享配额，限流响应带 `Retry-After`。响应附 `X-Subhub-Staged-Sync-History-SHA256`、`X-Subhub-Staged-Sync-History-Bytes`、`X-Subhub-Staged-Sync-History-Partial` 和 `X-Subhub-Staged-Sync-History-Total`，只读不改变任务或历史。管理员请求将固定动作 `GET /api/subs/sync/staged/history/export` 与 HTTP 状态写入审计；包括 admission 阶段的 429，但不记录查询参数、导出正文或密钥。所有格式仅含固定终态摘要，不含正文、节点、订阅 URL、流量头、密钥或检查点哈希；损坏状态返回 503，失效游标返回 409。

普通与自动来源同步（包括分片任务最终提交）另由 `GET /api/subs/sync/history?sourceId=<source-id>&outcome=changed|unchanged|parse_failed|fetch_failed|quota_limited|sync_failed&from=<UTC-ms>&through=<UTC-ms>&beforeId=<sequence>&limit=32` 记录每次已完成尝试；`sourceId`、`outcome`、时间筛选和游标均可选，`limit` 为 1–64，默认 32。记录追加时序号单调递增，按序号倒序返回；游标必须仍在当前筛选匹配集内，否则返回 409。状态最多保留 256 条/96 KiB，超出后淘汰最旧前缀并标为 `partial`。JSON 字段为 `version/scope/generatedAt/sequence/partial/coverage/total/filters/entries/nextBeforeId`，事件仅含序号、opaque 来源 ID、固定结果码、UTC 毫秒时间及可选的固定变更计数。旧累计观测在本账本启用前无法还原，`coverage=legacy_observations_not_reconstructed` 会持续明确该缺口；否则为 `since_history_enabled`。历史与累计来源统计分开保存，删源不清除此历史。损坏或超限状态返回 503，并保留原值且阻止后续覆盖。

`GET /api/subs/sync/history/export?format=json|ndjson|csv` 使用同一查询参数和投影；NDJSON 首行 `type=summary`，后续为 `type=sync`，CSV 为 UTF-8/CRLF 固定列且防表格公式注入。导出最多 64 项/96 KiB，响应附 `X-Subhub-Source-Sync-History-SHA256`、`-Bytes`、`-Partial`、`-Total`。导出采用 recovery 类 60 秒固定窗口限流（每管理员 30 次、全局 120 次），两个 API 版本别名共用配额；固定审计只保存动作与状态，包含 admission 429，不记录游标、过滤值或导出内容。事件不含来源 URL、订阅正文、节点详情、流量头、令牌、密码或错误文本。

管理员 `POST /api/subs/sync/preview` 接受 `{ "id":"source-id", "value":"<subscription body>", "subscription_userinfo":"<optional header>" }`，不访问来源 URL、不改变订阅/节点业务状态，使用正式同步相同的解析、预检、共享关系、节点合并策略与容量规划返回 `scope=saved_subscription_sync_preview`；固定管理员审计和限流准入元数据仍可能写入协调器。响应 `action` 为 `apply|unchanged|retain-last-good`，`expectedFingerprint` 是固定 64 位小写 SHA-256，不是签名或授权令牌；`action=apply` 时绑定来源状态、输入正文/流量头摘要、节点库存/关联及有效同步策略，两个 no-op action 绑定输入及来源/预检状态。`summary` 精确给出新增、删除、重命名、保留、关联、解除关联、跳过和名称冲突计数；同名身份冲突仅用稳定位置和原因码说明。各差异列表含 `total/items/truncated`，每类最多 100 项；最多 5,000 个节点和 100 个来源，每份来源关联不超过 128 KiB。投影可返回节点 ID/名称/类型以及更名前后名称，不返回来源 URL、正文、节点连接详情、凭据或原始流量头。`preflight` 仅返回固定决策/原因码和计数；空/损坏来源关联或超过库存上限 fail-closed。

`POST /api/subs/sync` 保持旧 `{id}` 远程同步与 `{id,value,subscription_userinfo?}` 手动同步形状。手动同步可附加 `expectedFingerprint`；服务端在数据写锁内重算与预览相同的状态指纹，若来源、输入、节点库存/共享关联或同步策略有任何相关变化，返回 409 且不写入业务数据。省略它仍按旧兼容语义同步；该字段只用于并发/陈旧预览保护，不证明客户端确实展示过预览。新正文成功同步后返回 `change.counts` 和 `change.delta`。新增、删除、重命名、原样保留、关联已有节点、仅解除关联分别为 `added`、`removed`、`renamed`、`retained`、`linked`、`unlinked`；每类最多返回 100 个节点 ID，`truncated` 表示省略个数。相同指纹且配置相同的重复项采用首个名称，`conflicts` 给出从 1 开始的选中和忽略位置，最多 100 对。配置冲突时整批拒绝。已有手工节点和共享节点仍受合并策略保护。预览和同步均使用来源变更的持久 20 次/60 秒准入及 heavy API 限流；预览拒绝未知字段/查询参数。

管理员 `POST /api/subs/sync/circuit/repair` 接受 `{ "action":"preview", "sourceId":"source-id" }`，查询续抓同步的来源熔断状态。熔断记录只有版本、失败次数、冷却/探测时间及固定探测结果；损坏时预览仅返回 `state:"corrupt"` 和绑定来源编号及状态序列化的 SHA-256，不返回原始持久值。显式应用须提交 `{ "action":"apply", "sourceId":"source-id", "confirmed":true, "expectedStateSha256":"<preview hash>" }`。应用在同一协调器串行队列中重新比对摘要，仅将仍然损坏且未变化的记录重置为关闭；状态缺失、已自行恢复或预览过期均返回 409。`fetching` 阶段遇到无效/超字段熔断记录时，在任何网络请求或检查点更改前终止当前调度步并保留记录；已有 `committing` 阶段可从已校验的持久分片完成提交，因为不会再请求上游。熔断记录不会在普通请求中自动修复。续抓接受的首个 `Content-Range` 总长度会固定到检查点，后续 206 必须同时保持相同总长度、偏移和表示验证器；即使 ETag/Last-Modified 被上游复用，长度变化也会拒绝整条续抓并清除断点，不修改已发布来源节点。端点只对已存在来源开放，尝试以固定动作和 HTTP 状态写入管理员审计，并使用 recovery 限流。

`GET /api/subs/changes` 按新到旧返回最近 100 条站内通知。可选 `sourceId` 只筛选已保留的通知。直接、定时、续抓和分片同步共用提交逻辑，仅在新正文成功写入后记录时间、来源 ID、差异计数和名称冲突数。仅空白变化也可能产生通知。哈希命中、预检保留或提交失败不发通知。删除来源同步清除其记录。变更计数和业务提交写入同一 D1 outbox，协调器按投递编号依次处理，持久化站内通知和游标后再写 D1 回执。重启从持久游标续投。`GET /api/subs/changes/delivery` 返回每个来源待投递、失败和最近回执的脱敏状态，不触发外发请求。

`GET /api/subs/changes/dead-letters` 按投递编号倒序分页，可选 `sourceId`、`limit`（默认 50，范围 1–100）和排他游标 `before`（取上页的 `nextBefore`）。收件或回执失败按指数退避重试，每累计 8 次失败进入死信。协调器对可恢复死信最多自动重投三轮，分别等待 30、60、120 秒，每轮重新执行普通投递重试，每批最多重排 20 条。收件重投原子换号，回执重试保持编号。迁移 `0010` 为已有可恢复死信安排首次退避。`automaticRedriveAttempts`、`nextAutomaticRedriveAt` 和 `quarantinedAt` 标明死信进度，时间为毫秒时间戳或 `null`。自动轮次耗尽后隔离，人工显式重投仍受预算限制。`INVALID_NOTICE` 立即隔离，只可丢弃。

`GET /api/subs/changes/redrive-budget` 返回每个 UTC 日自动和人工重投共用的预算。全局与各来源分别按最近 12 条重投结果调整日限额。少于 6 条时使用基准 24 次和 3 次。成功率低于 50% 时分别限 12 次和 1 次，达到 50% 但低于 75% 时限 18 次和 2 次，达到 75% 但未全成功时采用基准，全成功时升至 36 次和 6 次。`globalLimit` 和 `sources[].limit` 是实际限额，`sourceLimit` 是来源基准。全局 `adaptation` 和各来源返回 `tier`、`samples`、`successes`、`successRate` 和 `lastOutcomeAt`。无样本时成功率为 `null`。UTC 换日重置用量，样本跨日保留，连续七天无新结果时清空。

可选 `sourceId` 只筛选 `sources`，全局数据保持不变。`adaptation.effect` 与 `sources[].effect` 分别比较各自采样期 `before` 和启用自适应后 `after` 的最终成功率。每组独立保留最近 12 条，按预留时的策略分组，启用后的 `normal` 档也计入 `after`。各组给出 `samples`、`successes`、`successRate`。两组各满 6 条后，`deltaPercentagePoints` 为后减前的百分点差，`verdict` 为 `improved`、`unchanged` 或 `regressed`。样本不足时差值为 `null`、结论为 `insufficient`。对比仅反映实际观测，无法排除来源构成和故障变化的影响。

部署前需应用 `0011_source_redrive_policy.sql`。`GET /api/subs/changes/delivery` 的 `redrivePolicy.globalAdaptive`、`sourceAdaptive` 分别标明该次重投预留时全局和来源是否已启用自适应。普通通知和迁移前未标记的重投返回 `redrivePolicy: null`。旧样本继续参与预算控制，不追溯分组。升级时若已启用自适应且缺少基线，对比可能保持 `insufficient`，直到连续七天无结果后重新采样。

管理员 `GET /api/subs/changes/redrive-budget/report?days=7&through=2026-12-14` 比较截至指定 UTC 日（含）的 `current` 周期与紧邻的等长 `previous` 周期。`through` 使用 `YYYY-MM-DD`，默认今天。`days` 默认 7，可选 1–15，两个周期必须都在最近 30 个 UTC 日内。省略 `sourceId` 统计全局，传入时仅按该来源自己的预留策略统计。查询不读投递正文。若周期包括今天，`includesToday` 为 `true`，当天仅统计到 `generatedAt`。

`series` 按最终结果发生日从早到晚排列。仅新记录的最终结果进入周期报告，升级前的滚动样本不回填。`totals` 按样本数计算成功率，分别给出 `before`、`after` 和未标记的 `unclassified`，并比较周期内自适应前后效果。`trend.overall` 和 `trend.adaptive` 分别给出全部结果和自适应结果的本期减上期成功率差（百分点），沿用每组至少 6 条的判定条件。无结果时样本数为 0、成功率为 `null`。历史单独存储，上限 96 KiB，超限先移除最早的来源明细，保留全局汇总。查询来源时 `missingSourceDays` 列出明细缺失的日期，这些日期的 `result`、受影响周期的 `totals` 和跨期 `trend` 为 `null`。

管理员 `POST /api/subs/changes/redrive-budget/subscriptions` 可提交 `{"action":"subscribe","id":"ops-daily","cadence":"daily","minimumSamples":6,"minSuccessPercent":80,"dropPercentagePoints":15}`。默认全局，可加 `sourceId`。订阅标识长 1–32 个字符，以英文字母或数字开头，还可使用下划线和连字符。最多 8 份共享订阅。重复提交相同策略保留进度，同标识修改策略会重新起算并清空旧报告。`{"action":"unsubscribe","id":"ops-daily"}` 取消并移除历史。变更写入管理员审计。默认无订阅，只投递到站内，不接受外部地址。

可用 `{"action":"merge_subscriptions","keep":"ops-daily","ids":["ops-daily","ops-daily-copy"]}` 合并完全相同的订阅。`ids` 中的策略、周期进度、静默状态和待发变化必须完全一致；只保留 `keep`，历史站内消息中的重复变化按规则和周期去重并改指向保留订阅。不存在、重复、不同状态或带多余字段的请求均拒绝。合并是单次持久化操作，失败不会移除任何订阅，并写入管理员审计。

有差异时，先提交 `{"action":"preview_merge","keep":"ops-daily","ids":["ops-daily","ops-daily-copy"]}`。`plan.conflicts` 列出每份订阅与 `keep` 不同的字段名。`plan.resolution` 预告保留的策略、合并等待时间、静默截止、报告数、待发数、下次投递时间和历史去重条数。预览只读订阅，沿用管理员操作审计。

- 同一来源和周期、下次报告时间一致时保留 `keep` 的检测阈值，取更晚的静默截止和更长的合并等待时间。短历史须与最长历史的末尾完全一致。阈值不同的副本需要从可验证的初始状态回放，每期告警状态、样本不足判定和触发或恢复事件均须相同。已投递的变化不再发送，兼容的待发变化只保留一次。
- `plan.blockedBy` 非空时无法确认，`resolution` 为 `null`。不同范围、不同投递进度、阈值回放不一致及报告、待发或历史证据矛盾分别返回 `scope_mismatch`、`schedule_mismatch`、`policy_history`、`report_mismatch`、`pending_mismatch`、`inbox_mismatch`。应分开保留，或在消除冲突后重新预览。
- 确认时沿用 `keep` 和 `ids`，把操作改成 `resolve_merge`，增加 `confirmed:true` 和 `expectedVersion`（原 `plan.version`）。协调器复核所选订阅和相关历史的 SHA-256 版本，校验合并后重新读取的报告和待发状态，再一次性保存。版本变化或仍有冲突返回 409 和最新 `plan`。若订阅已被移除，`blockedBy` 含 `selection_changed`，需重新选择。成功响应带 `plan` 及最新订阅列表。

`daily` 在 UTC 午夜汇总前一天，`weekly` 在周一 UTC 午夜汇总前一周。首次在下一个周期边界投递。协调器闹钟将报告、告警与下一次投递时间一起保存，写入失败一分钟后重试。重启后补投过去 30 个 UTC 日内可以比较的周期，每份订阅最多保留最近 12 期。`GET /api/subs/changes/redrive-budget/subscriptions` 返回各订阅的 `nextAt`、`activeAlerts` 和按新到旧排列的 `reports`。`scheduledAt` 是周期截止的次日零点，`generatedAt` 是实际生成时间。查询不会触发投递。

`minimumSamples` 为 1–1000 的整数，默认 6。达到样本门槛后，本期成功率严格低于 `minSuccessPercent`（整数 1–100）触发 `REDRIVE_SUCCESS_LOW`。可选 `dropPercentagePoints`（整数 1–100）启用 `REDRIVE_SUCCESS_DROP`，相邻两期各达到样本门槛且各至少 6 个样本，报告中的降幅达到指定百分点时触发。`events` 只在开启和恢复时产生 `opened`、`recovered`，持续超限不重复发送。来源明细缺失时对应周期数据为 `null`。无法判断的规则在 `insufficient` 中列出并保持原告警状态。

订阅时可加 `mergeMinutes`，取 0–1440 的整数，默认 0。每份订阅从首个待推送变化开始计时。向同一接口提交 `{"action":"silence","id":"ops-daily","minutes":90}` 可从当前时刻起静默 1–10080 分钟，`{"action":"resume","id":"ops-daily"}` 提前解除静默。静默期间报告和 `events` 照常生成。订阅的 `silencedUntil` 表示静默截止时间，`pending` 列出尚未推送的变化。合并窗口和静默都结束后，闹钟在 `nextPushAt` 到期时投递。无待推送变化时该值为 `null`。

同一规则在投递前出现相反变化会相互抵消。一次闹钟内到期的所有订阅合成一条站内消息，`inbox` 倒序列出过去 30 个 UTC 日内最多 12 条消息。每条的 `deliveredAt` 为实际推送时间，`changes` 关联订阅 `id`、规则 `code`、状态变化 `transition` 和原报告 `scheduledAt`。待推送变化、报告和站内消息一起持久化，重启时只补发尚未投递的变化。取消订阅、替换策略或删除来源会移除相应的待推送变化与历史消息，保留同一消息内其他订阅的内容。

向同一订阅接口提交 `{"action":"preview_template","template":{"title":"合并 {changes} 项变化，涉及 {subscriptions} 份订阅","line":"{id} {rule} {status}","maxLines":8}}`，用三条内置样例预览纯文本摘要，不改变订阅状态。返回的 `variablePreview` 还给出标题绑定值和每条明细的格式化变量、原始 `changeIndex` 及是否因 `maxLines` 隐藏。将 `action` 改为 `set_template` 保存所有订阅共用的模板。两种操作均可传 `"template":null` 选择默认模板。

预览请求可选 `redaction`：默认 `strict` 同时以 `订阅-1` 这类稳定别名隐藏订阅标识，并隐藏样本和成功率；`identifiers` 只隐藏标识，`evidence` 只隐藏证据，`none` 才显示原始预览。脱敏会在正文、变量预览、截断明细和 `changes` 返回前统一执行，不改变已保存模板、待发数据、站内消息或审计。未知等级和将 `redaction` 带到 `set_template` 请求均拒绝。需要核对实际来源时应使用 `none`，并避免将响应转发到外部系统。

按请求自定义时，可提交 `{"action":"preview_template","template":null,"redaction":"custom","redactionRules":{"hide":["id","through","deliveredAt","delta"],"aliasPrefix":"业务","minimumSamples":10}}`。`validate_template` 也接受相同规则。规则只作用于这次预览，省略 `redaction` 仍使用 `strict`。

- `hide` 必填，可从 `id`、`through`、`deliveredAt`、`samples`、`successRate`、`delta` 中选择不重复的字段。仅当设置 `minimumSamples` 时可传空数组。未列出的字段在样本达到门槛时可见。
- 隐藏 `id` 时可用 `aliasPrefix` 指定 1–12 个字母、汉字、数字、下划线或连字符。同次请求中同一订阅共用别名。隐藏 `through` 同时清空原始 `scheduledAt`，隐藏 `deliveredAt` 同时清空顶层时间。缺失变量采用模板 `missing` 回退值。
- `minimumSamples` 支持 1–1000 的整数。本期样本数低于门槛时，该明细的样本数、成功率和变化值全部隐藏。任意一项证据被隐藏时，原始 `changes[].evidence` 整体省略，避免从成功次数推算出隐藏值。可见的格式化值仍可从 `variablePreview` 读取。

预览也可只读绑定实际数据：在请求中增加 `previewData`，其必须是 `{"source":"custom","changes":[...]}`、`{"source":"pending"}` 或 `{"source":"inbox","deliveredAt":毫秒时间戳}`。`custom` 明细使用最近 30 个完整 UTC 日的 `through`、当前/上一期 `samples` 和 `successes` 计算证据，不接受客户端直接传入成功率或差值；最多 16 条、8 个订阅且同一订阅规则不能重复。`pending` 包括静默期间仍未投递的变化，`inbox` 只回放指定的历史消息及其原始证据。三种来源不推进闹钟或改动订阅和复盘标签。数据不存在、过期、无法唯一定位或校验失败返回 400；脱敏预览会单独记录无正文的规则审计。

- `title` 长 1–80 个 UTF-16 代码单元，至少引用一个变量。`{subscriptions}` 统计去重订阅数，`{changes}`、`{opened}`、`{recovered}` 分别为总变化、触发和恢复数，`{deliveredAt}` 为实际投递的 UTC 时间（ISO 8601）。
- `line` 长 1–112 个 UTF-16 代码单元，须包含 `{id}`、`{status}` 和 `{rule}` 或 `{code}` 中的至少一个规则标识。`{rule}` 显示中文规则名，`{code}` 显示规则代码，`{through}` 表示报告最后一个 UTC 日。标题和明细均限单行，各自的变量不可重复，不接受未知变量、多余花括号、控制字符及尖括号。
- 明细还可用 `{samples}` 显示样本数、`{successRate}` 显示成功率、`{delta}` 显示环比变化的百分点。只有使用这些变量时，投递才会在 `changes[].evidence` 保存原期数据。报告轮出后仍用当时的数值，缺失时不会借用新报告。样本不足以比较时仅回退 `{delta}`。成功率或变化量为零时仍显示零。
- 可选 `missing` 为 1–16 个 UTF-16 代码单元的单行纯文本，默认 `暂无数据`，不接受变量、花括号、控制字符和尖括号。使用回退时 `digest.fallbacks` 列出受影响的可见行 `line`（从 1 起）和 `variables`。
- `maxLines` 为 1–16 的整数，默认 8。GET 的 `template` 为当前模板，`inbox[].digest` 给出 `title`、`body` 和省略的条数 `omitted`。正文优先显示触发项，超限时另附省略提示，`changes` 保留完整明细。每条消息沿用投递时的模板，移除订阅后按剩余明细重新生成摘要。

用 `{"action":"validate_template","template":{"title":"合并 {changes} 项","line":"{id} {status} {rule} {successRate} {delta}","missing":"无对照","maxLines":3}}` 先校验。返回 `valid`、按位置分类的 `allowedVariables`、`issues` 及样例摘要。`issues` 提供字段名和错误码，位置 `offset` 从 0 起按 UTF-16 计，缺少必需变量时 `expected` 列出备选名。模板无效时仍返回 200 和 `valid:false`，用默认值替换错误字段后给出可重新提交的 `template`。结构错误时整份使用默认模板。校验不修改订阅；`set_template` 和 `preview_template` 对无效模板仍返回 400。预览也遵守 `redaction`，默认不会回显样例标识或证据；只将脱敏规则摘要及成功、回退或拒绝结果写入专用审计。

回执完成记成功，D1 重排事务失败、重投后再次进入死信或隔离记失败，每条重投只记最终结果。普通通知和中间重试不进入样本。协调器先持久化预留额度，再执行 D1 重排，重排失败仍消耗该次额度。降额不退还用量，剩余额度最低为零。丢弃死信不消耗额度。来源连续两个重排或重投批次失败后熔断 15 分钟，冷却后只允许一个半开探针。重投成功清零失败计数，半开探针失败重新熔断。已入队的重投继续按原退避重试，普通通知投递不影响熔断状态。来源的 `blockedUntil` 仅表示当前熔断截止时间，`nextAllowedAt` 综合熔断与全局、来源额度，当前可重投时为 `null`。两个时间均以毫秒计。重启保留预算及跨日熔断。

`POST /api/subs/changes/dead-letters/replay` 和 `POST /api/subs/changes/dead-letters/discard` 都只接受 `{"deliveryId":1,"confirmed":true}`，各自写入固定管理员审计动作和结果。重投会将未入箱通知原子换为新编号排入队尾，已入箱通知沿用原编号重试回执；预算或来源熔断禁止时返回 HTTP 429 和 `Retry-After`。`requeued` 表示已重新排队，最终结果按返回的 `deliveryId` 查询投递状态。丢弃永久删除指定死信，已投递的站内通知不受影响。

## 健康与运维观测

`GET /api/analytics/probes` 接受 `days=7|14|30`（默认 14）和 `group=day|country|reason`（默认 day）。按北京时间自然日读取最多 5000 个节点各最近 40 条历史，返回最多 100 个桶。成功率排除跳过项，延迟均值与 P95 仅取有效成功样本。`GET /api/analytics/health` 的日趋势按节点等权平均质量分，节点质量分以可用率占 80%、P95 延迟分占 20% 计算，少于 10 样本向 50 分收缩。漂移比较按时间排列的前后等长样本，两边各至少两条。自动隔离后的恢复探测间隔 6 小时，仍受恢复配额限制，连续两次自动探测成功才恢复。手动停用不会自动恢复。

`GET /api/ops/observability?windowMinutes=60` 查询最近 1 至 1440 分钟内协调器保留的请求（最多 512 条）。从应用分发开始计时，排除排队与请求体预读。返回错误数、延迟 P50/P95/最大值、最慢的 50 条超阈值样本和当前 UTC 日 D1 读写软预算预警。仅记录注册路由或固定占位路径，订阅路径统一为 `/sub/{token}`。累计慢请求按发生时策略计数，窗口按当前策略重新筛选。D1 计量范围限本协调器。

`POST /api/ops/observability` 传入 `{"policy":{"slowMs":750,"warningPercent":80,"criticalPercent":95}}` 覆盖默认阈值并记录管理审计。三个整数依次限 100–60000、50–95、75–100，严重阈值必须高于预警阈值。达到阈值即触发对应状态。

`GET /api/health/probe-decisions` 返回最近四轮有界、脱敏的测活计划。来源目标权重 `targetWeight` 从 1 起算，按连续未获配额轮数与等待满 8 小时的次数取较大增量，最多 4。每轮先按目标权重高、开始等待早的顺序给每个可服务来源一次机会，同等条件轮转。余量按实际权重 `weight` 分配。目标上升立即生效，回落时每轮最多降低一级。原权重稳定且目标仅下降一级时，先保持一轮以抑制交替获配引起的震荡。距上次获配已满 24 小时且上轮获配的来源直接恢复基准权重。来源内轮转置顶、恢复、普通和隔离车道，优先选择最久未测节点。恢复车道每批上限仍为预算的 10% 向下取整，有预算时至少一槽。订阅共享节点只归属排序最早的来源，手工节点归入独立来源，计划只有排队成功后才推进轮转游标。

`GET /api/health/probe-fairness` 按最新计划中各来源获配节点数与到期节点数的比值计算 Jain 公平指数，并返回需求占比及等待时间。连续三轮没有获得探测配额或等待达到 24 小时会生成 `PROBE_SOURCE_STARVATION` 告警。重新获得配额或不再有到期节点后清除等待。协调器分别持久化最新来源台账（最多 256 个订阅和一组手工节点）与四轮决策样本（每轮最多 32 个来源和 16 个节点）。若只有不完整的旧样本，`metrics.complete` 为 `false`，公平指数及总需求为 `null`。

`weightStability` 汇总最近四轮与各自上一轮都在台账中的来源。`targetMovement` 和 `appliedMovement` 分别累计目标权重和实际权重的绝对变化量。`waitingServiceRate` 是上一轮未获配额的来源在本轮获配的比例，没有可比较的等待记录时为 `null`。计算覆盖完整来源台账。

调度器用同一批候选、首轮顺序和恢复配额模拟等权余量分配。若 `adaptive_starvation` 的 Jain 公平指数连续两轮低于等权方案超过 0.10，则回退至 `equal_surplus`，余量权重统一为 1。回退期间用相同候选和预算模拟自适应分配，不消耗额外探测名额。自触发起冷却 30 分钟、至少完成三个实际分配轮次且最近连续两个非空轮次的模拟指数落后等权不超过 0.10，下一轮才恢复自适应。冷却期间也累计合格轮次，模拟退化清零合格次数，空轮次不计数。重启保留进度，旧回退记录缺少恢复时间或合格次数时按该决策时间重新计算冷却并清零合格次数。

决策 `weightEffect` 保存实际和等权指数、连续退化轮数及剩余回退轮数。`adaptiveShadowFairnessIndex` 给出回退期自适应模拟指数，无模拟时为 `null`。`rollbackCooldownUntil` 为冷却截止毫秒时间戳，`shadowRecoveryRounds` 给出连续合格轮数，最多计两轮。两个查询的 `weighting` 均为最近一次使用的策略。公平审计 `weightRollback` 返回 `nextWeighting`、`cooldownMs` 和 `requiredShadowRounds`。

若 `weightRollback.emergencyEligible` 为 `true`，管理员可向 `POST /api/health/probe-fairness/emergency-recovery` 提交 `{"expectedDecisionAt":1765756800000,"expectedCooldownUntil":1765758000000,"confirmed":true}`。两个时间须分别取自最新的 `weightRollback.decisionAt` 和 `weightRollback.latest.rollbackCooldownUntil`。接口只免除剩余冷却时间，仍须完成三轮实际等权分配和连续两轮合格模拟。批准后保留原截止时间和 `latest.emergencyApprovedAt`，下一轮恢复自适应，探测预算与恢复配额保持原值。重复批准、决策已变化、冷却已结束或条件不足返回 409，请重新查询公平性审计。批准和拒绝均记录管理员审计，新一轮退化仍会触发回退。

管理员 `GET /api/health/probe-fairness/emergency-recovery/review` 返回最近七天最多 48 条复盘，按审计编号倒序。记录通过参数校验后的批准（200）和冲突（409），包括请求期望、实际决策、预算、恢复配额、公平指数、豁免时长 `waivedMs` 及原因 `reason`。`auditId` 关联管理员审计，`auditRetained` 表示当前日志中仍有匹配记录。异步审计写入中断或日志轮出时该值可为 `false`。复盘与决策同次写入，不包含节点或来源标识。其他请求错误仍按原管理员审计查询。

`outcome` 为 `rejected` 时没有改变调度。批准后只记录随后两次自适应策略实际获配节点的决策，空轮次和重复读取不计入。`pending` 表示证据未齐，`stable` 表示两轮均未退化，`regressed` 表示曾退化，`rolled_back` 表示再次触发回退。复盘衡量配额公平性，不额外发起探测。

管理员 `POST /api/health/probe-fairness/emergency-recovery/review` 提交 `{"auditId":20,"expectedRevision":0,"tags":["needs_follow_up","policy_tuning"]}` 替换结论标签。`availableTags` 提供五种选项，包括已确认 `confirmed`、误报 `false_positive`、需跟进 `needs_follow_up`、建议调参 `policy_tuning` 和已解决 `resolved`。标签不可重复，空数组清除标签。`revision` 初始为 0，变更后递增并更新 `taggedAt`。同一标签集合按当前或上一版本重试时保持原版本和时间。记录已过期、不存在或版本冲突返回 409。操作写入管理员审计，标签不会改变审批、探测或自动判定的结果。

同一 POST 也支持管理员提交 `{"action":"set_sensitivity","expectedRevision":0,"rapidFlipThreshold":4,"spikeMinimum":4,"spikePeakMargin":2}` 配置异常检测灵敏度。三个阈值分别限制为 2–10、2–16、1–8 的整数；GET 返回 `sensitivity`（含独立 `revision`）。同值请求幂等，版本冲突返回 409，配置与标签、复盘记录一起持久化并在重启后保留。灵敏度只影响后续 `tagTrend.anomalies` 计算，不改写历史标签或自动处置。

默认及自定义脱敏预览也会写入 `redrive-redaction-audit`，仅保存操作、预览来源、脱敏等级、隐藏字段名、最低样本门槛是否开启自定义别名及结果；不保存模板正文、别名、标识符、日期、证据或预览文本。规则校验失败记为拒绝；若审计写入失败，接口返回错误而不返回预览。管理员可用同一订阅 GET 路径查询 `?history=redaction`，可筛选 `level`、用递增的 `before`/`limit` 翻页，或加 `format=jsonl` 导出。

管理员确认 `resolve_merge` 时，解决摘要与订阅状态同一 Durable Object 写入，记录预览版本、选中数量、冲突字段名、阻止原因以及有限的结果项；不记订阅 ID、期望版本输入、策略正文或消息内容。过期预览及不兼容方案也记入审计；若合并事务失败不会留下成功事件。使用 `?history=resolutions` 查询，可用 `planVersion`、`field`、`blocker`、`outcome` 和 UTC `since`/`until` 过滤，及用 `before`/`limit` 翻页。`format=json` 返回带匹配总数和 `snapshot` 的分页 JSON，`format=jsonl` 返回 NDJSON，`format=csv` 仅适用于脱敏规则审计；下载均返回 `X-Subhub-Audit-SHA256`、`X-Subhub-Audit-Bytes` 和 `X-Subhub-Audit-Snapshot`，用上次快照继续翻页时可改变格式但不能跨记录变更。`view=stats` 返回完整保留窗口内按结果、冲突字段、阻止原因、UTC 日和方案版本聚合的实际计数，不能与分页或下载参数混用。两种审计最多各保留 64 条、7 天，输出仅管理员可访问。

管理员也可提交 `{"action":"calibrate_sensitivity"}` 只读回放校准结果。校准只使用最近六个完整 UTC 日和可核实的标签编辑，返回样本窗口、活跃天数、基线、当前阈值与建议阈值的异常数量对比；历史不完整、被淘汰或样本不足时返回 `partial_history` 或 `insufficient_history`，不返回建议。默认建议带当前 `expectedRevision`，必须由管理员另行提交 `set_sensitivity` 才会应用；只读校准不会改配置或调度，并按管理员 POST 记录审计。

需要定期闭环时可提交 `{"action":"set_auto_calibration","expectedRevision":0,"enabled":true}`。启用后协调器每天 UTC 午夜后运行一次同样的回放，只有历史完整且样本充分才按版本递增应用建议；应用、无变化、历史不足和历史不完整均记录结果，写入失败一分钟后重试。随后手动 `set_sensitivity` 会关闭自动校准，禁用或版本冲突不会覆盖当前阈值。

`GET /api/health/probe-fairness/emergency-recovery/review?calibrationDays=3` 评估最近一次实际生效的自动校准。可选 1–4 个 UTC 日，含今天，另保留此前三天用于突增基线。可叠加 `tag`、`outcome` 和 `trendDays`。后续校准未改阈值时保留此次应用，手工改配置或关闭自动校准后停止评估。

复盘 GET 额外返回 `calibrationRollback` 只读确认预览。管理员可提交 `{"action":"rollback_calibration","expectedRevision":2,"confirmed":true}` 回滚最近一次有效自动校准前的阈值，版本递增且自动校准同时关闭。请求必须匹配当前版本并明确确认；重复、过期、没有有效快照或已被手工接管的回滚返回 409。更新和快照清理由一次持久化写入完成，重启后不重复回滚。使用同一路径的 `?history=rollbacks` 可查询最近七天最多 16 条已提交回滚，支持 `before`（按恢复版本排他分页）和 `limit`；记录只含前后阈值、应用时间和确认时间，不含复盘正文。

`calibrationEffect` 从应用时刻与窗口起点中较晚的时间开始，按日、标签和异常类型配对。`status=ready` 时 `comparison` 在同一批生效后编辑上回放原阈值和现阈值，分别给出总计及三类异常的原有、当前、新增、消失和保留数量。`spikeDays=0` 时两类突增无法评估，返回 `null`。没有应用记录、没有生效后样本或历史不完整时，状态分别为 `no_application`、`insufficient_history`、`partial_history`，`comparison` 为 `null`。数量变化只衡量阈值对告警的影响，无法据此判断误报率或处置成效。

GET 可按 `?tag=needs_follow_up&outcome=regressed` 组合筛选，两个条件各最多出现一次。`tag=untagged` 查询无标签记录。`statistics` 按本次筛选结果统计 `total`、`untagged`、`byOutcome` 及每个标签的 `byTag` 总数与结果分布。多标签复盘在总数中只算一次，分别计入各标签。

可选 `?trendDays=7` 返回 `tagTrend`，接受 1–7 的整数。`series` 按 UTC 日升序列出含今天在内的 `days` 天，空日补零。每日 `edits` 只计成功改变标签集合的操作，`cleared` 为其中清空全部标签的次数，`byTag` 分标签统计新增 `added`、移除 `removed` 和净变化 `net`。一次替换多个标签只计一次编辑。筛选依据是复盘当前标签和结果，查看某标签的全部移除记录时请省略 `tag`。

所有复盘共享最近 128 次修改的额度（`tagTrend.limit`），复盘过期或轮出时对应修改一起删除。筛选范围内的现存复盘若缺少查询期内的完整历史（含旧版本记录），`partial` 为 `true`，只统计可核实的变化。省略 `trendDays` 时不返回趋势。

`tagTrend.anomalies` 给出日期、标签、异常类型、观测值 `observed` 和阈值 `threshold`，仅供复盘，不触发处置或外发通知。时间窗口和筛选条件同趋势查询，`partial:true` 时跳过检测，`anomalies` 和 `spikeDays` 均为空。

- `added_spike`、`removed_spike` 按标签、方向和 UTC 日统计涉及的不同复盘数。要求查询范围内包含此前三天且其中至少两天有编辑，满足条件的比较日列在 `spikeDays`。前三日计数按升序日期列入 `baseline`。当日计数达到 `sensitivity.spikeMinimum`、前三日总数、前三日峰值加 `sensitivity.spikePeakMargin` 三者的最大值时报告突增。
- `rapid_flip` 表示同一复盘的同一标签在 10 分钟内达到 `sensitivity.rapidFlipThreshold` 次切换，包含时间边界。按窗口结束日和标签只显示峰值，不返回复盘编号。`added_spike`/`removed_spike` 的下限由 `sensitivity.spikeMinimum` 控制，峰值加成由 `sensitivity.spikePeakMargin` 控制。

## 导出预检

`POST /api/export/validate` 接受 `{format:"clash|mihomo|singbox|links|base64",text:"...",expected:[{id,detail}]}`，正文按 UTF-8 字节限制为 2 MiB，最多校验 5,000 个节点；空正文拒绝。服务端实际使用导入解析器回读并核对格式、解析错误、重复连接身份和兼容性；可选 `expected` 仅按规范化连接身份比较缺失与额外项，不在响应中回显正文、地址或凭证。返回 `valid`、节点数、匹配计数、问题码和兼容性计数；解析失败、格式错配、缺失或阻断节点使 `valid:false`，有损节点保留为警告。

`GET /api/protocols/matrix` 返回基础协议支持、分组、封装和回读能力，并列出 Clash 1.18、Mihomo 1.18/1.19 及 sing-box 1.11–1.13 的保守能力档案。档案具有独立的 v2 `schemaVersion`、稳定 `profileId` 和 `revision`，迁移只接受能力字段与内置档案完全一致的无版本/v1/v2 对象。`POST /api/export/profiles/migrate` 接受 `{profile}` 并返回规范 v2，不写数据库。档案表示后端可表示范围，不替代真实客户端运行验证。`GET /api/export/preflight` 接受可选 `format=clash|mihomo|singbox|links|base64`（默认全部）、`limit=1..50`（默认 20）、`offset=0..4999`，也可成对传入 `client` 与 `version` 选择档案。版本允许补丁号但不接受不完整、重复或冲突格式。`client=auto` 会根据不超过 512 字节的单一受支持 User-Agent 产品签名选择档案，明确返回检测来源且不会回显原始 User-Agent。未能唯一识别时拒绝请求。显式指定客户端版本优先于 User-Agent。按格式应用当前模板、智能分组、停用和失效筛选，最多处理 5000 个库存节点、2 MiB 节点详情。`nextOffset` 按格式分别续页。空页的 `pageVerified` 为 false。

`POST /api/export/profiles/negotiate` 仅接受 JSON 正文，例如 `{"client":"singbox","version":"1.12","capabilities":{"protocols":["trojan","anytls"],"networks":["tcp","ws"]},"strategy":"omit_unsupported","download":false}`。使用 `client:"auto"` 时省略 `version`。声明的两个数组均需非空、无重复。协议取自矩阵，传输可选 `tcp`、`ws`、`grpc`、`http`、`h2`、`xhttp`、`native`。未指定网络的 Hysteria、Hysteria2、TUIC 按 `native`，其他按 `tcp`。档案中需复核或转换器不支持的传输无法通过声明启用。

每次有效协商都会记录固定档案、检测来源、策略、结果、符合资格的节点总数、排除数量和固定原因码计数。`download` 区分预览与下载请求，包含严格模式阻止的请求。审计不保存原始 User-Agent、用户声明能力、节点 ID、节点正文或凭证。管理员 `GET /api/export/profiles/audit` 可通过 `profileId`、`outcome`（`accepted`、`degraded` 或 `blocked`）、`limit`（默认 50、最大 100）和排他 `before` 游标筛选。`summary` 汇总所有匹配记录的结果及节点和能力原因，分页不会改变统计。每个排除节点的同一原因仅计一次。`entries` 按编号倒序分页，`nextBefore` 用于读取下一页。协商只表示后端检查结果，不证明客户端真实运行兼容。

活跃记录满七天或超出 256 条、96 KiB 上限时，较早的记录转入归档。管理员 `GET /api/export/profiles/audit/archive` 使用相同的筛选和游标查询归档，返回迁移时间 `archivedAt`。归档另存一键，最多保留最新 320 条、96 KiB。从协商时间 `at` 起满 30 天即清理，迁移不会延长保留期。协调器在请求或闹钟保存状态时将两键的变化一起写入。

管理员 `GET /api/export/profiles/audit/archive/export?format=ndjson` 下载脱敏归档附件。省略 `format` 默认 JSON，支持 `json|ndjson|csv`、`profileId`、`outcome`、`source=explicit|user_agent_signature`、`strategy=strict|omit_unsupported`、`download=true|false`、`minNodes/maxNodes`、`minExcluded/maxExcluded` 以及排他游标 `before`。数值范围为 0–500；筛选先对全部保留记录取交集，再按 ID 反向游标分页。`since`/`until` 按协商发生时间筛选，归档路由另支持 `archivedSince`/`archivedUntil` 按迁入时间筛选，区间均含首尾且需使用完整 UTC 毫秒 ISO 时间。省略 `limit` 导出全部匹配的保留归档，显式分页时 `limit` 为 1–100。JSON 包含 `entries`、本次导出条数 `count` 与 `nextBefore` 等元数据。NDJSON 第一行为 `type=metadata`，其后逐条为 `type=entry`，空页仍返回元数据。CSV 使用固定列及单行 metadata，随后每条归档一行；嵌套原因列表和筛选器按 JSON 编码，可由标准 CSV 解析器无损重建分页记录。所有格式均对齐相同筛选/游标页，并按含 BOM/换行的 UTF-8 正文计算 `X-Subhub-Archive-SHA256` 与 `X-Subhub-Archive-Bytes`。下载响应禁止缓存，沿用导出限流，操作路径和状态写入管理员审计。

归档查询与下载均可传 `archivedSince` 和 `archivedUntil`，按迁入归档的时间 `archivedAt` 筛选，包含两端。使用精确到毫秒的 UTC 时间，例如 `2026-12-15T00:00:00.000Z`。拒绝未来时间、逆序区间、重复参数。按时间分批下载时可保留上次的截止时间作为下次起点，按记录 `id` 去重。保留期仍从协商发生时间起算。

在已安装项目开发依赖的机器上，可用 `node scripts/verify-negotiation-archive.mjs --input FILE --sha256 HEX` 离线复核原始 JSON 或 NDJSON 附件。`HEX` 填入下载时独立保存的 `X-Subhub-Archive-SHA256`。工具只读原文件，按字节校验摘要，按 `generatedAt` 复核保留期、字段、筛选、条数、降序编号与游标。重新排版或改换行符会使原件校验失败。标准输出为脱敏 JSON 报告，`checksum.matches` 和 `integrity.ok` 分开表示摘要和文件结构是否通过。成功时 `integrity.hasNextPage` 表示是否还有下一页。退出码 0 表示通过，1 表示校验失败，2 表示参数、读取或运行错误。

批量运行 `node scripts/verify-negotiation-archive.mjs --manifest manifest.json`。清单格式示例为 `{"version":1,"files":[{"file":"page-1.json","sha256":"HEX"},{"file":"page-2.ndjson","sha256":"HEX"}],"requireComplete":true}`。每个 `HEX` 替换为对应附件的 64 位十六进制摘要。清单最多 128 KiB，含 1–320 份同目录普通文件，禁止链接及重名。文件名以 ASCII 字母或数字开头，只允许字母、数字、点、下划线和连字符，扩展名为 `.json` 或 `.ndjson`。

工具按清单顺序逐份校验，单份失败仍处理后续文件。`items` 从 1 编号，`passed` 与 `failed` 只统计单份结果。默认各文件独立。可选 `requireComplete:true` 增加首尾页、相同筛选和分页大小、导出时间顺序及游标连续性检查。即使单页全过，`continuity.ok` 为 `false` 也会使批次失败。工具不验证摘要来源，无法证明分页下载期间归档未发生变化。

分段校验可运行 `node scripts/verify-negotiation-archive.mjs --manifest manifest.json --checkpoint batch.state --max-items 20`。`--checkpoint` 只创建新文件，每处理一份就原子更新检查点。用 `node scripts/verify-negotiation-archive.mjs --manifest manifest.json --resume batch.state` 续跑。两种命令均可设置 `--max-items` 为 1–320，限制本轮新增处理的份数。仍有剩余时返回 `BATCH_PAUSED` 和退出码 3。批量任务收到 `SIGINT` 或 `SIGTERM` 时会在附件之间取消，返回 `BATCH_CANCELLED`，退出码分别为 130 和 143。未开启检查点的任务取消后需从头运行。

检查点从创建起 24 小时内有效，要求清单原始字节一致。续跑仍会读取之前的附件并核对 SHA-256，仅对已通过且字节未变的附件复用结构校验结果，`reused` 为复用数量。失败项和变更项重新校验，跨页连续性重新计算。仅使用本机可信的检查点，避免多个进程同时写同一文件。检查点摘要用于发现文件损坏，无法证明文件来源。

检查点满 24 小时（含运行中到期）时，工具保留最近一次保存的进度，返回 `CHECKPOINT_EXPIRED`、`expiresAt`（毫秒时间戳）、`total`、`completed` 和退出码 2。用 `node scripts/verify-negotiation-archive.mjs --manifest manifest.json --resume batch.state --restart-expired` 可在启动时原子重置已过期的有效检查点并从第一份附件重新校验，结果带 `restartedExpired:true`。未过期时正常续跑，原有效期不延长。运行中到期需重新启动。损坏、创建时间在未来、链接或清单不匹配时返回 `INVALID_OR_STALE_CHECKPOINT`，原文件不被覆盖，需核实后换新路径运行。

批量命令可加 `--progress-every 10`，每处理 10 份附件向标准错误流输出一行脱敏 JSON，间隔为 1–320 的整数。默认关闭。标准输出仍只有最终 JSON，退出码不变。进度流写入失败时校验继续。例如可用 `node scripts/verify-negotiation-archive.mjs --manifest manifest.json --resume batch.state --restart-expired --progress-every 5` 观察过期重验。

- `event` 依次为 `started`、零或多条 `progress`，最后一条为 `paused`、`cancelled`、`completed` 或 `failed`。末项直接报告终态。清单或检查点读取失败时仅发 `failed`，`reason` 使用固定错误码。`mode` 为 `batch`、`checkpoint`、`resume` 或 `restart_expired`，最后一种表示确已重置。
- `processed` 为本轮已处理数，启用检查点时只计成功保存或已核对的进度。`saved` 是当前检查点记录数，无检查点时为 `null`。`reused` 计复用的成功结果，`reverified` 计本轮开始前已有记录且本轮执行了完整复核的附件，包含重验失败项。`failed` 仅计附件失败数，分页连续性失败时可为 0。通知不含文件路径、附件内容或摘要值。

可用一个或多个 `--subscribe FILE` 从本地 JSON 读取通知订阅；只适用于 `--manifest` 批量任务，且不能与 `--progress-every` 并用。最多 8 份订阅按事件和运行模式取并集，`progressEvery` 取各订阅间隔的并集，不重复输出同一事件。配置版本为 1，`events` 必须是去重的非空事件数组，可选 `modes` 过滤 `batch`、`checkpoint`、`resume`、`restart_expired`，省略时包含全部模式。事件包括 `started`、`progress`、`reverified`、`paused`、`cancelled`、`completed` 和 `failed`。选择 `progress` 时必须同时提供 `progressEvery`（1–320），作为该订阅的进度通知间隔。`reverified` 只在检查点原有附件完成实际复核且结果原子写入检查点后发送；复用 SHA-256 匹配的缓存项和首次检查均不触发。损坏、未知字段、重复文件、链接及无效配置会在创建或重置检查点前被拒绝。通知仍只写到脱敏的标准错误 JSON 流，默认没有订阅时不输出。

提供至少两个 `--subscribe FILE` 时，可通过 `--progress-conflict` 处理同一运行模式的不同进度间隔。默认 `union` 沿用并集，`fastest` 取最短间隔，`slowest` 取最长间隔，均不改变其他事件。`reject` 在任一模式发现冲突时返回 `SUBSCRIPTION_INTERVAL_CONFLICT` 并以 2 退出，不会创建或覆盖检查点。互不重叠的模式可以使用不同的间隔。

默认 `strict` 遇到被拒绝的能力或不兼容节点会阻止整批下载。显式 `omit_unsupported` 仅保留通过声明、档案和回读检查的节点，整项跳过不兼容节点，保留认证和 TLS 选项。模板和状态筛选后上限 500 个节点。预览返回 `accepted`、`rejected`、`excluded`、`nodeIds` 和 `outcome`，不含节点正文。`download:true` 重新校验当前库存，返回 YAML 或 JSON 附件，以 `X-Subhub-Export-Selection` 和 `X-Subhub-Export-Excluded` 标明结果和排除数。被阻止或无可用节点时返回 HTTP 409 和 `report`。协商不改默认分发或订阅缓存。

每项按节点 ID 报告 `blocked`（不可表示或认证字段缺失）、`lossy`（字段丢失或变化）、`unverified`（无法可靠回读）或 `verified`（本页实际导出并回读后连接身份和显式 UDP 选项一致）。发生解析错误或数量不符时整页候选保留未验证状态。Mihomo 复用 Clash YAML。检查范围仅覆盖后端节点转换，不验证客户端运行、路由、名称和策略组的往返一致性。

客户端档案问题会附带 `reports[].issues[]` 的 `severity`、受影响字段和固定修复建议。sing-box 1.11 对 AnyTLS 是阻断错误，XHTTP 等未实机验证的组合是警告；后端不会为了通过预检而丢弃未知字段或自动降级客户端版本。

## 近期补充参数

- `GET /api/audit` 与 `GET /api/audit/export` 可用 `gap=before|after|either` 定位保留日志内部序号缺口两侧的实际记录：before 为缺口之前的较小 ID，after 为之后的较大 ID。可选 `gapMinMissing`/`gapMaxMissing` 为正十进制安全整数，按含首尾区间限制缺口中缺失的 ID 数量；只给最大值时最小值默认为 1，且最大值不得小于最小值。这些参数必须搭配 gap。缺口先按全部保留记录识别，再与动作、结果、状态、时间和 ID 条件取交集，之后分页/导出；过滤掉的记录不会制造新缺口，未知的头尾范围不推断为缺失。查询与附件 filters 回显相同条件。
- 管理员 `GET /api/audit/export?scope=statistics` 的 `groupBy` 可额外使用 `hour`，按审计记录规范化后的 UTC 小时分桶，值为整点时间 `YYYY-MM-DDTHH:00:00.000Z`；可与其他分组组合。JSON/NDJSON/CSV 的分组一致，CSV 仅在包含 hour 分组时追加 `stat_hour`，保持既有分组 CSV 列布局不变。
- 分组审计统计可用 `minGroupCount=1..200` 剔除低样本组；若需风险队列，可加 `includeOutcomeRates=true&minFailedRatePercentage=0..100` 对失败率做未舍入阈值筛选，再用 `rankBy=failedRate|count` 排序（可选 `order=asc|desc`，默认 desc）和 `limit=1..200` 取前 N 组。失败率排名必须启用结果率且不能将 `outcome` 作为分组维度；这些统计后处理参数只用于 `scope=statistics` 的分组结果，不能与审计明细 `pageSize`/cursor 续页混用。筛选、排序和限制适用于当前所选审计证据，JSON/NDJSON/CSV 共用相同分组顺序与过滤 metadata。
- 管理员 `GET/POST /api/audit/alerts/policy` 可配置 `trendWindowMs=0|60000..302400000`、`trendMinimumEntries=2..100` 和 `trendThresholdPercentagePoints=1..100`。每个相邻窗口最多容纳 100 条记录，因为审计保留总量最多 200 条。窗口为 0 时关闭失败率变化告警；启用后比较最近窗口与紧邻的等长前窗，仅以 HTTP 5xx 失败数/全部审计操作数计算百分率。两窗必须各达到样本下限且保留序列证据完整，否则 `/api/audit/alerts` 返回 `trendAssessment.state=incomplete|insufficient` 并不触发该告警。变化达百分点阈值时发出 `FAILED_RATE_SPIKE`，沿用规则级抑制；兼容旧版缺少新字段的已存策略，旧策略仍默认关闭趋势告警。
- `POST /api/export/plans/history/prune` 的预览与确认应用可加 `keepLatestRejected=1..512`，保护当前保留历史中最新 N 条拒绝执行。若受保护记录位于请求的清理范围，实际边界缩至最早受保护记录之前，仍只删除连续前缀，之后的成功记录也保留以避免制造内部缺口；旧 `throughId`/`before` 模式下若保护会清空整个范围则拒绝，新 `retention` 模拟则返回零变更方案。预览的 `protection` 说明请求边界和受保护命中，保护参数与当前状态一起绑定 SHA-256 指纹，应用时须原样提交并满足版本/显式确认守卫。年龄和数量策略共享固定 `asOf`；使用已返回的 `plan.retention.evaluatedAt` 提交应用，避免预览与应用间时间漂移。逐格式统计展示最终连续前缀实际删除数，并不授权非前缀的按格式删除。
- 档案统计 `GET /api/audit/trends/profiles/statistics` 新增 `minCompleteDays=0..days`，按所选最近 UTC 日窗口中 `dailyTrend.series` 的完整覆盖桶数进行实际筛选。完整但无样本的日也算覆盖，不将缺日或部分覆盖当完整；值 0 不剔除档案。此门槛与 ID、样本数、趋势方向、异常等筛选取交集且在排序/分页之前执行，JSON/NDJSON/CSV filters 一致回显；不改变档案定义或原窗口匹配总量。
- 双档案比较可用 `groupMetric=rate` 将 `groupBy=outcome|status|action` 的逐日分组按各侧当日完整匹配总量归一化，输出左右百分比及 left-minus-right 百分点差。`groupKeys`/`minGroupCount` 只限制输出类别，不重算分母；分组比率差从原始分数一次舍入至两位小数。零分母或不完整覆盖时差值为 null，rate 模式的分组计数差为 null。默认 `groupMetric=count` 保持原计数分组结构；rate 必须提供 groupBy，三种附件格式及 metadata 保留相同指标与组明细。
- 导出执行历史的 `scope=statistics` 分组维度新增 `selectedCountBand`，按零选中、1–9、10–49、50–99、100–499、500–999 和 1000–5000 档划分每次尝试的选择规模；可与格式、结果、时长或字节分组交叉，且所有附件格式采用相同分桶。
- 管理员导出执行历史查询可用成对的 `idFrom`/`idThrough` 按包含两端的记录序号筛选。范围严格要求正十进制安全整数且起点不大于终点；筛选在时间/状态/格式等条件之后统一用于游标分页、汇总与前窗比较，JSON/NDJSON/CSV 附件的筛选 metadata 会回显实际范围。
- `GET /api/audit/trends` 可用 `minPeriodTotal`/`maxPeriodTotal` 筛选输出周期的匹配事件数；桶数条件只收窄系列及其分解，不会改变 `totals` 与完整窗口差值。筛选按当前窗口桶执行，比较模式下两侧仍按原时间索引配对；不完整覆盖不会伪造趋势命中。
- `GET /api/audit/trends` 可用 `minFailureRatePercentage=0..100` 和/或 `maxFailureRatePercentage=0..100` 以包含边界筛选周期失败率。按失败事件数/该桶全部匹配事件数计算并以精确整数交叉乘比较，避免百分数舍入误差；有比率条件时零样本桶不匹配。条件仅收窄当前桶序列及分解，比较前窗仍按同一当前桶索引配对，顶层总量和窗口 delta 保持完整筛选集语义，三种附件一致回显筛选范围。
- `GET /api/audit/trends/profiles` 的 `requires`/`excludes` 支持 `action,outcome,status,comparison,breakdown` 维度集合，分别只留包含全部必需维度且不含任一排除维度的保存档案；未知、重复或必需/排除冲突维度拒绝。
- 审计筛选预设列表和 `GET /api/audit/filter-presets/export` 也支持逗号分隔的 `requires`/`excludes`：预设筛选维度为 `action,outcome,status,window`，其中 action 前缀算 action、状态类别算 status、相对天数算 window。requires 要求所有列出的维度均已配置，excludes 要求均未配置；两集合不能重复或相交，且与文本/值筛选取交集。未知、空值、重复维度和冲突组合返回 400；导出 JSON/CSV 采用同一结果集。
- 双档案比较的 `groupBy=outcome|status|action` 可搭配 `groupKeys` 精确选择最多 24 个分组键，并可用 `minGroupCount=1..200` 排除左右两侧合计低于门槛的低样本类别。键须符合所选分组维度（动作还须在审计白名单中）；这些只筛分组投影，不改变两侧完整总量、主指标或差值。任一筛选项都要求提供 `groupBy`；报告及 CSV metadata 会回显实际筛选条件。

## 路由表外的入口

`GET /healthz` 在 Worker 层处理，无面板登录且不访问 D1/DO。`GET /sub/<token>` 是 bearer 授权入口，不依赖面板 Cookie；个人密钥必须仍被批准且账号角色为普通用户。签名参数存在时还须验签、未过期且 DO nonce 有效。成功导出响应设置 `profile-title`（固定订阅标题，线上值为 UTF-8 字节），并在最多 500 个来源中存在正 `total` 配额时设置 `subscription-userinfo`；只聚合计数完整且为安全非负整数的正配额来源，负数、缺失或非法计数的来源会被忽略（不会按零修正），过期时间取最早正值；聚合后的计数若超出安全整数范围则省略该头。没有正配额时省略 `subscription-userinfo`。304 保留这两个表示头（配额头仅在有数据时出现）。删掉签名参数仍可使用兼容的 bearer URL；彻底撤销要停用或轮换原密钥。非 GET 订阅请求为 405。

不存在的 API 路径返回 404，已知路径错误方法返回 405。未知路径在鉴权前识别，不能依赖 401 判断接口是否存在。出站策略仍关闭；本文不执行迁移、部署或启用远程抓取。

## 专项契约

- `POST /api/audit/filter-presets` 另支持 `{action:"delete-many",expectedStateRevision,confirmed:true,presets:[{id,expectedRevision}]}`，一次可删除 1–24 个唯一预设；全局 revision、每项 revision 和所有目标先整体校验，再以单个状态 revision 原子记入删除历史。缺失、冲突、非法或未确认的批量请求整批拒绝，不部分删除；成功响应包含被删预设的脱敏视图。
- 档案统计可用 `trendMetric=success|rejected|failed` 指定成功、拒绝或失败比率作为趋势指标；缺省仍按失败率。`trendMethod=endpoints`（默认）比较最近窗口首尾日桶，`trendMethod=split-average` 要求至少 4 个完整日桶，将桶按时间顺序分为前后两半并分别按事件数加权计算 outcome 比率，再比较后半减前半的百分点差；两半任一没有样本时方向为 `unknown`。返回 `baselineRatePercentage`/`comparisonRatePercentage` 与所选方法，空首尾日的单日率为 `null`。`trendDirection` 与阈值沿用所选指标；仅给趋势方法或指标时返回逐档方向判定但不剔除其它方向。档案统计导出附加 `view=full|summary|daily|changes` 必须同时指定 `format`：`full` 完整导出；`summary` 保留总体和日聚合、不含最后事件详情或逐日明细；`daily` 仅保留档案标识与逐日序列，不含档案命中摘要或事件详情；`changes` 提供下述完整相邻日计数差。附件附 `exportManifest` 标识模式和行数，并提供 SHA-256/UTF-8 字节数。
- 双档案比较 `GET /api/audit/trends/profiles/compare` 可用 `metric=total` 比较原始事件计数而非 outcome 比率，即使一侧或双方窗口为零样本也可比较；报告提供有完整覆盖时的 `deltaCount`，比率及 `deltaPercentagePoints` 为 `null`，且不生成比率趋势评估。`success|rejected|failed` 模式继续返回百分点差，同时提供指标计数差；不完整窗口仍省略差值。
- 管理员 `GET /api/audit/trends/profiles/batch-statistics?days=7&profileId=<id>` 将最多 32 个所选档案的查询窗口与过滤条件求并集，对重叠档案命中的同一审计事件去重后生成 UTC 日序列及结果/状态/动作统计；不传 `profileId` 时覆盖全部档案。响应标记 `distinct_audit_entry_union`、未找到的档案编号和原始保留完整性，不返回事件明细。可指定 `format=json|ndjson|csv` 下载并复核 SHA-256 与 UTF-8 字节数。
- 当前档案统计支持 `maxMatchingEntries`、`minSuccessEntries`、`minRejectedEntries`、`minFailedEntries` 与 `statusClass=2xx|3xx|4xx|5xx`/`minStatusEntries=1..200`，这些条件与档案 ID、匹配数下限、完整性及趋势方向筛选取交集。支持按 `id|name|matchingEntries|success|rejected|failed` 稳定排序及 `offset`/`limit` 分页，并返回过滤总数和 `nextOffset`。
- 当前档案统计可配对提供 `dailyRateOutcome=success|rejected|failed`、`dailyRateMinPercentage=0..100` 与 `dailyRateMinDays=1..days`，仅保留最近窗口内至少指定数量的完整且非零样本 UTC 日达到该结果率门槛的档案。按原始整数计数交叉相乘比较，不受显示舍入影响；部分日、缺日和零样本日不计为命中。三个参数必须同时提供，筛选在排序和分页之前执行，JSON/NDJSON/CSV filters 一致回显。
- `POST /api/audit/trends/profiles` 另支持确认式 `{action:"update-many",expectedStateRevision,confirmed:true,profiles:[{id,expectedRevision,name?,query?}]}` 与 `{action:"delete-many",expectedStateRevision,confirmed:true,profiles:[{id,expectedRevision}]}`，每次限制 1–32 个唯一目标。全局及逐档 revision 全部通过预检才提交；批量更新仅递增有变化档案的 revision，整批共用一个状态 revision；删除整批提交或整批拒绝，不会部分变更。
- 趋势档案定义批量导出可通过重复 `profileId` 选择最多 32 个档案，并叠加 `q` 编号/名称不区分大小写子串筛选；两类选择取交集，未知编号返回 404。格式和 SHA-256/字节数保持 v1 可移植包契约，响应额外提供实际导出档案数。
- 档案统计 `view=changes` 按 UTC 日期相邻且两侧证据完整的日桶输出总数、结果类别、HTTP 状态和动作计数的有符号日差；不完整日或日期缺口不生成差值。JSON、NDJSON、CSV 对应相同差值，manifest 声明差值行数。该视图仅适用于单档案统计；去重批量统计只接受 `full|summary|daily`，summary 保留汇总与覆盖、移除逐日明细，daily 保留逐日证据但省略顶层 outcome 汇总。
- 预设统计支持 `compare=previous`，必须同时提供 `since` 与 `until` 定义含首尾的 UTC 毫秒窗口，当前窗口最长七天且不得长于当前审计保留 TTL。系统比较其前一个等长窗口并返回匹配量、结果分类计数和差值；任一窗口越出实际保留范围、容量/序号覆盖不完整或档案窗口交集为空时将 `complete` 标为 false 并省略差值，不输出不完整前窗计数。JSON、NDJSON、CSV 提供一致比较结果。可指定 `trendDays=1..7` 返回每档最近已结束 UTC 日的趋势桶；趋势日窗口独立于统计的 `since`/`until`/`compare` 窗口及预设 `lookbackDays`，按预设动作/状态条件统计，但忽略预设 outcome 条件。`trendOutcome=success|rejected|failed` 选择目标结果（缺省 failed），`trendThresholdPercentagePoints=0..100` 设首尾日比率变化阈值（缺省 0），`trendDirection=rising|falling|stable|unknown` 只保留目标方向。任一趋势参数出现时默认 `trendDays=7`；方向依据最早与最晚连续完整日的目标结果率变化，样本分母使用匹配档案动作/状态条件的全部结果，不再套用档案的 outcome 条件以避免失败率恒为 100%。仅允许有至少两个完整且有样本的端点时判定；当前 TTL 之外、覆盖损坏、序号缺口或样本不足时方向为 `unknown`，每桶返回完整性原因，跨格式导出包含相同日桶与评估。
- 管理员预设统计可用重复但唯一的 `presetId`（最多 24 项）选择指定预设，并用 `requires`/`excludes` 对已配置的 `action,outcome,status,window` 维度取交集；合法但不存在的编号返回空集，重复编号、未知维度和必需/排除冲突返回 400。`POST /api/audit/filter-presets` 支持确认式 `{action:"create-many",expectedStateRevision,confirmed:true,presets:[{id,name,filters}]}`，先验证全部定义、重复/冲突编号及总容量，再以一个状态 revision 原子创建并逐项记录历史；失败不产生部分变更。
- `POST /api/audit/trends/profiles/comparisons` 新增确认式 `{action:"create-many",expectedStateRevision,confirmed:true,comparisons:[{id,name,leftId,rightId}]}`，一次可创建 1–32 个比较；先检查编号格式、已有/批内重复编号、唯一档案对及总容量，再一次性增加一个状态 revision。任何项目无效或未确认均拒绝整批且不产生部分写入。
- 档案统计的 `anomalyDirection=spike|drop|any` 现在实际交集筛选命中对应方向的档案；可选 `minAnomalies=1..6` 要求至少命中指定数量的相邻日异常对，仅能与 `anomalyDirection` 并用。缺少有效相邻完整日样本的档案不会被当作命中，`any` 合并 spike/drop 计数。
- `GET /api/audit/chain/verify` 默认现场验证持久链全链、全局 head 与保留日志。可改用成对 `fromId`/`throughId` 对指定审计链编号区间进行有界诊断；两编号必须在链内有序存在。区间模式从持久 anchor 重新验证到 `throughId`（报告 `verifiedPrefixEntries`），并核对请求区间的保留日志映射；若上界后还有链记录，`rangeIntegrity=verified` 但总 `integrity=partial`、`globalHeadChecked=false`，不能据此声称全链通过。仅当上界正是链尾，且全局 head、全部保留日志和链容量检查均通过时总状态才是 `verified`。区间内链或保留记录校验失败则为 `invalid`；未知、重复、单侧或非法边界返回 400。
- 导出执行历史 `compare=previous` 新增 `comparison.byFormat` 与 `comparison.daily`：格式汇总按所选格式输出，日切片按相对窗口时长与前窗对齐。任何一侧比较窗口证据不完整时，整体、格式与日切片的差值均为 `null`；JSON、NDJSON metadata 和 CSV metadata 使用相同比较对象。

同步见 `source-sync-api.md`、`sync-queue.md`、`source-failover-v2.md`；导出见 `export-compatibility.md`、`export-compatibility-v2.md`；分发/ETag 见 `subscription-distribution.md`；签名见 `signed-subscriptions.md`；节点去重见 `dedup-policy-v2.md`；告警渠道见 `alert-channels-v2.md`；健康趋势/规则/评分解释见 `health-trends-api.md`、`health-alerts-api.md`、`score-explanations-api.md`；来源预检见 `source-preflight.md`；元数据与审计见 `source-labels-api.md`、`regional-probes-api.md`、`audit-log-api.md`；可选备份段见 `metadata-backup.md`；本人设备会话与登录限流审计见 `device-sessions.md`。错误映射见 `api-errors.md`。
- 管理员可用 `GET /api/rate-limits/alerts/report-groups/permissions` 管理报表组读取授权，并通过 `POST` 提交 `{action:"grant"|"revoke",expectedRevision,groupId,userId}` 授予或撤销普通用户对单一分组的读取权限；目标必须是普通用户，授权变更进入有界审计账本，可通过 `/api/rate-limits/alerts/report-groups/permissions/audit` 过滤、分页或导出。普通用户读取订阅或 `delivery-audit` 时必须提供 `groupId` 并持有该组授权；DO 在同一存储快照校验授权和数据，响应只含该组结果。
- 最大重试次数耗尽时，每个到期订阅的元数据进入有界死信队列，不保存报表正文。管理员可按订阅、分组、状态和时间查询 `/api/rate-limits/alerts/report-subscriptions/dead-letters`，并用 `/dead-letters/audit` 查看处置账本。`POST .../retry`、`POST .../discard` 接受 `{id,expectedRevision,expectedEntryRevision}`，用双版本守卫原子重投实际到期的订阅报告或审计丢弃；成功投递后自动关闭同一失败批次内已实际送达的记录。损坏状态拒绝更新，版本冲突或订阅已变化返回 409。
