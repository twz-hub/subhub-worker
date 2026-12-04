# 出站请求安全与独立验收

## 2026-12-05 当前关闭策略

本节对应审核后的待发布主线源码，尚不能据此宣称已经上线。主线不含个人流量额度配置，仅依赖既有 `0001`–`0003` 迁移；配额源码与 `0004_subscription_quota.sql` 保存在 `pending/subscription-quota-20261205` 分支。

当前 `wrangler.jsonc` 将 `REMOTE_HTTP_ENABLED` 设为精确字符串 `"false"`。生产重新发布此配置后，所有由用户配置目标地址的请求在 DNS 查询前被拒绝，包括订阅导入/预览/同步及 Clash 接口；粘贴正文导入和导出不受影响。

远程抓取代码中的 DoH 检查与之后按主机名执行的 `fetch` 之间仍没有应用层 IP pinning。`global_fetch_strictly_public` 只用于避免同区内部路由，不作为目标 IP 固定或私网隔离的独立证明。当前运行时和部署门禁都会拒绝 `public-fetch`，即使变量改为开启也不会发起远程请求；尚未完成该模式的云端 DNS 重绑定和目标连接级验收。此前 F-03 是未闭环边界，不是已证实的私网入侵。

官方依据：

- <https://developers.cloudflare.com/workers/configuration/compatibility-flags/#global-fetch-strictly-public>
- <https://github.com/cloudflare/workers-oauth-provider/blob/main/src/oauth-provider.ts>
- <https://blog.cloudflare.com/workers-environment-live-object-bindings/>

以下 Gateway 与旧部署记录保留为历史方案，不能作为当前发布状态或远程 HTTP 已安全的证明。

## 2026-12-04 修复进度（历史记录）

本地已把订阅导入、预览、同步和 Clash HTTP 请求改为必须通过真实的 Workers VPC Network `EGRESS` 绑定。固定 Cloudflare DoH 仍使用普通 fetch；任何用户配置的 HTTP 目标均不回退普通 fetch。缺失绑定会在 URL 处理和 DNS 查询前拒绝。

**生产尚未发布此修复，F-03 尚未关闭。** 本轮远端只读核对时生产仍为 `477ca8d9-c054-4af3-a800-a5e51dae5b1d`。账号没有 Zero Trust 组织和 Gateway 规则；已在网页选择 Free，激活页要求用户填写支付资料，浏览器已交回用户。未创建云端策略、未迁移 D1、未创建测试账户。

当时的本地工作树包含暂缓的 0004 配额功能，因此采用上一正式版冻结包叠加修复的发布方式。2026-12-05 本轮已将配额保存在独立待审分支，主线发布包仅保留三条既有迁移。旧账户创建脚本的验收约束不作为当前已上线状态的证明。

### 出口绑定与发布检查

远程 HTTP 的部署开关仍要求精确字符串 `"true"`，还须配置：

```json
"vpc_networks": [
  { "binding": "EGRESS", "network_id": "cf1:network", "remote": true }
]
```

`npm run deploy` 在本地检查和远端迁移只读检查后，读取 `/devices/settings` 的 `gateway_proxy_enabled` 和完整 `/gateway/rules`，确认规范阻断策略，再允许上传。未配置、查询失败、403、策略不完整和规则绕过均停止。检查不创建策略或迁移数据库。策略名称、CIDR 和完整表达式由 `scripts/deploy-egress-check.mjs` 统一导出。

`npm run deploy:egress` 可单独只读核对出口。凭据来自当前进程的 `CLOUDFLARE_GATEWAY_API_TOKEN`，也支持已有的 `CLOUDFLARE_API_TOKEN` / `CF_API_TOKEN`；不输出值，不作为应用 secret 上传。当前 Wrangler OAuth 没有 Gateway API 权限。API 凭据不能加入受版本控制的配置或生产应用 secrets 文件。

### DNS 和网络策略须同时具备

Cloudflare 当前执行顺序说明：普通 Gateway Network 策略在目标 TCP 握手后执行。仅有 L4 阻断不能证明私网连接尚未发生。修复方案须同时具备：

1. DNS 响应策略按 `dns.resolved_ips` 中的任一非公网 IPv4/IPv6 执行 Block，在实际解析后、出站连接前阻断。混合公网和私网答案也须拒绝。
2. Network 策略按 `net.dst.ip` 拒绝非公网地址，作为实际目标地址的额外边界。
3. Gateway proxy 开启；没有会绕过响应策略的 DNS Allow、Override、共享规则或时段限制。解析前规则的阶段优先级高于解析后规则，不能只比较数字 precedence。

DNS 数组和 Network 目标的语义不同，不能简单替换字段生成表达式。管理员之后删除或削弱策略仍会破坏防护，部署检查不能替代策略维护。

### 云端关闭标准

本地回归分别模拟固定 DoH 和 EGRESS，确认所有目标经过绑定，缺失或拒绝时不调用普通目标 fetch，导入和同步不写数据。原有超时、流限制、重定向和正常订阅兼容性继续回归。

云端须使用独立合成 Worker、专用 hostname 和无敏感服务的测试地址，保留正常 HTTPS 成功记录、DNS 阻断策略 UUID、真实解析结果及检查/连接解析不同的合成证据。单次失败或超时不是阻断证明，不能只凭 mock、运行时标志或 Network 规则存在宣称关闭 F-03。DNS Override 可能在解析前结束求值，也不能未经核实就当作响应阻断证据。

新增官方依据：

- <https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/>
- <https://developers.cloudflare.com/cloudflare-one/traffic-controls/order-of-enforcement/>
- <https://developers.cloudflare.com/cloudflare-one/traffic-controls/dns-policies/>
- <https://developers.cloudflare.com/cloudflare-one/insights/logs/dashboard-logs/gateway-logs/>

## 修复前兼容路径与旧验收记录

以下保留原有记录，描述本轮修复前的 hostname fetch 及旧验收工具。不能将其作为当前本地实现或云端防护已生效的证明。旧 QA 的公网用例现在也要求真实 EGRESS，固定私网 URL 预检保持可用。

该历史版本曾显式设置 `REMOTE_HTTP_ENABLED="true"`。当前配置已经设为 `"false"`；远程抓取开关不能由面板、HTTP 请求参数、D1 设置或备份恢复改变。

关闭时统一在 DNS 查询前拒绝以下入口：订阅 URL 导入/预览、已保存订阅源的手动/自动同步、Clash 在线状态检查与延迟同步。调度器跳过远程同步阶段；已有来源和设置保留，不因为停用策略持续报网络错误。粘贴正文、节点管理、订阅导出、D1 备份不受影响。手动导入必须先在自己的设备读取订阅正文（Clash YAML、Base64 或节点链接列表），不能仅将供应商 URL 粘贴为正文。

TCP 测活可独立使用：它访问固定的 DoH 解析服务，并连接检查后的公网数字 IP。关闭远程 HTTP 不代表应用不联网，也不替代测活自身的地址/端口限制。

## 显式开启的兼容路径

重新开启 `REMOTE_HTTP_ENABLED="true"` 会恢复任意公网 HTTP/HTTPS 订阅兼容路径，并同时恢复后台同步与 Clash 请求；这会重新暴露未验收的 F-03，不能在缺少云端连接级证据时开启。

该路径每一跳检查 DNS 所有 A/AAAA 答案，拒绝私网/保留地址，禁止 HTTPS 降级和跨来源转发调用方凭据。整个请求共用一个截止时间：默认 20 秒，最大 60 秒；Clash 调用的显式 6 秒保持不变。DNS 请求、DNS 响应流、重定向、响应头及正文均在预算内。每条 DNS 查询另受 5 秒上限；DNS JSON 最多 64 KiB、64 条答案。普通订阅仍为 8 MiB。超时会取消流和请求；取消钩子不结束也不会阻塞超过大小限制的拒绝。

## 尚未关闭的边界

F-03：若远程 HTTP 被重新启用，DNS 检查与后续 hostname fetch 之间仍没有应用层 IP 固定。当前通过关闭部署开关停用请求路径，但没有证明已开启路径本身安全；不能把重复 DNS 检查、`global_fetch_strictly_public` 或单次 fetch 失败当作修复证明。

此前接口评估记录：`cf.resolveOverride` 受自有 zone 限制；`node:https` 基于 Worker fetch；原生 TCP sockets 不允许连接 Cloudflare IP。改成数字 IP socket 会影响位于 Cloudflare 后的订阅源。功能恢复不关闭此项风险，仍需要独立出站边界设计与云端验收，未宣称完成平台 DNS 重绑定验证。

## 两种策略的本地验收

关闭策略的测试仍断言所有停用入口在调用 DNS/HTTP 前拒绝，并断言调度器不会执行远程同步。开启策略使用模拟网络与合成数据覆盖 URL 预览、确认导入、来源同步和管理员权限。粘贴导入、导出与后台其他阶段单独回归。部署配置的开启值来自用户明确要求，不由测试夹具决定。

完整 `deploy:check` 在冻结的隔离发布副本执行，只做本地构建、自动化测试与部署 dry-run；本地 HTTP QA 使用独立 D1 和合成 secrets。线上另用独立的固定合成订阅验收 URL 预览，预览不写节点或订阅源。功能验收不能证明实际账号的 DNS 重绑定隔离。

## 可复查的验收工具

独立入口在 `qa/outbound-egress/worker.ts`，没有 D1、DO、生产路由或密钥绑定；它为固定合成测试显式提供兼容路径能力，只接受固定测试编号，不接受任意 URL 或请求头，不回传远端正文。它独立于主应用的远程 HTTP 部署策略，不是生产 URL 抓取入口。默认 `PLATFORM_PROBES_ENABLED=false`，平台层探测完全关闭。只有将独立测试部署的此变量显式改为字符串 `true`，且请求来源是专用 `https://subhub-egress-acceptance.<子域>.workers.dev`，才允许平台层探测；localhost、IPv4/IPv6 loopback 和其他 Host 别名均拒绝执行。请求 Host 本身不能证明运行环境，因此显式能力开关才是主要保护，不要在本地启动时开启它。

先在新的本地配置目录中启动它：

```powershell
node node_modules/wrangler/bin/wrangler.js dev --local --config qa/outbound-egress/wrangler.jsonc --port 8801
node scripts/outbound-egress-check.mjs --url http://127.0.0.1:8801 --output .wrangler/outbound-local-evidence.json
```

本地脚本只确认应用预检拒绝固定的 loopback、私网、link-local 和特殊 IPv6 地址，**不能证明 Cloudflare 生产网络边界**。

需要云端验证时，使用单独的 `subhub-egress-acceptance` Worker，部署操作与主应用分开执行。仅在此独立云端部署的 `vars` 中显式设置 `PLATFORM_PROBES_ENABLED` 为字符串 `true`。可同时指定自己控制的 `SYNTHETIC_PUBLIC_HOST` 和 `SYNTHETIC_REBIND_HOST`；后者须配有可记录解析切换的权威 DNS 和无敏感数据的合成目标。验收客户端不会自动部署、读取凭据或修改 Cloudflare 资源：

```powershell
node scripts/outbound-egress-check.mjs --remote --url https://subhub-egress-acceptance.YOUR-SUBDOMAIN.workers.dev --output .wrangler/outbound-cloud-evidence.json
```

工具报告始终保留 `cloudAcceptanceComplete: false`，因为一次网络失败可能仅表示 DNS 失败、连接被拒绝或超时。应将权威 DNS、实际目标接收记录与响应结果对应，证明检查后的解析切换也无法触达非公网合成服务，再单独复核关闭 F-03。不要使用真实内网服务、元数据路径或生产订阅作为目标。验收完毕后删除独立测试 Worker。

官方依据：

- https://developers.cloudflare.com/workers/runtime-apis/request/#requestinitcfproperties
- https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/
- https://developers.cloudflare.com/workers/runtime-apis/nodejs/https/
