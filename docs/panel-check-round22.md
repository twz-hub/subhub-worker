# 管理面板检查 lane：第 22 轮全量复查

## 范围与阶段记录

- 基线为分支 `wz/subhub-check-panel-20261222`、干净 `HEAD 39dc175`，已先读 `docs/panel-check-round21.md`、`docs/panel-check-round20.md`；保留第 21 轮 6 类修复及此前回归，不 reset、不回退。
- 范围为 `static/` 全部 137 个资产（基线 136 项，新增延迟会话边界脚本 1 项）：72 个 JS、1 个 MJS、59 个 CSS、2 个 HTML，以及 `_headers`、离线图标和 `panel.webmanifest`。分 A 竞态/会话、B XSS/敏感值、C 控件/空态、D 焦点/触控、E 未登录门控交叉检查。
- 阶段落盘：确认并修复 6 类真实问题，健康历史单分组、移动导航 roving、跨标签共享会话归属、无健康记录仍可复制空摘要、PNG 导出完成焦点、会话延迟脚本超时后旧事件覆盖重试均有回归。主题编辑器的 apply 焦点回退候选已排除，不计发现。
- 仅允许改 `static/`、`tests/frontend-*` 和本文；不改布局、不加面板、不扩大访客展示，不动管理员隐藏路径。未 commit、push、合 main、部署或跑 migration。

## 发现与修复

| # | 类别 | 触发路径与处理 |
| --- | --- | --- |
| 1 | C：健康历史趋势单分组选择器 | 留存健康历史恰有一个有效分组时，`history-trend-group` 没有空占位也没有可切换目标，仍然 enabled。`static/source-cards.js` 仅该选择器按有效组数不足 2 项禁用，其他固定多枚举过滤保持有组即可用。`tests/frontend-source-cards.test.mjs` 在同面板实际执行 0→跨标签回载 1→回载 2→删除回 1→清空 0→撤销恢复 1，并覆盖指标切换、50/51 阈值实筛与 JSON 实导出。 |
| 2 | D：窄屏导航同步重置 roving 停靠点 | ArrowRight 将焦点移到非活动路由，但不激活路由；随后仍 ≤760px 的 resize 或导航 class/hidden/disabled mutation 会把唯一 `tabindex=0` 重设到活动路由，当前焦点变为 -1。`static/mobile-ux.js` 同步时优先保留合法、连接、可见且未阻断的当前导航焦点，否则回退活动路由/首项，不主动调用 focus。`tests/frontend-mobile-nav-v2.test.mjs` 覆盖 resize/mutation、隐藏/禁用/失联/无 rect/阻断、外部焦点、无活动路由及桌面恢复。 |
| 3 | A/B：共享 Cookie 切号与冷启动会话归属 | 同源标签共享 HttpOnly 会话 Cookie；标签 B 切号后，标签 A 的 `state.me`/`authEpoch` 未改变，visibility 刷新也只沿用旧身份。另有冷启动 `/api/me` 先于边界脚本时，旧 A 响应可能被误当成 B；登录/注销/密码会话 Cookie 响应倒序，以及 JSON body 解析期间未派发 storage 事件均需归属检查。已将边界加载提前到 `/api/me` 前，并为受保护 API 发送、响应头和 body 完成加同步守卫；真正 `app.api/post` 与 `subscription-access.js` submit 回归覆盖 A→B 旧页不能提交、新页可提交、延迟 body、同标签登录恢复及 Cookie 响应竞态。 |
| 4 | C：无有效健康证据仍可复制空摘要 | 节点没有有效历史（空历史、跳过项或过期/无效样本）时“复制健康摘要”仍启用并可复制 `0/0`，与其他健康 UI 的“暂无”语义不一致。`static/node-detail.js` 仅无有效历史时禁用此动作；服务器地址、节点名等独立复制维持可用，有效存活为 0、延迟为 0 或未知延迟继续按真实证据区分。回归覆盖空→有效→空恢复、复制结果与动作焦点。 |
| 5 | D：PNG 导出完成焦点丢失 | 键盘聚焦“导出 PNG”后触发导出，busy 会禁用原按钮；成功、失败或取消完成时只处理过选择器焦点，未恢复导出按钮焦点。`static/panel-chart-png.js` 记录原焦点，完成后仅在仍由原操作拥有、面板可见且焦点落到空白/断开节点时恢复可用动作；图表消失回标题，不抢外部焦点。回归 `tests/frontend-panel-chart-png.test.mjs` 覆盖结果和 owner/可见性矩阵。 |
| 6 | A：会话脚本超时后的旧事件破坏重试 | `panelSession` 加载超时清除首次 request 后可以创建重试；但首次 script 延迟到达的 `load/error` 原会无条件清空新 request。新请求的 timer 检查 owner 后退出，重试会永久 pending。`static/panel-deferred-assets.js` 为脚本完成回调加 request owner 守卫；回归模拟超时→重试→旧 load/error→重试超时/再试成功，确保晚到事件不能落定或解除新请求。 |

## 多角度完整复查

### 资产覆盖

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

### 竞态时序矩阵

| 操作组 | 交错与收尾核对 |
| --- | --- |
| readiness、认证、延迟资源 | checking/ready/访客、超时/失败/重试、旧 resolve/reject、注销后新请求、旧 finally；检查 generation、epoch 与重挂监听。新增 `panel-session.js` 懒加载由真实 `loadMe()`/登录入口触发；冷启动时先装共享边界再请求 `/api/me`。 |
| 跨标签共享 Cookie | 旧页有草稿时另一标签切号、storage 事件晚于用户提交、并发登录及 Set-Cookie 响应倒序、失败/旧 401、JSON body 延迟解析、持久化不可用；发送前、响应头后和 body 完成后均复核 owner。 |
| 健康趋势/提醒、观测/时间线、SLA/同步、流量、批量节点/导出 | 成功/失败/取消、关闭重开、过滤/选择变更、角色/epoch 改变、旧 finally 晚于新 busy。 |
| 汇总快照与本机备份 Web Lock | 普通刷新、clear/remount、同账号新会话、旧获锁/拒锁、删除确认、等锁期间主动移焦；复核第 20/21 轮归属及不抢焦点修复。 |
| 导入/模板、来源码、设置恢复、分享卡片/页面、报告、详情/链接 | 文件读取与剪贴板成功/失败、草稿/选项替换、关闭重开、跨账号、旧清理晚到；核对 operation/revision/current 和敏感输出清理。 |
| 定时器、观察者、离线 | stop/resume、visibility、clear、注销、重挂、旧 observer callback、Blob URL 回收；核对公开缓存白名单。 |

### 空态与禁用恢复矩阵

| 输入/状态 | 核对重点 |
| --- | --- |
| 未登录/普通用户/管理员 | 入口授权、注销清理、角色同步、首次管理员读取时机。 |
| 节点 0、筛选 0、未知健康/延迟 | 空态、批量/测活禁用、未知值不补 0。 |
| 来源未读/失败/0、未知用量/实际 0 | loading、失败、暂无、暂未上报、未知与真实 0 区分。 |
| 来源/密钥/宏/旧模板/冲突快照/设置字段/PNG/回读快照 0→1→多→1→0 | 前轮单项禁用、多项恢复、失效来源可重选、独立动作不被连带禁用。 |
| 健康历史分组 0→1→多→1→0 | 本轮单组选择器；固定多枚举过滤与有效数据导出独立可用。 |
| 视图、布局档案/历史、检查点、来源预设/分享库 | 有效占位仍具有选择/清空功能，不误禁用。 |
| 格式/排序/语言/主题/策略/天数/窗口 | 固定多枚举有真实选择，不因数据少而连带禁用。 |

### 焦点、触控与未登录门控

- 核对 Tab、方向键/Home/End、唯一 roving 入口、禁用/重绘后的焦点恢复、成功/失败/空态和主动外部移焦；重点复核第 20 轮日历/来源重试/模板复制/检查点，以及第 21 轮汇总快照与健康趋势。
- 全 59 个 CSS 的 `:focus-visible`、hover 合并、轮廓和 coarse 命中区域，与 JS/HTML 生成的 button/input/select/summary/label、文件选择器、地图/日历/图表交叉检查；57 个 CSS 含本地 `:focus-visible`，其余 2 个受 `style.css` 全局 `:where(...)` 规则覆盖。20 个 CSS 有 23 处 coarse-pointer selector；`style.css`/`mobile-ux.css` 提供共用 ≥44px 规则。键盘 Tab/roving/焦点恢复继续由完整前端 fixture 矩阵验证；不修改 fine-pointer 布局。
- `962c604` 的 `body[data-auth-state="checking"]`、Topbar/Shell 初始 hidden、readiness/兜底先隐藏后认证、认证成功再初始化受保护读取路径继续核对，不新增访客面板。

### XSS sink、敏感值与剪贴板

- `innerHTML|outerHTML|insertAdjacentHTML` 清单为 45 个引用行：40 个 `innerHTML` 写入、2 个 `insertAdjacentHTML` 写入、3 个读取；逐个核对 42 个写入的常量/枚举/转义与属性引号上下文，并检查动态 URL、SVG 导出与二维码生成边界。
- 写入分组：`app.js` 34 处，覆盖认证 reset、图标、toast、按钮反馈/可信快照、测活数字、地区/节点/来源/预览/备份/密钥/用户列表；`subscription-access.js` 5 处覆盖固定状态、来源用量和申请审核；`user-workspace.js`/`panel-preferences.js` 各 1 处只写固定枚举图标；`sub-links-ux.js` 1 处只写受限 QR 矩阵 SVG。另 3 个读取是按钮 HTML 快照与 PNG 的 SVG 序列化，后者再经严格标签/属性/协议白名单。
- 既有管理员密钥列表会显示完整订阅 URL，来源列表会显示可能携带供应商凭证的 URL；属于原有授权业务展示，不虚称敏感值从不进 DOM。本轮检查额外暴露、跨会话旧完成、非必要持久化、日志与下载/剪贴板清理。
- 剪贴板矩阵区分“复制动作之前的当前归属”和“旧异步完成后的反馈/预览归属”：input、替换/重生成、折叠/重开、token 撤销/过期、alice→bob→alice、同账号新 epoch、旧 success/reject/finally；已交给系统剪贴板的内容不能回撤，不声称注销能清空 OS 剪贴板。来源模板/快照、签名链接、订阅工具、分享页/卡片与共用复制 helper 的既有 revision/owner 清理继续保留。
- 离线 Worker 只缓存 3 个固定同源无 query 的公开 GET 资源，不缓存认证/API/业务响应、不排队重放。`offline.html`、`offline.css`、`panel-offline-icon.svg` 的 SHA-256 逐个实测与 `PUBLIC_DIGESTS` 匹配。

## 误报、未修与边界

- 主题编辑器 discard/undo 禁用后的焦点回退为 apply；apply 并没有被 `same(draft, applied)` 禁用，该候选属误读，不修、不计发现。
- `.panel-accessibility-skip:focus` 仅显现跳过链接，焦点框仍来自 `:focus-visible`；pressed/阈值状态轮廓不视为裸 focus 回归。
- 健康趋势小图形点保留第 21 轮等价 ≥44px summary/完整文字表入口的例外；不声称点自身达到 44px，也不删除既有交互或加入会重叠的透明 hit 区。
- `import-recovery-core.mjs` 为已有文档和独立测试支持的 helper，没有面板可触发的失效入口，不以无运行时引用凑死资产发现。
- 未进行真实浏览器、触屏/粗指针设备、读屏器、物理跨标签网络或真实 Web Lock/ServiceWorker 生命周期人工验收；Node/VM DOM 和静态选择器核对不替代设备实测。

## 测试与预算

- 基线完整 verify 为 **4,284 pass / 0 fail / 1 skip**；本轮完整 npm run verify 为 **4,314 pass / 0 fail / 1 skip**，含 TypeScript 检查、全测试和脚本语法检查。
- 所有正式前端专项分片与完整 `npm run verify` 均串行使用 `flock ~/workspace/agent-runs/subhub-verify.lock`，采用低内存分片，不等待内存门槛。
- 阶段专项均设置 `NODE_OPTIONS=--max-old-space-size=512`、`--test-concurrency=1`：移动导航原码新增回归为 **4 pass / 1 fail / 0 skip**，修复后导航与移动增强两个完整文件为 **29/0/0**；来源分组新增回归最终 **1/0/0**，source-cards 整文件 **189/0/0**。来源回归编写中两次 0/1 分别为测试断言与 selector 错误，已修测试，不冒充生产失败。上述阶段计数不混入最终全前端总数。
- 122 个前端测试文件按 16 个一片、锁内串行执行，共 **1,844 pass / 0 fail / 0 skip**。完整 verify 的原生全测试汇总是 **4,314/0/1**。
- `node --check static/app.js`、`node --check static/panel-session.js`、`node --check static/panel-deferred-assets.js` 与 `git diff --check` 均通过。
- 初始资源共 **37** 项（含 HTML），gzip 合计 **193,211** 字节；`app.js` gzip **45,972** 字节。均在硬上限内，未放宽预算。

## 改动清单

- 共 **21 个文件**：新增 `docs/panel-check-round22.md`、`static/panel-session.js`、`tests/frontend-session-boundary.test.mjs`；修改 9 个 `static/` 文件（`app.js`、`auth-readiness.js`、`auth-ux.js`、`mobile-ux.js`、`node-detail.js`、`panel-chart-png.js`、`panel-deferred-assets.js`、`source-cards.js`），以及 9 个 `tests/frontend-*` 文件。
