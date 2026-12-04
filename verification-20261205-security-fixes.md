# 2026-12-05 安全修复与上线验收

## 结果

生产 `proxy.tangwz.cn` / Worker `subhub` 已更新至 `8d5e8069-dfc5-40cc-91e7-3096abb6cbda`，2026-12-05 01:06（Asia/Shanghai）发布，远端查询确认承接 100% 流量。上一版本为 `477ca8d9-c054-4af3-a800-a5e51dae5b1d`。

发布使用上一正式版冻结源码，只叠加本轮修复与对应测试、文档。清单 SHA-256 为 `7a7638920f85174574ab40cfac8a895233038b3657ea321e1e985f98552a3f97`。未应用远端迁移、未上传或轮换 secrets、未发布暂缓的 0004 配额代码；用户原有未提交修改保留。

## 已修复

- **OA-01：小请求体阻塞共享队列。** `src/request-body.ts` 与 `src/coordinator.ts` 让登录、注册、初始化、个人订阅申请、修改密码及登出共六条小 POST 在进入队列前读取并验证 JSON；限制为 8 KiB / 5 秒，真实字节流也受限，不信任 HTTP 准备标记。`application.ts` 保留独立验证与原有鉴权，管理员批量导入/恢复仍先鉴权。真实 coordinator 合成流验证匿名和普通用户慢请求均不阻塞状态查询或合法订阅。
- **OA-02：下载计数烧写预算且无法撤销密钥。** `src/api.ts` 每次管理订阅下载先执行 SELECT 鉴权，撤销不受导出缓存影响。`src/subscription-downloads.ts` 在 DO 内合并计数，单密钥每分钟 60 次、全局每分钟 600 次；单密钥至少间隔十分钟、全局至少一分钟才尝试统计写入，每 UTC 日最多 500 次统计更新，日计数预算保存在 DO storage。保留至少 5,000 次应用观察写预算，统计暂停或失败不会拒绝下载。管理员密钥撤销和订阅审核保留恢复预算，仍须通过既有管理员鉴权。内存真实 coordinator 验证普通写预算耗尽后下载和管理员撤销可用、普通用户撤销被拒绝、已撤销密钥立即失效。

访问统计现在是延迟且尽力记录：未刷新的命中数保存在内存，DO 重启可能少记；命中数不作为账单、安全审计或精确计量。请求限速也是当前 DO 实例的内存窗口，重启可能重置；每日统计写入次数预算会保留。应用软预算不等于 Cloudflare 账户实际额度。

## 出站方案与 F-03 边界

新增显式部署变量 `REMOTE_HTTP_TRANSPORT="public-fetch"`。运行时严格检查 `Cloudflare.compatibilityFlags.global_fetch_strictly_public === true`，否则在 DNS 前拒绝；发布时检查相同标志且禁止反向 private-origin 标志、任何 `EGRESS` 绑定或变量，运行时也拒绝 Host 覆写。保留全量 DNS 地址预检、逐跳重定向校验、跨来源清除凭据、HTTPS 降级拒绝和资源上限。

这依赖 Cloudflare 的公网连接边界。官方兼容说明与 Cloudflare 的 `workers-oauth-provider` 都支持以该标志作为用户 URL 抓取的安全前提；不再将 Zero Trust Gateway 视为唯一可用路线，因此当前方案不需要填写支付资料。原 Gateway 模式仍作为显式可选分支保留。

**未新增应用层 IP pinning，也未完成本项目的完整云端 DNS 重绑定验收。** 前一报告的“应用未固定 DNS 检查地址”仍是事实，但不能仅凭这一点将当前平台路径认定为可打私网的已证实漏洞。本轮不宣称发生过或成功阻止了实际私网利用。

## 验证

- 当前工作树完整测试 551/551 通过。
- 独立冻结发布包 529/529 测试、TypeScript 检查、Wrangler dry-run、远端迁移只读检查、出站配置检查通过；生产依赖审计 0 条已知漏洞。
- 独立本地 Worker 使用新建合成 SQLite/D1 与三条既有迁移，HTTP 回归 11/11 通过，包括登录注册、普通用户授权、导入导出、备份恢复和个人订阅撤销。
- 线上公开检查 24/24 通过：七项静态资源与冻结包一致，敏感入口拒绝匿名访问，三条公开认证入口的超限小请求体均返回 413，公开响应保留安全头。
- 远端版本配置确认 `public-fetch`、严格公网标志以及无 `EGRESS` 绑定。
- 真实浏览器沿用管理员现有会话，未重新登录。远程抓取上游公开示例配置的预览返回 200，识别 38 个节点并报告 17 个解析问题；该文件包含不完全兼容的示例，不作为所有源格式兼容性证明。没有确认导入或保存这个来源。
- 一次正常管理订阅下载返回 200，只保留状态与长度证据，不保存实际密钥或订阅内容；该请求可能更新一次合并统计。页面现有会话与布局检查通过。
- 发布前后只读计数均为 146 节点、5 来源、1 密钥、1 账号、0 个人订阅授权记录。这只证明数量一致，不证明所有内容逐字不变。

没有向生产发慢体、批量下载、真实私网访问或元数据探测。公开注册容量和跨 IP 登录反滥用属于原报告的后续加固项，本轮没有增加验证码或改变注册政策。

## 证据

独立目录：`D:\节点\output\security-fixes-20261205`。

- `stage-manifest.json`、`checks.json`、`tests.log`、`types.log`、`schema.log`、`egress.log`、`build.log`
- `http-regression-result.json`、`public-evidence.json`、`browser-evidence.json`
- `deployment-before.json`、`deployment-status.json`、`release.json`
- `inventory-before.json`、`inventory-after.json`

原审计及原本地复现保留于 `D:\节点\output\online-security-20261204`，用于对比修复前行为。
