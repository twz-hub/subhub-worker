# 管理面板检查 lane：第 6 轮完整复核

## 范围与结论

- 工作区分支为 `wz/subhub-check-panel-20261222`，`HEAD d8e3131`；上一 attempt 被 SIGTERM 中断，本轮先完整复核其未提交树，再补做 A 竞态异步、B XSS/敏感数据、C 空态堆料、D 焦点无障碍与布局检查。
- 仅涉及 `static/`、`tests/frontend-*` 与本文件；未改 `src/`、migrations、wrangler、package、CI，未 commit/push/合并/部署/migration。
- 当前 33 个既有未提交文件逐项均能对应可触发问题或必要回归：异步 epoch/代际、登出 busy、部分流量未知值、空地图/预览焦点、订阅历史并发清除、敏感预览与 CSV 边界。没有发现需要回退的生产改动。
- 删除 `static/panel-components.js`、`static/panel-components.css` 及其 `tests/frontend-panel-components.test.mjs` 后，生产脚本、HTML、CSS、前端测试和文档均无 `panel-components`、`SubHubPanelComponents` 或 `.panel-ui-*` 运行时引用；`import-preview-v2.js` 已内联自身 metrics，现有样式仍接线。

## 现有改动复核

- **竞态/会话**：`static/account-security.js:24-28,109-131` 的清理与 `operationId` 守卫隔离旧撤销；`static/self-security.js:13-63` 保留同会话 pending 锁并在换会话时释放；`static/node-batch.js:180-244,294-412` 以 `busyEpoch`/`busyGeneration` 防旧批次解锁新会话；`static/app.js:2007-2021,3396-3407` 的 `requestNodeTest()`/登出 busy、epoch 和迟到响应保护均有实际触发路径。
- **数据真实性/XSS**：`static/app.js:2207-2222,2476-2490` 对不完整流量计数显示未知，不把缺失字段补成 0；已测得的 0 仍显示真实零值。动态提示用 `textContent`，导出/HTML 既有 sink 仍经固定映射、数值校验或 `esc`。`static/panel-subscription-traffic.js:266-333,482-523` 的 capture/clear 采用操作代际，旧结果不能覆盖当前账号历史。
- **空态/焦点**：`static/panel-node-map.js:246-264,320-372` 无地图锚点时不创建空 SVG，表格/对比仍保留并回退到搜索或可用 toggle；偏好、备份、分享预览和 source-cards 的空 `<pre>`/列表统一 `tabIndex=-1`，有内容才恢复 `0`（如 `static/panel-settings-backup.js:328-341,569-602`、`static/source-cards.js:13740-13744,14237-14265`）。
- **布局/删除**：导入 metrics 使用既有 `.import-preview-v2-metrics` 响应式样式；全量静态 ID 484 个无重复，未新增正 `tabindex` 或核心布局尺度改动。删除的组件 CSS 无残留类引用。

## 第 6 轮补查

- A 路线复核认证→登出→换账号、测活、批量、账号安全、个人安全及 SLA deferred 恢复；旧 epoch 的成功、失败、`finally` 均不能写回新会话或释放新操作 busy。第 5 轮 `requestNodeTest` 重复提交、登出 busy、SLA 入口角色丢失/再认证回归均通过。
- B 路线复扫 `static/` HTML/URL/clipboard/download/storage sinks；未发现新 XSS、敏感字段泄露、公式注入或外部 URL 可控 sink。`node_count` 未单独转义仍是服务端安全整数契约，判为误报。
- C 路线逐个追踪图表、趋势、表格和无样本控件；空态均有明确说明、表头或 hidden 分支。模板趋势的零填充日序列已有文案说明“零值不代表未使用”，不是伪造样本，未改动。
- D 路线复核 59 个 CSS、窄屏/overflow/44px 触控与焦点恢复；保留的裸 `:focus` 仅为输入编辑态、skip-link 与 forced-colors 规则，未发现新布局问题。
- 发现并修正 1 处中断遗留的测试 fixture 索引：`tests/frontend-panel-settings-backup.test.mjs:64,100,102-103` 中输出预览应取 `root.children[4]`，textarea 应取 `root.children[2].children[0]`；旧索引指向相邻 status/label，导致 2 项测试断言失败。这是测试半成品，不是生产回归。

## 误报与未修

- `static/app.js` 订阅卡片中的 `node_count` 来自服务端计算整数，不受订阅名称或 URL 控制，未按 XSS 修复。
- source-cards 模板趋势/提醒趋势保留有明确口径的 UTC 零桶；真实零值、缺测、未评估和窗口外样本不混为故障。
- 原有 4 处裸 `:focus` 与个人页桌面 40px 小按钮均有全局触控/语义兜底；未改核心布局尺度。
- 未进行真实浏览器、读屏器或移动设备人工验收；本轮仅静态追踪、VM/Node 前端回归和仓库脚本验证。

## 测试与预算

- 受影响前端专项串行：`564 pass / 0 fail / 0 skip`（`--test-concurrency=1`）。
- 完整 `npm run verify` 最终：`4,169 pass / 0 fail / 1 skip`（共 4,170 项）；第一次运行出现 1 个既存时钟边界抖动（`tests/health-alerts-api.test.ts`，期望时间相差 1ms），未改该文件，单独复跑 `19 pass / 0 fail` 后完整重跑通过。`tsc --noEmit` 与脚本语法检查（220 个 JavaScript 文件）均通过；唯一 skip 是 Windows Unicode checkout 前置条件缺失。
- 最终 `git diff --check` 通过；未执行部署、migration 或提交操作。
- `static/app.js` Node `zlib.gzipSync` 为 **45,995 / 46,000 字节**，满足预算；执行测试前均等待 `MemAvailable >= 700 MiB`。

## 改动文件

- 生产面板：`static/account-security.js`、`static/app.js`、`static/import-preview-v2.js`、`static/node-batch.js`、`static/panel-node-map.js`、`static/panel-preferences.js`、`static/panel-settings-backup.js`、`static/panel-share-card.js`、`static/panel-share-page-v2.js`、`static/panel-subscription-traffic.js`、`static/self-security.js`、`static/settings-browser.js`、`static/source-cards.js`；删除 `static/panel-components.js`、`static/panel-components.css`。
- 前端回归：`tests/frontend-account-security.test.mjs`、`tests/frontend-f12-regressions.test.ts`、`tests/frontend-import-assets.test.mjs`、`tests/frontend-import-preview-v2.test.mjs`、`tests/frontend-import-races.test.ts`、`tests/frontend-import-ux.test.mjs`、`tests/frontend-node-batch.test.ts`、`tests/frontend-panel-eighteen-integration.test.mjs`、`tests/frontend-panel-node-map.test.mjs`、`tests/frontend-panel-preferences.test.mjs`、`tests/frontend-panel-settings-backup.test.mjs`、`tests/frontend-panel-share-card.test.mjs`、`tests/frontend-panel-share-page-v2.test.mjs`、`tests/frontend-panel-subscription-traffic.test.mjs`、`tests/frontend-self-security.test.mjs`、`tests/frontend-settings-browser.test.mjs`、`tests/frontend-source-cards.test.mjs`；删除 `tests/frontend-panel-components.test.mjs`。
- 文档：`docs/panel-check-round6.md`。
