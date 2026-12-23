# 管理面板检查 lane：第 3 轮复查

## 范围与结论

- 工作基线：`wz/subhub-check-panel-20261222`，`HEAD c2e7546`；覆盖第 1、2 轮修复及相邻面板路径。
- 本轮确认 20 项可触发问题，另清理 3 组无运行时引用的资产、函数与样式；仅修改 `static/`、`tests/frontend-*` 和面板文档。
- 不增加面板或功能，不改变核心布局尺度，不删除真实管理能力；未修改后端、订阅输出逻辑、migrations、wrangler、package 或 CI。
- 检查方式为静态追踪、引用核对及现有 VM/Node 前端回归；没有真实浏览器、读屏器或移动设备人工验收。
- 修后四路完整复查零新增；测试结果见“验证记录”。未 commit、push、合 main、部署或执行 migration。

## 四路分工

| 路线 | 执行者 | 重点 |
| --- | --- | --- |
| A 回归 | `regression` 子代理 | auth-readiness 挂起/失败/迟到、generation、closeDetail、清空两入口、批量编辑、空态清理与恢复、旧趋势残留 |
| B 数据与堆料 | `data_audit` 子代理 | 每类图表的数据来源、未知与真实零值、无样本控件、重复入口、死文件/函数/CSS |
| C 安全 | `security` 子代理 | HTML/属性、URL、SVG、剪贴板、下载、本机存储、错误/提示与日志 |
| D 交互与主审 | 主代理，A 辅助交叉复核 | 焦点、aria、重复 id、尺寸/溢出、首屏与切账号、SW/offline/deferred；逐项确认触发路径后授权修复 |

三个子代理与主代理同时工作，共四路；测试只由主代理以 `--test-concurrency=1` 串行执行，不由子代理并发运行。可用内存低于 700 MiB 时等待，未终止其他 lane 的进程。发现 Node 的进程名可能是 MainThread 后，最终全量验证改按完整命令行识别其他 test/tsc 并等待，避免仅按 node 进程名漏判。

## 发现与修复

同一根因的空态表现合并为一项，不把真实零值当作缺失，不把不可达代码算成可触发安全漏洞。

| 编号 | 已确认触发路径 | 修复及位置 |
| --- | --- | --- |
| R01 | `/api/me` 成功，但移动增强脚本始终 pending，已认证 shell 永远不放开 | `static/auth-readiness.js:10`：增强资源最多等待 5 秒；保留单飞及迟到回调代际守卫，不绕过认证 |
| R02 | 全库有节点、当前筛选无结果，两个“清空全部”入口均误报没有节点 | `static/app.js:1624`：综合库存摘要、已加载节点及筛选总数；两个入口仍共享权限/确认/epoch 流程 |
| R03 | 节点历史为 DNS/UDP/平台跳过，或存活但缺延迟，迷你条误画失败/假延迟 | `static/app.js:1431`：仅绘二值非跳过记录；延迟必须有限且非负，未知延迟只给状态与说明 |
| R04 | 第二个来源异常、第一个正常，异常列表过滤后把第二个重新编号为来源 1 | `static/panel-sub-health.js:82`：使用聚合结果的匿名序号及 newerAttempt，与卡片一致 |
| R05 | 来源刚过期不足一天，向上取整得到负零，错误显示今天到期 | `static/panel-sub-health.js:45`：已到期且舍入为零归入过期，不画未来到期日历 |
| R06 | 勾选来源 A 后删光来源，再加入 B，B 未勾选但旧选择使应用按钮可用 | `static/panel-sub-health.js:132`：在零数据 early-return 前按当前可编辑 ID 裁剪选择 |
| R07 | 先展开无图的 PNG 导出，再打开健康分析/趋势生成图，导出区永不恢复 | `static/panel-chart-png.js:140`：仅观察既有两个图表 mount；支持出现/消失，clear/remount 断开，busy/epoch 守卫不提前释放 |
| R08 | 键盘加载无数据面板，加载按钮被移除，焦点落 body 或试图进入隐藏控件 | `static/panel-deferred-assets.js:140`：只找可见控件，无控件回标题/容器；隐藏或用户已移走焦点时不抢焦点 |
| R09 | 周报未生成仍有空文本焦点与复制/下载，零历史生成空日期图/表、零节点仍列质量空分布 | `static/panel-weekly-report.js:139`、`static/panel-weekly-report.js:175`：未生成隐藏文本并禁用操作，无有效历史不画图/空表；保留 sources-only 文本周报及真实当前质量 |
| R10 | 仪表盘加载节点但历史为空，仍生成日期条/详情、来源矩阵与日期比较导出 | `static/panel-dashboard-v2.js:2284`：全局无样本只留范围说明和真实当前分组对照；仅选中来源无样本时仍可切回 |
| R11 | 分组来源全待评估，页内历史点 percent 全 null，仍占用坐标空图 | `static/source-cards.js:380`：全部未知只留真实快照说明，有任一已评估点后恢复图形 |
| R12 | 本机历史有 UTC 时间但选定健康率全部待评估/缺测，仍画 0–100% 空轴 | `static/source-cards.js:505`：同一点必须同时有有效时间与有限指标才画图；保留逐点表/导出，真实 0% 评估覆盖可绘 |
| R13 | 人工保存快照后选择全未知的七日失败率等指标，仍画日期与空基线 | `static/panel-dashboard-v2.js:3031`：无可绘值显示说明；保留真实观察列表、设为基准/目标及指标恢复 |
| R14 | 没来源或没有完整可信配额，记录快照按钮仍可点击但必定无有效样本 | `static/panel-subscription-traffic.js:233`、`static/panel-subscription-traffic.js:453`：UI 与保存复用同一纯资格校验；保留已存历史/清除，清空后不聚焦禁用按钮 |
| R15 | 云端同步成功次数为零，把无分母命中率显示为 0% | `static/source-sync-status.js:133`：无成功样本显示未知；真实 10 次成功、0 次命中仍是 0% |
| R16 | 会话统计无事件，或只有导航事件且未进入引导，仍保留空 SVG/比例轴 | `static/panel-onboarding-stats.js:123`：无真实比例从 DOM 移除 SVG；保留真实事件文字/管理操作，真实 0% 恢复绘图 |
| R17 | 选择两个未测活节点对比，雷达三轴全未知仍绘空网格 | `static/node-compare.js:51`：全未知不建 SVG；保留文字、元数据、复制摘要，任一真实轴含零值仍绘图 |
| R18 | 本机模板提醒无冲突或清空后，仍显示 6/7 个零值可点击时段柱 | `static/import-templates.js:1364`：无记录清空柱图/图例并禁用时间窗；保留快照管理路径，有真实冲突时保留窗口内零桶 |
| R19 | 会话统计二次清除后按钮变 disabled，代码继续 focus 该按钮，浏览器无法接收焦点 | `static/panel-onboarding-stats.js:29`、`static/panel-onboarding-stats.js:72`：成功清空后聚焦可程序聚焦的统计摘要，首次确认/取消仍回清除按钮 |
| R20 | 仪表盘质量柱图输出的 class 缺少既有 CSS 的 panel- 前缀，五等级色均未应用 | `static/panel-dashboard-v2.js:1872`：只修复 class 接线，沿用既有五等级颜色/尺寸，并断言生成 token 与 CSS 一致 |

## 无引用清理

删除前对生产脚本、HTML、样式、前端测试及文档执行引用 grep，并核对实际接线。保留当前 V2 分享、分享卡片、节点对比与快照管理能力。

| 组别 | 证据与处理 |
| --- | --- |
| D01 旧资产 | 删除 `static/panel-ux-enhancements.js`、`static/panel-share-page.js`、`static/panel-share-page.css`，共 22,049 原始字节；前者未接线，后两者已被 V2 替代。移除 `static/app.js:3768` 附近旧可选 update 空调用，deferred 测试锁定旧资产不存在且 V2 仍接线 |
| D02 死函数 | `persistLayoutOrder` 全仓仅声明一处，无导出/调用；删除原 `static/panel-dashboard-v2.js:1119` 的旧直接写入函数，保留实际 `saveLayout`、`persistLayoutAndHistory` 与并发/账号守卫，并加源码防回流断言 |
| D03 死样式 | 精确核对后删除 16 个死类 token：health-analytics 8 个（含 `.is-single` 修饰 token）、import-templates 1 个、mobile-ux 2 个、style 4 个、source-cards 1 个；当前健康 SVG、失败线/点、grid、真实 snapshot-compare 与模板 data 属性保留。不通过新增 class 启用历史死样式，避免改变布局 |

同步删除两个纯死模块测试文件：`tests/frontend-panel-ux-enhancements.test.mjs` 的 24 项及 `tests/frontend-panel-share-page.test.mjs` 的 6 项，共 30 项；这不是漏跑测试。新增边界回归与原有真实功能测试继续参与全量验证。

## 误报与未修改项

- 剩余四处裸 `:focus`：两个输入编辑态、两个 skip-link 出现/forced-colors 规则有必要行为，保留；JS 注入样式未发现需改的裸 `:focus`。
- 服务端错误正文初看可疑，追踪现有公共错误白名单与未知错误泛化后，没有确认 token/订阅 URL 泄漏路径；不改后端，不按漏洞计数。
- 设置 CSV 的实际 UI 值为固定选项、标签或数字，未确认普通输入可注入公式；死 UX 模块的潜在路径不可达，不当安全漏洞。
- 人工聚合快照、页内刷新观察、本机历史、供应商配额均保留各自边界说明；真实零次事件、零失败、零评估覆盖不是缺失，不为清理空态删除真实观察或管理操作。
- 未把动态枚举/下标生成的 CSS 类或不同用途的真实入口误删；静态字面缺少引用仅为候选，必须逐个追踪。
- 不新增后端接口或修订订阅输出；没有已确认且因边界留置的后端缺陷。真实设备键盘/读屏/触屏验收尚未执行。

## 修后复查证据

- A：完整回归 20 项，加新引导/雷达/清除焦点路径 12 项，共 32 项，最后一遍零新增；覆盖 mobile load/error/pending timeout/迟到、并发代际、checking/退出/dispose、详情所有权、清空两入口、批量代际及空态恢复。
- B：72 JS、1 MJS、60 CSS；覆盖 19 个图/表 producer 文件、约 31 个数据模块。1176 个 CSS 类 token，58 个无完整静态 token 候选均追踪到动态枚举/索引，死类/错配/未分类候选均为 0。JS 命名函数 1952 个，单 token 孤立候选 0；MJS 另有 3 个单 token 为明确导出接口，不删。旧资产/旧函数的运行时精确引用 0，最后完整回扫零新增。
- C：72 个 JS；HTML API 45 行匹配，其中 40 处 innerHTML 赋值与 2 处 insertAdjacentHTML 为实际写入；URL sink 33 行，存储 21 文件/65 次 setItem，剪贴板匹配 47 行、download 赋值 23 行。日志、动态执行、敏感字段与存储同行匹配均为 0；对所有最终修复重走 sink，零新增可触发安全发现。计数是扫描入口，不把正则零命中当作单独安全证明。
- D：静态 HTML 484 个 id，重复 0；四处必要裸焦点规则逐个留存；首屏 topbar/shell 默认 hidden，授权后才揭开；logout 清私有状态，deferred 受授权和 epoch 限制。SW 只缓存 3 个固定摘要校验的公开离线资产，不缓存管理页/API/凭证。模态焦点栈、导航断点、窄屏换行/滚动及相关最终 diff 未确认新问题。

## 验证记录

所有测试串行运行，内存不足时主动等待。曾有一次新 dashboard 测试错误假设分组顺序，结果 267 pass / 1 fail / 0 skip；修正为分别断言两组真实指标，不更改生产排序，复跑通过。

| 阶段 | pass | fail | skip | 说明 |
| --- | ---: | ---: | ---: | --- |
| 首批专项 | 128 | 0 | 0 | auth、节点操作、deferred、周报、sub-health、PNG、sync status 与预算 |
| 数据专项复跑 | 269 | 0 | 0 | dashboard、source-cards、subscription traffic，含新增全未知历史路径 |
| 扩展交互回归 | 286 | 0 | 0 | 含前两轮 auth/节点竞态、日历、offline、onboarding、节点雷达及预算 |
| 补修专项 | 192 | 0 | 0 | 模板冲突、dashboard、健康分析、引导焦点、节点对比与预算 |
| 冻结树专项 | 405 | 0 | 0 | 加最后质量颜色接线、移动样式、a11y、source-cards |
| 最终 `npm run verify` | 4,129 | 0 | 1 | TypeScript、全部 `tests/*.test.ts` 与 `tests/*.test.mjs` 串行、脚本语法全绿 |

冻结树资源测量：`app.js` gzip **45,995 / 46,000 字节**，首屏 37 项资源合计 **191,471 / 193,000 字节**，压缩口径为 Node 默认 `gzipSync`，未改预算阈值。`git diff --check` 通过。最终文件统计为 42 个：36 修改、5 删除、1 新文档，均在允许路径；分支与 HEAD 保持不变。

唯一 skip 是 `tests/verify-isolated.test.mjs` 中需要 Windows Unicode checkout 的用例；当前运行环境不满足 Windows 前置条件。总计 4,130 项，4,129 pass / 0 fail / 1 skip；脚本检查扫描 221 个 JavaScript 文件并通过。

## 改动文件

- 面板脚本：`static/app.js`、`static/auth-readiness.js`、`static/import-templates.js`、`static/node-compare.js`、`static/panel-chart-png.js`、`static/panel-dashboard-v2.js`、`static/panel-deferred-assets.js`、`static/panel-onboarding-stats.js`、`static/panel-sub-health.js`、`static/panel-subscription-traffic.js`、`static/panel-weekly-report.js`、`static/source-cards.js`、`static/source-sync-status.js`。
- 死样式清理：`static/health-analytics.css`、`static/import-templates.css`、`static/mobile-ux.css`、`static/style.css`、`static/source-cards.css`；删除 D01 所列三个旧资产。
- 前端测试：`tests/frontend-a11y-audit.test.mjs`、`tests/frontend-auth-readiness.test.mjs`、`tests/frontend-dashboard-v2.test.mjs`、`tests/frontend-health-analytics.test.ts`、`tests/frontend-import-templates.test.mjs`、`tests/frontend-mobile-ux.test.mjs`、`tests/frontend-node-action-races.test.ts`、`tests/frontend-node-compare.test.mjs`、`tests/frontend-node-workspace.test.ts`、`tests/frontend-panel-chart-png.test.mjs`、`tests/frontend-panel-deferred-assets.test.mjs`、`tests/frontend-panel-onboarding.test.mjs`、`tests/frontend-panel-sub-health.test.mjs`、`tests/frontend-panel-subscription-traffic.test.mjs`、`tests/frontend-panel-weekly-report.test.mjs`、`tests/frontend-source-cards.test.mjs`、`tests/frontend-source-sync-status.test.mjs`；删除 D01 对应两个旧测试文件。
- 文档：`docs/panel-ux.md`、`docs/panel-check-round3.md`。
