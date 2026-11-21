# 2026-11-22 Cloudflare 部署与验收

用户本轮明确授权上线及上线后验证。目标为现有 Worker `subhub` 与自定义域名 `proxy.tangwz.cn`，沿用 D1、SQLite Durable Object 和小时 Cron，未创建付费资源、重建账号或迁移业务数据。

## 最终部署

- 运行代码提交：`7d36641`（包含 `3112f71` 的导入、TLS 和竞态修复，以及静态响应头修复）。
- 最终 Worker version：`456a10ab-c492-4406-9bde-0331158c088a`。
- 最终 deployment：`83427b94-7018-4d23-b3ed-7f7caff1edfe`，流量 100%。
- Cloudflare 记录时间：2026-11-22 03:08:38（北京时间；UTC 为 2026-11-21 19:08:38）。
- 首次发布 `3112f71` 的 version：`9498daa8-388c-4fd8-8491-f749d008f2b9`。
- 本轮开始前 version：`f0c6d8c9-99b9-4f98-a62f-4f92e119b13b`。
- 使用 `wrangler deploy --tag <commit> --message ...` 发布代码与静态资源，保留远端已有 `SESSION_SECRET`，未重新上传本地 secrets，也未恢复初始化令牌。
- `REMOTE_HTTP_ENABLED` 保持字符串 `false`，线上 API 实测返回布尔 `false`。

## 部署前检查

- 工作区初始干净；81 个相关文件与先前完整验收副本哈希一致。
- Cloudflare OAuth 有效，目标 D1 ID 与已部署绑定一致。
- 两项 D1 migration 已存在；`fingerprint_version` 为 `2`，无需迁移。
- 部署前只读库存：节点 0、订阅源 0、账号 1。
- 真实配置 preflight 通过，仅输出配置检查结论，无密钥值。

## 上线发现并修复

首次发布后，Cloudflare 向 HTML 注入 JavaScript Detections 内联脚本及 Web Analytics beacon；它们被现有严格 CSP 拦截，产生两项浏览器 CSP 警告。应用自身四项脚本哈希匹配，功能未观察到异常。

在 `static/_headers` 增加 `Cache-Control: public, max-age=0, must-revalidate, no-transform`。保持原有重新验证缓存的行为和 CSP，不增加 `unsafe-inline` 脚本许可、不修改整个 zone 的防护设置。

修复后在隔离源码副本再次运行完整 `npm run deploy:check`：287 项测试通过，TypeScript、生产依赖审计（0 vulnerabilities）、脚本语法和 Wrangler dry-run 全部通过。使用合成 secrets / D1 配置、隔离 npm 配置及本机 Cloudflare API 地址。修改提交后再次部署。

最终线上响应带 `no-transform`，HTML 仅含四项应用脚本，不再含 Cloudflare 注入脚本；浏览器记录 JavaScript 异常 0、CSP 违规 0。Node 无 Cookie 请求也确认首页 200、没有注入脚本、匿名 `/api/me` 为 401。

## 线上验收

使用 Ego task space 13；验收只读取现有业务数据或提交合成预览，未确认导入、生成订阅密钥、执行恢复/清空、修改设置或触发测活。

| 项目 | 实测结果 |
| --- | --- |
| 已有管理员会话 | `/api/me` 200，authenticated=true，role=admin |
| 匿名鉴权 | `/api/me`、`/api/runtime`、`/api/preview` 均 401 |
| 初始化状态 | protected=true、setup_required=false |
| Cookie 属性 | 现有 `subhub_panel` 为 HttpOnly、Secure、SameSite=Strict；未记录 Cookie 值 |
| 运行状态 | 200，remote_http_enabled=false，checking=false，无 scheduler.last_error |
| API 缓存 | `no-store, private`，未受静态头改动影响 |
| 导入页面 | 默认粘贴，10 个远程相关控件均禁用，暂停说明可见 |
| 错误配置预览 | 两个字符串 TLS 标志均拒绝，显示 0 成功、2 跳过及两项错误，确认按钮禁用 |
| 合法 AnyTLS 预览 | 1 成功、0 错误；取消预览，未写入节点 |
| URL 导入预览 | 合成 example.invalid URL 返回 403，remote_http_enabled=false |
| 导出预览 | 200，空库 0 节点、2 分组、0 格式跳过 |
| 最终版导出接口 | YAML、sing-box JSON、Base64 都 200；空库 YAML/JSON 结构正常，Base64 正文为空 |
| Clash 状态 | configured=false、reachable=null、disabled=true |
| 桌面和手机布局 | 当轮截图可正常查看；390px 视口无横向溢出，粘贴选项选中、URL 禁用 |
| 部署后库存 | 只读 D1 再核对节点 0、订阅源 0、账号 1，与部署前一致 |

最终 header 修复版再次验证合成预览：错误项 count=0/errors=1，合法项 count=1/errors=0；实际导入未执行。

## 尚未完成的确认及边界

- 使用会话早期由用户提供的 8 位密码，仅尝试一次新登录，返回 401。用户确认未改过密码。随后核对本会话初始化记录：2026-11-20 05:10:23（北京时间）创建账号时，页面要求至少 12 位密码，实际提交的是用户当时在浏览器填写的值，而非早期聊天短密码。生产 users 表有 COLLATE NOCASE，账号唯一，哈希为长度 104 的 PBKDF2；未输出哈希。独立 agent 的 3 项认证回归与 6 次短密码/大小写/哈希格式内存验证均通过，未复现认证代码缺陷。现有会话已验收；实际初始化密码未知，因此新登录仍未完成验收。未猜测、重置或修改密码。
- 生产库当前为空，真实节点的大规模解析/导出、供应商可用性及实际 TCP 测活未在生产验证。先前 287 项自动化和合成环境结果不能代替真实负载验证。
- Cloudflare API 曾超时、Ego 曾单次 reload 超时；检查原页面后重试成功。未据单次网络异常修改业务逻辑，也不保证长期网络可用性。
- `no-transform` 停止页面的自动 Web Analytics 和 JSD 注入；保留严格 CSP，不代表关闭全部 Cloudflare 挑战。当前正常访问已验证，不等于所有客户端永远不会遇到挑战。
- F-03 的显式启用远程 HTTP 路径仍需另行设计可信出站边界；本次通过部署关闭该路径收口，未宣称底层 hostname 连接竞态已修复。
- API 请求会记录用量、登录限流并确保调度 Alarm；“未改动业务库存”不表示完全没有存储写入。

## 本地证据（Git 忽略）

- `.wrangler/free-qa/import-fixes-build-20261122/deploy-check-no-transform.log`
- `.wrangler/free-qa/deploy-20261122/production-check.json`
- `.wrangler/free-qa/deploy-20261122/security-check.json`
- `.wrangler/free-qa/deploy-20261122/invalid-preview.json`
- `.wrangler/free-qa/deploy-20261122/settings-check.json`
- `.wrangler/free-qa/deploy-20261122/final-production-check.json`
- `.wrangler/free-qa/deploy-20261122/final-preview-export-check.json`
- `.wrangler/free-qa/deploy-20261122/login-check.json`（仅状态，不含凭据）
- `.wrangler/free-qa/deploy-20261122/desktop-import.png` 与 `mobile-import.png`

文档参考：Cloudflare 官方 `cloudflare-challenges/challenge-types/javascript-detections/` 的 no-transform 段落，以及 `web-analytics/get-started/`、`web-analytics/faq/`；本轮使用 PowerShell 从官方文档站实时读取，由独立只读 agent 核对。
