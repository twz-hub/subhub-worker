# 管理面板检查 lane：第 10 轮复核

## 范围与结论

- 基线：`wz/subhub-check-panel-20261222`，`HEAD 660d211`（第 9 轮）。先阅读第 9、8 轮记录，再逐文件复核 `static/` 全部 JS、CSS、HTML、offline 与 worker 静态资产；重点检查异步交错/会话、XSS/敏感数据、空态真实性、焦点/粗指针目标和未登录首屏门控。
- 确认并修复 9 组有可触发路径的问题，涵盖旧异步结果、跨账号本机状态、空控件、焦点恢复、剪贴板忙碌态和粗指针目标。回归覆盖禁用态重新可用、结果拒绝后的解锁、以及焦点转到仍可用控件。
- 未修改 `src/`、migrations、wrangler、`package.json` 或 CI；未 commit、push、合 main、部署或跑 migration；未新增面板、改变桌面布局尺度或修改 `static/app.js`。
- 第 9 轮已有修复均保留。登录成功后按钮解锁的第 8 轮修复与未登录首屏门控 `962c604` 均未回退。

## 发现与修复

| 类别 | 可触发路径与修复 |
| --- | --- |
| A/B：命令面板跨账号近期项 | 使用命令面板后，近期节点/订阅 ID 原先写入跨账号共享的 `localStorage` 键；同一浏览器切换账号会留下并可能恢复前一账号的近期项。`static/command-palette.js:42`、`static/command-palette.js:369` 改为仅内存保留，并在绑定或清除时删除旧键。`tests/frontend-command-palette.test.mjs` 覆盖旧键清除、当前会话内近期项及重新绑定隔离。 |
| A：分享码剪贴板竞态/忙碌态 | 批量续期或生成分享码后，`navigator.clipboard.writeText` 尚未完成时又触发另一种复制动作，多个写入可交错；拒绝路径也必须恢复按钮。`static/import-templates.js:2275`、`static/import-templates.js:2293`、`static/import-templates.js:2352` 增加共享操作锁，在 `finally` 中 token-safe 解锁并重算控件。`tests/frontend-import-templates.test.mjs` 用延迟成功及拒绝路径验证重入拦截、按钮恢复和手动复制回退。 |
| A/D：布局导入旧文件结果污染新账号 | Alice 选文件后文件读取延迟；切换到 Bob 并粘贴/预览 Bob 的数据，Alice 的旧 `file.text()` 完成会先执行账号不匹配清理，抹掉 Bob 的草稿/预览。`static/panel-dashboard-v2.js:1293` 先检查读取 token，再处理账号状态；测试覆盖迟到旧读不清除新会话草稿或预览。 |
| C/D：仪表盘方案空选择器与焦点 | 库为空或搜索无匹配时，布局方案 select 没有可选项却仍能打开；删除最后方案后焦点可能落到禁用的 select。`static/panel-dashboard-v2.js:984` 按匹配项禁用选择器，并在删除后把焦点移到仍可用的搜索/名称输入；测试覆盖首个方案创建恢复选择器及末项删除焦点。 |
| D：组件移动/恢复默认焦点 | 将组件移到首末位置后原方向按钮会禁用；恢复默认也可能使原重置按钮不可用，焦点不能停留在不可操作目标。`static/panel-dashboard-v2.js:155` 使用移动后的可用方向按钮恢复焦点，`static/panel-dashboard-v2.js:245` 恢复默认后落到可用操作；回归断言边界与重置路径。 |
| C/D：SLA 空视图选择器与焦点 | 没有已存筛选视图时 select 仍可聚焦但无选项；删除末项会移除当前焦点目标。`static/panel-source-sla.js:292` 空列表时禁用选择器，创建视图后恢复；`static/panel-source-sla.js:391` 删除末项后聚焦名称输入。测试覆盖禁用/恢复与焦点。 |
| C：来源卡片空分组选项 | 没有自定义来源分组时，卡片分组 select 只有“自动分组”一项却仍可操作；创建分组应恢复。`static/source-cards.js:18186` 以分组数量设置 disabled；测试覆盖初始单选项、创建恢复、删除末项后禁用及焦点回落。 |
| D：订阅健康批量状态焦点 | 批量保存后更新/轮询会重建面板 DOM；状态行被替换，键盘焦点留在已脱离 DOM 的旧节点。`static/panel-sub-health.js:133` 记录状态行焦点，`static/panel-sub-health.js:223` 在重建后恢复到新状态行；回归模拟重绘确认焦点存在。 |
| D：宽屏粗指针触控目标 | 宽屏触屏路径不受窄屏媒体查询覆盖，布局方案独立 checkbox、来源趋势分享整行 label、来源组名/文件选择器、撤销 checkbox、分享页/快捷键/订阅健康按钮以及主导航/节点操作仍有不足 44px 的命中区。仅在 coarse-pointer 下补局部最小尺寸：`static/panel-layout.css:33`、`static/source-cards.css:694`、`static/panel-share-page-v2.css:12`、`static/panel-shortcuts-v2.css:12`、`static/panel-sub-health.css:24`、`static/style.css:1535`。`tests/frontend-panel-touch-targets.test.mjs` 验证相应选择器；不改变桌面布局。 |

## 误报与未修

- A 类对其余面板 JS 的逐文件复查没有找到有依据的旧请求覆盖、重复绑定、忙碌态永久锁定或定时器/观察者泄漏；XSS/敏感路径复查没有发现未经转义的动态 HTML 插值、危险 URL 协议或密码/凭证进入 `localStorage`/`console` 的可触发路径。
- 无效值/缺测显示、其他空态控件、死组件或未引用资产未发现有明确触发依据的问题。对显式保存/管理动作不按理论重复操作猜测为缺陷。
- `import-preview-v2` 的 resumable 分支目前由应用集成的调用路径不可达；不把它作为用户可触发功能缺陷，也不扩大修复范围。`health-analytics.css` 粗指针疑点已被既有 coarse 规则覆盖，按误报不改。
- 未发现 `962c604` 未登录首屏门控回归。未做真实浏览器、移动设备或读屏器人工验收；Node/VM 回归不替代实际设备验收。

## 测试与预算

- 受影响前端专项在 `flock ~/workspace/agent-runs/subhub-verify.lock` 下串行执行：**402 pass / 0 fail / 0 skip**（7 个前端测试文件）。
- 完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify`：**4,204 pass / 0 fail / 1 skip**（4,205 项）；TypeScript 检查、完整测试与脚本语法检查通过，语法扫描 221 个 JavaScript 文件。唯一 skip 为 Windows Unicode checkout 测试所需环境条件缺失。
- `git diff --check` 与本轮所有修改的 13 个 JS/MJS 文件 `node --check` 通过；单独触控专项 **1 pass / 0 fail / 0 skip**。
- `static/app.js` 未改；按测试同款 `node:zlib.gzipSync` 实测 **45,941 / 46,000 字节**，预算余量 59 字节。

## 改动文件

- 静态资源（12）：`static/command-palette.js`、`static/import-templates.js`、`static/panel-dashboard-v2.js`、`static/panel-layout.css`、`static/panel-share-page-v2.css`、`static/panel-shortcuts-v2.css`、`static/panel-source-sla.js`、`static/panel-sub-health.css`、`static/panel-sub-health.js`、`static/source-cards.css`、`static/source-cards.js`、`static/style.css`。
- 前端回归（7）：`tests/frontend-command-palette.test.mjs`、`tests/frontend-dashboard-v2.test.mjs`、`tests/frontend-import-templates.test.mjs`、`tests/frontend-panel-source-sla.test.mjs`、`tests/frontend-panel-sub-health.test.mjs`、`tests/frontend-panel-touch-targets.test.mjs`、`tests/frontend-source-cards.test.mjs`。
- 文档（1）：`docs/panel-check-round10.md`。

总计 20 个工作区改动文件；范围限于 `static/`、`tests/frontend-*` 与本轮文档。
