# 管理面板检查 lane：第 11 轮复核

## 范围与结论

- 基线：`wz/subhub-check-panel-20261222`，`HEAD 9026425`（第 10 轮）。阅读第 10、9 轮记录后，逐文件复核 `static/` 全部 JS、CSS、HTML、offline 与 worker 静态资产；重点检查异步交错/会话、XSS/敏感数据、空态真实性、焦点/粗指针目标、前轮修复回归及未登录首屏门控。
- 确认并修复 **1 项**有可触发路径的问题：用户工作区国家分布筛选按钮在粗指针设备上高度不足 44px。修复仅作用于粗指针，不改变桌面布局尺度。
- 重点复核前轮的忙碌态恢复、焦点回落和空选择器恢复路径；没有发现可确认的功能不可达或禁用后不恢复回归。未发现可触发的旧请求覆盖、监听重复绑定、永久加载态、XSS/危险 URL/敏感数据持久化、无效果控件、缺测伪装或未引用资产问题。
- `962c604` 未登录首屏门控未发现回归。未修改 `static/app.js`，也未修改 `src/`、migrations、wrangler、`package.json` 或 CI；未 commit、push、合 main、部署或跑 migration。

## 发现与修复

| 类别 | 可触发路径与结果 |
| --- | --- |
| D：用户工作区触控目标 | 粗指针用户在用户工作区点击国家分布筛选项时，`.user-country-row` 原有垂直内边距不足以形成 44px 命中高度。`static/user-workspace.css:158` 在 coarse-pointer 下补 `min-height: 44px`，不影响精细指针样式；`tests/frontend-panel-touch-targets.test.mjs:82` 将该选择器纳入 44px 回归断言。 |

## 误报与未修

- 剪贴板延迟完成期间按钮禁用后可能影响焦点的疑点没有足够证据确认可复现问题，因此未改动。
- 其余 A 类异步/会话路径、B 类 HTML 与 URL 安全路径、C 类空控件和缺测展示路径、D 类焦点/Tab/焦点恢复路径均未确认有可触发缺陷；不为理论可能性扩展修复。
- 未做真实浏览器、移动设备或读屏器人工验收；Node/VM 回归不替代实际设备验收。

## 测试与预算

- 触控目标专项在 `flock ~/workspace/agent-runs/subhub-verify.lock` 下串行执行：**1 pass / 0 fail / 0 skip**。
- 完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify`：**4,204 pass / 0 fail / 1 skip**（4,205 项）。TypeScript 检查、完整测试与脚本语法检查通过；语法扫描覆盖 221 个 JavaScript 文件。唯一 skip 为 Windows Unicode checkout 测试所需环境条件缺失。
- `git diff --check` 和修改的前端测试 `node --check tests/frontend-panel-touch-targets.test.mjs` 通过。
- `static/app.js` 未修改；按测试同款 `node:zlib.gzipSync` 实测 **45,941 / 46,000 字节**，预算余量 59 字节。

## 改动文件

- 静态资源（1）：`static/user-workspace.css`。
- 前端回归（1）：`tests/frontend-panel-touch-targets.test.mjs`。
- 文档（1）：`docs/panel-check-round11.md`。

总计 3 个工作区改动文件；范围限于 `static/`、`tests/frontend-*` 与本轮文档。
