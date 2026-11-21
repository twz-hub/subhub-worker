# 2026-11-22 使用前复测与修复

本轮按用户要求继续实际测试并修复。测试写入仅发生在 `127.0.0.1:8798` 的新建合成环境，生产验收只登录、读取状态和提交不落库的合成导入预览。

## 确认问题与修复

- 密码重置输入框改为密码类型，保留首尾空格，提交、取消和替换弹窗后清空输入值。
- 导入预览支持 Tab / Shift+Tab 焦点循环；取消后等待触发按钮恢复，再归还焦点。注销和新弹窗不会被旧操作抢焦点。
- 订阅预览加载失败会清空旧统计与分组，显示重试提示；旧请求和旧登录会话不能覆盖当前状态。
- 测活导致失效或自动禁用后同步清除预览缓存，使预览数量和实际导出一致。
- VMess URI 显式非法端口不再静默回退到 443，缺省端口保持原行为。
- sing-box / 分享链接无法保留证书固定、客户端证书、ECH 或必要传输扩展时跳过并计数，避免静默丢弃连接约束；Clash 保留原字段。正常 TLS、WS、gRPC、HTTP/H2 和 VLESS Reality 均有成功基线。
- 独立复核发现并修正 SS/SSR 默认 `skip-cert-verify: false` 被误跳过的兼容性问题；已知 `tfo` / `mptcp` 仅严格布尔 false 可忽略，启用值、错误类型和未知字段仍拒绝转换。

## 最终源码验证

- 独立合成源码副本运行 `npm run deploy:check`：**311/311 测试通过**，无跳过；TypeScript、生产依赖审计（0 vulnerabilities）、前端与回归脚本语法、Wrangler dry-run 均通过。
- 检查使用合成 secrets、合成 D1 ID、独立 npm 配置和本机 Cloudflare API 地址，不读取生产 secrets。
- 使用新的 `final-http/state` 重新应用本地迁移并禁用定时外部任务，再跑 HTTP 回归：**14/14 通过**。
- 覆盖管理员初始化、普通用户凭据脱敏与 10 个管理接口拒绝访问、TLS 变体与去重、四种导出格式、备份往返及账号保持、普通请求超限 413。
- 145 个合成节点、8,969,618 字节备份恢复成功，下载后再次恢复成功，最后恢复小合成样本。
- 独立 agent 复读最终导入/导出、缓存与测试差异，18 个边界断言和 14 个基础协议/传输探针符合预期，没有新的确认阻断项。

## Ego 浏览器实测

- 合成管理员登录；普通用户密码重置后旧密码 401，带首尾空格的新密码真实登录成功，普通用户看不到管理员入口。
- 密码字段 `type=password`、`autocomplete=new-password`；关闭后值清空。
- 合成节点手动导入成功；再次预览显示新增 0、重复 1；分组保存成功。
- 预览 Tab / Shift+Tab 留在弹窗，取消后焦点回到导入按钮。
- 人为模拟单次 `/api/preview` 503：旧统计变为 `—` 并显示失败提示；恢复后点击刷新成功。
- 浏览器 YAML 下载成功；筛选、批量分组、禁用/启用实际完成。禁用后导出 4 个并标明排除 1 个，启用后恢复 5 个。
- 390px 手机视口无横向溢出；当轮截图已打开核对。

## 生产发布与验收

运行代码已提交并发布：`3779794`（`fix: harden conversion and recover preview workflows`）。发布前核对 87 个源码、静态资源和测试文件与完整通过的隔离副本字节一致。

- 目标：现有 Worker `subhub`，域名 `proxy.tangwz.cn`；未新增付费资源或数据库迁移。
- 最终 version：`3d22509e-c04d-4d4c-8ffd-c053364e53df`。
- 最终 deployment：`3a3dc310-6d76-42ad-b332-e56d4b7e3eed`，流量 100%。
- Cloudflare 发布时间：2026-11-22 05:10:21 北京时间（UTC 为 2026-11-21 21:10:21）。
- 发布命令仅上传代码和静态文件，保留远端 `SESSION_SECRET`；未上传本地 secrets、重置密码、写入生产测试节点或调整用户设置。
- 本轮开始前 version：`456a10ab-c492-4406-9bde-0331158c088a`。首次上传同一代码产生 `3526ddea-28a8-4d88-9216-10f4f08586cd`，因版本标签填写错误，随后以实际提交号重新发布；最终标签与部署消息均对应 `3779794`。

线上验收：

| 项目 | 结果 |
| --- | --- |
| 新登录 | 发布后退出再登录，Tangwz 管理员 `/api/me` 200 |
| 匿名访问 | me、runtime、preview、YAML 导出均 401 |
| 初始化状态 | setup_required=false |
| 运行状态 | remote_http_enabled=false、checking=false、无调度错误 |
| 静态代码 | 线上 app.js SHA-256 与发布源码一致 |
| 响应保护 | 首页 no-transform，无边缘注入脚本；API 导出仍 private/no-store |
| 导入预览 | 合成合法节点 1、非法 VMess 端口跳过 1；仅取消，未导入 |
| 预览焦点 | Tab 留在弹窗，取消后回到触发按钮 |
| 密码弹窗 | password/new-password，取消后输入为空，未提交修改 |
| 导出 | YAML、sing-box、分享链接、Base64 全部 200；当前为空库 |
| Cookie | HttpOnly、Secure、SameSite=Strict；未保存 Cookie 值 |
| 页面异常 | 实测 JavaScript 异常 0、CSP 违规 0 |
| 手机布局 | 390px 视口无横向溢出，当前截图已打开核对 |
| 库存 | 仍为节点 0、订阅源 0、订阅密钥 0 |

上一份生产报告中“新登录未验收”的结论已由后续操作取代：用户明确授权重置后，仅修改指定管理员密码和会话版本，新密码真实登录及 `/api/me` 均为 200。未记录密码、哈希或 Cookie；本轮不再重置生产密码。

## 验证边界

- 继续保持 `REMOTE_HTTP_ENABLED=false`，使用手动粘贴/文件内容导入。远程订阅抓取、自动同步及 Clash 远程调用保持暂停；启用路径的 DNS TOCTOU 风险未宣称已修复。
- Free 预算保护和分轮调度继续生效，不意味着无限节点或无限调用。真实供应商可用性、客户端连通性及大规模生产负载不由合成测试证明。
- 两轮超限 `Expect: 100-continue` 请求本地均正确返回 413，后续备份及鉴权正常，但 workerd 输出响应后读流的诊断日志。应用提前拒绝分支不读取 body；独立无业务代码 Worker 的 4 种 Expect 对照返回 413，普通超限上传也能出现客户端 ECONNRESET。原始日志根因尚未精确复现，不宣称已修复；没有为消除日志而取消请求大小限制或读完超限 body。该极端上传路径的运行时诊断保留为后续观察项。

## 本地证据（Git 忽略）

- `.wrangler/free-qa/readiness-20261122/deploy-check-final.log`
- `.wrangler/free-qa/readiness-20261122/final-http/http-regression-result.json`
- `.wrangler/free-qa/readiness-20261122/browser-03.mjs` 到 `browser-15.mjs`
- `.wrangler/free-qa/readiness-20261122/mobile-import.png`
- `.wrangler/free-qa/readiness-20261122/browser-export.yaml`（仅合成节点）
- `.wrangler/free-qa/readiness-20261122/verified-manifest.json`
- `.wrangler/free-qa/readiness-20261122/production-check.json`
- `.wrangler/free-qa/readiness-20261122/production-login-check.json`
- `.wrangler/free-qa/readiness-20261122/production-mobile.png` 与 `production-desktop.png`
