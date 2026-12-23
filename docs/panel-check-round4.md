# 管理面板检查 lane：第 4 轮独立复查

## 范围与结论

- 基线分支 `wz/subhub-check-panel-20261222`、HEAD `21d8e53`；只改 `static/`、`tests/frontend-*` 与本面板文档。
- 目标是证伪前轮“已干净”，按文件域四路并行扫描，再由主代理逐条追踪触发路径；未改后端、migrations、wrangler、package、CI，未提交、推送、部署或执行 migration。
- 本轮确认并修复 9 组会话/空态/竞态问题；最后一次四路回扫没有新增可触发问题。未做真实浏览器、读屏器或移动设备人工验收，也不是漏洞扫描。

## 四路分工与证据

| 路线 | 覆盖 | 结果 |
| --- | --- | --- |
| A | `app.js`、`auth-ux.js`、认证/角色/轮询/表单/弹窗与首屏路径；约 5,693 行、11 类路径、约 47 个入口 | 认证 busy、共享按钮、示例导入和旧会话写回修复；最终回扫 0 新发现 |
| B | deferred 面板逐个检查挂载、清除、更新、焦点和跨账号恢复 | 4 个已加载面板在重新认证后补 `update`，设置备份补安全 `mount`；其余路径已核实由 `loadNodes`/`loadSubs`/`applyRole` 恢复；实验性 loader reset 全部撤回 |
| C | `node-*`、`source-*`、`import-*`、`health-*` 与 sub-health；283 个 sink、34 个 async 命中逐项追踪 | 日历/下钻状态互斥、归档读和分享复制代际守卫；最终回扫 0 新发现 |
| D | 60 个 CSS、72 个 JS、1 个 MJS、HTML 484 个 id；焦点、尺寸、溢出、aria、死类与引用 | 同步状态窄屏按钮保持 44px；重复 id 0、正 `tabindex` 0、保留 4 处必要裸 `:focus`；其余为误报或无触发路径 |

## 已确认修复

- `static/app.js:1206-1221`：节点筛选请求切换先清空节点时，同步清空地区、地图、健康日历、周报和收藏面板，避免失败后回到仪表盘看到旧快照。
- `static/app.js:2774-2789`：Clash 同步结果同时校验会话/角色与当前远程 HTTP 策略；共享刷新、复制链接和示例导入均阻止重复点击及旧 epoch 写回。
- `static/app.js:3389-3396`：重新认证后的管理员角色恢复四个已下载 deferred 面板，并仅在设置备份加载触发器已移除时重新挂载。
- `static/auth-ux.js:6-13`：认证请求仍 busy 时编辑字段不会解锁提交按钮。
- `static/health-alert-rules.js:140-161`：空草稿预览隐藏，清空或无效内容不留下可聚焦空 `<pre>`。
- `static/node-saved-views.js:225-242`：分享链接复制在登出/换账号后不再覆盖当前状态；无剪贴板 API 时明确显示“已生成”。
- `static/panel-sub-health.js:66-128,244-246`：无来源的到期日期禁用；日历与评分下钻共享单一选择和计数状态。
- `static/source-cards.js:5496-5507,14024-14053,14573-14588`：归档文件读取、趋势/多预设分享复制均以代际和当前码守卫迟到结果，避免覆盖手改内容或误报复制。
- `static/source-sync-status.css:62-66`：窄屏同步操作按钮保持 `min-height: 44px`。

## 误报与未修

- deferred loader 全局 reset 会孤立旧根并破坏离线面板；追踪后确认真实恢复入口，不保留该大改动。
- 个人页按钮初看小于 44px，但被全局 `min-width/min-height` 规则兜底；不重复声明。
- `source-cards` 的 Blob URL 已有回收；`import-preview-v2` 无新缺陷。`loadNodes` 失败旧面板残留是本轮唯一额外确认项，已在 `app.js:1214-1218` 清空。
- 4 处裸 `:focus` 为输入编辑态、skip-link 可见态和 forced-colors 规则；无重复 id、正 tabindex、未授权首屏或可触发死资产引用。

## 验证记录

- 受影响专项（`--test-concurrency=1`）：293 pass / 0 fail / 0 skip。
- 冻结工作树后完整 `npm run verify`：4,149 pass / 0 fail / 1 skip；TypeScript、4,150 个测试和脚本语法（222 个 JavaScript 文件）均通过。唯一 skip 是 Windows Unicode checkout 前置条件缺失。
- `git diff --check` 通过；`static/app.js` Node `gzipSync` 为 45,959 / 46,000 字节。

## 改动文件

- 生产面板：`static/app.js`、`static/auth-ux.js`、`static/health-alert-rules.js`、`static/node-saved-views.js`、`static/panel-sub-health.js`、`static/source-cards.js`、`static/source-sync-status.css`。
- 前端回归：`tests/frontend-auth-focus.test.mjs`、`tests/frontend-auth-visibility.test.mjs`、`tests/frontend-health-alert-rules.test.mjs`、`tests/frontend-panel-sub-health.test.mjs`、`tests/frontend-saved-views.test.mjs`、`tests/frontend-session-continuation.test.mjs`、`tests/frontend-shared-action-races.test.mjs`、`tests/frontend-source-cards.test.mjs`、`tests/frontend-source-sync-status.test.mjs`。
- 文档：`docs/panel-check-round4.md`。
