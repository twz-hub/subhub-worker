# 管理面板检查 lane：第 24 轮全量复查

## 范围与阶段记录

- 实际进入分支 `wz/subhub-check-panel-20261222`、干净 `HEAD d453029`。已先读 `docs/panel-check-round23.md`、`docs/panel-check-round22.md`，并按第 21 轮格式记录；不 reset、不回退前轮修复。续接提示中的 15 文件遗留在本工作区并不存在，`panel-session.js` 与会话边界回归已由第 22/23 轮 HEAD 跟踪，不重复计作本轮新增或无依据删除。
- 当前 `static/` 实点为 **137 个资产**（不是较早基线的 136）：72 个 JS、1 个 MJS、59 个 CSS、2 个 HTML，以及 `_headers`、离线图标与 `panel.webmanifest`。A 竞态/会话、B XSS/敏感值/剪贴板、C 空控件/空态/禁用恢复、D 焦点/Tab/roving/触控、E `962c604` 未登录门控交叉复核。
- 最终结论：确认并修复 **7 类真实问题**（保存对比空选择器、来源批量改名完成抢焦点、观测/时间线读取后失焦、归档读取完成抢焦点、安全面板刷新/撤销失焦、legacy 节点对比复制竞态/失焦）。B/E 未确认新增问题；A 仅新增 legacy 对比复制竞态，其余竞态/会话矩阵无新增；每类均有先红后绿的真实前端回归。
- 仅允许改 `static/`、`tests/frontend-*` 与本文；不改布局、不加面板、不扩大访客展示、不改变管理员隐藏路径，不动 `src/`、migrations、Wrangler、依赖、package 或 CI。未 commit、push、合 main、部署或跑 migration。

## 发现与修复

| # | 类别 | 触发路径与处理 |
| --- | --- | --- |
| 1 | C：保存对比空选择器 | 来源保存对比为 0 条、存储不可用或会话失效时，空 picker 仍为 enabled。`source-cards.js` 在失效分支禁用，并在正常重绘时按存储锁/有效记录重算；有有效占位的单记录仍能选择，不误禁用独立保存/刷新。真实回归覆盖 0→1→多→1→0、损坏存储原样保留/刷新恢复与 alice/bob 显式刷新。 |
| 2 | D：来源批量改名完成抢焦点 | `panel-sub-health.js` 在保存完毕重绘后无条件聚焦状态栏，抢走等待期间已移到外部的焦点，隐藏面板也会尝试聚焦。仅原动作持焦且仍为当前批次/epoch、面板与文档可见并且焦点没有外移时恢复；同步重绘只恢复本面板内状态栏。回归覆盖成功/失败、外移、隐藏/阻断，以及新账号保存中旧完成不影响新焦点。 |
| 3 | D：观测读取后失焦 | `panel-observations.js` 读取时禁用发起按钮；成功/失败只解禁，键盘焦点落空。完成时仅当原按钮持焦、当前 request/epoch 有效、文档与目标可见且焦点因禁用落空时恢复；外部移焦、隐藏、clear/remount、epoch/授权变化均不恢复旧焦点。 |
| 4 | D：同步时间线读取后失焦 | `panel-sync-timeline.js` 同类禁用失焦；按 request revision/epoch 和原按钮持焦恢复，成功/失败均覆盖，隐藏/外移/清理/重挂与旧请求不得聚焦新动作。 |
| 5 | D：来源归档读取完成抢焦点 | `source-cards.js` 的 `File.text()` 完成后原先无条件聚焦归档文本框。保留 generation/ready/current/账号守卫，另记文件选择器发起焦点；只在仍持有/禁用后空白且文档与目标可见时恢复，不抢外移焦点、不聚焦隐藏面板或替代旧读取。 |
| 6 | D：安全面板读取/撤销失焦 | `account-security.js` 刷新和撤销按钮禁用后失去焦点，完成时仅解禁。共用 current/epoch/admin、原动作持焦、按钮可用可见和焦点落空守卫；撤销在确认框关闭后才捕获原焦点，避免误记确认按钮。回归覆盖成功/失败、外移、未聚焦、保留焦点、分类/会话/权限变化、隐藏/inert/aria-hidden/CSS/页面不可见、断连及失效选择。 |
| 7 | A/D：legacy 节点对比复制竞态 | `node-compare.js` 的复制摘要在禁用期间遇到轮询重绘时，旧完成可能覆盖新证据或释放新动作，且按钮失焦后无恢复。新增基于语言、选中节点 id/name/latency 投影的摘要签名：相同投影不取消正常复制，投影变化才使旧操作失效并释放旧 busy；旧结果不再写入当前状态。回归覆盖外移焦点、相同投影刷新、选中证据变化和旧完成/新复制交错。 |

## 多角度完整复查

### 资产覆盖

| 资产组 | 核对文件 |
| --- | --- |
| JS：核心与认证 | `account-security.js`、`app.js`、`auth-readiness.js`、`auth-recovery.js`、`auth-ux.js`、`command-palette.js`、`health-alert-rules.js`、`health-analytics.js`、`health-trends-api.js`、`icons.js`、`panel-session.js` |
| JS/MJS：导入与节点 | `import-preview-v2.js`、`import-recovery-core.mjs`、`import-templates.js`、`keyboard-shortcuts.js`、`mobile-ux.js`、`node-batch-edit.js`、`node-batch.js`、`node-compare-v2.js`、`node-compare.js`、`node-detail.js`、`node-favorites.js`、`node-quality.js`、`node-saved-views.js`、`node-window.js`、`node-workspace.js` |
| JS：面板 A–K | `panel-accessibility.js`、`panel-account-switch.js`、`panel-batch-export.js`、`panel-batch-speed.js`、`panel-business-copy.js`、`panel-chart-png.js`、`panel-dashboard-v2.js`、`panel-data-wizard.js`、`panel-deferred-assets.js`、`panel-health-calendar.js`、`panel-i18n.js`、`panel-keyboard-macros.js` |
| JS：面板 L–S | `panel-layout.js`、`panel-node-map.js`、`panel-node-tags.js`、`panel-observations.js`、`panel-offline-worker.js`、`panel-offline.js`、`panel-onboarding-stats.js`、`panel-onboarding.js`、`panel-performance-budget.js`、`panel-preferences.js`、`panel-pwa.js`、`panel-regions.js`、`panel-session.js`、`panel-settings-backup.js`、`panel-share-card.js`、`panel-share-page-v2.js`、`panel-shortcuts-v2.js`、`panel-source-sla.js`、`panel-sub-calendar.js`、`panel-sub-health.js`、`panel-sub-templates.js`、`panel-subscription-traffic.js`、`panel-sync-timeline.js` |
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
| readiness、认证、延迟资源 | checking/ready/访客、超时/失败/重试、旧 resolve/reject/finally、注销后新请求、generation/epoch 与重挂监听；保留第 22 轮延迟脚本 request owner 修复。 |
| 共享 Cookie 与跨标签 | 另一标签切号、storage 事件晚于提交、响应头和 body 延迟、Cookie 响应倒序、显式登录恢复、storage unavailable、同账号新 epoch；发送前/响应头后/body 完成后守卫与同步清理继续保留。公开注册只排除不改 Cookie 的 `/api/register`，不收养其他标签 owner、不发布 marker。 |
| 健康趋势/提醒、来源 SLA/同步/流量、观测/时间线、批量节点与导出 | 成功/失败/取消、关闭重开、过滤/选择变化、授权与 epoch 变化、旧 finally 晚于新 busy；新增读取/批量改名焦点守卫。 |
| 节点对比复制 | 复制等待期间相同/不同证据投影重绘、外部移焦、关闭重开、旧完成晚于新复制；签名不变不取消正常动作，签名改变才使旧 operation 失效。 |
| 汇总快照与本机备份 Web Lock | 普通刷新、clear/remount、同账号新会话、旧获锁/拒锁、等锁期间删除确认及主动移焦；不把普通刷新或外部移焦误作取消业务操作。 |
| 导入/模板、来源码、设置恢复、分享/报告、详情/链接/订阅工具 | File/clipboard 成功与失败、替换/重新生成、关闭重开、预览/证据变化、跨账号、旧清理；核对 operation/revision/current 与敏感输出清理。 |
| 轮询、timer、observer、离线与 Blob URL | stop/resume、visibility、注销与重挂、旧 observer callback、URL 释放；保留公开离线白名单。 |

- `panel-session.js` 引用链已实核：`index.html` 的 defer 脚本先加载 `panel-deferred-assets.js` 再执行 `app.js`；registry 的 `panelSession` 映射至 `/panel-session.js`，真实 `loadMe()` 在首个 `/api/me` 之前等待安装边界，登录路径同样按需等待。不是死资产，不新增 eager script、不扩大首屏闭包。

### 空态与禁用恢复矩阵

| 输入/状态 | 复核重点 |
| --- | --- |
| 未登录/普通用户/管理员 | 入口授权、注销清理、角色同步与首次管理数据读取时机。 |
| 节点 0、筛选 0、健康/延迟未知及有效 0 | 空态、批量/测活禁用、无证据不冒充 0；健康摘要空→有效→空按有效记录禁用/恢复。 |
| 来源未读/失败/0、无配额/未知用量/实际 0 | loading/错误/暂无/暂未上报，未知与真实 0 分开。 |
| 来源/密钥/宏/模板/冲突快照/设置字段/PNG/回读快照/健康历史分组 0→1→多→1→0 | 不足 2 项的无占位 selector 禁用、多项恢复；有效空占位仍可选择/清空，独立下载、比较、生成、删除等动作不连带禁用。 |
| 视图、布局档案/历史、检查点、来源预设与分享库 | 有效占位、失效项重新选择、clear/remount 后恢复。 |
| 格式/排序/语言/主题/策略/天数/窗口 | 固定多枚举仍有真实可选项，不因当前数据少而误禁用。 |

### 焦点、触控与门控

- 复核 Tab、方向键/Home/End、唯一 roving 入口、重绘/DOM 替换/禁用造成的失焦、成功/失败回退、外部主动移焦与隐藏/inert/aria-hidden；本轮补齐观测、时间线、来源批量、归档、安全面板和 legacy 节点对比复制焦点回归，前轮快捷键、签名链接、v2 节点对比、分享卡片/分享页复制焦点回归继续保留。
- 59 个 CSS 中 57 个有本地 `:focus-visible`；`account-security.css` 与 `panel-subscription-traffic.css` 由 `style.css` 全局 `:where(...)` 规则覆盖，offline 页自身有 `a:focus-visible`。唯一裸 `:focus` 仍仅 skip link 显现；`focus-within` 的行/卡片状态不作为裸焦点框，强制色/高对比指示保留。
- coarse-pointer 规则与 JS/HTML 生成 button/input/select/summary/label/文件选择器、地图、日历、趋势逐项对应；`style.css`/后加载的 `mobile-ux.css` 提供共用 ≥44px 兜底。健康趋势小图形点沿用既有等价完整文字表入口例外，不声称小点自身 ≥44px；不扩大 fine-pointer 布局或新增重叠 hit 区。
- `962c604` 的初始 `body[data-auth-state="checking"]`、Topbar/Shell hidden、readiness 与兜底先隐藏后确认、边界安装和角色确认早于受保护/管理员读取，未扩大访客展示。

### XSS sink、敏感值与剪贴板

- `innerHTML|outerHTML|insertAdjacentHTML` 仍为 **45 个引用行、42 个写入 sink**：`app.js` 34、`subscription-access.js` 5、`user-workspace.js`/`panel-preferences.js`/`sub-links-ux.js` 各 1；动态文本/属性按五字符 escape、其余为固定模板/图标枚举、服务端数值或受限二维码矩阵。3 个读取为可信按钮快照与 PNG SVG 序列化，SVG 后续进入严格标签/属性/协议白名单。
- 逐项复核动态 href/src、固定同源资源、编码 token/name、校验后的签名同源 `/sub/` 路径与 Blob URL；没有新增动态代码执行、内联脚本、静态 `console.*`、sendBeacon、IndexedDB 或 sessionStorage 路径。
- 授权管理员视图仍有既有完整订阅 URL 与可能含供应商凭证的来源 URL，不能声称敏感值从不进 DOM；核对的是新增额外暴露、跨账号旧 DOM/异步结果和非必要持久化。共享 marker 变化时 `invalidate()` 同步 `showAuthMask()` 清理旧 DOM，不把只读到事件 `check()` 的截断候选当作缺陷。
- 剪贴板核对调用之前 owner、await 之后 current/fallback、旧 success/reject/finally、input/重生成/收起/撤销/过期、alice→bob→alice/同账号新 epoch、clear/remount。只阻止旧完成的后续反馈/焦点/面板污染，不声称能够撤回已写入系统剪贴板的内容。
- 离线 Worker 仍只缓存 3 个固定同源、无 query 的公开 GET，`credentials: omit`、`redirect: error`；不缓存 API/业务响应、不离线排队重放。三项公开资产的 SHA-256 与 `PUBLIC_DIGESTS` 实核一致。

## 测试与预算

- 全部 **122 个** `frontend-*.test.{ts,mjs}` 按排序切为 16 片，统一使用 `flock ~/workspace/agent-runs/subhub-verify.lock`、`NODE_OPTIONS=--max-old-space-size=512`、`node --import tsx --test --test-concurrency=1` 串行通过；分片结果依次为 **84、179、88、191、158、84、86、65、86、86、84、53、94、220、302、25**，合计 **1,885 pass / 0 fail / 0 skip**。受影响 6 个专项整文件合计 **259/0/0**（account-security、node-compare、panel-observations、panel-sub-health、panel-sync-timeline、source-cards）。
- 真实红点均先被回归触发：`account-security` 原码 **10/2**、legacy `node-compare` 原码 **17/1**；保存对比空选择器、归档读取焦点矩阵也分别触发 disabled/焦点失败，修复后才纳入上述绿灯统计。
- 早期未加锁/错误参数的探索均不计正式统计；最终所有正式分片与 verify 均在锁内串行完成。
- 全部 **73 个**静态 JS/MJS 通过 `node --check`，`git diff --check` 通过；最终完整 `flock ... npm run verify` 通过：`tsc --noEmit`、全套测试 **4,355 pass / 0 fail / 1 skip**（4,356 项）和 `check:scripts`（223 个 JavaScript 文件）均绿。唯一 skip 是非 Windows 主机无法运行的 Windows Unicode checkout 用例。
- `node:zlib.gzipSync` 实测 `static/app.js` **45,567 / 46,000 字节**；首屏 **37 项、193,162 / 193,256 字节**。legacy `node-compare.js` 最终约 **6,039** gzip 字节（相对基线增加约 328），首屏仍未超过请求数或 gzip 上限。

## 边界与改动清单

- 未做真实浏览器、触屏/粗指针设备、读屏器、物理跨标签网络或真实 Web Lock/ServiceWorker 生命周期人工验收；Node/VM DOM、CSS 规则与异步矩阵不代替设备实测。
- 移动增强超时后的 single-flight promise 沿用第 22 轮取舍，避免迟到脚本重复执行挂监听。`import-recovery-core.mjs` 是文档化独立 helper，不以无页面运行时引用凑死资产发现。
- 本轮共改 **15 个文件**：静态资产 8 个（`account-security.js`、`app.js`、`index.html`、`node-compare.js`、`panel-observations.js`、`panel-sub-health.js`、`panel-sync-timeline.js`、`source-cards.js`）；前端回归 6 个（对应 `tests/frontend-account-security.test.mjs`、`frontend-node-compare.test.mjs`、`frontend-panel-observations.test.mjs`、`frontend-panel-sub-health.test.mjs`、`frontend-panel-sync-timeline.test.mjs`、`frontend-source-cards.test.mjs`）；本文档 1 个。未改 `src/`、migrations、Wrangler、依赖、package、CI 或其他轮次文档；未 commit、push、合 main、部署或跑 migration。
- `app.js` 与 `index.html` 的差异仅删除独立注释，用于给两个 eager 脚本的焦点守卫留出预算；可执行文本、DOM 结构、脚本顺序和布局均未改变。
