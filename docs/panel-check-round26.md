# 管理面板检查 lane：第 26 轮全量复查

## 范围与结论

- 基线为分支 `wz/subhub-check-panel-20261222`、干净 `HEAD 1e503bf`（含第 25 轮修复）。已先读第 25、24 轮并沿用第 21 轮记录结构；不回退前轮。`panel-session.js` 与会话边界回归由基线跟踪，不计为本轮新增。
- 实点 `static/` 共 **137 项**：72 个 JS、1 个 MJS、59 个 CSS、2 个 HTML、3 个其他资产；与较早任务清单的 136 相差 1。按 A 竞态/会话、B XSS/敏感值/剪贴板、C 空态/禁用恢复、D 焦点/Tab/roving/粗指针 ≥44px、E `962c604` 未登录门控交叉复查。
- 确认并修复 **5 类真实问题**，覆盖空筛选、登出/失败复位、异步签名链接焦点和两处粗指针 disclosure 命中区；均补前端回归。A 的跨操作会话/旧完成矩阵、B 与 E 未发现新增确认问题。
- `index.html` 先加载 `panel-deferred-assets.js` 再执行 `app.js`；deferred registry 将 `panelSession` 映射到 `/panel-session.js`，并校验 `SubHubSessionBoundary` 已安装。`loadMe()` 在首次 `/api/me` 前等待边界，显式登录也按需等待；该资产不是死资产，也不在首屏闭包内。
- 本轮只改 `static/`、`tests/frontend-*` 和本文；不改布局、不增加面板、不扩大访客展示、不改变管理员隐藏路径。

## 发现与修复

| # | 类别 | 触发路径与处理 |
| --- | --- | --- |
| 1 | C/D：空节点筛选与失焦 | 节点库存无协议/来源值时，无占位选择器仍可操作；重绘将正在聚焦的 selector 禁用后还会失焦。`static/app.js` 按真实 facet 值禁用 no-op selector；保留现有 stale 值选项以便清除；仅在节点页且当前 selector 正持焦时移至节点搜索框，不抢外部焦点。 |
| 2 | C：地区筛选失败/登出复位 | `/api/countries` 最新读取失败且没有有效地区/分组时，旧实现吞掉错误并让空筛选器保持 enabled；登出清空地区选项后也未禁用它。失败分支按 request/epoch 守卫重算，登出清空后立即禁用；仍有 stale filter 时保留可清除项，旧失败不改新状态。 |
| 3 | D：签名链接异步操作失焦 | 签发或撤销会禁用/替换当前按钮，完成后焦点落空。`static/signed-links.js` 只在原动作持焦、owner/revision 仍有效且焦点因禁用落到空白/断连处时恢复至当前可用动作或反馈；外部移焦、隐藏 UI、过期会话不抢焦。成功与失败目标分别按当前列表状态选择。 |
| 4 | D：导入预览 disclosure 粗指针 | 导入预览顶层 details 的 summary 未命中 ≥44px 粗指针目标。`static/import-preview-v2.css` 增加局部 `min-height:44px` 与 pointer cursor，不设 `display:flex`，保留原生 disclosure marker；细指针布局不变。 |
| 5 | D：legacy 详情 disclosure 粗指针 | 节点详情的 `.detail-legacy > summary` 未命中已有 coarse-pointer 尺寸兜底。`static/style.css` 将精确选择器加入既有 ≥44px 规则；不变更详情结构或普通指针布局。 |

## 多角度复查

### 资产清单

- **JS/MJS（73）**：`account-security.js`、`app.js`、`auth-readiness.js`、`auth-recovery.js`、`auth-ux.js`、`command-palette.js`、`health-alert-rules.js`、`health-analytics.js`、`health-trends-api.js`、`icons.js`；`import-preview-v2.js`、`import-recovery-core.mjs`、`import-templates.js`、`keyboard-shortcuts.js`、`mobile-ux.js`、`node-batch-edit.js`、`node-batch.js`、`node-compare-v2.js`、`node-compare.js`、`node-detail.js`、`node-favorites.js`、`node-quality.js`、`node-saved-views.js`、`node-window.js`、`node-workspace.js`；`panel-accessibility.js`、`panel-account-switch.js`、`panel-batch-export.js`、`panel-batch-speed.js`、`panel-business-copy.js`、`panel-chart-png.js`、`panel-dashboard-v2.js`、`panel-data-wizard.js`、`panel-deferred-assets.js`、`panel-health-calendar.js`、`panel-i18n.js`、`panel-keyboard-macros.js`、`panel-layout.js`、`panel-node-map.js`、`panel-node-tags.js`、`panel-observations.js`、`panel-offline-worker.js`、`panel-offline.js`、`panel-onboarding-stats.js`、`panel-onboarding.js`、`panel-performance-budget.js`、`panel-preferences.js`、`panel-pwa.js`、`panel-regions.js`、`panel-session.js`、`panel-settings-backup.js`、`panel-share-card.js`、`panel-share-page-v2.js`、`panel-shortcuts-v2.js`、`panel-source-sla.js`、`panel-sub-calendar.js`、`panel-sub-health.js`、`panel-sub-templates.js`、`panel-subscription-traffic.js`、`panel-sync-timeline.js`、`panel-theme-editor.js`、`panel-weekly-report.js`；`personal-download.js`、`runtime-status.js`、`self-security.js`、`settings-browser.js`、`signed-links.js`、`source-cards.js`、`source-sync-status.js`、`sub-links-ux.js`、`subscription-access.js`、`subscription-tools.js`、`user-workspace.js`。
- **CSS（59）**：`account-security.css`、`auth-recovery.css`、`command-palette.css`、`health-alert-rules.css`、`health-analytics.css`、`health-trends-api.css`、`import-preview-v2.css`、`import-templates.css`、`keyboard-shortcuts.css`、`mobile-ux.css`、`node-batch-edit.css`、`node-batch.css`、`node-compare-v2.css`、`node-compare.css`、`node-detail.css`、`node-favorites.css`、`node-window.css`、`offline.css`；`panel-accessibility.css`、`panel-account-switch.css`、`panel-batch-export.css`、`panel-batch-speed.css`、`panel-chart-png.css`、`panel-dashboard-v2.css`、`panel-data-wizard.css`、`panel-health-calendar.css`、`panel-i18n.css`、`panel-keyboard-macros.css`、`panel-layout.css`、`panel-node-map.css`、`panel-node-tags.css`、`panel-observations.css`、`panel-offline.css`、`panel-onboarding-stats.css`、`panel-onboarding.css`、`panel-performance-budget.css`、`panel-preferences.css`、`panel-pwa.css`、`panel-regions.css`、`panel-settings-backup.css`、`panel-share-card.css`、`panel-share-page-v2.css`、`panel-shortcuts-v2.css`、`panel-source-sla.css`、`panel-sub-calendar.css`、`panel-sub-health.css`、`panel-sub-templates.css`、`panel-subscription-traffic.css`、`panel-sync-timeline.css`、`panel-theme-editor.css`、`panel-weekly-report.css`；`settings-browser.css`、`signed-links.css`、`source-cards.css`、`source-sync-status.css`、`style.css`、`sub-links-ux.css`、`subscription-tools.css`、`user-workspace.css`。
- **HTML/其他（5）**：`index.html`、`offline.html`、`_headers`、`panel-offline-icon.svg`、`panel.webmanifest`。全部 137 项进入静态清单与交叉路径复核；无命中资产亦核对其入口、装载归属或静态用途。

### 竞态与会话矩阵

| 操作组 | 交错与收尾核对 | 结论 |
| --- | --- | --- |
| readiness、认证、session boundary、deferred loader | checking/ready/访客；timeout/error/retry；旧 resolve/reject/finally；注销后新请求；同账号新 epoch/不同账号 | generation/request/epoch 仍阻止旧结果越权；边界脚本在受保护请求前安装，原有失败重试保留。 |
| 国家/节点筛选与语言/库存刷新 | 0→1→多→1→0；失败与恢复；旧读取晚到；持焦 selector 被禁用；外移焦点；注销 | 结果按最新 request/epoch 更新；保留 stale 选择的清除路径；焦点不被旧结果或空 selector 丢失。 |
| 健康趋势/提醒、观测/时间线、同步/流量、批量节点/导出 | 读写成功/失败、筛选证据变化、关闭重开、角色切换、上一次结束晚于新 busy | 前轮 revision/epoch/owner 守卫与清理路径继续通过，无新确认的旧结果污染。 |
| 订阅工具、节点详情/选择、导入/模板、设置、分享/下载、clipboard | 成功/失败、重复点击、输入/格式替换、关闭重开、clear/remount、外部移焦、alice/bob/同账号新 epoch、旧 finally | operation owner/current 检查继续阻止替代视图污染；不声称网页可撤回已写入 OS 的剪贴板内容。 |
| 汇总快照与本机备份 Web Lock、轮询/timer/observer/离线/Blob URL | 等锁/拒锁、普通刷新、clear/remount、授权变化、visibility、旧 observer、URL revoke | 前轮 session/generation/revision、stop/disconnect/release 路径保留；未确认本轮新泄漏或永久 busy。 |

### 空态、焦点、触控与门控

- 空态覆盖节点 0/无 facet/筛选 0、地区读取未完成/失败/无数据/有效数据/stale filter、模板/来源等前轮 0→1→多→1→0、未知与真实 0、普通/管理员/访客。独立操作不因无 selector 项被连带禁用。
- 焦点覆盖 Tab、原生 select、既有 roving 方向键/ Home/End、按钮禁用与 DOM 重绘、成功/失败回退、外部移焦和隐藏/inert/断连；不把审计柱假定成自定义 roving 控件，不在外部焦点或旧会话下强抢焦点。
- 59 个 CSS 中 57 个含本地 `:focus-visible`；其余由 `style.css` 全局规则覆盖，offline 页另有 `a:focus-visible`。裸 `:focus` 仅显现 skip link，焦点框仍由 `:focus-visible` 绘制；保留强制色与高对比规则。
- coarse-pointer 选择器与 DOM/JS 生成控件逐项静态交叉匹配；本轮新增的两个 disclosure 选择器都命中实际 DOM，局部最小高度为 44px。触控回归是精选选择器表，不宣称自动穷举所有控件；未做真实触屏实测。未改布局、fine-pointer 尺寸或增加面板。
- `index.html` 初始 checking、访客 Topbar/Shell hidden、readiness 和管理员数据读取路径未改；保留 `962c604` 未登录门控。不增加 eager script、不扩大首屏资产闭包。

### XSS、敏感值与剪贴板

- `innerHTML|outerHTML|insertAdjacentHTML` 仍为 **45 个引用行、42 个写入 sink**：`app.js` 34、`subscription-access.js` 5、`user-workspace.js`/`panel-preferences.js`/`sub-links-ux.js` 各 1 个写入。动态文本/属性沿用 escape；其余为固定模板、枚举、受限数字/QR 矩阵。3 个读取仍是可信按钮快照与 SVG 序列化，SVG 进入既有 sanitizer；本轮没有新增 HTML sink。
- 签名链接仍以 `textContent` 展示响应敏感值，owner/revision/epoch guard 未放宽；未新增危险协议、跨账号旧结果、非必要持久化或静态 `console.*`。已授权管理员原有完整订阅/来源 URL 展示仍可能包含凭证，不能声称凭证从不进入 DOM。
- 离线 Worker 仍只缓存固定公开同源资源，不缓存认证/API 业务响应、不离线排队重放；本轮未改 Worker、静态白名单或公开资源摘要。

## 测试与预算

- 全部 **122 个** `frontend-*.test.{mjs,ts}` 排序后每 8 个一片串行运行，使用 `flock ~/workspace/agent-runs/subhub-verify.lock`、`NODE_OPTIONS=--max-old-space-size=512` 与 `--test-concurrency=1`；16 片依次通过 **84、180、89、191、170、84、86、66、86、88、84、53、105、225、308、25** 项，合计 **1,924 pass / 0 fail / 0 skip**。中间探索/修锚点运行不计正式数。
- 同一锁内完整运行 `npm run verify`：`tsc --noEmit` 通过；测试 **4,394 pass / 0 fail / 1 skip**（4,395 项）；`check:scripts` 检查 **223 个 JavaScript 文件**通过。唯一 skip 为非 Windows 环境无法运行的 Windows Unicode checkout 用例。
- **73 个**静态 JS/MJS 均通过 `node --check`，`git diff --check` 通过；`static/app.js` gzip **45,598 / 46,000 字节**，首屏 **37 项（含 HTML）、193,247 / 193,256 字节**。预算上限未改，`panel-session.js` 不进入首屏闭包。

## 边界与改动清单

- 未进行真实浏览器、粗指针设备、读屏器、物理跨标签网络或真实 Web Lock/ServiceWorker 生命周期人工验收；Node/VM/CSS 断言不冒充设备验收。
- 本轮共 **16 个文件**：静态资产 4 个（`app.js`、`import-preview-v2.css`、`signed-links.js`、`style.css`）；前端回归 11 个（`frontend-auth-visibility.test.mjs`、`frontend-import-preview-v2.test.mjs`、`frontend-node-action-races.test.ts`、`frontend-node-facets.test.ts`、`frontend-node-quality.test.ts`、`frontend-node-workspace.test.ts`、`frontend-panel-seven-integration.test.mjs`、`frontend-panel-thirteen-integration.test.mjs`、`frontend-panel-touch-targets.test.mjs`、`frontend-races.test.ts`、`frontend-signed-links.test.mjs`）；文档 1 个（本文）。改动只在 `static/`、`tests/frontend-*` 与本文；未改 `src/`、migrations、Wrangler、package、依赖或 CI；未 commit、push、合 main、部署或跑 migration。
