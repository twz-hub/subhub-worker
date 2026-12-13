# SubHub Worker

2026-12-06 登录界面修复已发布，发布与回滚依据见 [本次验收报告](verification-20261206-auth-viewport.md) 和 [源码归档记录](releases/20261206-auth-viewport.json)。后续本地保障工具的提交不代表 Worker 再次发布；实际线上状态以远端查询与对应发布记录为准。

WZ PROXY 订阅管家的 Cloudflare 版本。前端、登录、节点解析、订阅同步、测活、备份和导出全部运行在 Cloudflare。浏览器关闭、电脑关机后，已配置的云端任务仍可继续；不需要服务器、容器或本地常驻程序。原 Python/Go 项目独立保留。

当前源码配置暂时关闭**管理员订阅链接导入**：云端出站边界完成 DNS 重绑定验收前，先在本地获取订阅正文，再粘贴到面板。「粘贴配置」和节点导出仍可用；普通用户仍通过站内申请、管理员审核后获取个人分发订阅。

本版本按 **Cloudflare Workers Free** 设计，不要求开通 Workers Paid。免费额度有上限：节点多时会降低后台频率、分批或跨日继续，并在达到应用预算时暂停耗费额度的操作。不能保证任意节点量、任意访问量都在免费额度内。当前应用仍保留 **5,000 个节点**的库存保护上限，这不是 Cloudflare 的通用节点限制。

## 云端结构

```text
访问者 / 订阅客户端
  ├─ 静态前端 → 轻量 Worker → Cloudflare Workers Static Assets
  └─ API / 订阅下载 → 轻量 Worker → 一个 SQLite Durable Object
                                     ├─ 登录、解析、恢复、导出
                                     ├─ 持久化 Alarm 后台调度
                                     └─ D1：业务数据、任务进度、备份
```

- **Worker** 处理路由、转发和统一响应头。普通 Free Worker 的 10 ms CPU 限额不承担整库解析或密码哈希。
- **SQLite Durable Object** 承担业务计算。官方默认单次 CPU 限额为 30 秒，包含 HTTP 和 Alarm 调用；不通过提高 `limits.cpu_ms` 申请付费计算。配置中的类为 `SubHubCoordinator`、绑定为 `COORDINATOR`，对象名称固定，不按访问者或订阅密钥创建新对象。
- **D1** 保存节点、订阅源、订阅密钥、设置、用户、备份和测活任务。Durable Object 存储调度进度与用量状态，进程重启后从持久状态继续。
- **Alarm** 自动唤醒并完成一个后台步骤，再安排下次运行。每小时 Cron 仅作为唤醒检查，不执行重计算；浏览器不负责推进后台任务。
- 所有路径先经过 Worker，静态正文仍由 Static Assets 提供；统一补充 HTTPS 的 HSTS 与 HTML 的 UTF-8 声明。`static/_headers` 保留静态缓存与安全响应头。静态访问也会调用 Worker，评估流量时应计入动态请求预算。API 和带密钥的订阅下载不使用公开 CDN 缓存。

静态响应同时设置 `Cache-Control: public, max-age=0, must-revalidate, no-transform`，保留重新验证缓存的行为，并阻止 Cloudflare 自动注入会被严格 CSP 拦截的统计与 JavaScript 检测脚本。此设置仅用于静态资源，API 仍使用 `no-store, private`。这些页面不产生自动注入的 Web Analytics 数据；它不代表关闭 Cloudflare 的全部挑战或防护。

不要把 DO 配置改成旧的 KV 存储后端；Free 仅支持 SQLite 后端。不要删除或随意改名已部署的 DO 类、Worker 或对象名称，以免丢失原有调度与用量状态。

## 订阅导入与出站策略

1. 在自己的设备上用订阅客户端或浏览器读取供应商订阅，取得 Clash YAML、Base64 正文或节点分享链接列表；仅复制供应商 URL 不能作为粘贴正文导入。
2. 登录面板的「导入 → 粘贴配置」，粘贴正文，检查预览的成功、跳过、新增和重复数，再确认导入。
3. 从「订阅」导出配置。面板默认的手动导入仍按独立批次保存；需要更新时重新获取正文并导入。管理员 API 还支持将手动正文绑定到订阅来源，并显式传入供应商的流量头，见下节。

### 手动正文同步与增量写入

远程 HTTP 关闭时，管理员可通过已有登录会话调用 `POST /api/nodes/import`，传入 `{"mode":"text","value":"节点正文","source_url":"https://provider.example.invalid/feed","name":"来源名称","subscription_userinfo":"upload=20; download=30; total=1000; expire=1893456000"}`。`source_url` 只作为来源标识保存，不发起抓取；流量头应从本地获取供应商响应时复制。省略 `source_url` 时仍为普通独立批次导入，流量头不会建立独立来源记录。面板暂未提供这些可选字段。

之后调用 `POST /api/subs/sync`，传入 `{"id":"来源编号","value":"新正文","subscription_userinfo":"upload=20; download=30; total=1000"}`，即使远程抓取关闭也可同步。省略 `value` 才使用远程抓取路径，仍受部署开关与出站安全策略限制。两种同步共用正文 SHA-256 与增量计划：正文完全一致时返回 `unchanged: true`，跳过解析与全部 D1 写入；正文改变时只插入新增节点、删除不再被其他来源引用的来源节点，并更新有变化的来源节点名称和一行来源元数据，保留健康记录、分组、置顶与禁用状态。部分解析失败时整次取消。

为严格保证正文未变时零 D1 写入，即使流量头变化，也保留上次保存的流量与成功同步时间；因此这些值表示上次正文变化时的快照。后台尝试时间保存在 Durable Object 调度状态，避免无变化来源占住其他来源的同步轮次。远程抓取关闭时后台仍跳过抓取。零 D1 写入依赖正式 Worker 的固定单实例 DO 串行执行；直接调用应用函数的非 DO 环境仍保留 D1 租约保护。流量保存 `upload`、`download`、`total` 与可选 `expire`，剩余字节可按 `max(0, total-upload-download)` 计算；无效流量头不覆盖旧值。

升级源码需先审核并在发布流程中应用新增的 `0004_subscription_content_hash.sql`（本轮仅提交迁移文件，不执行迁移）。旧来源首次同步会计算并保存哈希；恢复备份后哈希重新建立，避免节点合并或人工删除后错误跳过同步。

绑定来源的首次导入也要求正文完整解析成功，防止将不完整节点列表保存为可信哈希；预览仍展示完整错误列表。普通独立批次粘贴导入继续保留部分成功的行为。

管理员可在「导入 → 订阅链接」输入公开 HTTP/HTTPS 订阅地址，检查预览后确认导入并建立订阅源；当前源码配置暂时关闭此功能，直至公网出站边界通过云端 DNS 重绑定验收。粘贴正文导入仍可用。

`wrangler.jsonc` 的部署变量 `REMOTE_HTTP_ENABLED` 当前显式为字符串 `"false"`，暂时关闭远程订阅 URL 抓取、同步和 Clash HTTP 调用。变量省略或不是精确字符串 `"true"` 时，应用关闭远程 HTTP；部署预检会拒绝未知配置值。面板、请求参数、D1 设置和备份恢复都不能改变这个部署策略。

关闭时，订阅 URL 导入与预览、已保存来源的手动/自动同步、Clash 状态检查与延迟同步均在 DNS 查询前被拒绝；调度器跳过订阅同步与 Clash 阶段，不反复记录请求失败。旧来源和相关设置保留，恢复备份不会重新开启这些操作。该策略只限制用户指定目标的远程 HTTP；TCP 测活仍会查询固定 DoH 服务并连接已验证的公网数字 IP，不是完全离线模式。

`public-fetch` 的连接级 DNS 重绑定边界尚未完成验收，因此运行时和部署门禁都会拒绝该模式；将开关改为 `true` 也不能启用它。当前保持远程 HTTP 关闭；重新开启前必须完成隔离云端 DNS 重绑定与目标连接证据验收。详见 [outbound-security.md](outbound-security.md)。

## Free 用量控制

### 自动测活

云端 TCP 测活每批最多 3 个节点，任务与已完成进度保存在 D1。调度会结合实际节点数调整间隔：

```text
有效间隔（分钟）=
  max(用户设置的间隔, 10, ceil((16 × 节点数 + 64) × 1440 / 20000))
```

用户把自动测活间隔设为 `0` 时关闭自动排队。上式是本应用的保守估计，不是 Cloudflare 的计费公式。节点多时有效间隔可能超过一天；正在运行的大任务也可能跨日完成。

- 每日测活估算预算为 **20,000 次 D1 行写入**，手动和自动测活共用。排队和分批推进都消耗预算；不足时保留任务，等下一个 UTC 日继续。
- 启用远程 HTTP 并设置自动同步周期后，订阅自动同步和 Clash 自动同步的实际间隔至少为 60 分钟，多个到期任务轮流处理；关闭远程 HTTP 时跳过这两个阶段。
- 后台一次只处理一种任务，网络失败按 1–60 分钟退避；遇到用量限制则等额度重置，避免持续重试。
- D1 测活索引覆盖 `(job_id, done, node_id)`，避免后期批次重复扫描已完成的整个任务。
- 状态和节点列表的内部缓存最长可达 5 分钟；手动数据变更会使相关缓存失效，后台测活结果可能延后显示，任务进度单独读取。会话校验和订阅密钥校验仍在每次访问时执行。

### 应用预算与平台额度

应用根据 D1 返回的 `meta.rows_read` / `meta.rows_written` 记录其观察到的用量，使用每日 **4,000,000 行读 / 45,000 行写**的应用软预算，为登录、维护和其他操作预留余量。测活的 20,000 次估算写入另作任务调度依据，二者不是同一个计数器。

软预算并不等于 Cloudflare 账号的剩余额度：其他 Worker、控制台、Wrangler、迁移或统计尚未落盘前的中断都可能产生本应用没有观察到的用量。一次操作也可能跨过预算阈值。以 Cloudflare 控制台的实际用量为准；达到平台硬限额后，相关服务会报错，应用只能等待重置或清理存储。

截至 2026-11-19，官方 Free 限额包括：

| 资源 | Free 限额 |
| --- | --- |
| 普通 Worker 动态请求 | 100,000 次 / 日 |
| Durable Object 请求 | 100,000 次 / 日，HTTP、RPC 与 Alarm 均计入 |
| Durable Object 活跃时长 | 13,000 GB-s / 日，包含等待网络的活跃时间 |
| D1 行读 / 行写 | 5,000,000 / 100,000 行 / 日 |
| D1 存储 | 单库 500 MB，账号合计 5 GB |
| SQLite DO 行读 / 行写 | 5,000,000 / 100,000 行 / 日 |
| SQLite DO 总存储 | 5 GB |
| 内存 | 128 MB，DO 不会提高内存上限 |

Cloudflare 平台日额度在 **00:00 UTC（北京时间 08:00）**重置；本应用的观测计数也在 UTC 换日时清零。应用软预算触发的后台任务暂停为避免重置边界竞态，会多等待一分钟，于 **00:01 UTC（北京时间 08:01）**后恢复。平台额度与应用预算保护不是同一计数器或同一恢复时刻；设置页的「预算保护恢复」表示暂停任务的恢复时间，不是观测计数的换日时间。D1 的索引写入、删除也可能增加行写量；自动备份占 D1 容量。免费额度还可能由账号内其他项目共享。不要为了本项目启用付费套餐或付费资源。

## 功能与兼容性

新增[订阅源故障转移建议](docs/source-failover-v2.md)、[跨来源节点去重计划](docs/dedup-policy-v2.md)、[导出兼容性诊断](docs/export-compatibility-v2.md)和[告警渠道路由预览](docs/alert-channels-v2.md)。故障转移、去重和告警仅提供有界预览，不自动切源、改节点或投递；告警策略默认关闭。

新增基于保留观测的[订阅健康风险展望](docs/source-health-forecast.md)、管理员可查看的[节点池批次规划预览](docs/node-pool-optimizer.md)、从路由权限契约生成的 [OpenAPI 3.1 文档](docs/api-doc-generation.md)，以及只生成保留建议的[离线异地备份策略规划器](docs/offsite-backup-policy.md)。节点池预览尚未改变持久测活调度顺序；异地策略不上传、不删除，要求操作者独立验证归档。

后端新增[订阅源 SLA 报告](docs/source-sla.md)、默认关闭且只做投影的[节点标签规则](docs/node-tag-rules.md)、[导出增量清单](docs/export-incremental.md)、默认关闭的[审计告警](docs/audit-alerts.md)和[配置快照对比](docs/config-snapshot-diff.md)。SLA 基于保留累计观测，不是可用性承诺；增量清单需要读取现有库存，不能替代完整订阅正文。均不自动改节点数据或发起网络探测。

新增管理员[订阅异常检测](docs/subscription-anomalies.md)、[节点历史时间点回放](docs/node-history-replay.md)、[同步冲突策略预览](docs/sync-conflicts.md)与 [JSON/文本健康报告](docs/health-report.md)。这些接口只使用已有观测，不触发远程探测；[限流二期](docs/api-rate-limits.md)为重型和写入请求保留部分低用量账户容量。离线[备份加密工具](docs/backup-recovery.md)支持不落明文的 `verify` 与 `rekey`，保持旧归档兼容；本轮源码提交不代表部署。

管理员新增后端契约：来源[质量预测](docs/source-quality-prediction.md)、库存[去重预览](docs/dedup-preview.md)、默认关闭的[声明式导出模板](docs/export-templates.md)、非密钥策略[版本回滚](docs/config-history.md)和[每日观测用量](docs/usage-rollup.md)。去重只返回预览，预测不自动停用来源；策略和有界统计保存在 DO，不增加业务 D1 写入。监控支持显式启用的[本地 Webhook 重试队列](docs/webhook-retry-queue.md)，通知仍默认关闭，不改变 Worker 出站开关。

- 管理面板必须登录。首次部署使用初始化令牌创建管理员；登录密码以 100,000 轮 PBKDF2-HMAC-SHA-256 保存，最少 12 个字符；无需在浏览器中降低哈希强度。
- 支持管理员与普通用户。普通用户有「个人总览、我的订阅、线路状态、连接工具、账户中心」五个入口；自行注册并在「我的订阅」提交申请，管理员批准后才能获取个人 Clash、sing-box 或 Base64 订阅链接。
- 注册仅创建普通账号，不能自行选择管理员角色或直接开通订阅。用户名为 2–32 位字母、数字、下划线或连字符，密码为 12–256 位；同一来源 IP 每 5 分钟最多处理 30 次注册尝试，总账号上限 500。注册成功、重名或容量已满均返回相同的 202 通用响应，不自动登录；用户随后使用所填凭据登录。旧的 24 小时注册限制记录不再参与判断。
- 登录同时受每个 IP 100 次 / 5 分钟和每个 IP + 用户名 10 次 / 5 分钟的限制。较低的账号与来源限制不会阻断同出口其它账号；达到较高的 IP 总量上限仍会限制该出口。被拒绝的请求不延长窗口，429 提供剩余秒数和 `Retry-After`。同一账号与来源达到上限后，即使密码正确也需等该短窗口结束，以保留暴力破解保护。
- 所有格式有效的登录请求还共享全站 60 次 / 60 秒预算，成功登录不会返还该预算，未知用户名同样计数，避免利用配额判断用户名是否存在。认证类请求在执行和排队中合计最多 4 个，超出返回 429；这些保护限制哈希和排队开销，流量集中时也会短暂限制正常登录，既有会话与订阅下载不消耗登录预算。
- 登录后点击顶部盾牌进入本人账户安全，可验证当前密码后修改密码，或退出所有会话；两者均使当前设备及其它设备重新登录。暂不提供逐设备会话列表。忘记密码由管理员核验身份后重置，登录页明确说明此流程；站点未配置邮件或短信找回通道。
- 前端采用 hash 路由；未知路径和缺失资源返回 404，不回退为首页。HTTPS 响应使用 `Strict-Transport-Security: max-age=31536000`，不扩大到子域或预加载；最低 TLS 版本需另在 Cloudflare 边缘设置，修改应用不能改变 TLS 握手策略。
- 个人总览展示本人账号、申请与审核状态，以及开通后的发布线路、测活和地区汇总。未开通或停用的账号不返回线路信息；不会把供应商流量或系统额度当作个人用量。
- 已开通用户可在「线路状态」搜索、按地区和检测状态筛选、按名称或延迟排序、分页查看发布线路。目录与订阅共同遵守禁用和排除失效线路的设置；仅返回线路编号、名称、协议、地区、检测状态、延迟和检测时间，不返回服务器、端口、连接参数、供应商来源或管理设置。TCP 测活结果来自服务端，不代表用户设备的实际代理速度。
- 每个普通账号可在当前浏览器收藏最多 100 条线路，收藏筛选先作用于完整发布目录再分页；本机仅保存账号范围内的线路编号。清空收藏需要确认，禁用本地存储时会提示收藏仅在当前页面有效。同一浏览器中的本地收藏不提供加密隔离，管理员删除或停止发布的线路会自动从结果中消失。
- 「连接工具」使用真实导出器检查格式兼容性，展示可发布、可导出、跳过与分组数量，再复制个人链接或下载配置。格式切换、权限失效或请求失败会撤销旧的下载状态；不会保存错误页充当配置。普通用户可主动重置自己的订阅链接，旧地址立即失效，所有客户端需更新为新地址；并发重置只允许当前链接成功替换一次。
- 普通用户无法访问完整节点库存、供应商来源、管理密钥或后台配置。批准后订阅使用管理员维护的公共节点库存，不是按用户分开的节点库。「账户中心」查看本人注册资料并进入修改密码或退出全部会话操作。
- 管理员可批准、拒绝申请或停用已开通的订阅。拒绝或停用后可重新申请，重新开通会生成新链接；停用和删除账号立即使原链接失效，已缓存的导出也会先检查权限。已经下载到客户端的配置不会被远程删除。
- 个人订阅授权和密钥不进入业务备份，恢复节点备份不会覆盖现有用户和审批状态。管理员原有 `sk-` 订阅密钥仍可使用；个人订阅使用独立 `uk-` 密钥。
- 设置页展示后台最近执行阶段、脱敏异常、下次测活调度、应用预算 80% 预警、剩余巡检预算和保护恢复倒计时；这些数值不是账号总用量或可用额度保证。
- 总览新增节点健康分析：7、14、30 天测活趋势、检测存活率、延迟分位数、地区与失效原因汇总及高延迟节点；只读取节点公开元数据与有限测活历史，不输出连接参数或指纹。趋势历史受每节点最多保留 40 条记录的限制。
- 设置新增账户安全摘要和会话撤销：显示账号与密码哈希格式计数；安全摘要接口不返回 IP、用户名或凭据，撤销目标从既有管理员账号列表选择。管理员可撤销其它账号的全部现有会话，不能误撤销自己的当前会话。
- 节点管理支持批量分组、清除分组、启用和禁用；只修改确认时选中的节点，最多 5,000 个，启用会清零连续失效次数。普通用户不能调用这些管理接口。
- 节点管理可为每个管理员账号保存最多 20 个本机筛选视图，包含状态、地区/分组和排序；保存内容按账号 ID 留在当前浏览器，不包含搜索关键词或节点配置。退出及失去管理权限时清空界面。旧版所有账号共用的视图没有可信归属，升级后清除并需重新保存；同一浏览器配置中的本地存储不提供加密隔离。
- 订阅来源列表可单独导出某来源关联的 Clash / Mihomo、sing-box 或 Base64 配置；只包含该来源实际关联节点，不返回或导出供应商 URL。
- 来源列表与配置导出绑定当前账号、权限与会话；退出、账号变化或权限失效时取消并清空旧请求，迟到响应不能重新显示来源或触发旧配置下载。
- 客户端订阅默认按**订阅来源 / 导入批次**分组，手动设置的分组优先。每次粘贴导入的新节点保存独立批次，可在确认时命名；留空按北京时间与批次标识生成名称。重复节点保留原有归属，已有订阅源共享的节点会出现在各自来源组中。来源已移除或没有批次记录的旧节点归入历史组，不猜测原始批次。备份与恢复保留新增批次标识。
- 在「订阅生成」选择客户端格式后，预览、下载及密钥订阅地址保持一致。Clash / Mihomo 的 YAML 与 sing-box 的 JSON 包含来源/批次选择组，多节点组带 Auto；sing-box 会移除无法转换的节点、空来源组和不足两个节点的 Auto。Base64 与分享链接只包含节点，不携带客户端分组；需要分组时应将完整配置导入支持该格式的客户端，客户端展示仍取决于其配置导入方式。
- 结构配置最多包含 20,000 条分组节点引用；同一节点出现在多个来源中分别计数，超限会明确报错，可减少重叠来源或用自定义分组合并。此保护用于限制导出内存，不保证所有极端节点参数都能成功导出。
- 导出选项按用户操作顺序保存；若最后一次保存失败，恢复到服务器最后确认的值。
- 手动导入即使全部解析失败，也能预览完整错误列表；没有有效节点时不能确认导入。登录状态变化会取消旧预览，旧请求不会清空新输入或解锁新会话的导入按钮。
- 分享链接支持 TCP、WebSocket、gRPC、H2、HTTP 和 VLESS XHTTP 传输。XHTTP 的 `path`、`host`、`mode` 与 JSON 对象 `extra` 保存为 `xhttp-opts`，可往返导出；未设置路径和模式时使用 `/` 与 `auto`。重复参数、无效模式或非对象 `extra` 会明确报错；其它协议的 XHTTP 分享链接仍需使用完整 Clash YAML。
- Hysteria2 / HY2 分享链接支持 `pinSHA256`：接受 64 位十六进制或冒号分隔指纹，归一化保存为 Clash `fingerprint`，分享链接导出时恢复为 `pinSHA256`，不会丢弃证书固定要求。空值、重复或无效指纹会拒绝导入；sing-box 无等价映射时跳过该节点。旧版本已经丢失的指纹无法从库存恢复，需要核对原始配置后重新导入。
- 节点的 `tls`、`skip-cert-verify` 和 ECH `enable` 开关只接受布尔值（或未设置），不会把字符串 `"false"` 当作开启。旧库存含错误类型时，结构导出会明确报错，需要修正相关节点后重新导入。
- 远程订阅及普通 API 请求体上限 **8 MiB**；登录、注册、初始化、账号创建与口令/会话操作使用 **8 KiB / 5 秒**小请求体限制。管理员备份恢复、手动备份和自动备份的紧凑 JSON 上限统一为 **32 MiB**。恢复 JSON 在解析前验证结构：嵌套不超过 32 层，单对象最多 512 个属性、单数组最多 5,000 项，不同属性名最多 2,048 个、每名最多 256 字符；备份最多 250,000 个对象/数组、2,500,000 个键和值，普通 API 使用更小的总量限制。备份顶层仅接受 `version`、`exported`、`exported_at`、`nodes`、`tokens`、`subs`、`settings`，拒绝未知或重复字段。仍需满足节点数、单行大小和 128 MB 运行内存等限制，上限不是所有极端内容都一定成功的保证。
- 订阅同步只要出现解析错误就整次取消，保留旧节点和关联，避免把无法解析的记录当成下架节点删除。
- 远程 HTTP 当前关闭，避免在云端 DNS 重绑定边界未验收时接受任意主机名。恢复开启前须完成独立出站验收，不能只凭配置标志或一次失败通过验收。
- 节点指纹升级会在数据写锁下迁移存量，保留配置与订阅关联；等价重复记录的合并摘要存入内部设置。过去已被旧实现丢弃的配置需要重新导入或同步来源。
- 恢复旧版备份中的等价节点时，优先保留手动归属，合并置顶和禁用标记，分别保留最新健康与 Clash 观测以及最近 40 条去重历史；订阅引用统一映射到保留节点。没有对应订阅的未知来源仍归为恢复节点，避免之后的来源同步误删。
- Clash YAML 保留支持的节点参数；sing-box JSON 会保留支持字段范围内的 AnyTLS（包括 ECH 配置），并跳过目标格式不支持的类型和传输，例如 SSR、Snell、VLESS xhttp 和启用 TLS 的 SOCKS5。分享链接支持已映射的 VLESS XHTTP 参数；带 ECH 的 AnyTLS 或无法表达的扩展字段仍跳过，Clash YAML 保留原字段。打包预览会显示各格式的未转换数量。
- VMess 分享链接保留 SNI 别名；含证书校验例外、客户端指纹、冲突 SNI 或无法表达的 WebSocket 扩展参数时跳过该链接转换，避免生成丢参数的链接。Clash YAML 仍可保留这些合法参数。
- TCP 检测只判断 Cloudflare 到公网 TCP 端点能否建立连接，不代表节点协议认证成功或真实代理质量。Hysteria、Hysteria2、TUIC 使用 UDP，显示为跳过；不因 TCP 检测失败自动禁用。
- 本机、私网和平台限制的 TCP 端点无法在云端测活。Clash 延迟同步只连接公网 HTTPS external-controller，不能访问电脑上的 `127.0.0.1`。
- 示例节点使用无效域名，只用于展示。验收可以全程使用合成数据，不必提前上传真实节点。

## 本地开发和隔离验收

需要 Node.js 22.12+。在 PowerShell 中运行：

```powershell
cd D:\节点\subhub-worker
npm ci
npx wrangler d1 migrations apply DB --local
```

创建被 `.gitignore` 忽略的 `.dev.vars`：

```dotenv
SESSION_SECRET=独立生成的至少32位随机值
SETUP_TOKEN=另一个至少32位随机值
```

可分别运行以下命令生成两个值；不要把输出贴到聊天、代码或日志中：

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

启动 `npm run dev`，访问 `http://127.0.0.1:8797`，使用本地初始化令牌创建管理员。本地 Wrangler 状态不会自动读取或上传 Python/Go 的数据库。

独立测试必须给迁移和服务指定相同的新状态目录，同时避开现有服务端口：

```powershell
npx wrangler d1 migrations apply DB --local --persist-to .wrangler/free-qa
npm run dev -- --port 8798 --persist-to .wrangler/free-qa
```

给 QA 配置单独设置随机 secrets，不复用生产数据或凭据。项目的 HTTP 回归脚本会导入、恢复和清理合成数据，必须只对它认可的独立 QA 配置执行。不要对日常预览或生产实例运行此脚本。

测试分别覆盖开关关闭时零次 DNS/HTTP 请求，以及开启时 URL 预览、确认导入、来源同步和权限限制。自动化测试使用模拟网络与合成数据；端到端验收使用独立合成订阅源，不探测真实内网或使用真实代理凭据。发布预检在冻结的隔离源码副本运行；本地 QA 使用独立配置与合成 secrets，不连接生产数据库。

```powershell
npm test
npm run check
node --check static/app.js
npx wrangler deploy --dry-run
```

单元测试、Wrangler 本地运行和 `--dry-run` 不等于已部署或已证明云端账号额度。实际发布状态以部署结果为准；本轮验收记录单独保存在项目报告中。

### 可重复的发布保障

```powershell
npm run verify
npm run verify:isolated
npm run test:auth-viewport
npm run test:user-workspace
npm run test:recovery
npm run monitor:public -- --url https://proxy.tangwz.cn --assets-from ./static
npm run release:record -- check --record releases/20261206-auth-viewport.json
```

- `verify` 运行类型检查、全部 Node 测试和前端/运维脚本语法检查；GitHub workflow 在推送、PR 或手动触发时运行这些检查及生产依赖审计，不执行部署。
- `verify:isolated` 用当前源码、新目录、合成部署标识与合成 secrets 执行完整 `deploy:check`，不读取原工作树的生产 secrets，保留审计和 Wrangler dry-run。详见 [隔离验证](docs/local-verification.md)。
- `test:auth-viewport` 需要本机 ego-browser，会自行创建隔离 Worker 与测试库，运行 60 组布局和真实登录/注册/主题交互，随后停止预览。详见 [浏览器回归](docs/auth-viewport-regression.md)。
- `test:user-workspace` 同样使用 ego-browser，创建独立 Worker、D1 和合成账号/线路，验收用户申请、审批、筛选、分页、收藏、三个格式的真实下载、链接重置、权限撤销与 40 组页面布局，随后停止预览。`npm run dev:user-preview` 可启动有合成数据的本地演示；停止命令及数据边界见 [用户工作区](docs/user-workspace.md)。
- `test:recovery` 使用合成业务备份和内存 SQLite 验证加密、解密与真实恢复路径；本地归档工具支持显式文件输入。详见 [库外备份与恢复](docs/backup-recovery.md)。
- `monitor:public` 是匿名只读的一次性完整探针，返回状态、安全头和可选资源哈希。`npm run monitor:scheduled -- --url https://sub.example.invalid` 默认只调用零 D1/DO 访问的 `/healthz`；可由外部 cron 单次执行，或添加 `--runs 0 --interval-seconds 900 --format text` 持续运行。可选管理员会话读取节点存活率、应用观测额度和备份状态，webhook 默认关闭；本轮未安装生产调度或通知地址。详见 [探针说明](docs/monitoring.md)。
- `release:record` 将指定 Git 提交的白名单源码哈希与人工提供的 Worker 发布标识对应，独立校验历史提交；工具本身不查询远端。详见 [发布归档](docs/release-records.md)。

## Cloudflare Free 部署方案

需要 Cloudflare 账号；无需 Pages 项目、VPS、R2、Queues 或付费套餐。以下命令会创建或更新远端资源，执行前确认 Worker 名称与 D1 目标属于本项目。

### 部署前的本地准备

以下命令用于重跑本地检查，不需要先导入节点：

```powershell
cd D:\节点\subhub-worker
npm run secrets:init:production
npm run deploy:check
```

`secrets:init:production` 仅在文件不存在时生成 `.dev.vars.production`，随机创建独立的 `SESSION_SECRET` 和 `SETUP_TOKEN`，不会在终端显示密钥，也不会覆盖已有文件。`.gitignore` 含有 `.dev.vars.*` 忽略规则。`deploy:check` 会运行类型检查、自动化测试、生产依赖审计、前端和回归脚本语法检查，以及 Wrangler dry-run；不会迁移远端 D1 或发布 Worker。

本仓库的 `wrangler.jsonc` 已填写专用 D1 `subhub` 的 ID；源码配置不能证明当前账号的远端数据库、迁移或登录状态。已有实例沿用专用资源，核对后再操作；新账号或新项目才需要执行下一节的 D1 创建步骤。`npm run deploy:preflight` 可单独快速检查配置。部署命令 `npm run deploy` 只接受 Git 仓库根目录的干净提交快照，并在远端检查后、上传前再次确认提交未变；任何未提交或未跟踪改动都会停止发布。它还会校验 `migrations/checksums.json` 中的迁移 SQL SHA-256 基线，再用只读查询核对远端 D1 迁移记录；迁移内容漂移、缺少发布包迁移、网络失败或记录无法确认时均停止发布。`migrations_dir` 必须是仓库内非符号链接目录；为保证清单覆盖 Wrangler 实际会执行的 SQL，暂不接受 `migrations_pattern`。目标账号固定为 `wrangler.jsonc` 的 `account_id`，并拒绝 Wrangler API 环境、Cloudflare 合规区域及 API 地址覆写。也可运行 `npm run deploy:schema` 单独核对迁移。两种检查都不会自动迁移远端 D1。新增迁移时应先审核 SQL，再同步更新校验清单；已发布迁移文件不得原地修改。若当前 PowerShell 进程设置了同名的 `SESSION_SECRET` 或 `SETUP_TOKEN` 环境变量，预检会停止，避免 Wrangler 用进程变量覆盖文件值。

部署源码冻结会额外扫描 `src/` 与 `static/` 中被仓库、全局或 `.git/info/exclude` 忽略的文件，并拒绝这两个打包树中的符号链接。Worker `main` 仅允许指向仓库内 `src/`，Assets 固定使用仓库内 `static/`，D1 迁移目录固定为仓库内 `migrations/`；绝对路径、路径回退和符号链接均会阻断预检。根目录下 `.dev.vars.production`、`node_modules/`、`.wrangler/` 等本地辅助物仍按原规则处理。

发布和迁移输入上的 Git `assume-unchanged` / `skip-worktree` 标记也会阻断检查，因为它们可能使已修改文件仍显示为干净。请分别使用 `git update-index --no-assume-unchanged -- <path>` 与 `git update-index --no-skip-worktree -- <path>` 清除标记，再检查并提交实际改动。无关文档上的标记不参与此项判断。

手动巡检会在创建 D1 任务前持久化预留应用级巡检预算。若随后 D1 原子写入失败，预留不会退回，因为无法在跨 Durable Object 与 D1 的故障中确定请求是否已提交；可在“面板状态”查看剩余额度，额度按 UTC 日恢复。

远程 HTTP 开启时，发布还须通过出站检查，可用 `npm run deploy:egress` 单独核对。当前关闭配置不需要出站凭据；`public-fetch` 在本项目完成连接级验收前会被运行时和部署门禁拒绝。`gateway` 模式仍要求 `cf1:network`、完整 DNS/Network 阻断策略及 Gateway API 的只读核验；不能将两种模式混用。

当前源码不包含个人流量额度配置功能；该功能、对应测试和 `0004_subscription_quota.sql` 保存在 `pending/subscription-quota-20261205` 分支。本分支新增的是 `0004_subscription_content_hash.sql`，与待审配额迁移用途不同，不能混用；后续若合并配额功能需先解决迁移编号冲突。历史配额验证文档仅描述待审分支，不表示本分支具有该功能。

发布入口固定使用当前目录的 `wrangler.jsonc` 和默认环境，不接受额外命令行参数、命名环境或 `CLOUDFLARE_ENV`，避免迁移检查与实际发布指向不同数据库。

当前配置使用 `"REMOTE_HTTP_ENABLED": "false"`。重新开启会同时允许订阅 URL 抓取、后台订阅同步和 Clash 调用；必须先取得隔离云端的 DNS 重绑定与连接级证据。配置标志、应用 DNS 检查和单次失败都不能替代该证据。隔离云端测试步骤见 [outbound-security.md](outbound-security.md)。

### 1. 登录并创建 D1

以下步骤供新账号或新项目首次配置时使用；已有 `subhub` 专用资源时不要重复创建。远端状态需另行核对，不从本地配置推断：

```powershell
cd D:\节点\subhub-worker
npm ci
npx wrangler login
npx wrangler whoami
npx wrangler d1 create subhub
```

把创建结果中的 `database_id` 写入 `wrangler.jsonc` 的 `d1_databases[0].database_id`，替换全零占位值，保留绑定名 `DB`。已有专用数据库可以沿用其名称和 ID，不要把测试数据恢复到不相关的数据库。

新实例应用本分支的四条 D1 迁移，包含测活索引优化、`0003_subscription_access.sql` 个人订阅授权表和 `0004_subscription_content_hash.sql` 同步哈希。已有实例若已应用 `0001`–`0003`，升级本分支前需单独审核新增哈希迁移；不要应用待审配额分支的同编号迁移：

```powershell
npm run db:migrate:remote
```

`db:migrate:remote` 会验证 Git 根目录、干净提交、默认环境、固定 Cloudflare 账号/API 地址和迁移校验清单后才调用 Wrangler；它仍会对当前 `wrangler.jsonc` 指定的远端 D1 执行迁移。升级已有实例前先下载业务备份。

### 2. 保留 SQLite DO 配置

项目已经声明 SQLite DO：

```jsonc
"durable_objects": {
  "bindings": [{ "name": "COORDINATOR", "class_name": "SubHubCoordinator" }]
},
"exports": {
  "SubHubCoordinator": { "type": "durable-object", "storage": "sqlite" }
}
```

首次部署时 Cloudflare 自动创建命名空间；不需要手动填写 DO ID。后续部署保留类与绑定。当前 Wrangler 支持 `exports`；不要同时添加旧 `migrations` 数组，也不要设置 `new_classes` 创建 KV 后端。

### 3. 一次发布代码与 secrets

在被忽略的 `.dev.vars.production` 中填写两个**生产专用**的独立随机值：

```dotenv
SESSION_SECRET=至少32位的生产专用随机值
SETUP_TOKEN=另一个至少32位的生产专用随机值
```

建议分别生成 32 字节随机数的 64 位十六进制字符串。文件名仅区分私密配置，不需要 `--env production`。不要将 secrets 写入 `wrangler.jsonc`。

```powershell
npm run deploy
```

该命令一起发布 Worker、静态前端、SQLite DO 声明、Cron 配置与 secrets。用 Wrangler 输出的 HTTPS `workers.dev` 地址打开面板。首次打开动态接口会初始化持久调度；每小时 Cron 也会检查唤醒。无需让页面常开。

### 4. 初始化管理员

在初始化页面填写生产 `SETUP_TOKEN`，创建最少 12 位密码的管理员。初始化令牌只创建首个管理员，不是登录密码。

确认登录成功后移除初始化令牌：

```powershell
npx wrangler secret delete SETUP_TOKEN
```

同时删除 `.dev.vars.production` 里的 `SETUP_TOKEN` 项，防止以后再次上传。保留 `SESSION_SECRET`；改变它会使现有会话登出，但不会删除账号和节点。后续仅更新代码运行 `npm run deploy`，Cloudflare 保留已有 secrets。

### 5. 可选绑定自定义域名

域名已接入当前 Cloudflare 账号时，可在 `wrangler.jsonc` 顶层添加：

```jsonc
"routes": [{ "pattern": "sub.example.com", "custom_domain": true }]
```

替换为自己的域名，再运行 `npm run deploy`。Cloudflare 为 Custom Domain 配置 DNS 和证书。只使用自定义域名时，可额外设置 `"workers_dev": false`。订阅链接使用最终访问域名。

### 6. 用合成数据核对线上行为

先验证管理员登录、普通用户权限、无效密钥拒绝、示例节点导出；关闭浏览器后再回来检查后台进度。确认配额显示、到期任务、暂停和恢复行为，再按需要上传真实订阅。少量合成节点可以验证链路，大批合成数据用于验证规模，不需要现在决定真实库存量。

在 Cloudflare 控制台检查 Worker、Durable Object 和 D1 的实际错误与用量。CPU 超限、内存超限、存储满与日额度耗尽是不同问题，应按对应提示处理，不能仅靠增加轮次解决所有限制。

## 从 Python / Go 迁移

1. 在原面板下载完整 JSON 备份。
2. 初始化云端管理员，先下载云端当前备份，再到设置页恢复原版 JSON。
3. 恢复替换节点、订阅源、密钥和支持的设置；保留云端当前登录账号和会话密钥。本机 Clash 地址会清空。
4. 检查节点数、分组、订阅下载。有效的旧订阅密钥会保留，客户端链接中的域名改成云端域名。

恢复最多支持 5,000 个节点、32 MiB 紧凑 JSON，仍受应用当天预算与 Cloudflare 内存、单行和数据库容量限制。旧版来源中的供应商 URL 会映射成内部订阅 ID 或清理为恢复来源。恢复覆盖现有业务数据，只在确认目标实例与备份后提交。

自动备份保存在同一个 D1，保留最近 7 份，不能替代独立备份。定期从设置页「导出备份」或登录后访问 `/api/backup?download=1` 下载并另存。删除本地 `.wrangler` 不会删除远端数据；删除 DO 命名空间或远端 D1 则可能造成不可恢复的数据损失。

自动备份新增 SHA-256、分块序号与 UTF-8 长度校验，下载前拒绝损坏内容；旧备份仍使用长度与结构校验，响应头 `X-Backup-Integrity` 标记校验强度。升级前需审核 `0005_backup_integrity.sql`，本轮未执行生产迁移。隔离恢复演练与故障报告见 [备份恢复说明](docs/backup-recovery.md)。

订阅分发可按客户端 User-Agent 选择 Clash、sing-box 或通用 Base64，也可通过显式 `target` 固定输出；管理员汇总只显示无密钥/IP/原始 UA 的 DO 聚合计数与异常告警，D1 写策略不变。详见 [分发契约](docs/subscription-distribution.md)。

订阅条件请求在每次鉴权后按格式校验 ETag，匹配时返回无正文的 304；DO 另聚合正文 UTF-8 字节与 304 次数。管理员可读取有界脱敏的 [健康趋势 API](docs/health-trends-api.md)，评分表示保留的 TCP 历史成功率，样本不足不评分。`npm run load:budget` 运行无生产目标的隔离合成链路并输出实测与每日额度模型，见 [压测与额度报告](docs/load-budget-report.md)。

可选 [签名订阅包装](docs/signed-subscriptions.md) 支持限定格式、到期与 DO nonce 撤销；不替代底层 bearer 密钥撤销。[健康规则引擎](docs/health-alerts-api.md) 与 [来源骤减预检](docs/source-preflight.md) 默认关闭，前者按需评估并抑制重复通知，后者可保留上次有效节点；均不打开出站抓取。解析模块职责拆分的行为回归与行数量化见 [代码质量说明](docs/code-quality-refactor.md)。

管理员可读取 [有界操作审计](docs/audit-log-api.md)、管理 [来源分组标签](docs/source-labels-api.md)，并手动提交 [多地区观测结果](docs/regional-probes-api.md)。这些元数据仅保存在 DO，不增加日常 D1 写入；来源标签和地区观测可显式纳入 [版本化元数据备份](docs/metadata-backup.md)，默认备份仍仅含业务数据，审计与安全状态不导出。地区数据标注为管理员上报且未经验证，不运行远程探针、不影响现有 TCP 评分。完整路由权限与错误处理见 [API 清单](docs/api-reference.md) 和 [错误契约](docs/api-errors.md)。

[评分解释与历史快照](docs/score-explanations-api.md) 提供有界脱敏管理员 API，快照需显式提交并限制每节点每小时一条。[设备会话](docs/device-sessions.md) 支持本人设备列表与单设备撤销，兼容旧 Cookie 的全会话撤销。[预算感知同步队列](docs/sync-queue.md) 按来源轮转并跳过暂时超预算来源，保留延后任务优先级；单来源正文仍完整校验并原子更新，不跨闹钟分批提交。

来源同步保留完整连接指纹作为去重身份，名称冲突可配置为保留已有名称或限制共享节点改名；不会因同端点而合并凭证或 TLS 不同的节点，详见 [节点合并策略](docs/node-merge-policy.md)。导入错误页与编码/畸形边界见 [解析鲁棒性](docs/import-robustness.md)，闹钟修复和公平性见 [调度可靠性](docs/scheduler-reliability.md)。

导出字段及客户端兼容边界见 [导出格式契约](docs/export-compatibility.md)，测活写入量对比见 [测活额度审计](docs/health-write-budget.md)，鉴权、导入限流与错误脱敏回归见 [API 安全审查](docs/api-security-review.md)。

## 官方依据

后端提供 [协议兼容矩阵](docs/protocol-matrix.md)、[测活预算报告](docs/health-budget3.md)、[API v1 兼容别名](docs/api-versioning.md)、默认关闭的 [智能分组](docs/smart-groups.md) 与 [有界审计导出](docs/audit-export.md)。`npm run backup:drill:scheduled` 可定时运行隔离的合成恢复演练，见 [自动演练](docs/scheduled-backup-drill.md)；webhook 默认关闭，演练不访问生产备份。

额度和产品能力可能调整，上线时再次核对：

- [Durable Objects 限额与默认 CPU](https://developers.cloudflare.com/durable-objects/platform/limits/)
- [Durable Objects Free 配额与活跃时长](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [SQLite DO 类声明与部署](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)
- [Durable Object Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/)
- [D1 限额](https://developers.cloudflare.com/d1/platform/limits/)
- [D1 读写计量与 Free 配额](https://developers.cloudflare.com/d1/platform/pricing/)
- [Workers 限额](https://developers.cloudflare.com/workers/platform/limits/)
- [静态资产与 Worker 路由](https://developers.cloudflare.com/workers/static-assets/binding/)
- [Secrets 配置与发布](https://developers.cloudflare.com/workers/configuration/secrets/)
- [Workers Compatibility Flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/)
- [Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
