# 管理面板检查 lane：第 25 轮全量复查

## 范围与结论

- 续接分支 `wz/subhub-check-panel-20261222`、基线 `HEAD 6a3af36`。已先读 `docs/panel-check-round24.md`、`docs/panel-check-round23.md`；不回退前轮修复。续接提示所列的 `panel-session.js` 与 `tests/frontend-session-boundary.test.mjs` 已由当前 HEAD 跟踪，均保持原样，不计作本轮新增。
- 重新清点 `static/` 全部 **137 项**（72 JS、1 MJS、59 CSS、2 HTML、3 其他资产），与任务提示 136 项相差 1；本轮逐项检查完整列表，并按 A 竞态/会话、B XSS/敏感值/剪贴板、C 空态/禁用恢复、D 焦点/Tab/roving/触控 ≥44px、E `962c604` 未登录门控交叉复核。
- 本轮确认并修复 **7 类真实问题**，集中在模板库空选择器和操作完成后的焦点保留；A/B/E 未发现新增确认问题。每类修复均配前端回归；不改布局、不加面板、不扩大访客展示、不改变管理员隐藏路径。
- `panel-session.js` 不是死资产：`index.html` 先执行 `panel-deferred-assets.js` 再执行 `app.js`。registry 将 `panelSession` 映射到 `/panel-session.js`，并在加载成功时验证 `window.SubHubSessionBoundary`；`app.js` 的 `loadMe()` 在首次 `/api/me` 前等待边界就绪，登录也走按需加载。未新增首屏脚本，前轮会话回归仍在全量测试范围。

## 发现与修复

| # | 类别 | 触发路径与处理 |
| --- | --- | --- |
| 1 | C/D：模板库空选择器与失焦 | 分享模板库无记录、搜索无匹配或存储不可用时，分组/模板 select 仍可操作；重绘禁用当前选择器后焦点会落空。`static/settings-browser.js` 按有效项重算禁用，多项恢复；仅在可见、当前库且焦点因禁用落空时移至搜索框。删除最后一项时转到名称框，保留保存/接收等独立操作。 |
| 2 | D：订阅工具异步操作失焦 | 来源刷新、下载失败重试和配置复制 success/reject 会禁用焦点按钮；只解禁会丢焦，失败重试出现时也没有可达目标。`static/subscription-tools.js` 按操作 owner/session 恢复原动作或重试/下载目标；不抢外部焦点，不聚焦隐藏、断连或替换后的 UI，不让旧完成释放新操作。 |
| 3 | D：本人安全操作失败失焦 | 修改密码或撤销全部会话失败后恢复按钮，但原焦点已被 disabled 移走。`static/self-security.js` 仅同 generation/session 且焦点因禁用落到空白/断连位置时恢复当前可见操作；外部焦点、隐藏文档/对话框和已失效会话不抢焦。 |
| 4 | D：保存视图删除失焦 | 删除所选视图后重绘；非末项焦点丢失，末项删除才有旧式回退。`static/node-saved-views.js` 在确认删除并且原操作持焦时，剩余列表接焦、无剩余项时名称输入接焦；隐藏、断连、账号切换和外部移焦均不恢复。 |
| 5 | D：布局方案删除失焦 | 二次确认成功后重绘会移除原删除按钮，焦点落至 body；若剩余方案按钮变 disabled，原回退也不可用。`static/panel-layout.js` 仅保留重绘前可识别的动作焦点，disabled 删除动作改回可用名称输入，不抢外部焦点。 |
| 6 | D：本地偏好导入失焦 | 成功应用后禁用仍聚焦的确认按钮，浏览器将焦点退出。`static/panel-preferences.js` 只在同按钮/同根仍有效且焦点未外移时，将焦点移至可见预览；预览隐藏时回退可见输入。后台、隐藏/inert、CSS 不可见、断连、重挂载和外部焦点不抢焦。 |
| 7 | D：legacy 节点“显示更多”分帧失焦 | 渲染分帧期间禁用触发按钮导致非末批键盘焦点丢失；末批无条件聚焦最后节点会抢走等待期间主动移出的焦点。`static/app.js` 仅在原按钮持焦且列表/文档可见时，非末批回到重启按钮、末批回到最后节点；指针激活、隐藏列表/页面和 footer 替换不制造焦点跳转。 |

## 多角度完整复查

### 静态资产覆盖

| 资产组 | 已核对文件 |
| --- | --- |
| JS：核心与认证 | `account-security.js`、`app.js`、`auth-readiness.js`、`auth-recovery.js`、`auth-ux.js`、`command-palette.js`、`health-alert-rules.js`、`health-analytics.js`、`health-trends-api.js`、`icons.js`、`panel-session.js` |
| JS/MJS：导入与节点 | `import-preview-v2.js`、`import-recovery-core.mjs`、`import-templates.js`、`keyboard-shortcuts.js`、`mobile-ux.js`、`node-batch-edit.js`、`node-batch.js`、`node-compare-v2.js`、`node-compare.js`、`node-detail.js`、`node-favorites.js`、`node-quality.js`、`node-saved-views.js`、`node-window.js`、`node-workspace.js` |
| JS：面板 A–K | `panel-accessibility.js`、`panel-account-switch.js`、`panel-batch-export.js`、`panel-batch-speed.js`、`panel-business-copy.js`、`panel-chart-png.js`、`panel-dashboard-v2.js`、`panel-data-wizard.js`、`panel-deferred-assets.js`、`panel-health-calendar.js`、`panel-i18n.js`、`panel-keyboard-macros.js` |
| JS：面板 L–S | `panel-layout.js`、`panel-node-map.js`、`panel-node-tags.js`、`panel-observations.js`、`panel-offline-worker.js`、`panel-offline.js`、`panel-onboarding-stats.js`、`panel-onboarding.js`、`panel-performance-budget.js`、`panel-preferences.js`、`panel-pwa.js`、`panel-regions.js`、`panel-settings-backup.js`、`panel-share-card.js`、`panel-share-page-v2.js`、`panel-shortcuts-v2.js`、`panel-source-sla.js`、`panel-sub-calendar.js`、`panel-sub-health.js`、`panel-sub-templates.js`、`panel-subscription-traffic.js`、`panel-sync-timeline.js` |
| JS：其余面板与入口 | `panel-theme-editor.js`、`panel-weekly-report.js`、`personal-download.js`、`runtime-status.js`、`self-security.js`、`settings-browser.js`、`signed-links.js`、`source-cards.js`、`source-sync-status.js`、`sub-links-ux.js`、`subscription-access.js`、`subscription-tools.js`、`user-workspace.js` |
| CSS：核心/导入/节点 | `account-security.css`、`auth-recovery.css`、`command-palette.css`、`health-alert-rules.css`、`health-analytics.css`、`health-trends-api.css`、`import-preview-v2.css`、`import-templates.css`、`keyboard-shortcuts.css`、`mobile-ux.css`、`node-batch-edit.css`、`node-batch.css`、`node-compare-v2.css`、`node-compare.css`、`node-detail.css`、`node-favorites.css`、`node-window.css`、`offline.css` |
| CSS：面板 A–L | `panel-accessibility.css`、`panel-account-switch.css`、`panel-batch-export.css`、`panel-batch-speed.css`、`panel-chart-png.css`、`panel-dashboard-v2.css`、`panel-data-wizard.css`、`panel-health-calendar.css`、`panel-i18n.css`、`panel-keyboard-macros.css`、`panel-layout.css` |
| CSS：面板 N–P | `panel-node-map.css`、`panel-node-tags.css`、`panel-observations.css`、`panel-offline.css`、`panel-onboarding-stats.css`、`panel-onboarding.css`、`panel-performance-budget.css`、`panel-preferences.css`、`panel-pwa.css` |
| CSS：面板 R–W | `panel-regions.css`、`panel-settings-backup.css`、`panel-share-card.css`、`panel-share-page-v2.css`、`panel-shortcuts-v2.css`、`panel-source-sla.css`、`panel-sub-calendar.css`、`panel-sub-health.css`、`panel-sub-templates.css`、`panel-subscription-traffic.css`、`panel-sync-timeline.css`、`panel-theme-editor.css`、`panel-weekly-report.css` |
| CSS：其余 | `settings-browser.css`、`signed-links.css`、`source-cards.css`、`source-sync-status.css`、`style.css`、`sub-links-ux.css`、`subscription-tools.css`、`user-workspace.css` |
| HTML/离线/声明 | `index.html`、`offline.html`、`_headers`、`panel-offline-icon.svg`、`panel.webmanifest` |

### 竞态与会话矩阵

| 操作组 | 交错与收尾检查 | 结论 |
| --- | --- | --- |
| readiness、认证、session boundary、deferred loader | checking/ready/访客；timeout/error/retry；旧 resolve/reject/finally；注销后新请求；不同账号和同账号新 epoch | request/generation/epoch 仍拦截旧结果；`panel-session.js` 在首个受保护请求前安装，非死资产。 |
| 共享 Cookie、跨标签与显式登录 | marker 在请求发出前、响应头或 body 完成前变化；响应乱序；存储不可用；公开注册之后显式登录 | 前轮 owner 守卫、同步清理和失败关闭保留；不改 Cookie 的公开注册不收养另一标签会话。 |
| 健康趋势/提醒、观测/时间线、同步/流量、批量节点及导出 | 读写成功/失败、筛选证据变化、关闭重开、角色切换、上一次结束晚于新 busy | 复核前轮 revision/epoch 与焦点恢复，未新增可复现的旧结果污染。 |
| 订阅工具、节点详情/选择、导入/模板、设置、分享/下载、clipboard | 成功/失败、重复点击、输入/格式替换、关闭重开、clear/remount、外部移焦、跨账号和旧 finally | operation owner/current 检查仍生效；旧完成不写入替代视图、不释放新 busy、不聚焦新会话。系统剪贴板已写入内容不可由页面回撤。 |
| 汇总快照与本机备份 Web Lock | 等锁/拒锁、普通刷新、clear/remount、同账号新 epoch、等锁时主动移焦 | 回调核验归属；普通刷新或移焦不取消同会话的合法写操作。 |
| 轮询、timer、observer、离线与 Blob URL | pause/resume、visibility、授权变化、清理、旧 observer、URL revoke | 保留前轮 stop/disconnect/释放路径；未发现可复现的新泄漏或永久 busy。 |

### 空态与禁用恢复矩阵

- 模板库真实项 0→1→多→1→0、搜索 0 match→有 match、存储损坏/不可用/恢复、account A/B；按有效结果禁用无可选项 selector，保存与接收独立可用。
- 订阅工具无来源/读取失败/重试、导出成功/失败、配置复制成功/拒绝；按钮、生成结果和格式变化后按新状态重算，独立操作不因 selector 空态被误禁。
- 保存视图/布局方案删除非末项、最后项、禁用新动作、外部 focus、隐藏/断连；确认状态与后续可用目标相符。
- 偏好导入有效/失效预览、预览隐藏、表单可见、按钮禁用与语言重绘；导入只改本机偏好，不把跨账号值误用到服务端。
- legacy 节点列表 300 条分批、末批移除 footer、分帧时外移焦、页面隐藏及 footer 替换；键盘和指针路径分别检查。
- 节点/筛选 0、来源未读/失败/无记录、未知与真实 0、普通/管理员/访客态沿用前轮空态区分；没有以未知数据伪装 0。

### 焦点、触控与未登录门控

- 检查 `:focus-visible` 绘制、Tab 路径、原生 select/roving 键盘路径、按钮禁用/DOM 重绘后的恢复目标；焦点恢复必须保留当前动作 owner，并在外部焦点、隐藏/inert/断连或新会话时停止。
- **59 个 CSS** 中 57 个有本地 `:focus-visible`；另两个由 `style.css` 全局规则覆盖，离线页有独立的 `a:focus-visible`。裸 `:focus` 仅用于显现 skip link，轮廓仍由 `:focus-visible` 绘制；保留强制色及高对比规则。
- coarse-pointer 选择器与 JS/HTML 生成控件、文件选择器、地图、日历和趋势命中区域交叉核对；按页面加载顺序检查 `style.css` 与 `mobile-ux.css` 的 ≥44px 兜底。健康趋势的小图形点仍沿用等价可展开文字表入口，不把小点自身记作 ≥44px。未改尺寸、布局或面板数量，未做真实触屏实测。
- `index.html` 初始 checking 状态、访客 Topbar/Shell 隐藏、认证 readiness 与管理员数据路径未改；保留 `962c604` 的未登录门控。`app.js` 的执行差异只涉及 legacy 分批渲染焦点，其他差异为节省 gzip 的注释精简；`style.css` 只删注释，`index.html` 未改。

### XSS、敏感值与剪贴板

- `innerHTML|outerHTML|insertAdjacentHTML` 仍为 45 个引用行、42 个写入 sink；逐个复核 `app.js` 34、`subscription-access.js` 5、`user-workspace.js` / `panel-preferences.js` / `sub-links-ux.js` 各 1 个写入。动态文本/属性使用既有 escape，其他为固定模板、枚举、受限数字/QR 矩阵；3 个读取仍是可信按钮快照与 SVG 进入 sanitizer。未发现本轮新增 HTML 注入或危险协议。
- 管理员已授权的订阅/来源完整 URL 是既有业务展示，不能声称凭证不进 DOM；本轮没有新增跨账号敏感值展示、非必要持久化或静态 `console.*`。clipboard 只管理本页后续状态，不声称可以撤回 OS 已接收内容。
- 离线 Worker 仍只缓存固定公开同源资源，不缓存认证/API 业务响应、不离线排队重放；本轮未改 Worker 或公开资源摘要。

## 测试与预算

- 在 `flock ~/workspace/agent-runs/subhub-verify.lock` 下以 `NODE_OPTIONS=--max-old-space-size=512`、`--test-concurrency=1`，对 **122 个** `frontend-*.test.{mjs,ts}` 排序后每片 8 文件串行运行。最终 16 片依次通过 **84、179、88、191、165、84、86、66、86、88、84、53、105、223、308、25** 项，合计 **1,915 pass / 0 fail / 0 skip**。中途试跑不计入最终结果；没有等待内存阈值。
- 同锁运行完整 `npm run verify`：`tsc --noEmit` 通过，**4,385 pass / 0 fail / 1 skip**（共 4,386 项），`check:scripts` 检查 **223 个 JavaScript 文件**通过。唯一跳过项是非 Windows 环境下的 Windows Unicode checkout 用例，与前轮一致。
- **73 个**静态 JS/MJS、**94 个**前端 MJS 均通过 `node --check`；`git diff --check` 与新增文档的空白检查通过。TypeScript 前端专项由 `tsx` 实际执行。
- gzip 使用 Node `zlib.gzipSync` 逐资源求和：`static/app.js` **45,593 / 46,000 字节**（基线 45,567），首屏 **37 项（含 HTML）、193,230 / 193,256 字节**（基线 193,162）。性能预算专项通过，阈值未改；剥除注释和空行后 `style.css` 与基线一致。

## 边界与改动清单

- 改动只涉及 `static/`、`tests/frontend-*` 与本文；未改 `src/`、migrations、Wrangler、package、依赖或 CI，未 commit、push、合 main、部署或跑 migration。
- 未进行真实浏览器、粗指针设备、读屏器、物理跨标签网络或真实 Web Lock/ServiceWorker 生命周期人工验收；VM/Node/CSS 静态回归不冒充设备验收。
- 共 **19 个文件**：静态资产 8（`app.js`、`node-saved-views.js`、`panel-layout.js`、`panel-preferences.js`、`self-security.js`、`settings-browser.js`、`style.css`、`subscription-tools.js`）。
- 前端回归 10：`frontend-node-facets.test.ts`、`frontend-node-focus.test.mjs`、`frontend-node-quality.test.ts`、`frontend-node-workspace.test.ts`、`frontend-panel-layout.test.mjs`、`frontend-panel-preferences.test.mjs`、`frontend-saved-views.test.mjs`、`frontend-self-security.test.mjs`、`frontend-settings-browser.test.mjs`、`frontend-subscription-tools.test.mjs`；文档 1（本文）。
