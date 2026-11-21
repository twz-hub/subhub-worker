# SubHub Worker

WZ PROXY 订阅管家的 Cloudflare 版本。前端、登录、节点解析、订阅同步、测活、备份和导出全部运行在 Cloudflare。浏览器关闭、电脑关机后，已配置的云端任务仍可继续；不需要服务器、容器或本地常驻程序。原 Python/Go 项目独立保留。

当前部署默认使用**手动导入模式**：先在本地获取订阅正文，再粘贴到面板。Worker 不按用户提供的 URL 抓取订阅或调用 Clash 远程接口；已保存的订阅源保留，远程同步暂停。节点管理、导出、备份和经过数字 IP 校验的 TCP 测活仍可使用。

本版本按 **Cloudflare Workers Free** 设计，不要求开通 Workers Paid。免费额度有上限：节点多时会降低后台频率、分批或跨日继续，并在达到应用预算时暂停耗费额度的操作。不能保证任意节点量、任意访问量都在免费额度内。当前应用仍保留 **5,000 个节点**的库存保护上限，这不是 Cloudflare 的通用节点限制。

## 云端结构

```text
访问者 / 订阅客户端
  ├─ 静态前端 → Cloudflare Workers Static Assets
  └─ API / 订阅下载 → 轻量 Worker → 一个 SQLite Durable Object
                                     ├─ 登录、解析、恢复、导出
                                     ├─ 持久化 Alarm 后台调度
                                     └─ D1：业务数据、任务进度、备份
```

- **Worker** 仅处理路由和转发。普通 Free Worker 的 10 ms CPU 限额不承担整库解析或密码哈希。
- **SQLite Durable Object** 承担业务计算。官方默认单次 CPU 限额为 30 秒，包含 HTTP 和 Alarm 调用；不通过提高 `limits.cpu_ms` 申请付费计算。配置中的类为 `SubHubCoordinator`、绑定为 `COORDINATOR`，对象名称固定，不按访问者或订阅密钥创建新对象。
- **D1** 保存节点、订阅源、订阅密钥、设置、用户、备份和测活任务。Durable Object 存储调度进度与用量状态，进程重启后从持久状态继续。
- **Alarm** 自动唤醒并完成一个后台步骤，再安排下次运行。每小时 Cron 仅作为唤醒检查，不执行重计算；浏览器不负责推进后台任务。
- 静态文件由 Cloudflare 直接提供，`static/_headers` 保留安全响应头。API 和带密钥的订阅下载不使用公开 CDN 缓存。

静态响应同时设置 `Cache-Control: public, max-age=0, must-revalidate, no-transform`，保留重新验证缓存的行为，并阻止 Cloudflare 自动注入会被严格 CSP 拦截的统计与 JavaScript 检测脚本。此设置仅用于静态资源，API 仍使用 `no-store, private`。这些页面不产生自动注入的 Web Analytics 数据；它不代表关闭 Cloudflare 的全部挑战或防护。

不要把 DO 配置改成旧的 KV 存储后端；Free 仅支持 SQLite 后端。不要删除或随意改名已部署的 DO 类、Worker 或对象名称，以免丢失原有调度与用量状态。

## 手动导入与出站策略

1. 在自己的设备上用订阅客户端或浏览器读取供应商订阅，取得 Clash YAML、Base64 正文或节点分享链接列表；仅复制供应商 URL 不能作为粘贴正文导入。
2. 登录面板的「导入 → 粘贴配置」，粘贴正文，检查预览的成功、跳过、新增和重复数，再确认导入。
3. 从「订阅」导出配置。手动导入不建立供应商订阅源记录，不会从响应头保存剩余流量；需要更新时重新获取正文并导入。

`wrangler.jsonc` 的部署变量 `REMOTE_HTTP_ENABLED` 当前显式为字符串 `"false"`。变量省略或不是精确字符串 `"true"` 时，应用同样关闭远程 HTTP；部署预检会拒绝未知配置值。面板、请求参数、D1 设置和备份恢复都不能改变这个部署策略。

关闭时，订阅 URL 导入与预览、已保存来源的手动/自动同步、Clash 状态检查与延迟同步均在 DNS 查询前被拒绝；调度器跳过订阅同步与 Clash 阶段，不反复记录请求失败。旧来源和相关设置保留，恢复备份不会重新开启这些操作。该策略只限制用户指定目标的远程 HTTP；TCP 测活仍会查询固定 DoH 服务并连接已验证的公网数字 IP，不是完全离线模式。

只有重新部署时显式设置 `REMOTE_HTTP_ENABLED: "true"`，才能恢复此前的远程 HTTP 路径。这样会重新启用 DNS 检查与 hostname 连接之间尚未固定 IP 的 F-03 风险；此开关不是安全修复，也不表示已完成云端出站验收。默认手动模式通过停用该路径收口风险，不能据此宣称任意 URL 抓取本身已修好。详见 [outbound-security.md](outbound-security.md)。

## Free 用量控制

### 自动测活

云端 TCP 测活每批最多 3 个节点，任务与已完成进度保存在 D1。调度会结合实际节点数调整间隔：

```text
有效间隔（分钟）=
  max(用户设置的间隔, 10, ceil((16 × 节点数 + 64) × 1440 / 20000))
```

用户把自动测活间隔设为 `0` 时关闭自动排队。上式是本应用的保守估计，不是 Cloudflare 的计费公式。节点多时有效间隔可能超过一天；正在运行的大任务也可能跨日完成。

- 每日测活估算预算为 **20,000 次 D1 行写入**，手动和自动测活共用。排队和分批推进都消耗预算；不足时保留任务，等下一个 UTC 日继续。
- 显式启用远程 HTTP 后，订阅自动同步和 Clash 自动同步的实际间隔至少为 60 分钟，多个到期任务轮流处理；默认手动模式跳过这两个阶段。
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

- 管理面板必须登录。首次部署使用初始化令牌创建管理员；登录密码以 100,000 轮 PBKDF2-HMAC-SHA-256 保存，最少 12 个字符；无需在浏览器中降低哈希强度。
- 支持管理员与普通用户；普通用户节点视图不返回节点密码、原始配置和供应商订阅 URL。
- 设置页展示后台最近执行阶段、脱敏异常、下次测活调度、应用预算 80% 预警、剩余巡检预算和保护恢复倒计时；这些数值不是账号总用量或可用额度保证。
- 节点管理支持批量分组、清除分组、启用和禁用；只修改确认时选中的节点，最多 5,000 个，启用会清零连续失效次数。普通用户不能调用这些管理接口。
- 导出选项按用户操作顺序保存；若最后一次保存失败，恢复到服务器最后确认的值。
- 手动导入即使全部解析失败，也能预览完整错误列表；没有有效节点时不能确认导入。登录状态变化会取消旧预览，旧请求不会清空新输入或解锁新会话的导入按钮。
- 节点的 `tls`、`skip-cert-verify` 和 ECH `enable` 开关只接受布尔值（或未设置），不会把字符串 `"false"` 当作开启。旧库存含错误类型时，结构导出会明确报错，需要修正相关节点后重新导入。
- 远程订阅及普通 API 请求体上限 **8 MiB**。管理员备份恢复、手动备份和自动备份的紧凑 JSON 上限统一为 **32 MiB**；还需满足节点数、单行大小和 128 MB 运行内存等限制。上限不是所有极端内容都一定成功的保证。
- 订阅同步只要出现解析错误就整次取消，保留旧节点和关联，避免把无法解析的记录当成下架节点删除。
- 远程 HTTP 默认关闭。显式启用后，订阅的 DNS、重定向、响应头和响应正文共用默认 20 秒截止时间（Clash 保持 6 秒）；DNS 响应限制为 64 KiB、64 条答案，响应正文仍限制为 8 MiB。独立出站验收工具及未完成的云端 DNS 重绑定验收见 [outbound-security.md](outbound-security.md)。
- 节点指纹升级会在数据写锁下迁移存量，保留配置与订阅关联；等价重复记录的合并摘要存入内部设置。过去已被旧实现丢弃的配置需要重新导入或同步来源。
- Clash YAML 保留支持的节点参数；sing-box JSON 会保留支持字段范围内的 AnyTLS（包括 ECH 配置），并跳过目标格式不支持的类型和传输，例如 SSR、Snell、VLESS xhttp。标准分享链接不输出带 ECH 的 AnyTLS 或 VLESS xhttp，避免丢失连接参数；它们仍保留在 Clash YAML 中。打包预览会显示各格式的未转换数量。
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

默认手动模式的验收保持 `REMOTE_HTTP_ENABLED: "false"`，断言远程入口发出零次 DNS/HTTP 请求，同时验证粘贴导入、导出和后台跳过。需要覆盖旧远程抓取代码时，只在使用模拟 `fetch` 的测试夹具或专用合成 QA 配置中显式传入 `"true"`；不要因测试需要修改生产开关。部署预检应在源码隔离副本中使用合成 `wrangler.jsonc` 与 `.dev.vars.production`，避免读取真实生产 secrets。

```powershell
npm test
npm run check
node --check static/app.js
npx wrangler deploy --dry-run
```

单元测试、Wrangler 本地运行和 `--dry-run` 不等于已部署或已证明云端账号额度。实际发布状态以部署结果为准；本轮验收记录单独保存在项目报告中。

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

本仓库的 `wrangler.jsonc` 已填写专用 D1 `subhub` 的 ID；源码配置不能证明当前账号的远端数据库、迁移或登录状态。已有实例沿用专用资源，核对后再操作；新账号或新项目才需要执行下一节的 D1 创建步骤。`npm run deploy:preflight` 可单独快速检查配置。部署命令 `npm run deploy` 会先执行完整预检，预检未通过就不会发布，也不会自动迁移远端 D1。若当前 PowerShell 进程设置了同名的 `SESSION_SECRET` 或 `SETUP_TOKEN` 环境变量，预检会停止，避免 Wrangler 用进程变量覆盖文件值。

部署前保留 `"REMOTE_HTTP_ENABLED": "false"`。这会暂停供应商 URL 抓取与 Clash 远程调用；在浏览器里粘贴正文及导出配置不需要重新开启它。若以后决定恢复 URL 抓取，应先为实际连接设计并验收可信出站边界；现有 DNS 检查、`global_fetch_strictly_public` 和一次网络失败都不能证明连接已固定到检查过的 IP。隔离云端测试步骤见 [outbound-security.md](outbound-security.md)，不应直接对生产订阅或真实内网服务探测。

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

应用全部 D1 迁移，包含测活索引优化：

```powershell
npm run db:migrate:remote
```

迁移只操作配置指定的远端库，不会上传本地 `.wrangler`、Python/Go 数据库或 QA 数据。升级已有实例前先下载业务备份。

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

## 官方依据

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
