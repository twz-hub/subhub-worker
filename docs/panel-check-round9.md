# 管理面板检查 lane：第 9 轮复核

## 范围与结论

- 基线：`wz/subhub-check-panel-20261222`，`HEAD c0f146f`（第 8 轮）。复核交接中的批量导出遗留改动，并检查 `static/` 全部 JS/CSS/HTML、离线与 worker 静态资产；重点覆盖异步交错/会话、XSS/敏感数据、空态真实性、键盘焦点/触控尺寸和未登录首屏门控。
- 保留遗留导出改动：唯一格式选项固定为 CSV，移除无选择意义的格式 select 后显示静态说明；`preview(format = 'csv')` 签名与默认值未变，UI 调用 `preview()`，只传非 CSV 的既有拒绝行为仍在。`focusTargets` 只映射当前 action 按钮，已无 `format` 焦点引用。中英文导出、空选区禁预览回归均覆盖。
- 本轮确认并修复 7 项有具体触发路径的问题，见下表。没有发现 A 类请求竞态/会话失效、B 类 XSS/敏感泄露、或第 8 轮 `962c604` 未登录首屏门控回归。
- 未修改 `src/`、migrations、wrangler、`package.json` 或 CI；未 commit、push、合 main、部署或跑 migration。未新增面板或改变桌面布局尺度。

## 发现与修复

| 类别 | 可触发路径与结果 |
| --- | --- |
| C：批量导出固定格式 | 进入批量导出时格式 select 永远只有 CSV，无法改变结果却占用 Tab 停靠点；空选区下也显示该选择器。`static/panel-batch-export.js:71` 改为静态格式说明并由预览按钮调用默认 CSV；`preview()` 仍拒绝空选区。CSS 移除无用 select 规则。测试覆盖中英文 CSV 路径、空选区禁预览和导出格式。 |
| C：空导航宏库 | 首次打开或删除最后一个宏后，选择器仍可选、运行/删除按钮虽无可执行目标仍可激活。`static/panel-keyboard-macros.js:52` 在空库显示禁用占位项并禁用选择/运行/删除，保留创建；删除最后一项时焦点回到名称输入。测试覆盖空态、创建、删除与焦点恢复。 |
| C/D：空保存视图 | 尚无保存视图时选择器可打开但无选项；删除最后一项后重新渲染会移除获得焦点的删除按钮，焦点丢失。`static/node-saved-views.js:144` 禁用空选择器但保留创建；`static/node-saved-views.js:263` 在清空后把焦点移到名称输入。测试覆盖空态、删除最后一项与焦点恢复。 |
| C：账户安全空目标 | 管理员查看安全汇总但没有其他用户时，“选择其它账号”仍启用，撤销按钮无可选目标。`static/account-security.js:32` 和 `static/account-security.js:78` 在清理/刷新时禁用空选择器；有有效目标时再开放。回归覆盖无其它账号。 |
| C：无订阅来源 | 来源列表成功返回空数组时来源 select 仍能打开但无效；后续刷新出来源应恢复可用。`static/subscription-tools.js:129` 将来源选择器的 disabled 状态与 `sources.length` 关联，同时保留刷新/重试入口。回归覆盖空列表及后续恢复。 |
| D：输入焦点环 | 鼠标聚焦共享输入框/文本框也会显示键盘焦点环。`static/style.css:292`、`static/style.css:303` 将环限制到 `:focus-visible`，键盘焦点仍有明显反馈；回归禁止裸 `:focus` 规则。 |
| D：菜单 hover 焦点框 | 鼠标悬停来源卡片分组标题或菜单项时，合并 hover/focus-visible 规则会绘制 outline。`static/source-cards.css:12`、`static/source-cards.css:552` 保留 hover 背景反馈，将 outline 独立限定到 `:focus-visible`；测试校验两态。 |

## 误报与未修

- 完整静态资产安全复核未发现可触发的 XSS、危险 URL 协议或敏感数据意外持久化。动态 HTML 插值有转义，属性值包含引号的路径已处理；token 链接使用固定 origin 与编码 token，deferred asset URL 来自封闭定义；未发现密码/凭证进入 `localStorage` 或 `console` 的路径。订阅 URL 属于面板明确展示的业务数据，不按泄露处理。
- A 类复查未找到有可触发依据的异步交错、旧请求污染、busy/epoch 守卫缺失、失败后永久加载态、重复监听、定时器/观察者泄漏或关闭重开串扰；未为理论可能性新增修复。
- 未发现缺测伪装为 0、死组件/未引用资产、其他无效空态控件或需要改变现有布局的焦点问题。无依据项未修。
- 未做真实浏览器、移动设备或读屏器人工验收；Node/VM 回归不替代实际设备验收。

## 测试与预算

- 受影响前端专项在 `flock ~/workspace/agent-runs/subhub-verify.lock` 下串行执行：**102 pass / 0 fail / 0 skip**。
- 完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify`：**4,201 pass / 0 fail / 1 skip**（4,202 项）。TypeScript 检查与完整测试通过；脚本语法扫描通过，共 221 个 JavaScript 文件。唯一 skip 为 Windows Unicode checkout 测试所需环境条件缺失。
- `git diff --check` 与本轮修改的 11 个 JS/MJS 文件 `node --check` 均通过。
- `static/app.js` 本轮未修改；Node `zlib.gzipSync` 实测 **45,941 / 46,000 字节**，余量 59 字节。

## 改动文件

- 静态资源（8）：`static/account-security.js`、`static/node-saved-views.js`、`static/panel-batch-export.css`、`static/panel-batch-export.js`、`static/panel-keyboard-macros.js`、`static/source-cards.css`、`static/style.css`、`static/subscription-tools.js`。
- 前端回归（6）：`tests/frontend-account-security.test.mjs`、`tests/frontend-panel-accessibility.test.mjs`、`tests/frontend-panel-batch-export.test.mjs`、`tests/frontend-panel-keyboard-macros.test.mjs`、`tests/frontend-saved-views.test.mjs`、`tests/frontend-subscription-tools.test.mjs`。
- 文档（1）：`docs/panel-check-round9.md`。

总计 15 个工作区改动文件；所有改动均限于 `static/`、`tests/frontend-*` 与本轮文档。
