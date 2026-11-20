# 出站请求安全与独立验收

当前应用保留任意公网 HTTP/HTTPS 订阅域名兼容性。每一跳均检查 DNS 所有 A/AAAA 答案，拒绝私网/保留地址，禁止 HTTPS 降级和跨来源转发调用方凭据。

本次修复为整个请求建立一个共同截止时间：默认 20 秒，最大 60 秒；Clash 调用的显式 6 秒保持不变。DNS 请求、DNS 响应流、重定向、响应头及正文均在此预算内。每条 DNS 查询另受 5 秒上限；DNS JSON 最多 64 KiB、64 条答案。普通订阅仍为 8 MiB。超时会取消流和请求；取消钩子不结束也不会阻塞超过大小限制的拒绝。

## 尚未关闭的边界

DNS 检查与后续 hostname fetch 之间没有应用层 IP 固定。本次没有把重复 DNS 检查或单次 fetch 失败当作修复证明。

Cloudflare 官方接口的限制：`cf.resolveOverride` 仅在原目标与覆盖域名均位于自己的 zone 时生效；`node:https` 基于 Worker fetch；原生 TCP sockets 不允许连接 Cloudflare IP。改成数字 IP socket 会破坏位于 Cloudflare 后的常见订阅源。此处选择保留兼容性，继续要求独立云端验收，未宣称完成平台 DNS 重绑定验证。

## 可复查的验收工具

独立入口在 `qa/outbound-egress/worker.ts`，没有 D1、DO、生产路由或密钥绑定；它只接受固定测试编号，不接受任意 URL 或请求头，不回传远端正文。默认 `PLATFORM_PROBES_ENABLED=false`，平台层探测完全关闭。只有将独立测试部署的此变量显式改为字符串 `true`，且请求来源是专用 `https://subhub-egress-acceptance.<子域>.workers.dev`，才允许平台层探测；localhost、IPv4/IPv6 loopback 和其他 Host 别名均拒绝执行。请求 Host 本身不能证明运行环境，因此显式能力开关才是主要保护，不要在本地启动时开启它。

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
