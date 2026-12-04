# 订阅链接导入恢复验收

日期：2026-12-01（Asia/Shanghai）。按用户要求启用「导入 → 订阅链接」，测试后上线。

## 发布结果

- 正式站点：`https://proxy.tangwz.cn`，Worker：`subhub`。
- 发布时间：2026-12-01 20:08:49（北京时间）。
- 版本：`e97314df-2f56-4955-99ec-e1b2dd5ea93f`，已确认承接 100% 流量。
- 前一版本：`4417e62b-6e3c-4ecd-8699-997ae7ec97fa`。
- 从前一发布的冻结副本派生，未直接发布包含延期代码的工作区。
- 产品变化只有 `REMOTE_HTTP_ENABLED` 从字符串 `"false"` 改为 `"true"`；补充配置测试、实际 URL 导入测试和说明文档。
- 新旧发布的 `src` 26 个文件、`static` 8 个文件及 `migrations` 3 个文件逐项 SHA-256 相同。没有发布流量配额代码，没有包含或执行 `0004_subscription_quota.sql`，没有执行生产数据库迁移。
- 工作区已同步开关、测试与文档；本次没有创建 Git 提交。

## 功能与范围

管理员刷新页面后可选择「订阅链接」，输入公网 HTTP/HTTPS 地址，抓取并预览，再确认导入。默认分组沿用订阅来源，自定义分组优先；粘贴配置仍可使用。

同一全局开关也恢复订阅源手动/自动同步和 Clash 远程接口。发布前后均核实 `clash_api_url` 为空、`clash_sync_min=0`、`auto_sync_min=0`，没有因恢复开关启动这些自动任务。普通用户的注册、申请和审核流程不变，管理接口仍只允许管理员访问。

## 验证结果

- 完整发布预检：395/395 自动化测试通过，TypeScript、前端脚本语法、生产依赖审计和 Wrangler dry-run 通过。
- 新增 `tests/remote-import-enabled.test.ts`：真实 `applicationFetch` 配合内存 D1 与严格模拟网络，覆盖 URL 预览不写库、确认导入、来源分组、流量元数据、重复来源拒绝、无效正文不写库。普通用户调用四个实际远程接口均返回 403，匿名均返回 401，鉴权拒绝前不发出 DNS 或上游请求。
- 隔离本地 HTTP 回归：11/11 通过，覆盖注册、审批、禁用撤销、三种客户端导出、备份恢复和权限。使用独立本地数据库和合成账号，未运行大正文可选测试。
- 独立 Cloudflare 固定测试订阅：直接复用发布副本的抓取和解析代码，真实 DNS 校验、HTTPS 重定向及正文解析通过，返回 1 个合成节点和正确流量头。
- 正式站点桌面 1365×900、手机 390×844：URL 标签可点击、停用提示隐藏、抓取预览正确、确认按钮可用、无横向溢出；已检查截图。
- 正式站点错误反馈：无节点正文显示解析错误并禁止确认；`127.0.0.1` 地址在预览接口被拒绝（400）；取消预览后按钮恢复，URL 与粘贴标签可切换。
- 上线公开检查：20/20 通过，静态资源与冻结副本一致，匿名请求受保护接口均被拒绝。
- 正式站点仅执行预览并取消，未确认导入测试节点或来源。

本机直连 Cloudflare DoH 服务出现 `ECONNRESET`，因此本地浏览器远程预览被地址校验拒绝；没有绕过或放宽校验。云端独立验收和正式站点实际预览均通过，区分记录本机网络限制与云端功能结果。

## 安全边界

继续保留管理员鉴权、公网地址和 DNS 全答案检查、每跳重定向检查、禁止 HTTPS 降级、跨源移除调用方凭据、20 秒总截止时间及 8 MiB 正文上限。

F-03 仍未关闭：DNS 校验与后续 hostname fetch 之间没有应用层 IP 固定，存在 DNS 重绑定/TOCTOU 残余风险。本次是恢复既有兼容路径，不宣称这些测试证明 DNS 重绑定隔离。需要时可将部署变量设回 `"false"` 关闭这些远程入口。

## 证据与清理

证据目录：`.wrangler/free-qa/remote-import-20261201/`。

- `stage-manifest.json`、`predeploy-result.json`、`release.json`、`deployment-status.json`。
- 最终 manifest hash：`4d2859e050d455aa49ff6079d19ddfab2e21cb5921737bf1fc7e1b9f15a2a08f`。
- `local/http-regression-result.json`、`cloud-fetch-result.json`。
- `settings-before.json`、`production-functional-result.json`。
- `production-browser-desktop.json`、`production-browser-mobile.json` 和两张预览截图。
- `public-check-2026-12-01T12-10-13-295Z-6f482095.json`。
- 发布前后库存一致：1 个用户（现有管理员）；节点、订阅源、密钥和用户订阅授权均为 0。三次封装脚本返回 `COUNT_QUERY_FAILED`，保留失败证据；随后在同一冻结 stage 直接执行 Wrangler 只读 D1 查询成功，核对全部主要数量未变化，`rows_written=0`、`changed_db=false`，见 `inventory-direct-verified.json`。授权总数为 0，因此各状态和孤立授权数量也为 0。
- 独立 `subhub-import-fixture-20261201` 测试 Worker 已删除，见 `fixture-delete.json`。
- 本地 8814 测试服务及其子进程已停止，端口无监听。浏览器保留正式站点的空白 URL 导入表单，关闭其余测试页。
