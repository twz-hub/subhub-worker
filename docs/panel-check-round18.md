# 管理面板检查 lane：第 18 轮全量复查

## 范围与结论

- 基线为分支 `wz/subhub-check-panel-20261222`、`HEAD 0ad7242`。先阅读第 15、16 轮口径；本轮逐文件完整复查 `static/` 全部 JS/CSS/HTML/offline/worker 资产，覆盖异步交错与会话、XSS/敏感值、空控件/空态、焦点/无障碍/粗指针，以及未登录首屏门控 `962c604`。
- 共检查 136 个静态资产（71 个 JS、1 个 MJS、59 个 CSS、2 个 HTML，以及 `_headers`、offline 图标和 `panel.webmanifest`）；离线页面、离线脚本与 Worker 均在范围内。未回退前轮修复，未改布局尺度、未加面板，未改 `src/`、migrations、Wrangler、依赖或 CI；未 commit、push、合 main、部署或跑 migration。
- 确认并修复 3 类共 4 条可触发问题：同步状态懒加载的 busy/焦点竞态、批量导出旧选择污染、签名链接复制失败回退不可键盘操作。其余扫描项无新增可触发问题；`962c604` 未登录首屏门控保持完整。
- 未发现新的 HTML/属性注入、危险 `href`/`src` 协议、敏感值持久化或日志泄露、无效果控件/单选空控件、缺测伪装 0、重复绑定/观察者泄漏、焦点框回归、粗指针目标不足或死资产问题。

## 发现与修复

| # | 类别 | 可触发路径与修复 |
| --- | --- | --- |
| 1 | JS/竞态：同步状态预演 busy | 管理员在同步状态面板点击“加载同步证据门槛预演台”后，资源仍在懒加载；此时页面可见性、网络连接或路由恢复事件调用 `resume()`，旧逻辑会无条件解禁按钮，第二次点击可并行加载同一资源并交错挂载。`static/source-sync-status.js:92`、`:259` 增加 `previewLoading` 守卫，`clear()` 同步重置它（`:329`）；回归 `tests/frontend-source-sync-status.test.mjs:436` 验证 resume 期间按钮保持禁用。 |
| 2 | A11y/焦点：同步状态失败回退 | 用户从聚焦的预演按钮启动加载时，禁用按钮会把焦点退到 `body`；加载失败后按钮虽可重试，旧逻辑不恢复焦点，键盘用户必须重新遍历页面。现在仅当原按钮是触发焦点、面板仍可见且焦点确实落到 `body`/文档根/断开节点时恢复，不抢走用户已移到其他控件的焦点；见 `static/source-sync-status.js:281`–`:295`，回归 `tests/frontend-source-sync-status.test.mjs:449`。 |
| 3 | JS/竞态：批量导出旧选择 | 用户预览节点 A 后点击确认导出，导出请求 pending 期间把选择改为节点 B；旧请求完成时会话和版本仍可能有效，旧逻辑会清理当前预览并报告成功，界面与当前选择不一致。完成 await 后重新计算选择签名，变化即丢弃旧计划并提示“选择已变化，请重新预览”，见 `static/panel-batch-export.js:37`–`:55`；回归 `tests/frontend-panel-batch-export.test.mjs:85`。 |
| 4 | A11y/焦点：签名链接复制失败 | 展开签名链接后复制失败，提示要求“手动复制”，但链接 `<pre>` 原不可 Tab 聚焦；禁用复制按钮还可能把原焦点退到 `body`，键盘用户无法直接到达回退文本。`static/signed-links.js:68`–`:90` 给链接文本加入 `tabIndex=0` 和明确 `aria-label`，并仅在原复制按钮失焦到空白/断开节点时把焦点转移到链接；回归 `tests/frontend-signed-links.test.mjs:76`。 |

### 扫描结论

- 动态文本继续通过 `textContent`/受限创建器进入 DOM；本轮未找到可触发的 `innerHTML` 插值、属性引号注入或错误回显。签名链接响应仍经过固定路径、origin、格式、nonce、过期时间和签名参数校验；凭证只在用户显式展开的本页内存区域显示，不进入 `localStorage` 或 `console`。
- 空选择、空来源、无历史、未知计数和未测状态均保留真实未知/空态；未新增无效果按钮、单选项选择器或伪造零值。所有离线/Worker 资产都有现有入口或测试覆盖，未发现可触发死资产。
- 焦点恢复均以发起控件和当前焦点状态为条件；`:focus-visible` 规则、Tab/roving 行为和粗指针 44px 目标的既有回归保持通过，未改变桌面布局尺度。
- `static/index.html` 的首屏 readiness 门控及 `962c604` 行为未改，匿名首屏仍不会初始化受保护面板或发起管理员读取。

## 误报与未修

- `static/panel-sub-health.js` 的 `batchBusy` 可能让旧会话 finally 理论上保留忙状态，但注销/角色变化路径都会调用 `clear()`，没有独立可触发的旧请求交错路径；不改。
- `static/panel-onboarding.js` 的统计懒加载 promise 可能保留旧会话引用，但认证清理会使旧 promise 失效且没有确认的跨账号重绘路径；不改。
- `static/panel-keyboard-macros.js` 保存后调用 `update()` 只重建 `<select>` 内容，保存按钮本身未替换，焦点不会丢失；删除宏在最后一个宏被移除时已有焦点恢复；不改。
- `static/source-cards.js` 的 `boxes` 集合保留旧容器属于理论风险，当前根容器固定且无可触发的替换路径；不改。
- `static/auth-readiness.js` 移动增强脚本超时后保留已 settle promise 引用沿用前轮口径；贸然清引用会重复执行带顶层声明/监听的脚本，未确认永久失败，不改。
- 前轮记录的 `tests/backup-comparison.test.ts` 时间边界偶发失败本轮未复现；完整 verify 全绿，因而没有在允许范围外改测试或后端实现。
- 未做真实浏览器、粗指针设备或读屏器人工验收；Node/VM、静态 CSS/HTML 断言不替代设备实测。

## 测试与预算

- 受影响前端专项在 `flock ~/workspace/agent-runs/subhub-verify.lock` 下串行执行：**41 pass / 0 fail / 0 skip**（`frontend-source-sync-status`、`frontend-panel-batch-export`、`frontend-signed-links`）。
- 完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify`：TypeScript 检查通过；测试 **4,246 pass / 0 fail / 1 skip**（4,247 项）；脚本语法检查通过并覆盖 221 个 JavaScript 文件。唯一 skip 为 Windows Unicode checkout 测试所需环境条件缺失。
- 改动的 JS/MJS 与前端测试脚本均通过 `node --check`；`git diff --check` 通过。
- `static/app.js` 未修改，按 `node:zlib.gzipSync` 实测 **45,935 / 46,000 字节**，余量 65 字节。

## 改动清单

- 静态资源（3）：`static/source-sync-status.js`、`static/panel-batch-export.js`、`static/signed-links.js`。
- 前端回归（3）：`tests/frontend-source-sync-status.test.mjs`、`tests/frontend-panel-batch-export.test.mjs`、`tests/frontend-signed-links.test.mjs`。
- 文档（1）：`docs/panel-check-round18.md`。

总计 **7 个**工作区改动文件；改动限于 `static/`、`tests/frontend-*` 与本轮文档。
