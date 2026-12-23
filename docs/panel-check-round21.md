# 管理面板检查 lane：第 21 轮复查

### 范围与结论

- 本次任务提示的基线为 `892576c`，但实际进入工作区时为同分支干净 `HEAD 1ae3ec7`，已经包含 `db4688c`（第 19 轮）与 `1ae3ec7`（第 20 轮）。不 reset、不回退现有修复；本篇前述历史记录保持原样，在此追加实际基线上的独立复查记录。
- 已先读第 18、16 轮，再读现有第 19、20 轮记录并复核相对 `892576c` 的差异；范围仍是 `static/` 全部 136 个资产。检查分为 JS 时序/会话、XSS/敏感值/空态、焦点/触控/门控三条并行线，主线交叉核对全部入口与前轮回归。
- 确认并修复 6 类新增问题：本机汇总快照排队锁跨清理/同账号新会话、同会话等锁后抢焦点、PNG 单图选择器、来源趋势回读双单项选择器、两处设置趋势柱的粗指针宽度，以及健康趋势语言重绘后 roving 停靠点不一致。修复全部配回归；其余 A–E 检查无新增确认问题，误报与未实测边界单列，不声称设备验收通过。
- 实际基线上的历史修复完整保留；`app.js`、`index.html`、readiness/兜底与 Worker 均未改。不增加面板、不改变 fine-pointer 布局尺度；只增加必要的键盘停靠/标题回退与粗指针局部滚动，不扩大管理员首屏或访客展示。

### 发现与修复

| 类别 | 触发路径与处理 |
| --- | --- |
| A：汇总快照等锁归属 | 另一标签持有 Web Lock，本页保存或删除汇总快照排队；注销后同账号重登，或 clear/remount 后 owner 恢复相同值，旧 callback 可写入新会话或替新会话完成首次删除确认。`static/panel-dashboard-v2.js` 捕获 epoch 与独立 clear generation，获锁/拒锁均校验归属；普通刷新不使有效排队操作失效。回归 `tests/frontend-dashboard-v2.test.mjs`。 |
| D：汇总快照等锁后抢焦点 | 会话保持不变，保存/删除排队期间用户 Tab 到外部输入框，获锁后旧实现无条件调用保存/删除按钮的 `.focus()`；按钮仍可用时抢焦点，最终删除/存储失败导致禁用时又无法承接失焦。`static/panel-dashboard-v2.js` 捕获原动作是否持有焦点，仅在仍持有或已落到空白/断开节点且面板可见、连接、非 inert 时恢复到可用动作或标题；移焦不取消合法保存/删除。回归同上，含 65 个焦点矩阵子场景。 |
| C：PNG 单图选择器 | 只加载健康分析、尚未加载保留趋势时只有一项无占位选择，原 select 仍可操作。`static/panel-chart-png.js` 空/单图禁用、多图恢复；导出动作独立可用，原选择器确实失焦且面板可见时才回退导出按钮或标题。回归 `tests/frontend-panel-chart-png.test.mjs`。 |
| C：来源趋势回读双单项选择器 | 导入仅含一次快照的合法 JSON/CSV，且本页只有一次来源快照时，文件/本页两个 select 都没有可改变的目标却仍启用。`static/source-cards.js` 统一按有效快照数不足 2 项禁用，每次重绘重算；比较报告与下载动作不依赖 select 启用。`tests/frontend-source-cards.test.mjs` 覆盖单/多/零项恢复及双 select 禁用时实际下载报告。 |
| D：设置趋势粗指针 | 320px 设置页内，按源码列宽估算，审计告警与提醒取舍趋势的七列裸 button 每列约 25–32px（未设备实测），未命中全局 .btn 44px 兜底。`static/settings-browser.css` 仅 coarse 设列与按钮最小 44px，溢出时局部横滚；`static/settings-browser.js` 两图容器增加键盘停靠，对所有设备生效，fine-pointer 列宽/字号/间距规则未改。回归 `tests/frontend-settings-browser.test.mjs`。 |
| D：健康趋势 roving | 方向键移到非首个成功率/延迟点后，另一标签切换语言触发同步重绘，虽按索引恢复焦点，但唯一 tabIndex=0 回到首点。`static/health-trends-api.js` 仅同步恢复点所属 SVG 的唯一 roving 入口，保留表格展开、summary 恢复与不抢外部焦点。回归 `tests/frontend-health-trends-api.test.mjs`。 |

### 多角度完整复查

所有 `static/` 文件均进入逐文件复查，不以 grep 命中清单代替无命中文件的入口/状态/引用核对。清单如下（同一行内文件分别核对）：

| 资产组 | 已核对文件 |
| --- | --- |
| JS：核心与认证 | `account-security.js`、`app.js`、`auth-readiness.js`、`auth-recovery.js`、`auth-ux.js`、`command-palette.js`、`health-alert-rules.js`、`health-analytics.js`、`health-trends-api.js`、`icons.js` |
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

#### 竞态时序矩阵

| 操作组 | 交错与收尾核对 | 结论 |
| --- | --- | --- |
| readiness、auth 兜底、延迟资源、切账号 | checking/ready/访客、重复点击、超时、旧 resolve/reject、注销后新请求、重试 finally | generation/epoch、request 身份与清理可达；不复活旧 shell，不重复挂载监听。 |
| 健康趋势/提醒、观测/时间线、来源 SLA/同步、订阅流量、批量节点/导出 | 请求成功/失败/取消、页面隐藏/重开、选择变化、角色与 epoch 改变、旧 finally 晚于新 busy | 无新增污染；第 18 轮 selection signature、previewLoading 与 clear 守卫保留。 |
| 汇总快照与本机备份 Web Lock | 普通刷新/clear/remount、同账号新 epoch、旧获锁/拒锁、旧删除确认、正常等待仍可执行、等待中主动移焦 | 汇总快照的会话归属与焦点问题见本次发现；第 20 轮备份 epoch/generation/revision 保持，不把普通刷新或移焦误作取消。 |
| 导入/模板、来源码、设置恢复、分享卡片/页面、报告、详情/链接/订阅工具 | 文件读取和 clipboard 成功/失败、草稿/选项替换、关闭重开、跨账号、旧清理晚到 | read token/operation/revision/current 归属有效，旧完成不清新文本或解锁新操作；单次签发/下载等临时凭证按现有清理路径失效，既有授权业务展示另见敏感值边界。 |
| 轮询、计时器、观察者、离线 | stop/resume、visibility、clear、注销、重挂、旧 observer callback、URL 回收 | 固定全局监听不重复绑定；局部 observer 可 disconnect，旧 owner 回调失效；无确认泄漏或永久 busy。 |

#### 空态与禁用恢复矩阵

| 输入/状态 | 核对结果 |
| --- | --- |
| 未登录/普通用户/管理员 | 受保护入口与来源/流量守卫保留；注销清理敏感输出；不预取管理员数据。 |
| 节点 0、筛选 0、未知健康/延迟 | 空态与批量/测活禁用对应真实数据；无测量不补 0。 |
| 来源未读/失败/0、无配额/未知用量/实际 0 | loading、错误、暂无、暂未上报、未知与真实 0 分开显示。 |
| 来源/密钥/宏/旧模板/冲突快照/设置字段 0→1→多→1 | 复核第 19、20 轮单项禁用每次 render 重算、多项恢复；失效来源仍能选替代项；生成/复制/执行/套用/删除等独立动作不被误禁用。 |
| PNG 0→1→2→1→0 | 空/单项禁用、多项恢复，单图导出仍可用；失焦只回退可用按钮或标题，隐藏/外部焦点不抢。 |
| 趋势回读文件/本页快照 0/1/多 | 两个 selector 不足 2 项时禁用，多项恢复；报告/下载按数据有效性而非 select.disabled 判断。 |
| 保存视图、SLA 视图、布局档案/历史、检查点、来源预设/分享库 | 有效空占位可用于选择/清空，不将“1 个真实项 + 有效占位”误判成无功能单项。 |
| 格式/排序/语言/主题/冲突策略/观察天数/时间窗 | 固定多枚举具有真实选择，不因当前数据少而禁用。 |

#### 焦点、触控与首屏路径

- 逐条核对禁用前发起焦点、禁用/DOM 替换后的目标、成功/失败/空态回退及外部移焦；保留第 19 轮地区/双日历恢复，第 20 轮来源重试和检查点排除 disabled 目标，以及 health-calendar 唯一 roving 入口。
- Tab 路径覆盖导入标签、命令菜单、节点/地图/日历、设置告警普通按钮与取舍柱、健康成功率/延迟点；其中原有 roving 组件另核方向键（不声称审计告警柱有自定义方向键处理）。本次修复语言同步后的趋势 roving 入口，不把 unfocused 图或外部控件强行聚焦。
- 全 59 个 CSS 的 focus/hover 合并、outline/box-shadow 与粗指针选择器逐条核对，并与 JS 生成的 button/input/select/summary/label、文件选择器、日历列和地图 hit target 交叉匹配；设置两处裸 button 缺口已补。桌面/fine-pointer 列宽、字号、间距与面板数量不变；仅 coarse 在列宽溢出时局部滚动，覆盖七日/六小时模式，避免撑宽页面。新增容器键盘停靠对所有设备生效。
- `index.html` 初始 `body[data-auth-state="checking"]`、Topbar/Shell hidden、readiness/兜底及 app 授权初始化路径均未修改。保留 `962c604`：访客首屏简约，管理区隐藏，认证确认前无管理员读取。

#### XSS sink 与敏感值清单

`rg 'innerHTML|outerHTML|insertAdjacentHTML' static --glob '*.{js,mjs}'` 共 45 个引用行：40 个 `innerHTML` 赋值、2 个 `insertAdjacentHTML` 写入、3 个读取；**42 个写入 sink 均逐个核对**，不是仅抽查。

| 写入组 | 逐项核对依据 |
| --- | --- |
| `app.js` 34 处 | 191 常量 reset；208 图标枚举；363 toast esc；556/589 buttonFeedbackLabel 五字符转义；627 恢复可信按钮快照；1011 测活数值；1034 固定空态；1037 地区文本/属性 esc + 数值；1118/1122 地区 option 文本/属性 esc；1197/1228 固定 loading/重试；1375 固定图标/布尔文案；1484/1572/1594 统一 esc 的节点行（虚拟高度为受限数字）；1547 固定空态分支；1617 固定图标/布尔文案；2438/2496 固定失败/空态；2502 来源 id/name/url/时间 esc + 计数；2646 格式标签 esc；2660 固定 loading；2674 type/name esc + count；2683 错误文本 esc；2796 固定空态；2798 备份名/时间 esc + query encodeURIComponent；2864 固定空态；2870 token/URL esc + 路径 encodeURIComponent；3217 主题图标枚举；3423 固定空态；3426 用户 id/name esc；3503 固定 flag SVG 查表。 |
| `subscription-access.js` 5 处 | 38/44 固定空态与图标；55 名称文本/属性 esc + 数值校验后的 trafficBar；135 固定状态文案；289 请求字段逐项 deps.esc 与固定动作枚举。 |
| 其余 3 处 | `user-workspace.js:38`、`panel-preferences.js:145` 仅固定图标；`sub-links-ux.js:414` QR SVG 仅受限矩阵数字，不插入原始 URL。 |
| 3 个读取 | `app.js:612` 按钮 HTML 快照；`panel-chart-png.js:30`、`:126` SVG 序列化，随后进入严格标签/属性/协议 sanitize。 |

- `esc` 覆盖 `& < > " '`，同时检查属性引号上下文。动态 href/src 为固定同源地址、路径参数编码、已校验响应 URL 或本页 Blob/data SVG；图表导出不接受脚本/外链/事件属性。未确认新的 HTML 注入或危险协议。
- 逐文件核对敏感值进入 DOM、localStorage 与下载/剪贴板边界：既有管理员密钥列表 `app.js:2870` 会直接展示完整订阅 URL（含 title/试下载 href），来源列表 `app.js:2502` 也会展示可能带供应商凭证的来源 URL，属于已授权的现有业务展示，不能声称“所有凭证都不进 DOM”或“都只在展开后出现”。单次签名链接等相应路径仍经显式动作并随清理失效；未发现新增越权/额外 DOM 暴露或非必要敏感持久化，未改变这些既有产品展示。静态脚本 `console.*` 命中数为 0。
- Worker 仍只缓存 3 个固定公开路径（同源 GET、无 query），不缓存认证/API/业务响应、不离线排队重放；`offline.html`、`offline.css`、`panel-offline-icon.svg` 的现有 SHA-256 与 `PUBLIC_DIGESTS` 逐个实测一致，未改 Worker 或摘要。

### 误报、未修与边界

- 健康趋势半径为 4 SVG 单位的小图形点仅显示同日注释，无筛选/提交业务动作；现有至少 44px 的 summary 可展开包含相同日期、成功率、样本、失败与延迟的完整文字表。小点命中面积未扩大，按现有 ≥44px 的等价数据入口作为例外保留，而不是声称点本身达标；不以 30 日会重叠的透明 hit 区或删除既有交互规避。设置趋势柱是真实单日过滤且无等价替代，不能用此例外降级。
- `.panel-accessibility-skip:focus` 仅显现跳过链接，不画焦点框；框仍来自 `:focus-visible`。pressed/threshold 状态轮廓不是裸 focus 回归，未改。
- `import-recovery-core.mjs` 无静态页运行时引用，但第 13 轮及 `docs/panel-ux.md` 已将其定义为文档化独立 helper，且有独立测试；不存在面板可触发的失效入口，不删资产、不凑死资产发现。
- `panel-onboarding.js` 旧懒加载 promise、`panel-sub-health.js` batchBusy、`source-cards.js` boxes Set 与 readiness 移动增强 settled promise 的旧候选再次核对：认证/角色清理可达或根容器固定，没有新可触发污染路径；不做推测性修补，也不清掉会导致重复执行监听脚本的 promise。
- 未做真实浏览器、粗指针设备、读屏器、真实 Web Lock/ServiceWorker 生命周期与跨标签物理网络时序人工验收。触控结论基于全部选择器与生成控件核对，异步/焦点回归使用仓库 Node/VM DOM fixture；不将这些断言声称为设备实测。

### 测试与预算

- 所有正式专项分片与完整验证均使用 `flock ~/workspace/agent-runs/subhub-verify.lock`，不等待内存门槛。
- 首次探索误将 `--test-name-pattern` 放在 `npm test` 的文件列表之后，实际启动全套测试；已主动终止，不计正式通过结果。正式专项改用明确的前端测试文件分片，随后跑完整 `npm run verify`。
- 第一正式分片 292 pass / 0 fail / 0 skip；第二分片首次加入汇总锁回归后为 466 pass / 2 fail，暴露旧码可触发问题，前三类修复后重跑同组为 470 pass / 0 fail / 0 skip。这些是阶段检查，不混入最终前端总数。
- 健康趋势新回归在原码锁内为 11 pass / 1 fail，修复后单文件 12/0、趋势三个相邻专项 27/0。汇总快照焦点两条新增回归在原码锁内为 0 pass / 2 fail，修复后连同三条会话队列回归为 5/0，包含 65 个焦点矩阵子场景；正常等锁、刷新与移焦不会误取消业务动作。
- 最终前端专项分成互斥文件分片：A 为除 dashboard/source-cards 外的 91 个 `frontend-*.test.mjs` 文件，**1,230 pass / 0 fail / 0 skip**；B 为上述 2 个完整专项，**274 pass / 0 fail / 0 skip**。合计覆盖全部 93 个前端专项文件，**1,504 pass / 0 fail / 0 skip**，受影响与相邻专项没有只跑 name-pattern 代替整文件。
- 续接误启动的两次未加锁 dashboard 探索（2 项与 84 项）不计正式通过；已由同文件及相邻专项的锁内重跑覆盖，后续所有正式测试仍使用上述独占锁。
- 完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify`：`tsc --noEmit` 通过；测试 **4,284 pass / 0 fail / 1 skip**（4,285 项），`check:scripts` 通过并检查 221 个 JavaScript 文件。唯一 skip 是 Windows Unicode checkout 用例所需环境条件在此非 Windows 主机缺失；没有 backup-comparison 失败。完整运行约 316 秒。
- 所有改动 JS/MJS 和前端测试均通过 `node --check`；`git diff --check` 通过。按 `node:zlib.gzipSync` 实测 `static/app.js` **45,935 / 46,000 字节**，余量 65 字节；首屏仍为 **37 / 50 个文件、193,163 / 193,256 字节**，余量 93 字节。未改预算上限，未改 `app.js`。

### 本次补充改动清单

- 静态资源（6）：`static/health-trends-api.js`、`static/panel-chart-png.js`、`static/panel-dashboard-v2.js`、`static/settings-browser.css`、`static/settings-browser.js`、`static/source-cards.js`。
- 前端回归（5）：`tests/frontend-dashboard-v2.test.mjs`、`tests/frontend-health-trends-api.test.mjs`、`tests/frontend-panel-chart-png.test.mjs`、`tests/frontend-settings-browser.test.mjs`、`tests/frontend-source-cards.test.mjs`。
- 文档（1）：仅向 `docs/panel-check-round19.md` 追加本次实际基线复查记录，历史段落未改。

共 **12 个**工作区改动文件，全部在允许路径内；无 `src/`、migrations、Wrangler、依赖、CI 或其他轮次文档差异；未 commit、push、合 main、部署或跑 migration。
