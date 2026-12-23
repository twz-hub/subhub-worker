# 管理面板检查 lane：第 5 轮独立复查

## 范围与结论

- 基线为分支 `wz/subhub-check-panel-20261222`、HEAD `a4b7240`；按用户旅程四路并行复查，主代理逐条复核触发路径。仅改 `static/`、`tests/frontend-*` 与本面板文档；未改 `src/`、migrations、wrangler、package、CI，未提交、推送、部署或执行 migration。
- 复查覆盖未登录→登录→登出→换账号→角色切换、节点导入/筛选/详情/批量/测活/删除、订阅来源/分享/导出/健康、设置工具/deferred/备份恢复/主题密度/键盘/窄屏；同时检查 XSS、竞态、空控件、焦点和布局。
- 发现并修复 4 组可触发回归；修复后四路回扫均无新增问题，明确结论：**本轮零发现**（新增可触发问题 0）。

## 四路分工与证据

| 路线 | 覆盖与串行证据 | 结果 |
| --- | --- | --- |
| A 认证 | 15 个认证/会话/焦点/角色专项文件，含首屏、busy、旧响应与登出换账号 | `130 pass / 0 fail / 0 skip`；修复后零新增 |
| B 节点 | 导入→筛选排序→详情→批量→测活→删除/清空；0 节点、5k 节点、焦点/XSS/布局及导入预览 | `134 pass / 0 fail / 0 skip`；修复后零新增 |
| C 订阅 | 来源同步与增删、链接生成/分享/导出、日历/健康、0 来源及 deferred SLA 重认证 | `187 pass / 0 fail / 0 skip`；同步状态专项 `20 pass / 0 fail / 0 skip`；修复后零新增 |
| D 设置与工具 | deferred 逐个开关重开、备份恢复、主题密度、键盘导航、窄屏/焦点框/空控件 | `218 pass / 0 fail / 0 skip`；修复后零新增 |

## 发现与修复

- **认证登出竞态**：`static/app.js:3392-3406` 以 `authGo.disabled` 阻断登出期间再次登录，记录登出 epoch，迟到成功不再覆盖新会话；失败时释放 busy 并给出可重试提示。回归位于 `tests/frontend-auth-races.test.mjs`。
- **测活重复提交**：单行、选中、可见列表及 Quick/全部入口在 pending 期间可重复 POST。`static/app.js:1686-1690`、`:1854-1863`、`:1917-1922`、`:2006-2024` 统一 `requestNodeTest()`，用 `state.nodeTestEpoch`、角色/epoch 守卫、失败释放和轮询禁用，并保留单行按钮 busy 解锁；回归位于 `tests/frontend-node-action-races.test.ts`、`tests/frontend-node-facets.test.ts`、`tests/frontend-node-quality.test.ts`。
- **SLA deferred 入口丢失**：工具加载成功后原入口被移除，角色丢失或登出再认证无法重开。`static/source-sync-status.js:276-277,344-354` 改为隐藏入口并在清理/角色变化时恢复；回归位于 `tests/frontend-source-sync-status.test.mjs:331-358`。
- **空订阅链接空控件**：无 token 时仅显示提示的链接容器仍在 Tab 顺序中。`static/sub-links-ux.js:397-401,525-527` 在无链接时设 `tabIndex=-1`，有链接时恢复为 `0`；回归位于 `tests/frontend-sub-links-ux.test.mjs`。

## 误报与未修

- `renderSubs` 的 `node_count` 未单独转义属于后端 `node_ids.length` 固定数字契约，无可构造 XSS，判定误报未改。
- 空 `<pre>`、个人页触控尺寸、已有 Blob URL 回收及 deferred loader reset 均追踪到现有语义或全局兜底，无新增可触发问题。
- 未修问题：0；未发现需改核心布局尺度或新增面板功能的事项。

## 验证

- 相关前端专项串行：四路合计 `669 pass / 0 fail / 0 skip`（A 130、B 134、C 187、D 218；C 同步状态 20 已包含在 C 路证据中，按文件计数不重复作为总数）。
- `npm run verify`：`4160 tests`，`4159 pass / 0 fail / 1 skip`；`tsc --noEmit` 通过，脚本语法检查 `222` 个 JavaScript 文件通过。唯一 skip 为 Windows Unicode checkout 前置条件缺失。
- `git diff --check` 通过；`static/app.js` Node `zlib.gzipSync` 为 `45917` 字节（预算 `≤46000`）。

## 改动文件

- 生产面板：`static/app.js`、`static/source-sync-status.js`、`static/sub-links-ux.js`。
- 前端回归：`tests/frontend-auth-races.test.mjs`、`tests/frontend-node-action-races.test.ts`、`tests/frontend-node-facets.test.ts`、`tests/frontend-node-quality.test.ts`、`tests/frontend-source-sync-status.test.mjs`、`tests/frontend-sub-links-ux.test.mjs`。
- 文档：`docs/panel-check-round5.md`。
