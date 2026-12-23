# 管理面板检查 lane：第 27 轮全量复查

## 范围与结论

- 基线为分支 `wz/subhub-check-panel-20261222`、干净 `HEAD a5c9660`（第 26 轮修复，记录的完整 verify 为 4,394 pass / 0 fail / 1 skip）。已先读 `docs/panel-check-round26.md`、`docs/panel-check-round25.md`，并回看第 21 轮记录结构；不回退前轮修复。
- 重新清点并复查 `static/` 全部 **137 项**：72 JS、1 MJS、59 CSS、2 HTML、3 其他资产。任务提示的 136 与当前实际清单相差 1；逐项覆盖 A 竞态/会话、B XSS/敏感值/剪贴板、C 空态/禁用恢复、D 焦点/Tab/roving/粗指针 ≥44px、E `962c604` 未登录门控。
- 本轮确认并修复 **0 项**；未确认新的真实问题。只新增本文档作为零发现记录，不改静态代码或测试，不改变布局、访客展示、管理员隐藏路径或面板数量。
- `panel-session.js` 不是死资产：`index.html` 中 `panel-deferred-assets.js` 先于 `app.js`；deferred registry 按需加载 `/panel-session.js` 并验证 `SubHubSessionBoundary` 已安装。首次 `/api/me` 与显式登录路径在边界脚本就绪前不会继续；边界脚本不属于首屏资源闭包。会话边界测试覆盖超时重试、晚到 load/error、跨标签、登录/注销/注册交错。

## 多角度完整复查

### 静态资产覆盖

以下 137 项均核对入口、装载/引用归属及对应交互状态；无命中或非运行时资产也核对用途，不以 grep 命中清单代替逐项覆盖。

| 资产组 | 已核对文件 |
| --- | --- |
| JS：核心与认证 | `account-security.js`、`app.js`、`auth-readiness.js`、`auth-recovery.js`、`auth-ux.js`、`command-palette.js`、`health-alert-rules.js`、`health-analytics.js`、`health-trends-api.js`、`icons.js`、`personal-download.js`、`runtime-status.js`、`self-security.js` |
| JS/MJS：导入与节点 | `import-preview-v2.js`、`import-recovery-core.mjs`、`import-templates.js`、`keyboard-shortcuts.js`、`mobile-ux.js`、`node-batch-edit.js`、`node-batch.js`、`node-compare-v2.js`、`node-compare.js`、`node-detail.js`、`node-favorites.js`、`node-quality.js`、`node-saved-views.js`、`node-window.js`、`node-workspace.js` |
| JS：面板 A–K | `panel-accessibility.js`、`panel-account-switch.js`、`panel-batch-export.js`、`panel-batch-speed.js`、`panel-business-copy.js`、`panel-chart-png.js`、`panel-dashboard-v2.js`、`panel-data-wizard.js`、`panel-deferred-assets.js`、`panel-health-calendar.js`、`panel-i18n.js`、`panel-keyboard-macros.js` |
| JS：面板 L–S | `panel-layout.js`、`panel-node-map.js`、`panel-node-tags.js`、`panel-observations.js`、`panel-offline-worker.js`、`panel-offline.js`、`panel-onboarding-stats.js`、`panel-onboarding.js`、`panel-performance-budget.js`、`panel-preferences.js`、`panel-pwa.js`、`panel-regions.js`、`panel-session.js`、`panel-settings-backup.js`、`panel-share-card.js`、`panel-share-page-v2.js`、`panel-shortcuts-v2.js`、`panel-source-sla.js`、`panel-sub-calendar.js`、`panel-sub-health.js`、`panel-sub-templates.js`、`panel-subscription-traffic.js`、`panel-sync-timeline.js` |
| JS：其余 | `panel-theme-editor.js`、`panel-weekly-report.js`、`settings-browser.js`、`signed-links.js`、`source-cards.js`、`source-sync-status.js`、`sub-links-ux.js`、`subscription-access.js`、`subscription-tools.js`、`user-workspace.js` |
| CSS：核心/导入/节点 | `account-security.css`、`auth-recovery.css`、`command-palette.css`、`health-alert-rules.css`、`health-analytics.css`、`health-trends-api.css`、`import-preview-v2.css`、`import-templates.css`、`keyboard-shortcuts.css`、`mobile-ux.css`、`node-batch-edit.css`、`node-batch.css`、`node-compare-v2.css`、`node-compare.css`、`node-detail.css`、`node-favorites.css`、`node-window.css`、`offline.css` |
| CSS：面板 A–L | `panel-accessibility.css`、`panel-account-switch.css`、`panel-batch-export.css`、`panel-batch-speed.css`、`panel-chart-png.css`、`panel-dashboard-v2.css`、`panel-data-wizard.css`、`panel-health-calendar.css`、`panel-i18n.css`、`panel-keyboard-macros.css`、`panel-layout.css` |
| CSS：面板 N–P | `panel-node-map.css`、`panel-node-tags.css`、`panel-observations.css`、`panel-offline.css`、`panel-onboarding-stats.css`、`panel-onboarding.css`、`panel-performance-budget.css`、`panel-preferences.css`、`panel-pwa.css` |
| CSS：面板 R–W | `panel-regions.css`、`panel-settings-backup.css`、`panel-share-card.css`、`panel-share-page-v2.css`、`panel-shortcuts-v2.css`、`panel-source-sla.css`、`panel-sub-calendar.css`、`panel-sub-health.css`、`panel-sub-templates.css`、`panel-subscription-traffic.css`、`panel-sync-timeline.css`、`panel-theme-editor.css`、`panel-weekly-report.css` |
| CSS：其余 | `settings-browser.css`、`signed-links.css`、`source-cards.css`、`source-sync-status.css`、`style.css`、`sub-links-ux.css`、`subscription-tools.css`、`user-workspace.css` |
| HTML/其他 | `index.html`、`offline.html`、`_headers`、`panel-offline-icon.svg`、`panel.webmanifest` |

### 竞态与会话矩阵

| 操作组 | 交错与收尾核对 | 结论 |
| --- | --- | --- |
| readiness、认证、session boundary、deferred loader | checking/ready/访客；timeout/error/retry；旧 resolve/reject/finally；注销后新请求；同账号新 epoch/不同账号；共享 Cookie 与跨标签 | generation/request/epoch 所有权仍生效；会话边界先于受保护请求安装，旧结果不跨会话提交；未见新污染或永久 busy。 |
| 国家/节点筛选与语言/库存刷新 | 0→1→多→1→0；失败与恢复；旧读取晚到；焦点 selector 禁用；移焦；注销 | 最新 request/epoch 更新结果；stale 值可清除，旧失败不改新状态；独立操作不依赖空 selector。 |
| 健康趋势/提醒、观测/时间线、同步/流量、批量节点/导出 | 成功/失败、筛选证据变化、关闭重开、角色切换、前一请求晚于新 busy | 前轮 revision/epoch/owner 守卫与清理路径均保留；无本轮确认的旧结果污染。 |
| 订阅工具、节点详情/选择、导入/模板、设置、分享/下载、剪贴板 | 成功/失败、重复点击、输入/格式替换、关闭重开、clear/remount、外部移焦、alice/bob/同账号新 epoch、旧 finally | operation owner/current 检查阻止替代视图污染；旧完成不清新 busy、不写入新账号视图或抢焦。页面不能撤回已写入 OS 的剪贴板内容。 |
| 汇总快照与本机备份 Web Lock；timer/observer/offline/Blob URL | 等锁/拒锁、刷新、clear/remount、授权变化、visibility、旧 observer、URL revoke | 前轮 session/generation/revision 与 stop/disconnect/release 路径仍在；未确认新增泄漏、失效授权写入或永久 busy。 |

### 空态、焦点、触控与门控

- 空态覆盖节点 0/无 facet/筛选 0、地区未完成/失败/无数据/有效数据/stale filter、模板/来源等前轮 0→1→多→1→0、未知与真实 0、访客/普通用户/管理员；有效 stale 项仍可清除，独立动作不因无选择项被连带禁用。
- 焦点覆盖 Tab、原生 select、既有 roving 方向键与 Home/End、禁用/DOM 重绘、成功/失败恢复、外部移焦、隐藏/inert/断连和会话切换；仅在当前动作仍持焦且归属有效时恢复，不假定审计柱是自定义 roving 控件。
- 59 个 CSS 中 57 个有本地 `:focus-visible`；其余由 `style.css` 全局规则覆盖，offline 页另有 `a:focus-visible`。裸 `:focus` 仅显现 skip link，焦点框由 `:focus-visible` 绘制；强制色与高对比规则保留。
- 对所有 **24 个**含 `(pointer: coarse)` 的条件块逐条核对选择器、样式效果及 HTML/JS 生成控件（分布于 21 个 CSS）；含 max-width 与 coarse 合并条件的块也纳入，不只检查测试中精选清单。全量 selector 矩阵如下：

| CSS | 完整核对的 coarse 条件选择器/效果 |
| --- | --- |
| `health-analytics.css` | `.health-analytics-actions`（只调整排列）；`.health-analytics-action`、`.health-analytics-actions button`、`.health-analytics-actions select`、`.health-analytics-history-details > summary`（44px 高） |
| `import-preview-v2.css` | `.import-preview-v2 > details > summary`（44px 高，保留原生 disclosure marker） |
| `import-templates.css` | `.import-templates summary`、`.template-share-registry summary`、`.template-transfer input::file-selector-button`（44px 高） |
| `mobile-ux.css` | `.btn`、`.icon-btn`、`.node-actions .icon-btn`、`.chip`、`.country-chip`、`.quality-badge > summary`、`.import-tab`、`.node-name`、`.nav-item`、`.input`、`.select`、`select`、`textarea`、`.node-check`、`.node-check input[type="checkbox"]`、`.cb-label`、`.cb-label input[type="checkbox"]`（控件/label 命中区至少 44px；checkbox 自身 24px，父命中区 44px） |
| `node-batch.css` | `.batch-undo-history > summary`（44px 高） |
| `panel-dashboard-v2.css` | `.panel-dashboard-v2-actions .btn`、`.panel-dashboard-v2-trend li > button`、`.panel-dashboard-v2-widget-controls button`、`.panel-dashboard-v2-profile-version-actions button`、`.panel-dashboard-v2-profile-transfer-actions button`（后 3 组宽/高均 44px） |
| `panel-health-calendar.css` | `.panel-health-calendar-grid`（7 列最小宽 44px 并局部横滚）；日期按钮与 summary 本身在所有指针下已有 44px 高 |
| `panel-layout.css` | `.panel-layout-library-item input[type="checkbox"]`（44px 高；基础样式同时给 2.75rem 宽度） |
| `panel-node-map.css` | `.panel-node-map-hit`（SVG non-scaling stroke-width 44px，coarse 才启用 pointer events）；`.panel-node-map-svg` 允许 hit stroke 溢出。动态圆点逐个有可交互的透明 hit circle，不作键盘焦点；有可读表格替代入口 |
| `panel-onboarding-stats.css` | `.onboarding-stats summary`（44px 高） |
| `panel-preferences.css` | `body[data-density] .node-actions .icon-btn`、`body[data-density] .node-name`、`body[data-density] .quality-badge > summary`、`body[data-density] .node-check`（高/宽至少 44px，icon button 固定 44px） |
| `panel-share-page-v2.css` | `.panel-share-v2-actions .btn`（44px 高） |
| `panel-shortcuts-v2.css` | `.panel-shortcuts-v2 button`（44px 高） |
| `panel-source-sla.css` | `.panel-source-sla-consent`、`.panel-source-sla-import-include`（44px 高） |
| `panel-sub-calendar.css` | `.sub-calendar-days`（7 列最小宽 44px 并局部横滚）；所有日历 button/summary 在所有指针下已有 44px 高 |
| `panel-sub-health.css` | `.panel-sub-health-drilldown-controls .btn`、`.panel-sub-health-batch > .btn`、`.panel-sub-health-batch-prefix input`（44px 高） |
| `panel-subscription-traffic.css` | `.panel-subscription-traffic-history-actions button`（44px 高） |
| `settings-browser.css` | `.settings-group > h3 button`、`.settings-decision-preview summary`、`.settings-share-batch summary`、`.settings-alert-template summary`（44px 高）；`.settings-alert-bars`（列最小宽 44px 并局部横滚）；`.settings-alert-bars button`（宽/高至少 44px） |
| `source-cards.css` | `.source-card-comparison-history label:has(> input[type="checkbox"])`、`.source-card-layout summary`、`.sub-source summary`、`.source-card-layout-select`、`.source-card-group-title`、`.source-card-menu-trigger`、`.source-card-menu-item`、`.source-card-overview summary`、`.source-card-trend-report details > summary`、`.source-card-report-sharing > summary`、`.source-card-preference-sync > summary`、`.source-card-share-registry > summary`、`.source-card-comparison-history > summary`、`.source-card-anomaly-template-versions > summary`、`.source-card-share-registry-history > summary`、`.source-card-filter-preset-share-bundle > summary`、`.source-card-share-filter-bundle > summary`、`.source-card-share-activity-comparison > summary`、`.source-card-share-filter-breakdown > summary`、`.source-card-coverage-comparison > summary`、`.source-card-trend-statistics summary`、`.source-card-template-backup-presets summary`、`.source-card-template-export-history summary`、`.source-card-share-distribution summary`、`.source-card-reminder-segments summary`、`.source-card-template-export-history li label`、`.source-card-preference-sync-actions .btn`、`.source-card-share-registry-controls .btn`、`.source-card-comparison-history-controls .btn`、`.source-card-comparison-history-controls :is(input, select)`、`.source-card-share-distribution li .btn`、`.source-card-share-distribution-trend li .btn`、`.source-card-history-series-actions .btn`、`.source-card-history-management-actions .btn`、`.source-card-pick`、`.source-card-group-select`、`.source-card-move`、`.source-card-group-name`、`.source-card-trend-reader input::file-selector-button`、`.source-card-template-trend-share-choice`（以上均为 44px 高）；`.source-card-undo-exports > ol > li > input[type="checkbox"]`（宽/高均 44px） |
| `style.css` | `.auth-modes button`、`.link-btn`、`#page-nodes .link-btn`、`.inventory-maintenance summary`、`.dist-row`、`.switch-row`、`.detail-legacy > summary`、`.nav-item.active`、`#page-nodes .input`、`#page-nodes .btn`、`#page-nodes .choice-strip .chip`、`#nodeBatch .cb-label`、`.choice-strip .chip`（至少 44px 高/宽）；`.top-user .icon-btn`、`.hero-actions > .icon-btn`、`.pw-toggle`（44px 宽高）；对应页面及 topbar 选择器均与实际入口交叉核对 |
| `user-workspace.css` | `.user-page-head .icon-btn`、`.user-line-pager .select`、`.user-favorite-toggle`、`.user-favorite-button`、`.user-country-row`（至少 44px 高/宽）；`.user-line-table-head`、`.user-line-row` coarse 规则的首列 44px 是布局列而非替代控件的目标尺寸，收藏实际按钮另有 44px 尺寸 |

该矩阵包含 CSS 选择器规则与其命中目标；`frontend-panel-touch-targets.test.mjs` 的自动断言仍为精选集合，并未宣称自动枚举全部 CSS。逐项人工静态/DOM 交叉检查确认其余选择器同样命中现存交互控件或仅作布局/命中区效果。尚未做真实触屏设备实测。
- `index.html` 初始 checking、访客 Topbar/Shell hidden、readiness 和管理员数据读取路径未变；保留 `962c604` 未登录门控。无 eager script、新增首屏资产或访客展示扩大。

### XSS、敏感值与剪贴板

- `innerHTML|outerHTML|insertAdjacentHTML` 共 45 个引用行、42 个写入 sink：`app.js` 34、`subscription-access.js` 5、`user-workspace.js`/`panel-preferences.js`/`sub-links-ux.js` 各 1 个。逐个核对动态文本/属性 escape、固定模板/枚举/受限数字与 SVG sanitizer；3 个读取仍为可信按钮快照或经过 sanitizer 的 SVG。未发现新增 HTML sink 或危险协议。
- 签名链接等敏感响应仍以 `textContent` 展示并受 owner/revision/epoch guard 约束；未新增跨账号敏感值展示、非必要持久化或静态 `console.*`。已授权管理员原有完整订阅/来源 URL 展示仍可能含凭证，不宣称凭证从不进入 DOM。
- 离线 Worker 仍只缓存固定公开同源资源，不缓存认证/API 业务响应、不离线排队重放；本轮未改 Worker 或公开资源摘要。

## 测试与预算

- 前端专项按 `tests/frontend-*.test.{mjs,ts}` 文件名排序，每 8 个一片、串行执行；全程使用 `flock ~/workspace/agent-runs/subhub-verify.lock`、`NODE_OPTIONS=--max-old-space-size=512` 和 `--test-concurrency=1`。16 片依次通过 **84、180、89、191、170、84、86、66、86、88、84、53、105、225、308、25** 项，合计 **1,924 pass / 0 fail / 0 skip**，覆盖全部 **122** 个前端专项文件。
- 同一锁内完整运行 `npm run verify`：`tsc --noEmit` 通过；测试 **4,394 pass / 0 fail / 1 skip**（4,395 项）；`check:scripts` 检查 **223 个 JavaScript 文件**通过。唯一 skip 是非 Windows 环境无法运行的 Windows Unicode checkout 用例。
- **73 个**静态 JS/MJS 均通过 `node --check`；`git diff --check` 与本文尾随空白检查通过。按仓库 `frontend-panel-performance-budget.test.mjs` 的 `gzipSync` 口径复算：`static/app.js` gzip **45,598 / 46,000 字节**（余 402）；首屏闭包 **37 项（含 HTML）、193,247 / 193,256 字节**（余 9）。`panel-session.js` 不在首屏闭包。

## 边界与改动清单

- 未做真实浏览器、粗指针设备、读屏器、物理跨标签网络或真实 Web Lock/ServiceWorker 生命周期人工验收；Node/VM/CSS 回归不冒充设备验收。
- 本轮预期仅新增本文档（1 个文件）；没有 `static/` 或 `tests/frontend-*` 改动。未改 `src/`、migrations、Wrangler、package、依赖或 CI；未 commit、push、合 main、部署或跑 migration。
