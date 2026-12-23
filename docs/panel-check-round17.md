# 管理面板检查 lane：第 17 轮收尾复核

## 范围与结论

- 基线为分支 `wz/subhub-check-panel-20261222`、`HEAD 44f1196`（第 16 轮收尾）。本轮按两次中断后的收尾要求复核遗留：入口工作区干净，前轮列出的 18 个静态资源/前端回归文件已在第 16 轮提交中，当前没有待审代码差异；`docs/panel-check-round14.md` 与历史内容一致，未回退或改写。
- 逐项重核已提交的 18 个遗留文件及其可触发路径/回归，并执行前端专项和完整验证；没有发现需要追加的代码问题，本轮新增发现 **0 项**。前轮修复覆盖认证兜底、注销后延迟资源、剪贴板旧请求、动态 prompt 名称、地图粗指针命中和来源提醒码状态，均保留。
- 不扩展前轮已完成的全量静态扫描；不改布局尺度、不加面板，也未修改 `src/`、migrations、Wrangler、依赖或 CI。未 commit、push、合 main、部署或跑 migration。

## 遗留 18 文件逐项复核

| # | 遗留文件 | 复核结论 |
| --- | --- | --- |
| 1 | `static/app.js` | 保留：readiness 控制器缺失时不抛错；没有 readiness 成功结果时认证门控失败关闭。 |
| 2 | `static/auth-readiness.js` | 保留：注销触发延迟资源 reset，旧会话结果不能发布到新会话。 |
| 3 | `static/auth-ux.js` | 保留：readiness 资产失败仍有受保护的失败提示和显式重试兜底。 |
| 4 | `static/import-templates.js` | 保留：清理账号状态会失效旧剪贴板完成并释放共享操作句柄。 |
| 5 | `static/index.html` | 保留：共用 prompt 输入通过当前标题和正文获得无障碍名称、描述。 |
| 6 | `static/panel-deferred-assets.js` | 保留：注销后旧资源请求/重试不能更新新代际 UI 或释放新请求按钮。 |
| 7 | `static/panel-node-map.css` | 保留：粗指针地图目标扩展至 44px，视觉点和键盘目标不变。 |
| 8 | `static/panel-node-map.js` | 保留：重叠触控命中按点击坐标选择最近可见点，并保留授权守卫。 |
| 9 | `static/source-cards.js` | 保留：草稿变化后旧提醒码剪贴板结果不能报告旧码成功或抢焦点。 |
| 10 | `tests/frontend-a11y-audit.test.mjs` | 保留：锁定共用 prompt 的 ARIA 名称和描述引用。 |
| 11 | `tests/frontend-auth-focus.test.mjs` | 保留：认证焦点测试使用显式 readiness stub，隔离 fallback 认证控制器。 |
| 12 | `tests/frontend-auth-readiness.test.mjs` | 保留：覆盖缺失脚本兜底、重试、注销 reset 和无控制器失败关闭。 |
| 13 | `tests/frontend-import-templates.test.mjs` | 保留：覆盖待处理剪贴板跨账号清理后的新旧操作隔离。 |
| 14 | `tests/frontend-panel-deferred-assets.test.mjs` | 保留：覆盖 reset 后共享 pending 请求、旧代际结果和旧 retry finally。 |
| 15 | `tests/frontend-panel-node-map.test.mjs` | 保留：覆盖触控命中、近邻选择、旧会话拒绝和授权失效。 |
| 16 | `tests/frontend-saved-views.test.mjs` | 保留：登录测试 fixture 显式声明 readiness 成功，符合门控条件。 |
| 17 | `tests/frontend-session-continuation.test.mjs` | 保留：续接 fixture 明确模拟认证控制器 ready/unauthenticated 接口。 |
| 18 | `tests/frontend-source-cards.test.mjs` | 保留：覆盖编辑草稿后的旧剪贴板 resolve/reject 不反馈、不抢焦点。 |

## 发现与修复

- 本轮收尾未新增发现或源码修复。第 16 轮已修复的六类触发路径与具体代码位置见 `docs/panel-check-round16.md`：readiness 兜底登录、注销期间延迟资源、跨账号剪贴板、共用 prompt ARIA 名称、地图粗指针重叠命中、来源提醒码草稿变更。
- 误报/未修：前轮记录的 `tests/backup-comparison.test.ts:109` 曾因两份 metadata fixture 分别调用 `Date.now() - 10_000` 产生不同观测时间而失败。本轮完整 verify 及该文件锁内专项均通过，未能复现；此测试不在允许改动范围内，未改测试或后端代码，也不将前轮非确定性结果伪记为本轮发现。

## 测试与预算

- 受影响前端专项（认证、延迟资源、模板、地图、来源卡片及性能预算）在 `flock ~/workspace/agent-runs/subhub-verify.lock` 下执行：**399 pass / 0 fail / 0 skip**。
- 完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify`：TypeScript 检查通过；**4,242 pass / 0 fail / 1 skip**（4,243 项）；脚本语法检查覆盖 221 个 JavaScript 文件。唯一 skip 是 Windows Unicode checkout 测试所需环境条件缺失。
- 范围外 `flock ~/workspace/agent-runs/subhub-verify.lock node --import tsx --test tests/backup-comparison.test.ts`：**5 pass / 0 fail / 0 skip**。`git diff --check` 与前轮改动 JavaScript/MJS 的 `node --check` 通过。
- `static/app.js` gzip 实测 **45,935 / 46,000 字节**，余量 65 字节；本轮未修改该文件。

## 改动清单

- 代码与回归：本轮均未修改；18 个前轮遗留文件已提交于基线 `44f1196`。
- 文档（1）：`docs/panel-check-round17.md`。

本轮工作区改动 **1 个文件**，仅新增收尾记录。
