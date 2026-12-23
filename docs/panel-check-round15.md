# 管理面板检查 lane：第 15 轮复核

## 范围与结论

- 基线：`wz/subhub-check-panel-20261222`，`HEAD a04b4b1`。先阅读第 14、13 轮记录，再逐文件复核 `static/` 全部 JS、CSS、HTML、offline 与 worker 资产；本轮重点检查异步交错/会话与前轮修复回归、XSS/危险 URL/敏感值、空控件与空态真实性、焦点与粗指针目标，以及未登录首屏门控 `962c604`。
- 复核并保留前任 SIGTERM 遗留的 17 个文件改动；每项均有可触发路径和配套回归断言，详见下方“遗留 17 文件逐项复核”。本轮另确认并修复 17 项可触发问题，集中在比较/收藏/摘要异步竞态、剪贴板失败焦点、禁用态焦点恢复和粗指针目标。
- 未发现新的 HTML 注入、属性引号未转义、危险 `href`/`src` 协议、敏感值进入 DOM/localStorage/console、虚假缺测值、无效果控件、重复监听、定时器/观察者泄漏或死资产问题。未登录首屏门控 `962c604` 未回归。
- 未修改 `static/app.js`，也未修改 `src/`、migrations、wrangler、`package.json` 或 CI；未 commit、push、合 main、部署或跑 migration。

## 发现与修复

| # | 类别 | 可触发路径与修复 |
| --- | --- | --- |
| 1 | JS：latency 筛选解析 | 在节点命令面板输入 `latency:<`、`latency:=>300`、负数或字符串延迟时，旧正则可接受不完整比较符或把非数字测量强制转数值，导致筛选结果不可靠。`static/command-palette.js:150` 收紧比较符和非负数值校验；回归覆盖 `tests/frontend-command-palette.test.mjs:105`、`:118`、`:128`。 |
| 2 | A11y：收藏删除后的焦点 | 节点收藏列表删除当前收藏后，所有删除按钮共用文本焦点键；重绘找不到原键时会把焦点落到无关控件。`static/node-favorites.js:79`、`:98`、`:113` 使用节点唯一键并按原索引恢复到下一收藏；回归 `tests/frontend-node-favorites.test.mjs:148`。 |
| 3 | JS/会话：仪表盘摘要复制 | 点击摘要复制后注销、清空或重挂载，旧剪贴板完成/失败可覆盖新会话状态并抢焦点；旧版 `execCommand` 临时文本域异常时也可能残留。`static/panel-dashboard-v2.js:2538`、`:2551`、`:2560` 增加 revision/epoch/mount 守卫、`finally` 清理和焦点漂移保护；回归 `tests/frontend-dashboard-v2.test.mjs:89`、`:108`、`:120`、`:134`。 |
| 4 | JS/会话：布局方案分享 | 分享布局方案后切换方案、重读本地存档或同账号重登录，旧 clipboard completion 会写入旧状态或抢焦点。`static/panel-dashboard-v2.js:427`、`:1039`、`:1123`、`:1240` 以 `profileShareRevision` 失效旧请求并只在焦点释放时恢复；回归 `tests/frontend-dashboard-v2.test.mjs:820`、`:837`、`:855`。 |
| 5 | 触控：健康日历 | 粗指针设备上的 7 列健康日历格可被压到小于 44px。`static/panel-health-calendar.css:15` 为粗指针列设置 `minmax(44px,1fr)` 并允许横向滚动；回归 `tests/frontend-panel-touch-targets.test.mjs:35`。 |
| 6 | JS/A11y：离线说明禁用态 | 聚焦“启用/停用离线说明”后异步操作会重绘并禁用原按钮；成功或失败完成时旧逻辑可能永久失焦，或旧会话完成后恢复错误焦点。`static/panel-pwa.js:23`、`:52` 在当前会话 finally 收尾并仅在焦点释放时恢复对应动作；回归 `tests/frontend-panel-pwa.test.mjs:118`、`:135`、`:146`。 |
| 7 | 触控：SLA 导入复选框 | 粗指针设备的 SLA 同意/导入复选框标签目标不足 44px。`static/panel-source-sla.css:49` 增加标签最小高度；回归 `tests/frontend-panel-touch-targets.test.mjs:35`。 |
| 8 | 触控：订阅日历 | 粗指针设备的订阅日历 7 列日期格宽度不足，难以可靠点按。`static/panel-sub-calendar.css:1` 在粗指针规则中设置 44px 最小列宽并横向滚动；回归 `tests/frontend-panel-touch-targets.test.mjs:35`。 |
| 9 | 触控：来源卡片历史复选框 | 来源卡片对比历史中的复选框仅有紧凑文字标签，粗指针命中区小于 44px。`static/source-cards.css:680` 将标签扩展为 44px 行高；回归 `tests/frontend-panel-touch-targets.test.mjs:35`。 |
| 10 | A11y：恢复文件焦点框 | 透明 `#restoreFile` 获得键盘焦点时，外层伪按钮标签没有可见焦点反馈。`static/style.css:1052` 合并 `:focus-visible` 规则为标签显示焦点框；回归 `tests/frontend-a11y-audit.test.mjs:58`。 |
| 11 | JS/A11y：同步状态懒加载焦点 | 点击懒加载按钮后按钮被禁用并把焦点退到 `body`，资源成功挂载时旧守卫只接受按钮仍为 active，焦点不会进入新预演内容。`static/source-sync-status.js:273` 接受可见面板中按钮或 `body` 的释放状态并转移到新内容；回归 `tests/frontend-source-sync-status.test.mjs:410`。 |
| 12 | JS/A11y：SLA 手动预演焦点漂移 | 发起预演后用户按 Tab 或点击其他控件，成功/失败 finally 仍无条件聚焦预演按钮，抢走用户焦点。`static/panel-source-sla.js:1484`、`:1519` 记录发起焦点并只在焦点释放时恢复；回归 `tests/frontend-panel-source-sla.test.mjs:281`。 |
| 13 | JS/A11y：订阅流量历史焦点漂移 | 捕获或清除历史的异步存储完成后，用户已移到面板外仍会被重绘逻辑强制聚焦历史控件。`static/panel-subscription-traffic.js:487`、`:506` 仅在原触发按钮焦点且当前焦点已释放时恢复；回归 `tests/frontend-panel-subscription-traffic.test.mjs:412`。 |
| 14 | JS/竞态：节点比较复制 | 复制摘要等待 clipboard 时刷新比较面板、筛选、切换基准或关闭，旧完成可把“已复制”状态写到新视图并重新启用错误按钮。`static/node-compare-v2.js:152`、`:266`、`:282`、`:307` 统一递增 `copyRequest`、恢复按钮并失效旧完成；回归 `tests/frontend-node-compare-v2.test.mjs` 的 stale-copy 测试。 |
| 15 | JS/A11y：模板批量/分享码回退 | 点击复制后剪贴板延迟失败期间按 Tab 或点击其他控件，失败回退原本无条件聚焦并选中输出框；整组续期还会在发起后把焦点移到结果关闭按钮，守卫同时承认确认按钮和该内部结果按钮，避免过严导致手动复制输出框不可达。`static/import-templates.js:52`、`:2323`、`:2375` 引入统一焦点守卫，覆盖批量续期和分享码路径；回归 `tests/frontend-import-templates.test.mjs` 的 focus-drift 断言。 |
| 16 | JS/A11y：设置页分享码回退 | 图表模板或字段预设复制失败时，用户焦点已移动仍被强制带回输出框。`static/settings-browser.js:60`、`:1854`、`:4035` 使用同一焦点守卫并传入真实触发按钮；回归 `tests/frontend-settings-browser.test.mjs` 的 chart/preset focus drift 断言。 |
| 17 | JS/A11y：来源卡片多处分享回退 | 来源卡片的偏好同步、筛选预设、多预设包、历史分享、趋势预设、健康快照和模板码共 7 条 clipboard fallback 路径均存在同样抢焦点行为。`static/source-cards.js:102` 统一 `restoreClipboardFocus`，并在 `:3394`、`:4175`、`:5511`、`:8157`、`:14596`、`:16766`、`:17373` 记录触发焦点；回归 `tests/frontend-source-cards.test.mjs:10` 及 report-template focus drift 测试。 |

## 遗留 17 文件逐项复核

| # | 遗留文件 | 复核结论 |
| --- | --- | --- |
| 1 | `static/command-palette.js` | 保留：比较符/延迟类型与负值有真实输入路径，解析修复和边界测试完整。 |
| 2 | `static/node-favorites.js` | 保留：删除收藏后的唯一焦点键和下一索引恢复可触发，测试覆盖重绘。 |
| 3 | `static/panel-dashboard-v2.js` | 保留：摘要复制与布局分享均有 pending/session/profile 交错路径，revision 守卫有回归。 |
| 4 | `static/panel-health-calendar.css` | 保留：粗指针日历格不足 44px，横向滚动不改变桌面尺度。 |
| 5 | `static/panel-pwa.js` | 保留：禁用态异步重绘会使原焦点失效，成功/失败恢复和旧会话抑制均可触发。 |
| 6 | `static/panel-source-sla.css` | 保留：同意/导入复选框标签是可操作控件，粗指针目标不足 44px。 |
| 7 | `static/panel-sub-calendar.css` | 保留：7 列日期格在粗指针窄屏下会压缩，44px 列宽并横向滚动有依据。 |
| 8 | `static/source-cards.css` | 保留：对比历史复选框标签缺少粗指针命中区，规则只扩展标签不改布局结构。 |
| 9 | `static/source-sync-status.js` | 保留：加载按钮禁用会使焦点落到 body，成功挂载后的转移路径真实可达。 |
| 10 | `static/style.css` | 保留：透明恢复文件输入可键盘聚焦但原外层标签无 `:focus-visible` 反馈。 |
| 11 | `tests/frontend-a11y-audit.test.mjs` | 保留：新增恢复文件焦点框静态断言，直接锁定上述可见性回归。 |
| 12 | `tests/frontend-command-palette.test.mjs` | 保留：覆盖四种比较符、边界、无效/缺测/零延迟行为。 |
| 13 | `tests/frontend-dashboard-v2.test.mjs` | 保留：覆盖摘要和布局分享的 stale completion、清理及焦点漂移。 |
| 14 | `tests/frontend-node-favorites.test.mjs` | 保留：覆盖删除后焦点转移到下一收藏及顺序变化。 |
| 15 | `tests/frontend-panel-pwa.test.mjs` | 保留：覆盖成功/失败、外部焦点移动和 clear 后不恢复旧焦点。 |
| 16 | `tests/frontend-panel-touch-targets.test.mjs` | 保留：集中验证四类粗指针新目标及两个 7 列日历规则。 |
| 17 | `tests/frontend-source-sync-status.test.mjs` | 保留：覆盖 body 失焦后的成功转移、外部焦点和隐藏面板守卫。 |

无遗留项被无依据回退；所有 17 项均有对应的用户可触发路径或保护性回归依据。

## 误报与未修

- 节点筛选、来源筛选与日历控件出现“全部”或没有可用选项时，表示“不筛选/没有证据”，不会伪装节点数据；缺测延迟、健康率、历史样本继续显示未知而非 0。
- 复制失败后的焦点守卫故意不在用户已移到其他可连接控件时抢回焦点；只有原触发按钮失焦到 `body`、文档根或已断开节点时才恢复，属于预期可达性而非漏恢复。
- `static/` 中仅被 helper 测试引用、没有管理面板运行时消费者的模块，以及未使用的静态选择器，未找到用户可触发影响；不删除、不扩大修复。
- HTML sink、属性引号、`href`/`src` 协议、DOM/localStorage/console 敏感值扫描未形成可触发缺陷；未做真实浏览器、移动设备或读屏器人工验收。

## 测试与预算

- 受影响前端专项（含遗留及本轮相关测试，守卫修正前的完整专项）：**617 pass / 0 fail / 0 skip**；最终守卫修正后锁内 `tests/frontend-import-templates.test.mjs`：**77 pass / 0 fail / 0 skip**；剪贴板回退专项：**7 pass / 0 fail / 0 skip**。
- 完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify`：**4,227 pass / 0 fail / 1 skip**（4,228 项）。TypeScript 检查、完整测试和脚本语法检查通过；语法扫描覆盖 221 个 JavaScript 文件。唯一 skip 为 Windows Unicode checkout 测试所需环境条件缺失。
- `flock ~/workspace/agent-runs/subhub-verify.lock bash -lc 'git diff --check; node --check ...'` 通过；所有改动 JS 与前端测试脚本均通过 `node --check`。
- `static/app.js` 未修改；按测试同款 `node:zlib.gzipSync` 实测 **45,941 / 46,000 字节**，余量 **59 字节**。

## 改动清单

- 静态资源（16）：`static/command-palette.js`、`static/import-templates.js`、`static/node-compare-v2.js`、`static/node-favorites.js`、`static/panel-dashboard-v2.js`、`static/panel-health-calendar.css`、`static/panel-pwa.js`、`static/panel-source-sla.css`、`static/panel-source-sla.js`、`static/panel-sub-calendar.css`、`static/panel-subscription-traffic.js`、`static/settings-browser.js`、`static/source-cards.css`、`static/source-cards.js`、`static/source-sync-status.js`、`static/style.css`。
- 前端回归（13）：`tests/frontend-a11y-audit.test.mjs`、`tests/frontend-command-palette.test.mjs`、`tests/frontend-dashboard-v2.test.mjs`、`tests/frontend-import-templates.test.mjs`、`tests/frontend-node-compare-v2.test.mjs`、`tests/frontend-node-favorites.test.mjs`、`tests/frontend-panel-pwa.test.mjs`、`tests/frontend-panel-source-sla.test.mjs`、`tests/frontend-panel-subscription-traffic.test.mjs`、`tests/frontend-panel-touch-targets.test.mjs`、`tests/frontend-settings-browser.test.mjs`、`tests/frontend-source-cards.test.mjs`、`tests/frontend-source-sync-status.test.mjs`。
- 文档（1）：`docs/panel-check-round15.md`。

总计 **30 个**工作区改动文件（文档计入总数）；改动限于 `static/`、`tests/frontend-*` 与本轮文档。
