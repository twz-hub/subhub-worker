# 管理面板检查 lane：第 7 轮复核

## 范围与结论

- 基线：`wz/subhub-check-panel-20261222`，`HEAD 423cb14`。先复核 SIGTERM 遗留的 17 个未提交文件，再覆盖 `static/` 全部资产的 A 竞态/会话、B XSS/敏感数据、C 空态/数据真实性、D 焦点/无障碍/布局，并回归第 6 轮修复。
- 四路及独立交叉审查均只读或按主代理确认后修复；测试仅主代理串行执行。独立复查补出了摘要/来源请求交错、取消来源操作遗留加载态、触屏 disclosure 漏项和摘要失败后的流量刷新遗漏，不把前轮“零发现”当作本轮结论。
- 仅修改 `static/`、`tests/frontend-*` 和本面板文档；未动 `src/`、migrations、wrangler、package、CI，未 commit/push/合 main/部署/migration，未新增面板或改变核心布局。
- 遗留生产改动均有可触发依据，未整批回退。补齐了不完整的触控选择器、来源刷新守卫及 VM fixture；没有保留无依据的重构或半成品。

## 起始 17 文件逐项复核

下表每个路径均为起始未提交树的一部分；后补的文件见末尾清单。

| 起始文件 | 可触发依据与处理 |
| --- | --- |
| `static/app.js`、`tests/frontend-f12-regressions.test.ts` | 摘要先返回而来源未返回时，旧摘要聚合会把缺测当零或永久留在加载态；保留按当前来源完整性渲染的方向，补上读取失败、重试、取消操作和重复请求时序。 |
| `static/health-analytics.js`、`static/health-analytics.css`、`tests/frontend-health-analytics.test.ts` | 空节点仍有无效果的重新分析/窗口选择；局部样式使触屏按钮与 disclosure 小于 44px。保留空态禁用及触控修复，节点出现后自动恢复。 |
| `static/node-batch.js` | `pruneHistory()` 会重建撤销数组，旧引用在异步确认/核对后仍被写入，导致成功撤销/重做没有正确移动记录。保留操作后重新取得当前栈；既有多步撤销/重做、过期和焦点测试覆盖实际行为。 |
| `static/node-compare.js`、`tests/frontend-node-compare.test.mjs` | 复制 pending 时关闭并重开对比，旧成功/失败/finally 会污染新窗口状态或解锁新复制。保留复制代际，补覆盖旧成功与旧失败都不能解锁新操作。 |
| `static/panel-health-calendar.js`、`static/panel-sub-calendar.js` | 日期按钮原先全部进入 Tab 顺序，方向键导航后也未移动唯一 Tab 入口。保留 roving tabindex，并为两个日历补初始、点击和方向键回归。 |
| `static/panel-subscription-traffic.css`、`tests/frontend-panel-subscription-traffic.test.mjs` | 宽屏粗指针设备的历史操作仍落到紧凑按钮尺寸。保留限定在 coarse pointer 的 44px 规则。 |
| `static/source-cards.js`、`static/source-cards.css`、`tests/frontend-source-cards.test.mjs` | 未比较的模板版本提示仍为 Tab 停靠点；部分 disclosure 仅 36/40px 或无最小高度。保留真实预览才可聚焦的修复；原 toolbar/sub-source 选择器不能覆盖所有独立 disclosure，补齐精确选择器并逐个断言。 |
| `static/user-workspace.css`、`tests/frontend-user-workspace.test.mjs` | 个人页局部 30/32/36px 尺寸未被其他页的全局触控兜底覆盖。保留触屏尺寸修复，并扩展测试到列宽和窄屏表头语义。 |

中断恢复时发现 `static/subscription-access.js`、`static/user-workspace.js` 和相关局部测试已由先前接续工作新增，均分别对应流量投影拆分/可验证来源数据和收藏焦点恢复，不计作原始 17 个文件；本轮保留并扩展它们的回归。

## 发现与修复

| 路线 | 触发路径与修复位置 |
| --- | --- |
| A：摘要与来源刷新 | 摘要返回前发生来源刷新/编辑，或摘要开始前已有来源 GET，旧摘要又启动 GET 并作废较新的结果；后一个失败可丢弃前一个成功。`static/app.js:831` 捕获来源代际和 pending 意图，显式操作后的摘要不再重复刷新来源。 |
| A：取消来源操作 | GET 在途时开始编辑/删除会作废该 GET；取消确认后没有补读，`subsLoaded=false` 可永久保留。`static/app.js:2415`、`static/app.js:2561` 记住被操作打断的读取，取消/失败后按当前会话补读；旧请求不能释放新请求标记。 |
| A：撤销与复制 | `static/node-batch.js:214` 从当前栈移动记录；`static/node-compare.js:103`、`static/node-compare.js:196` 在关闭/复制时更新代际，迟到结果不能写新对话框或解锁新复制。 |
| B/C：流量真实性 | `static/subscription-access.js:32` 仅根据当前成功读取的来源渲染，缺 upload/download 为未知，真实 0 保留；名称仍经 `esc`。`static/app.js:2426`、`static/app.js:2437`、`static/app.js:2445` 无论摘要是否成功都更新加载/失败/成功态，首次摘要失败后也能恢复。周期概览刷新不重建来源卡片/日历，避免抢走焦点。 |
| C：到期值 | 恢复备份能带入非数值 `traffic.expire`，原计算得到 NaN 后仍称“剩余不足一天”。`static/app.js:2480` 与 `static/subscription-access.js:56` 仅接受有限、正数且在可展示年份范围内的时间；无效值不伪称即将/已经到期，也不压过汇总里的有效时间。 |
| C：空分析 | `static/health-analytics.js:185` 在无节点时禁用无效果操作，保留已有范围/空态说明；有节点后恢复。 |
| D：日期与预览 | `static/panel-health-calendar.js:69`、`static/panel-sub-calendar.js:94` 保持日期组唯一 Tab 入口；`static/source-cards.js:14922` 未比较的提示不再占 Tab 顺序，真实比较仍可聚焦。 |
| D：个人页焦点/语义 | `static/user-workspace.js:580` 收藏重绘后恢复同一按钮，收藏筛选移除该行后回搜索框；`static/user-workspace.css:131` 用视觉隐藏保留窄屏列头语义，触屏收藏列保留 44px 空间。 |
| D：触控目标 | `static/health-analytics.css:115`、`static/panel-subscription-traffic.css:32`、`static/source-cards.css:677`、`static/user-workspace.css:147` 修正局部样式覆盖及粗指针漏项，不增加面板或改变桌面核心布局。 |

## 误报与未修

- 来源 `node_count` 来自服务端节点数组长度；没有普通名称/URL 可构造 HTML 的路径，不按 XSS 修复。动态来源名仍通过 HTML 转义，其他文本 sink 仍使用 `textContent`。
- 模板趋势的零桶、本机快照及供应商配额都有各自口径；真实零值不当作缺测，空日期不推断“无同步”，未凭静态正则候选删除现有图表或管理操作。
- 第 6 轮 epoch/busy、订阅历史 capture/clear、部分流量未知、地图空态、预览焦点、组件删除引用等继续保留，没有恢复已删除的组件资产。
- 未进行真实浏览器、读屏器或移动设备人工验收；静态审查和 VM/Node 回归不替代真实设备验收。

## 测试与预算

- 执行前须等待 `MemAvailable >= 700 MiB`，前端专项和完整 `npm run verify` 均串行，未终止其他 lane 的进程。
- 受影响前端专项串行：`403 pass / 0 fail / 0 skip`（`--test-concurrency=1`，含 `frontend-outbound-policy.test.ts` 7 项）。首轮唯一失败是新增断言引用了 `healthManagementFixture` 未返回的 `document`，修正为其既有 `view.document` 后重跑全通过；不是生产回归。
- 完整 `npm run verify`：`4,186 pass / 0 fail / 1 skip`（共 4,187 项）；`tsc --noEmit`、全部测试、脚本语法检查均通过，脚本检查扫描 220 个 JavaScript 文件。唯一 skip 是 Windows Unicode checkout 前置条件缺失。
- `git diff --check`、变更 JS `node --check` 均通过；`static/app.js` gzip 为 **45,994 / 46,000 字节**。测试启动前 `MemAvailable` 达到门槛，测试串行运行。

## 改动文件

- 面板（13）：`static/app.js`、`static/health-analytics.css`、`static/health-analytics.js`、`static/node-batch.js`、`static/node-compare.js`、`static/panel-health-calendar.js`、`static/panel-sub-calendar.js`、`static/panel-subscription-traffic.css`、`static/source-cards.css`、`static/source-cards.js`、`static/subscription-access.js`、`static/user-workspace.css`、`static/user-workspace.js`。
- 前端回归（12）：`tests/frontend-dashboard-v2.test.mjs`、`tests/frontend-f12-regressions.test.ts`、`tests/frontend-health-analytics.test.ts`、`tests/frontend-node-compare.test.mjs`、`tests/frontend-outbound-policy.test.ts`、`tests/frontend-panel-health-calendar.test.mjs`、`tests/frontend-panel-sub-calendar.test.mjs`、`tests/frontend-panel-subscription-traffic.test.mjs`、`tests/frontend-session-continuation.test.mjs`、`tests/frontend-source-cards.test.mjs`、`tests/frontend-source-races.test.ts`、`tests/frontend-user-workspace.test.mjs`。
- 文档（1）：`docs/panel-check-round7.md`。
