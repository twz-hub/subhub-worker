# 管理面板检查 lane：第 16 轮收尾

## 范围与结论

- 基线为分支 `wz/subhub-check-panel-20261222`、`HEAD 4023f15`。本记录承接第 16 轮三次平台 `SIGTERM` 中断；此前三任执行者间已完成全量静态资产扫描，本轮不重做扫描，只按差异复核 19 个遗留文件及其触发路径。
- 保留 18 个有可触发依据的静态资源/前端测试差异；`docs/panel-check-round14.md` 的历史记录改写不是事实纠错，已回退。未改布局、未加面板；未改 `src/`、migration、Wrangler、依赖或 CI；未 commit、push、合 main、部署或跑 migration。
- 复核确认 6 类可触发问题：认证 readiness 兜底兼容、注销时延迟资源旧请求污染、模板剪贴板清理竞态、共用 prompt 缺少名称、地区地图粗指针命中目标与重叠选择、来源卡片剪贴板旧码反馈。触发路径和修复见下表。

## 发现与修复

| # | 可触发路径与修复 |
| --- | --- |
| 1 | readiness 脚本缺失时由 `auth-ux.js` 提供受保护首屏兜底；应用随后检查登录状态时，原 `app.js` 对可选控制器直接调用 `checking()`，但兜底控制器没有该方法，会在成功登录后初始化前抛错。移除这次非必需调用，并让 `loadMe()` 的失败/成功控制器方法可选；缺少 readiness 结果时不当作已验证登录。见 `static/app.js:3292`、`:3301`、`static/auth-ux.js:147`；回归 `tests/frontend-auth-readiness.test.mjs:323`、`:357`。 |
| 2 | 用户在节点页触发保存视图懒加载，随后注销/换账号；旧资源请求晚到可覆盖新会话状态、展示旧失败或让旧重试 `finally` 释放新请求按钮。`static/panel-deferred-assets.js:218` 用 generation 使旧 UI 回调失效，同时复用仍 pending 的资源请求；`static/auth-readiness.js:191` 和兜底认证登出路径触发 reset。回归 `tests/frontend-panel-deferred-assets.test.mjs:470`、`:495`、`:517`。 |
| 3 | 账号 A 发起分享码剪贴板写入后立即清理/切账号；旧 Promise 未 settle 会让共享操作句柄持续占用，阻止账号 B 复制。`static/import-templates.js:2626` 递增序号并清空句柄，旧完成不能解锁新操作。回归 `tests/frontend-import-templates.test.mjs:2533`。 |
| 4 | 用户打开重命名、备注或其他共用 prompt 后，焦点落在 `#modalInput`；输入框原本没有名称/描述，读屏器无法识别用途。`static/index.html:1049` 关联当前 `modalTitle` 与 `modalBody`；回归 `tests/frontend-a11y-audit.test.mjs:46`。 |
| 5 | 粗指针用户点地图上的小地区圆点时，原视觉点小于触控目标；扩大透明命中圈后 JP/KR 等近邻区域可能重叠误选。`static/panel-node-map.css:6`、`:22` 增加粗指针专用 44px 命中范围，`static/panel-node-map.js:334` 按 SVG 坐标选最近可见锚点；视觉圆点与键盘目标不变。回归 `tests/frontend-panel-node-map.test.mjs:222`、`:262`。 |
| 6 | 用户复制来源提醒偏好码后编辑草稿，旧 clipboard Promise 随后 resolve/reject；如果当前输出框仍留旧值，状态可能仍宣称旧码属于当前草稿或错误聚焦。`static/source-cards.js:3398`、`:3400` 额外核对当前草稿生成码；回归 `tests/frontend-source-cards.test.mjs:5633`。 |

## 遗留 19 文件逐项复核

| # | 遗留文件 | 复核结论 |
| --- | --- | --- |
| 1 | `docs/panel-check-round14.md` | 回退：它改写已完成轮次记录，不属于本轮事实纠错。 |
| 2 | `static/app.js` | 保留：缺控制器时登录检查不得抛错；缺少 readiness 成功结果不得显示已授权 shell。 |
| 3 | `static/auth-readiness.js` | 保留：登出会使已加载或 pending 的延迟资源状态失效。 |
| 4 | `static/auth-ux.js` | 保留：readiness 资产加载失败时仍提供失败提示、手动重试和认证门控兜底。 |
| 5 | `static/import-templates.js` | 保留：清理账号状态时 pending clipboard 操作必须释放并失效旧完成。 |
| 6 | `static/index.html` | 保留：共用 prompt 输入必须从动态标题/正文取得名称与描述。 |
| 7 | `static/panel-deferred-assets.js` | 保留：登出期间延迟资源与重试仍可 pending，旧 generation 不得更新新会话 UI。 |
| 8 | `static/panel-node-map.css` | 保留：小地图点需有粗指针命中区域；标签不能遮挡点按命中。 |
| 9 | `static/panel-node-map.js` | 保留：粗指针近邻命中需要按实际点击坐标选区，且保留会话授权守卫。 |
| 10 | `static/source-cards.js` | 保留：提醒码复制待处理期间草稿变化会使原码失效。 |
| 11 | `tests/frontend-a11y-audit.test.mjs` | 保留：直接断言共用 prompt 的 ARIA 名称和描述引用。 |
| 12 | `tests/frontend-auth-focus.test.mjs` | 保留：隔离认证焦点行为时显式提供 readiness stub，避免测试夹具自动误建 fallback controller。 |
| 13 | `tests/frontend-auth-readiness.test.mjs` | 保留：覆盖脚本缺失时的兜底门控、重试、登出 reset 和无控制器失败关闭。 |
| 14 | `tests/frontend-import-templates.test.mjs` | 保留：pending clipboard 跨账号清理后，新操作保持独立锁定/释放。 |
| 15 | `tests/frontend-panel-deferred-assets.test.mjs` | 保留：覆盖 reset 与 pending 请求共享、旧 ready/failure 回调及旧 retry `finally`。 |
| 16 | `tests/frontend-panel-node-map.test.mjs` | 保留：覆盖触控命中范围、授权/旧会话拒绝和重叠区最近点选择。 |
| 17 | `tests/frontend-saved-views.test.mjs` | 保留：`loadMe()` 现在要求 readiness 确认成功，测试 fixture 显式返回成功结果。 |
| 18 | `tests/frontend-session-continuation.test.mjs` | 保留：会话续接 fixture 显式模拟认证控制器的 ready/unauthenticated 接口。 |
| 19 | `tests/frontend-source-cards.test.mjs` | 保留：覆盖编辑提醒草稿后 resolve/reject 的旧 clipboard 结果不反馈、不抢焦点。 |

## 误报与未修

- `auth-readiness.js` 移动增强脚本 5 秒超时后会保留已 settle 的 Promise；贸然清引用并重试可能重复执行含顶层声明/监听的脚本。本轮没有确认用户可触发的永久失败，不改。
- 地图小圆点视觉大小和键盘停靠点维持原样；仅扩展粗指针目标，不改变面板布局尺度。
- 未做真实浏览器、粗指针设备或读屏器人工验收；Node/VM、CSS 静态断言不替代设备实测。

## 测试与预算

- 受影响前端专项分片串行，均在 `flock ~/workspace/agent-runs/subhub-verify.lock` 内：**399 pass / 0 fail / 0 skip**，含性能预算专项。
- 最终完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify`：类型检查通过；测试 **4,241 pass / 1 fail / 1 skip**（4,243 项）。唯一失败为未修改且超出本轮允许改动范围的 `tests/backup-comparison.test.ts:109`：期望 metadata regional probe `changed` 为 1，实际为 0；独立锁内复现。该测试左右输入分别调用 `Date.now() - 10_000` 生成观测时间，而比较身份包含 `observedAt`，时间不同即不是同一条记录。本轮未改后端测试/实现；`npm run verify` 因此未全绿。
- `npm run check:scripts` 已另行锁内通过，覆盖 221 个 JavaScript 文件；所有改动 JS/MJS `node --check` 与 `git diff --check` 通过。
- `static/app.js` 按 `node:zlib.gzipSync` 实测 **45,935 / 46,000 字节**；初始资源 gzip/请求数预算专项通过。

## 改动清单

- 静态资源（9）：`static/app.js`、`static/auth-readiness.js`、`static/auth-ux.js`、`static/import-templates.js`、`static/index.html`、`static/panel-deferred-assets.js`、`static/panel-node-map.css`、`static/panel-node-map.js`、`static/source-cards.js`。
- 前端回归（9）：`tests/frontend-a11y-audit.test.mjs`、`tests/frontend-auth-focus.test.mjs`、`tests/frontend-auth-readiness.test.mjs`、`tests/frontend-import-templates.test.mjs`、`tests/frontend-panel-deferred-assets.test.mjs`、`tests/frontend-panel-node-map.test.mjs`、`tests/frontend-saved-views.test.mjs`、`tests/frontend-session-continuation.test.mjs`、`tests/frontend-source-cards.test.mjs`。
- 文档（1）：`docs/panel-check-round16.md`。

总计 **19 个**最终工作区改动文件；第 14 轮文档已恢复原样。
