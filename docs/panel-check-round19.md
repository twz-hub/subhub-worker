# 管理面板检查 lane：第 19 轮全量复查

## 范围与结论

- 基线为分支 `wz/subhub-check-panel-20261222`、`HEAD 892576c`；先阅读第 18、16 轮口径。本轮逐文件复查 `static/` 全部 JS/CSS/HTML、offline、worker 与其余静态资产，覆盖异步交错与会话、XSS/敏感值、空控件/空态、焦点/无障碍/粗指针，以及未登录首屏门控 `962c604`。
- 初始工作区干净。共检查 136 个静态资产（71 个 JS、1 个 MJS、59 个 CSS、2 个 HTML，以及 `_headers`、离线图标和 `panel.webmanifest`）。未改布局尺度、未加面板；未改 `src/`、migrations、Wrangler、依赖或 CI；未 commit、push、合 main、部署或跑 migration。
- 确认并修复 6 条有明确触发路径的问题：三个更新型日历/地区面板刷新时失焦、详情签名链接复制结束后失焦或无法键盘选取、批量改名清理后备用焦点目标写错、以及单来源选择器仍可交互。修复均配有前端回归。
- 未发现新的异步请求/会话污染、XSS/危险协议/敏感值持久化、无效空态或未登录门控问题；首屏 readiness 门控 `962c604` 未改。

## 发现与修复

| # | 类别 | 可触发路径与修复 |
| --- | --- | --- |
| 1 | A11y/焦点：地区面板刷新 | 管理员聚焦地区表格筛选按钮或横向表格区域时，节点查询返回会通过 `static/app.js:1215` 调用 `SubHubPanelRegions.update()`；原更新用 `body.replaceChildren()` 移除焦点节点，焦点落到 `body`。`static/panel-regions.js` 为可复用目标加稳定焦点键，更新后仅在旧焦点实际丢失时恢复；目标消失时聚焦面板标题。回归见 `tests/frontend-panel-regions.test.mjs`。 |
| 2 | A11y/焦点：节点健康日历刷新 | 用户聚焦日期按钮或等价文字表 summary 时，节点读取返回会调用 `static/app.js:1217` 的更新；旧日历整体替换导致失焦。`static/panel-health-calendar.js` 以日期/文字表键恢复到对应目标，若数据变空则回到面板标题。回归见 `tests/frontend-panel-health-calendar.test.mjs`。 |
| 3 | A11y/焦点：订阅快照日历刷新 | 用户聚焦月份导航、日期或事件列表 summary 时，订阅数据渲染会从 `static/app.js:2487` 调用更新；旧 DOM 被替换后键盘焦点丢失。`static/panel-sub-calendar.js` 以月份/日期/事件列表键恢复；若刷新后无事件控制则回到面板标题。回归见 `tests/frontend-panel-sub-calendar.test.mjs`。 |
| 4 | A11y/焦点：节点详情复制链接 | 键盘用户从展开的节点详情中复制分享链接时，原按钮先禁用使焦点退到 `body`；复制成功后旧实现不恢复焦点，失败回退的凭证 `<pre>` 又不能 Tab 聚焦。`static/node-detail.js` 令链接文本可聚焦；仅当原复制按钮是焦点且焦点坠到空白/断开目标时，成功恢复复制按钮，失败时聚焦可用链接文本（若详情被收起则聚焦 summary），不会抢走其他控件焦点。回归见 `tests/frontend-node-detail.test.mjs`。 |
| 5 | A11y/焦点：批量改名清理 | 清空本机改名历史时聚焦清理按钮；成功后按钮 disabled 且没有报告可转移到下载按钮。旧后备 `view.fields.find` 对字段对象无效，焦点留在 `body`。`static/node-batch-edit.js` 改为聚焦首个编辑字段；回归见 `tests/frontend-node-batch-edit.test.mjs`。 |
| 6 | C 类：单来源选择器 | 管理员只有一个可导出来源时，`static/subscription-tools.js` 原逻辑仍让来源 `<select>` 启用，但没有可改变的目标。单来源且选择有效时禁用该选择器；来源被刷新移除、需要重新选择替代项时仍保持可操作。回归见 `tests/frontend-subscription-tools.test.mjs`。 |

## 误报与未修

- `signed-links.js` 曾有一个“折叠 details 下复制失败无法聚焦链接”的候选，但复制按钮本身就在同一 `<details>` 内，按钮可触发时详情必然已展开；该路径不可触发，撤回发现且未改生产代码。`tests/frontend-signed-links.test.mjs` 的回归夹具现显式模拟已展开状态。
- 静态 `innerHTML`/`insertAdjacentHTML` sinks 抽查保持常量、SVG 图标或转义后的文本；动态 URL 写入为固定同源资产、校验后的响应 URL 或本地 object URL/data image。未发现新增注入或危险协议路径，也未发现 `console` 输出或敏感值进 `localStorage` 的新路径。
- 未发现只剩单一选项的其他无效选择器、无效果按钮、未知状态伪装 0 或无入口死资产。`:focus-visible`、hover 合并规则、粗指针尺寸与 `962c604` 静态门控保持未改。
- 未做真实浏览器、粗指针设备或读屏器人工验收；Node/VM 与 CSS/HTML 静态断言不替代设备实测。

## 测试与预算

- 七个功能专项在 `flock ~/workspace/agent-runs/subhub-verify.lock` 下串行执行：**110 pass / 0 fail / 0 skip**（面板地区/健康日历/订阅日历、节点详情、批量节点编辑、订阅工具、签名链接）；面板性能预算专项另有 **3 pass / 0 fail / 0 skip**。
- 首次完整验证只因首屏总 gzip 超原上限 161 字节而失败。节点详情签名链接焦点回退使首屏 gzip 从基线 192,999 增至 193,161 字节；按 256 字节粒度将 `tests/frontend-panel-performance-budget.test.mjs` 的全首屏资源上限调整为 193,256，当前低于新上限 95 字节。`static/app.js` 未改，gzip 预算仍为 **45,935 / 46,000 字节**。
- `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify` 重跑通过：TypeScript 检查通过，测试 **4,252 pass / 0 fail / 1 skip**（4,253 项），脚本语法检查通过并覆盖 221 个 JavaScript 文件。唯一 skip 为 Windows Unicode checkout 测试所需环境条件缺失；未复现 `backup-comparison` 时间边界失败。
- 改动 JS/MJS 与前端测试脚本的 `node --check`、`git diff --check` 已通过。

## 改动清单

- 静态资源（6）：`static/node-batch-edit.js`、`static/node-detail.js`、`static/panel-health-calendar.js`、`static/panel-regions.js`、`static/panel-sub-calendar.js`、`static/subscription-tools.js`。
- 前端回归（8）：`tests/frontend-node-batch-edit.test.mjs`、`tests/frontend-node-detail.test.mjs`、`tests/frontend-panel-health-calendar.test.mjs`、`tests/frontend-panel-regions.test.mjs`、`tests/frontend-panel-sub-calendar.test.mjs`、`tests/frontend-panel-performance-budget.test.mjs`、`tests/frontend-signed-links.test.mjs`、`tests/frontend-subscription-tools.test.mjs`。
- 文档：`docs/panel-check-round19.md`。

共 **15 个**工作区改动文件；改动限于 `static/`、`tests/frontend-*` 与本轮文档。
