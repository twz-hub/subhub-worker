# 管理面板检查 lane：第 23 轮全量复查

## 范围与结论

- 本次续接进入分支 `wz/subhub-check-panel-20261222`、`HEAD afe08aa`，遗留 2 个前端测试文件和本文草稿。已先读 `docs/panel-check-round22.md`、`docs/panel-check-round21.md`，不 reset、不回退前轮修复。更早续接提示中的 15 文件已不再以该状态存在；`panel-session.js`、会话边界回归及第 22 轮修复已被 HEAD 跟踪，不重做、不无依据删除。
- 复查 `static/` 全部 **137 个文件**：72 个 JS、1 个 MJS、59 个 CSS、2 个 HTML，以及 `_headers`、离线图标与 `panel.webmanifest`。按 A 竞态/会话、B XSS/敏感值/剪贴板、C 空控件/空态/禁用恢复、D 焦点/Tab/roving/触控、E `962c604` 未登录门控交叉检查。
- 本轮确认 **6 类新增真实问题**，均有前端回归；C 空态/禁用恢复、XSS/敏感值、其余触控与门控路径无新增确认发现。前轮第 21、22 轮修复与回归继续保留。
- 仅改 `static/`、`tests/frontend-*` 与本文；不改布局、不增加面板、不扩大访客展示、不改管理员隐藏路径，不动 `src/`、migrations、Wrangler、依赖或 CI。未 commit、push、合 main、部署或跑 migration。

## 发现与修复

| # | 类别 | 触发路径与处理 |
| --- | --- | --- |
| 1 | A：公开注册与共享会话守卫 | 标签 A 已安装共享会话边界、标签 B 切号后，A 仍可提交公开 `/api/register`；原通用 `/api/*` 捕获器会在发送前因 marker 不匹配而拒绝。存储随后不可用时相同。`static/panel-session.js` 仅将不改 Cookie 的注册请求排除 owner/响应守卫；不收养其他标签会话、不发布 marker，受保护 API 继续关闭。`tests/frontend-session-boundary.test.mjs` 覆盖成功注册、网络/服务端失败重试、storage 不可用、受保护请求仍阻断及之后显式登录。 |
| 2 | D：快捷键参考复制焦点 | 聚焦“复制当前快捷键”后，剪贴板写入期间按钮 disabled 让焦点离开；成功/失败只恢复 busy/disabled。`static/panel-shortcuts-v2.js` 只在同操作仍有效、面板/文档可见且焦点因禁用落至空白或断开节点时恢复；实时偏好更新令筛选变空时回退搜索。外部移焦、未聚焦发起、隐藏/inert/aria-hidden、clear/remount、epoch/授权变化与旧完成不抢焦点。 |
| 3 | D：签名链接复制焦点 | 复制成功后按钮重新启用但键盘焦点丢失；失败回退预览若详情收起或祖先隐藏也不能成为目标。`static/signed-links.js` 按当前记录/owner/有效期核验；成功回复制按钮，失败回可见预览。撤销、过期、收起 details、重绘/remount、外部焦点与新会话不会被旧结果聚焦。 |
| 4 | D：节点对比 v2 复制焦点/旧摘要 | 复制按钮 disabled 后失焦，原 finally 只解禁；等待期间选择/证据/会话改变时不能再反馈或启用旧摘要。`static/node-compare-v2.js` 复核 request、授权/epoch、所选列和摘要；仍 current 时恢复复制动作，目标不可用时回退关闭按钮/内容区，数据失效时保持禁用。清除/重开/刷新、隐藏对话框、外部焦点和旧请求矩阵均有回归。 |
| 5 | D：匿名分享卡片复制焦点 | `static/panel-share-card.js` 在写剪贴板期间禁用复制按钮且未恢复焦点。只在同一预览、实时匿名摘要、授权/epoch 与可见面板仍匹配时恢复；成功回复制按钮，false/reject 回预览。隐私选项/数据改变、clear/remount 与外部移焦不恢复旧焦点。 |
| 6 | D：匿名分享页导出焦点 | `static/panel-share-page-v2.js` 在复制/下载期间禁用发起按钮；完成时仅解锁。相同 owner/预览/操作且焦点仍是禁用造成的空白时恢复原动作；审核窗口到期则转移到生成按钮。外部移焦、失效预览、隐藏面板、clear/remount 与旧操作不得抢焦点。 |

## 资产覆盖

| 资产组 | 核对文件 |
| --- | --- |
| JS：核心与认证 | `account-security.js`、`app.js`、`auth-readiness.js`、`auth-recovery.js`、`auth-ux.js`、`command-palette.js`、`health-alert-rules.js`、`health-analytics.js`、`health-trends-api.js`、`icons.js`、`panel-session.js` |
| JS/MJS：导入与节点 | `import-preview-v2.js`、`import-recovery-core.mjs`、`import-templates.js`、`keyboard-shortcuts.js`、`mobile-ux.js`、`node-batch-edit.js`、`node-batch.js`、`node-compare-v2.js`、`node-compare.js`、`node-detail.js`、`node-favorites.js`、`node-quality.js`、`node-saved-views.js`、`node-window.js`、`node-workspace.js` |
| JS：面板 A–K | `panel-accessibility.js`、`panel-account-switch.js`、`panel-batch-export.js`、`panel-batch-speed.js`、`panel-business-copy.js`、`panel-chart-png.js`、`panel-dashboard-v2.js`、`panel-data-wizard.js`、`panel-deferred-assets.js`、`panel-health-calendar.js`、`panel-i18n.js`、`panel-keyboard-macros.js` |
| JS：面板 L–S | `panel-layout.js`、`panel-node-map.js`、`panel-node-tags.js`、`panel-observations.js`、`panel-offline-worker.js`、`panel-offline.js`、`panel-onboarding-stats.js`、`panel-onboarding.js`、`panel-performance-budget.js`、`panel-preferences.js`、`panel-pwa.js`、`panel-regions.js`、`panel-settings-backup.js`、`panel-share-card.js`、`panel-share-page-v2.js`、`panel-shortcuts-v2.js`、`panel-source-sla.js`、`panel-sub-calendar.js`、`panel-sub-health.js`、`panel-sub-templates.js`、`panel-subscription-traffic.js`、`panel-sync-timeline.js` |
| JS：其余入口 | `panel-theme-editor.js`、`panel-weekly-report.js`、`personal-download.js`、`runtime-status.js`、`self-security.js`、`settings-browser.js`、`signed-links.js`、`source-cards.js`、`source-sync-status.js`、`sub-links-ux.js`、`subscription-access.js`、`subscription-tools.js`、`user-workspace.js` |
| CSS：核心/导入/节点 | `account-security.css`、`auth-recovery.css`、`command-palette.css`、`health-alert-rules.css`、`health-analytics.css`、`health-trends-api.css`、`import-preview-v2.css`、`import-templates.css`、`keyboard-shortcuts.css`、`mobile-ux.css`、`node-batch-edit.css`、`node-batch.css`、`node-compare-v2.css`、`node-compare.css`、`node-detail.css`、`node-favorites.css`、`node-window.css`、`offline.css` |
| CSS：面板 A–L | `panel-accessibility.css`、`panel-account-switch.css`、`panel-batch-export.css`、`panel-batch-speed.css`、`panel-chart-png.css`、`panel-dashboard-v2.css`、`panel-data-wizard.css`、`panel-health-calendar.css`、`panel-i18n.css`、`panel-keyboard-macros.css`、`panel-layout.css` |
| CSS：面板 N–P | `panel-node-map.css`、`panel-node-tags.css`、`panel-observations.css`、`panel-offline.css`、`panel-onboarding-stats.css`、`panel-onboarding.css`、`panel-performance-budget.css`、`panel-preferences.css`、`panel-pwa.css` |
| CSS：面板 R–W | `panel-regions.css`、`panel-settings-backup.css`、`panel-share-card.css`、`panel-share-page-v2.css`、`panel-shortcuts-v2.css`、`panel-source-sla.css`、`panel-sub-calendar.css`、`panel-sub-health.css`、`panel-sub-templates.css`、`panel-subscription-traffic.css`、`panel-sync-timeline.css`、`panel-theme-editor.css`、`panel-weekly-report.css` |
| CSS：其余 | `settings-browser.css`、`signed-links.css`、`source-cards.css`、`source-sync-status.css`、`style.css`、`sub-links-ux.css`、`subscription-tools.css`、`user-workspace.css` |
| HTML/离线/声明 | `index.html`、`offline.html`、`_headers`、`panel-offline-icon.svg`、`panel.webmanifest` |

## 多角度复查

### A：竞态与会话

- 保留 readiness/auth/延迟资源超时、失败、重试、旧 resolve/reject/finally、注销后新请求和 request owner 检查；复核第 22 轮 `/api/me` 前安装边界、共享 Cookie 切号发送/响应头/body 归属、Set-Cookie 倒序与同账号新 epoch 回归。
- 交叉检查健康趋势/提醒、同步/观测/时间线、来源 SLA/流量、批量节点、导入/模板/设置恢复、分享/报告/详情链接、Web Lock、observer/timer 与 Blob URL 的成功/失败/取消/关闭重开/过滤变化/授权变化和晚到清理路径。没有绕过 owner/revision 守卫的新增确认问题。
- `panel-session.js` 不是死资产：`index.html` 先加载 `panel-deferred-assets.js` 再加载 `app.js`；deferred registry 的 `panelSession` 映射至 `/panel-session.js`，真实 `loadMe()` 在首个 `/api/me` 前等待加载，登录路径也按需要加载边界。未额外加入 eager script。

### B：XSS、敏感值与剪贴板

- `innerHTML|outerHTML|insertAdjacentHTML` 共 **45 个引用行**：40 个 `innerHTML` 写入、2 个 `insertAdjacentHTML` 写入、3 个读取；42 个写入 sink 逐项核对。`app.js` 34 处、`subscription-access.js` 5 处、`user-workspace.js`/`panel-preferences.js`/`sub-links-ux.js` 各 1 处。动态文本/属性经五字符 escape 或 `deps.esc`；其他是固定模板、图标枚举、受限数字/二维码矩阵或可信按钮快照。PNG SVG 序列化进入严格标签/属性/协议 sanitizer；无新 XSS sink。
- 已授权管理员来源 URL / 完整订阅 URL 仍是既有业务展示，不能声称凭证从不进 DOM；未发现新未授权/跨账号展示、额外持久化或静态 `console.*` 输出。系统剪贴板已接收内容不可回撤；旧操作只可阻止后续反馈/聚焦/面板污染，不虚称能清空 OS 剪贴板。
- 离线 Worker 仍仅缓存 3 个固定同源、无 query 的公开 GET 资源，不缓存 API/业务响应、不排队重放；离线 HTML/CSS/SVG 的 SHA-256 与 `PUBLIC_DIGESTS` 逐项一致。

### C：空态与禁用恢复

- 复核全部静态 JS/MJS 的选择器/禁用赋值点，并重点核对 `source-cards.js`、`settings-browser.js`、`panel-dashboard-v2.js`：0→1→多→1→0、有效空占位、固定枚举与独立动作。单项对比/回读控件不足 2 项时禁用；可独立操作的数据/导出动作不连带禁用。未观测/未知保持未知，不冒充真实 0。
- 节点/筛选 0，来源未读/失败/空，健康/延迟/流量未知和真实 0，访客/用户/管理员及 storage unavailable 均与现有状态机对应。本轮没有 C 类新增确认问题；第 21、22 轮 selector 修复没有回退。

### D/E：焦点、触控与门控

- 59 个 CSS 中 57 个有本地 `:focus-visible`；`account-security.css` 与 `panel-subscription-traffic.css` 由 `style.css` 全局 `:where(...)` 规则覆盖，offline 页另有自身 `a:focus-visible`。唯一裸 `:focus` 是隐藏 skip link 的显现规则，轮廓仍只由 `:focus-visible` 绘制；高对比/强制色和地图 stroke 焦点指示保留。
- 交叉核对 Tab、方向键/Home/End/roving 唯一入口、禁用与 DOM 替换后的焦点恢复/不抢外部焦点；完整 coarse-pointer 选择器与生成控件、summary/label/文件选择器、地图、日历和趋势相对照。宽屏非活动导航曾疑似小于 44px，但后加载的 `mobile-ux.css` 在 coarse 下已统一提供 ≥44px 兜底，故排除生产缺陷；本轮只增强相应测试覆盖，不改 CSS。健康趋势点自身尺寸例外沿用第 21/22 轮：summary 可展开有 ≥44px 命中区域的等价完整文字表，不声称小点本身达标。
- `962c604` 路径继续保留：`body[data-auth-state="checking"]`、Topbar/Shell 初始 hidden、readiness/兜底先隐藏再确认认证；共享边界安装与角色确认早于受保护/管理员读取。未扩大访客展示、不新增面板或 eager 业务读取。

## 测试与预算

- 全部 **122 个** `frontend-*.test.{ts,mjs}` 文件按排序后的 16 文件分片，使用 `flock ~/workspace/agent-runs/subhub-verify.lock`、`NODE_OPTIONS=--max-old-space-size=512` 与 `--test-concurrency=1` 串行重跑。8 片分别 **259、279、240、151、170、131、314、322 pass**，均 **0 fail / 0 skip**，合计 **1,866/0/0**。
- 受影响专项的整文件结果：session-boundary、shortcuts-v2、touch-targets 合并 **44/0/0**；signed-links **10/0/0**；node-compare-v2 **33/0/0**；panel-share-card **8/0/0**；share-page-v2 **26/0/0**。分享卡片、签名链接、节点对比和分享页的原码新回归均先实际触发焦点/owner 失败，再修复后全文件通过。
- `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify`：`tsc --noEmit` 通过；完整测试 **4,336 pass / 0 fail / 1 skip**（4,337 项），`check:scripts` 通过并检查 **223 个 JavaScript 文件**。唯一 skip 为非 Windows 环境不能运行的 Windows Unicode checkout 用例。
- 每个修改 JS/测试文件的 `node --check` 与 `git diff --check` 均通过。早期一个分片包装器在 shell 参数展开时退出，未启动测试且不计通过；修正后全部 8 个正式分片锁内完整通过。
- `static/app.js` gzip 为 **45,972 / 46,000 字节**；首屏 **37 项（含 HTML）、193,211 / 193,256 字节**。本轮生产改动均在延迟模块；未改 `app.js`、`index.html` 或初始 stylesheet，未放宽预算。

## 边界与改动清单

- 未进行真实浏览器、触屏/粗指针设备、读屏器、物理跨标签网络或真实 Web Lock/ServiceWorker 生命周期人工验收。Node/VM DOM、CSS 静态审计和异步矩阵不替代设备实测。
- 移动增强超时后的 single-flight promise 是第 22 轮明确取舍；旧 settled promise 不因缓存本身视为缺陷，以免迟到脚本再次执行并重复挂监听。
- 当前改动共 **14 个文件**：静态脚本 6（`panel-session.js`、`panel-shortcuts-v2.js`、`signed-links.js`、`node-compare-v2.js`、`panel-share-card.js`、`panel-share-page-v2.js`）；前端回归 7（`frontend-session-boundary.test.mjs`、`frontend-shortcuts-v2.test.mjs`、`frontend-signed-links.test.mjs`、`frontend-node-compare-v2.test.mjs`、`frontend-panel-share-card.test.mjs`、`frontend-share-page-v2.test.mjs`、`frontend-panel-touch-targets.test.mjs`）；文档 1（本文）。生产 CSS 未修改。
