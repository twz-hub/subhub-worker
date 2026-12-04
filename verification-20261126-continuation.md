# 2026-11-26 继续验收

本轮接续现有 Cloudflare 部署与使用验收。线上只做只读检查和一条可取消的合成导入预览；新增写入仅发生在全新的本地隔离 QA 状态。未修改应用代码、未部署、未迁移远端 D1、未触碰线上节点/设置或用户账号。

## 当前线上复核

- 目标 `https://proxy.tangwz.cn`；Cloudflare 当前 100% 流量 deployment 仍是 version `3d22509e-c04d-4d4c-8ffd-c053364e53df`。未发布新版本。
- 首页 200，保留 `no-transform` 与 CSP，无 Cloudflare 内联脚本注入；`/api/panel/status` 200 且 `setup_required=false`。
- 当前浏览器会话 `/api/me` 为 authenticated admin；匿名 `me`、runtime、preview、YAML/sing-box/links/Base64 导出均为 401。本轮检查的静态 JS/CSS 文件 SHA-256 与本地发布文件一致。
- 已登录只读 runtime 显示 `REMOTE_HTTP_ENABLED=false`、`checking=false`、无调度错误；线上库存 0。对 `node.example.invalid` 的手动 SS 合成预览显示新增 1、跳过 0；随后取消，复查库存仍是 0。

机器可读结果：`.wrangler/free-qa/continuation-20261126/public-check.json`。线上只读和预览通过 Ego 浏览器执行。

## 本地验证

- `npm test`：311/311 通过，0 跳过；`npm run check` 通过；`npm audit --omit=dev --audit-level=low` 报告 0 个漏洞。
- 相关工作流另由独立复核运行 103/103 测试通过；调度、缓存及预算复核运行 46/46 测试通过，均未改代码。
- 新建隔离 Worker 对照仅使用 12 个 `example.invalid` 节点：手动任务在 25 秒无 API 请求期间完成；自动任务在 30 秒无 API 请求期间完成。
- 同一隔离状态中的精确 72 项手动 job 在停止 Worker 后维持 `done=60` 达 15.48 秒（30 个只读样本）；重启 Wrangler 后无 API 请求安静运行 90.269 秒，同一 `job_id` 完成 72/72。验收用跳过外连的 UDP 合成节点，服务结束后确认 8798 无监听。
- 新隔离本地 HTTP 套件 14/14 通过。随后 5,000 节点合成规模检查中，恢复、列表、Clash YAML/sing-box/plain/Base64 导出、5,000 重复预览及导入、5,001 项和满库存新增拒绝均通过；超限操作后库存仍为 5,000。
- 规模检查的最后一步在当天已完成上述多轮写操作后，下载 5,000 节点备份成功，但立即恢复该备份返回 503。相邻 runtime 快照显示应用已计量 46,915 行写入，超过本应用 45,000 行/UTC 日软预算。源码在 `batch()` 调用 D1 前检查预算，故此次末尾恢复写批被守卫拒绝；没有逐请求计量快照，不能将它描述为 fresh-state 单次恢复失败，也不能宣称同日连续恢复往返通过。库存保持 5,000。等待北京时间次日 08:01 后预算恢复，方可继续该隔离状态的恢复测试；不可用线上数据做此试验。

本地证据：

- `.wrangler/free-qa/continuation-scale-20261126/scale-result.json`
- `.wrangler/free-qa/continuation-scale-20261126/http-regression-result.json`
- `.wrangler/free-qa/continuation-alarms-20261126/continuation-summary.json`
- `.wrangler/free-qa/continuation-alarms-20261126/snapshot-manifest.json`
- `.wrangler/free-qa/continuation-alarms-20261126/snapshot/.wrangler/free-qa/cloud-alarm-results.json`
- `.wrangler/free-qa/continuation-20261126/public-check.json`

隔离 QA 目录及其随机测试凭据被 `.gitignore` 忽略；没有复制、读取或复用生产 secrets、真实备份或先前 QA 状态。

## 还未完成

1. 生产仍为空库，因此不能由现有线上状态证明有真实任务时的云端跑批、客户节点连通或长期 Free 额度表现。本轮 5,000 项是本地合成测试，不代表生产吞吐保证。
2. 默认手动粘贴路径已验收；用户指定 URL 的远程抓取/Clash 调用仍保持关闭。开启后的 DNS 检查与 hostname 连接未固定在同一个出站 IP，F-03 边界仍未修复或云端验收。除非另立出站设计并单独授权验收，继续保持关闭。
3. 超过 8 MiB 且带 `Expect: 100-continue` 请求的本地 workerd 诊断日志仍是观察项；既有回归确认限制返回 413。不要为消除诊断而取消请求大小限制，也不要将该日志单独当成业务功能失败。
4. 5,000 节点备份往返的跨日软预算恢复路径需要在新鲜合成隔离状态或 UTC 计数重置后再跑；当前失败是同一验收日写预算耗尽后的预期保护响应，不是通过证据。

在本轮完成后，本地工作树干净，8797/8798 均无监听。本轮不需要新的代码发布；当前手动导入路径可以继续使用。
