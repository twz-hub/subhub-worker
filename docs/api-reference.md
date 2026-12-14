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

- `GET /api/ops/consistency-audit` 有界读取最多 100 个订阅和 5,000 个节点，关联 SLA 观测、订阅节点引用、24 小时测活、备份清单/调度器状态和最多 100 个节点的告警证据。超出库存不会静默截断；告警范围为趋势 API 选出的首批节点。只返回固定问题码、数量、修复说明和固定请求建议，不返回节点/来源标识。快照时间使用应用统一的上海本地时间解析；没有可读时间与没有快照分别报告。建议只读请求可复核数据，恢复演练建议指向合成数据 dry-run，不自动执行修复。
- `POST /api/subs/sla/preview` 接受完整版本 1 候选 SLA 策略，在同一观测快照比较当前默认和候选门槛。按来源仅列出状态、未知原因或固定违约码发生改变的差异，不保存策略或同步来源。
- `GET /api/nodes/pool-plan` 可选 `maxAgeMinutes`（1–43200）筛选超过测活年龄的库存，或配合更大的 `maxStaleMinutes`（不高于 43200）将结果限制在有界陈旧窗口内；`pinned=only|exclude` 只选或排除固定节点。筛选可与优先级及游标组合。缺省筛选保持原有行为；以请求时刻计算年龄边界，恰在下限仍视为新鲜，恰在陈旧上限仍符合。
- `POST /api/backups/restore-preview` 接受 `{ "name": "subhub-auto-20261214.json" }`，只允许选择 `/api/backups` 中的服务端备份名。端点校验备份完整性后，用正式恢复共用的业务规范化和引用合并逻辑报告脱敏影响。缺摘要、显式清空或跳过无效数据均需复核；不读目标库存、不写业务库、不应用可选元数据，亦不保证后续事务可成功。
- `POST /api/backups/restore` 接受 `{ "name": "subhub-auto-20261214.json", "confirmed": true, "expectedSha256": "<contentSha256>" }`，对预览中完全相同的已存快照做二次完整性校验后再恢复；快照变化时拒绝并要求重新预览。使用此端点恢复的哈希须来自 `/api/backups/restore-preview`。原始上传恢复仍使用 `POST /api/restore`。
- `POST /api/backups/refresh` 仅接受 `{ "confirmed": true }`，在写锁内生成或刷新当天滚动快照。每日自动调度频率不变；若当天数据变更需要立即推进恢复点，可由管理员显式调用。相同内容不会写库，校验损坏的既有快照会失败关闭。
- `POST /api/backups/recovery-plan` 保留纯预览。`POST /api/backups/recovery-drill` 创建合成恢复演练，需显式确认后逐步推进；可用稳定 UUID `requestId` 对创建请求幂等去重，同一 ID 配不同计划会拒绝；`GET /api/backups/recovery-drill?id=...` 查询持久化状态/结果。检查、恢复、检查点和回滚均仅操作内存合成目标，不读取备份或修改业务库；最多保留 16 次。
- `POST /api/alerts/dedup/preview` 保留纯预览。定时监控 webhook 发送路径另按告警码执行有状态同码合并、冷却和升级；成功通知启用时必须配置队列文件，否则失败关闭。默认通知仍关闭。
- `POST /api/nodes/pool-fairness` 保留争抢情境模拟。实际同步选源支持 `equal_share`、`weighted_share`、`proportional_demand` 与 `priority_first`；权重优先策略只重排已到期且预算可承受的来源，不绕过同步间隔或写预算。管理员 `POST /api/settings` 的策略变更会记录审计事件。
- `GET /api/export/yaml`、`GET /api/export/singbox` 与 `GET /api/export/links` 可选 `readyOnly=1`，只输出该格式诊断为无损且必需凭证齐全的节点；响应头给出固定原因的排除数量。缺省导出行为不变，不适用于订阅分发路径。
- `GET /api/audit/export` 可选 `expiring=24h` 导出即将在七天保留窗口到期的记录，并与现有筛选组合；仅改变导出选择，不延长保留期。
- `POST /api/ops/consistency-repair` 的 `action: "plan"` 创建限时、加密的 dry-run 计划；确认应用必须提交原计划令牌及 `confirmed: true`。仅移除订阅中指向不存在节点的引用，更新前核对原快照，使用数据写锁和条件写，并记录管理员审计；库存变化或计划过期时必须重新生成计划。
- `POST /api/nodes/failed-cleanup` 的 `action: "plan"` 支持 `minFailStreak`、`minDeadHours`、`maxDeletes`、`includePinned`、`includeManual` 配置并返回有界 dry-run 候选。仅超过失败次数与失效时间阈值、未被订阅引用的 `dead` 节点可列入计划；相同身份组会保留一个稳定节点。`action: "apply"` 必须携带计划 token 和 `confirmed: true`，五分钟内使用写锁、订阅引用摘要与节点快照条件删除；任何变化都要求重新生成计划。返回候选 ID 仅限管理员，计划令牌加密封装快照，不包括节点凭证或指纹。
- `POST /api/retention` 保留 `{policy:{mode:"standard"|"compact"}}` 更新策略；管理员也可提交 `{action:"plan"}` 获取有界 dry-run 摘要和有效期内 digest，再用 `{action:"apply",confirmed:true,digest}` 执行，或用 `{action:"rollback",confirmed:true,digest}` 在 24 小时内回滚最近一次执行。计划最多扫描 50 个节点，回滚快照上限 96 KiB；响应不包含历史正文。调度器也会先持久化并审计计划，再于下一次 alarm 条件执行；并发数据变化会阻止整个批次提交。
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
| GET | /api/backups/recovery-drill | admin | 查询恢复演练状态 |
| POST | /api/backups/recovery-drill | admin | 创建、确认或推进合成恢复演练 |
| POST | /api/backups/restore-preview | admin | 校验已存备份并预检业务恢复影响 |
| POST | /api/backups/restore | admin | 按预览快照哈希确认并恢复已存备份 |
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
| GET | /api/config/compare | admin | 比较非密钥配置快照策略 |
| GET | /api/subs/conflicts/preview | admin | 来源共享归属及同步字段策略只读预览 |
| GET | /api/health/report | admin | 有界脱敏健康报告 JSON 或文本 |
| GET | /api/subs/anomalies | admin | 保留同步观测的异常检测 |
| GET | /api/nodes/history/replay | admin | 有界测活历史时间点回放 |
| GET | /api/rate-limits | admin | 限流类别使用量及公平保留容量 |
| GET | /api/subs/quality | admin | 来源同步质量预测，有界脱敏 |
| GET | /api/nodes/dedup-preview | admin | 库存身份重复与端点冲突只读预览 |
| GET | /api/nodes/dedup-plan-v2 | admin | 跨来源去重字段冲突只读计划 |
| GET | /api/export/compatibility | admin | 有界导出格式字段兼容预览与无损格式分配 |
| GET | /api/distribution/template | admin | 查询声明式导出模板 |
| POST | /api/distribution/template | admin | 更新声明式导出模板 |
| GET | /api/config/history | admin | 非密钥策略版本摘要 |
| POST | /api/config/rollback | admin | 乐观版本校验回滚策略 |
| GET | /api/usage | admin | 应用观测的有界每日用量 |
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
| GET | /api/security/summary | admin | 安全汇总 |
| POST | /api/security/revoke-sessions | admin | 撤销账号会话 |
| GET | /api/summary | admin | 库存/流量/运行汇总 |
| GET | /api/runtime | admin | 用量与调度状态 |
| GET | /api/version | admin | API 当前版本与兼容前缀 |
| GET | /api/protocols/matrix | admin | 实际协议转换兼容矩阵 |
| GET | /api/health/budget | admin | 测活排队及执行保守预算模型 |
| GET | /api/audit | admin | 有界脱敏审计记录 |
| GET | /api/audit/chain/verify | admin | 现场校验持久化审计链与保留记录的一致性 |
| GET | /api/audit/export | admin | JSON/NDJSON 保留审计导出 |
| GET | /api/nodes | admin | 面板节点投影 |
| GET | /api/nodes/full | admin | 完整节点详情，含敏感连接字段 |
| GET | /api/nodes/link | admin | 单节点分享链接 |
| GET | /api/countries | admin | 国家统计 |
| POST | /api/nodes/preview-import | admin | 预览解析/重复项 |
| POST | /api/nodes/import | admin | 导入正文或受开关保护的来源 |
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
| POST | /api/health/scores/snapshot | admin | 显式保存 DO 评分快照 |
| GET | /api/health/alerts | admin | 按需规则评估，可能消费 DO 抑制窗口 |
| POST | /api/health/alerts/preview | admin | 候选健康告警策略只读预览，不消费事件抑制状态 |
| GET | /api/health/regional | admin | 管理员报告的多地区结果聚合 |
| POST | /api/health/regional | admin | 手动提交结果，不启动探针 |
| GET | /api/analytics/health | admin | 面板健康分析 |
| GET | /api/subs | admin | 来源列表 |
| GET | /api/subs/status | admin | 来源同步观测 |
| GET | /api/subs/governance | admin | 来源质量等级、自动暂停及恢复状态 |
| POST | /api/subs/governance | admin | 预览重复来源并确认合并 |
| GET | /api/subs/labels | admin | 来源分组/标签 |
| POST | /api/subs/labels | admin | 更新 DO 来源元数据 |
| POST | /api/subs/preflight | admin | 手动正文预检 |
| POST | /api/subs/sync | admin | 正文/受开关保护的远程同步 |
| GET | /api/subs/sync/staged | admin | 分片正文同步状态 |
| POST | /api/subs/sync/staged | admin | 创建分片正文同步任务 |
| POST | /api/subs/sync/staged/cancel | admin | 取消分片正文同步 |
| POST | /api/subs/update | admin | 更新来源名称/URL |
| POST | /api/subs/delete | admin | 删除来源 |
| GET | /api/subs/tools | admin | 来源分组工具投影 |
| GET | /api/subs/export | admin | 来源筛选导出 |
| POST | /api/subscriptions/signed-link | admin | 签发可选到期包装 |
| POST | /api/subscriptions/signed-link/revoke | admin | 撤销包装 nonce |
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
| GET | /api/backups | admin | 自动备份元数据 |
| GET | /api/backups/download | admin | 完整性校验后下载 |
| POST | /api/backups/delete | admin | 删除自动备份 |
| GET | /api/clash/status | admin | 受出站开关保护的控制器状态 |
| POST | /api/clash/sync | admin | 受出站开关保护的延迟同步 |
| POST | /api/sample/load | admin | 加载合成示例 |

## 路由表外的入口

`GET /healthz` 在 Worker 层处理，无面板登录且不访问 D1/DO。`GET /sub/<token>` 是 bearer 授权入口，不依赖面板 Cookie；个人密钥必须仍被批准且账号角色为普通用户。签名参数存在时还须验签、未过期且 DO nonce 有效。删掉签名参数仍可使用兼容的 bearer URL；彻底撤销要停用或轮换原密钥。非 GET 订阅请求为 405。

不存在的 API 路径返回 404，已知路径错误方法返回 405。未知路径在鉴权前识别，不能依赖 401 判断接口是否存在。出站策略仍关闭；本文不执行迁移、部署或启用远程抓取。

## 专项契约

同步见 `source-sync-api.md`、`sync-queue.md`、`source-failover-v2.md`；导出见 `export-compatibility.md`、`export-compatibility-v2.md`；分发/ETag 见 `subscription-distribution.md`；签名见 `signed-subscriptions.md`；节点去重见 `dedup-policy-v2.md`；告警渠道见 `alert-channels-v2.md`；健康趋势/规则/评分解释见 `health-trends-api.md`、`health-alerts-api.md`、`score-explanations-api.md`；来源预检见 `source-preflight.md`；元数据与审计见 `source-labels-api.md`、`regional-probes-api.md`、`audit-log-api.md`；可选备份段见 `metadata-backup.md`；本人设备会话与登录限流审计见 `device-sessions.md`。错误映射见 `api-errors.md`。
