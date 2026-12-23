# 管理面板检查 lane：第 8 轮复核

## 范围与结论

- 基线：`wz/subhub-check-panel-20261222`，`HEAD e52ba31`（第 7 轮）。按交接时的 14 个未提交文件逐项复核，并重新覆盖 `static/` 全部 JS/CSS/HTML、offline 与 worker 资产；检查异步交错/会话、XSS/敏感数据、空态真实性、键盘焦点/触控尺寸和未登录首屏门控。
- 保留所有有明确触发路径的改动，并补齐请求逆序、关闭/重开详情、失败解锁、键盘 roving tabindex 与 coarse-pointer 尺寸测试；仅修正过期详情操作的回归断言和置顶迟到结果守卫，没有回退第 7 轮修复。
- 未修改 `src/`、migrations、wrangler、`package.json` 或 CI；未 commit、push、合 main、部署或跑 migration；没有新增面板或改变桌面布局密度。
- 登录首屏继续由第 7 轮之前的 `962c604` 门控：未登录不显示已登录 shell 或数据。本轮没有发现门控回归。

## 起始 14 文件逐项复核

| 起始文件 | 可触发依据与处理 |
| --- | --- |
| `static/app.js` | 登录成功后 `authEpoch` 前进，`finally` 因代际已变而不再释放登录按钮；关闭/重开详情可让分组或置顶请求迟到；备份管理可并发打开、关闭后 GET/删除完成也可能重开。保留并收紧三个具体路径，补 auth、备份与详情回归。 |
| `static/health-trends-api.js` | 趋势点原先全是 Tab 停靠点且不能用方向键在样本间移动。保留一进一出 roving tabindex 和方向键行为，补交互测试。 |
| `static/import-templates.css` | 粗指针下模板 disclosure 与文件选择器的 summary / file button 小于 44px。保留 coarse-pointer 规则并加入选择器断言。 |
| `static/node-batch.css` | 批量撤销历史 disclosure 的 summary 缺少 44px 触控高度。保留局部规则，未改非触屏尺寸。 |
| `static/panel-accessibility.css` | 跳过链接的裸 `:focus` 规则同时绘制 outline，鼠标聚焦也会显示键盘框；forced-colors 也有裸 `:focus`。将框限定到 `:focus-visible`，保留 `:focus` 显示跳过链接的功能。 |
| `static/panel-dashboard-v2.css` | 粗指针下动态仪表盘操作、趋势按钮、组件排序按钮及方案导入/导出按钮存在 36px/41.6px 尺寸。保留 coarse-pointer 最小 44px 规则，未改变常规布局尺度。 |
| `static/panel-onboarding-stats.css` | 统计区 summary 是可点击 disclosure，但粗指针目标未达 44px。保留局部规则并测试。 |
| `static/settings-browser.css` | 决策预览、分享批次与告警模板的 summary 在粗指针下不足 44px。保留局部规则并测试。 |
| `static/style.css` | 粗指针下认证模式、链接按钮、节点分发/开关行、库存维护 summary 与密码显隐按钮存在不足 44px 的目标。只在 coarse-pointer 下扩展命中区，未放大桌面密度。 |
| `tests/frontend-async-settings.test.ts` | 备份列表新旧 GET 逆序、关闭时删除仍在途均可复现；补充“旧列表不能覆盖新列表”和“关闭后删除成功不重开”的断言。 |
| `tests/frontend-auth-races.test.mjs` | 登录成功后立即使用共享退出忙碌状态可触发 `#authGo` 永久禁用；补充解锁并可退出的回归。 |
| `tests/frontend-health-trends-api.test.mjs` | 两类 SVG 趋势点原本可全部 Tab 聚焦；补充唯一 Tab 点与方向键转移断言。 |
| `tests/frontend-panel-accessibility.test.mjs` | 裸 focus outline 可由鼠标路径触发；补充普通与 forced-colors 规则检查。 |
| `tests/frontend-panel-touch-targets.test.mjs`（新增） | 静态抽取 coarse-pointer 规则，逐一验证上述新触控选择器具有 44px 宽/高要求，避免只修一部分资产或组件。 |

续接验证时还更新了 `tests/frontend-admin-actions.test.ts`、`tests/frontend-modal-continuation.test.ts`、`tests/frontend-node-action-races.test.ts`、`tests/frontend-panel-six-integration.test.mjs` 的 VM fixture / 迟到结果断言；这些属于同一修复的回归补齐，见末尾清单。

## 发现与修复

| 路线 | 可触发路径与结果 |
| --- | --- |
| A：登录忙碌态 | 提交登录/首次注册后端返回成功，成功分支先推进 `authEpoch`；原有 `finally` 随后因旧 epoch 直接退出，登录按钮留在 disabled。之后退出路径也受共享忙碌状态阻断。`static/app.js:284` 在进入新会话前释放按钮；`tests/frontend-auth-races.test.mjs` 覆盖登录完成后退出。 |
| A：详情操作竞态 | 在节点详情连续点“保存分组”，或保存期间点置顶，会产生互相覆盖的操作；关闭详情、打开另一节点详情后，旧结果不能关闭或解锁新详情。`static/app.js:1311`、`static/app.js:1383` 统一分组/置顶 busy 守卫，关闭时释放旧详情忙碌态；同会话分组成功即使详情关闭也刷新节点/摘要/预览，迟到失败不提示新详情，旧置顶结果不触碰新详情。`tests/frontend-node-action-races.test.ts` 覆盖重复提交、跨动作阻断、失败重试及关闭/重开时成功与失败交错。 |
| A：备份弹窗竞态 | 连点“管理备份”让较早 GET 最后返回；或在备份删除确认/POST 在途时关闭弹窗，随后旧请求会覆盖新列表或重开弹窗。`static/app.js:2786`、`static/app.js:2811` 以请求代际拦截旧 GET/删除回调；`tests/frontend-async-settings.test.ts` 覆盖逆序返回与关闭后迟到成功。 |
| D：趋势图 Tab 顺序 | 每个成功延迟/成功率点先前都是独立 Tab 停靠点；键盘用户需遍历所有日期，且没有同组方向键导航。`static/health-trends-api.js:177`、`static/health-trends-api.js:196`、`static/health-trends-api.js:231` 让每组只有首个有效点进入 Tab，方向键移动 roving tabindex；测试覆盖两种图的焦点移动。 |
| D：焦点指示 | 鼠标聚焦跳过链接也显示 outline；forced-colors 规则同样以裸 `:focus` 绘制焦点框。`static/panel-accessibility.css:1`、`static/panel-accessibility.css:5` 保留 `:focus` 显示链接，但只在 `:focus-visible` 绘制框。 |
| D：粗指针触控目标 | 按钮/disclosure 在宽屏触屏设备也会保留小尺寸；移动宽度 media query 不覆盖粗指针平板。`static/style.css:1526`、`static/node-batch.css:84`、`static/panel-onboarding-stats.css:34`、`static/import-templates.css:403`、`static/settings-browser.css:684`、`static/panel-dashboard-v2.css:27` 针对粗指针补足 44px，未改变常规布局。`tests/frontend-panel-touch-targets.test.mjs` 逐 selector 验证。 |

## 误报与未修

- 全量静态资产复审未找到有具体构造路径的 XSS、协议绕过或敏感数据泄露。已动态插入的备份名称仍经 HTML 属性/文本转义，下载名经 `encodeURIComponent`；未发现新敏感字段进入 DOM、localStorage 或日志的路径。没有依据调整其他 `innerHTML`、URL 或存储逻辑。
- 未发现缺测被伪装成 0、无数据时仍可执行的无效果控制、死组件/未引用资产或其他可复现永久加载态；对已存在的空态和显式保存/管理操作未作猜测性删除。
- 仪表盘聚合快照允许用户每次显式点击保存一个独立本机观察；同时间戳由递增 ID 区分，且现有测试显式覆盖多次保存与保留上限（`tests/frontend-dashboard-v2.test.mjs`）。因此不把多次明确点击产生多份快照认定为无依据的重复请求缺陷，也不加 busy 禁用。
- 未做真实浏览器、移动设备或读屏器人工验收；串行 VM/Node 回归不替代实际设备验收。

## 测试与预算

- 受影响前端专项通过 `flock ~/workspace/agent-runs/subhub-verify.lock` 串行执行，命令使用 `node --import tsx --test --test-concurrency=1`，结果 **114 pass / 0 fail / 0 skip**。
- 完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify` 最终 **4,194 pass / 0 fail / 1 skip**（4,195 项）；TypeScript 检查、完整测试与脚本语法扫描全部通过，脚本扫描 221 个 JavaScript 文件。唯一 skip 为 Windows Unicode checkout 测试所需环境条件缺失。
- 首次完整 verify 在最终回归断言补齐前报告 2 个详情迟到结果断言失败；确认分别是新分组成功刷新语义与既有置顶 stale guard 期望，已保留分组刷新、恢复置顶守卫并调整断言，随后完整 verify 全绿。
- `git diff --check`、`node --check static/app.js`、`node --check static/health-trends-api.js` 均通过。Node `zlib.gzipSync` 实测 `static/app.js` 为 **45,941 / 46,000 字节**，比基线少 53 字节，满足预算。

## 改动文件

- 面板静态资源（9）：`static/app.js`、`static/health-trends-api.js`、`static/import-templates.css`、`static/node-batch.css`、`static/panel-accessibility.css`、`static/panel-dashboard-v2.css`、`static/panel-onboarding-stats.css`、`static/settings-browser.css`、`static/style.css`。
- 前端回归（9）：`tests/frontend-admin-actions.test.ts`、`tests/frontend-async-settings.test.ts`、`tests/frontend-auth-races.test.mjs`、`tests/frontend-health-trends-api.test.mjs`、`tests/frontend-modal-continuation.test.ts`、`tests/frontend-node-action-races.test.ts`、`tests/frontend-panel-accessibility.test.mjs`、`tests/frontend-panel-six-integration.test.mjs`、`tests/frontend-panel-touch-targets.test.mjs`（新增）。
- 文档（1）：`docs/panel-check-round8.md`。

总计 19 个工作区改动文件；所有改动均限于 `static/`、`tests/frontend-*` 与本轮文档。
