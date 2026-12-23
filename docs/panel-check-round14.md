# 管理面板检查 lane：第 14 轮复核

## 范围与结论

- 基线：`wz/subhub-check-panel-20261222`，`HEAD 92c96e6`（第 13 轮）。先阅读第 13、12 轮记录，再换角度复核 `static/` 下 JS、CSS、HTML、offline 与 worker 资产，重点检查异步交错/会话与前轮修复回归、XSS/敏感数据、空控件/空态、焦点/粗指针目标及未登录首屏门控 `962c604`。
- 确认并修复 **1 项**有可触发路径的问题：粗指针用户在节点页操作搜索输入框或筛选下拉框时，高特异性 `#page-nodes .input` 规则将高度设为 40px，覆盖了通用触控目标规则。为节点页输入控件补上 44px 粗指针覆盖，并增加回归断言；不改变桌面布局尺度，也不增加面板。
- 其余复核未发现有依据充分的旧请求污染、永久 busy、重复绑定、观察者/定时器泄漏、XSS/危险 URL/敏感数据意外持久化、虚假空态或缺测值、无效果控件/死资产、焦点/恢复目标问题，或禁用态/会话守卫导致的功能不可达。`962c604` 未登录首屏门控未发现回归。
- 未修改 `static/app.js`，也未修改 `src/`、migrations、wrangler、`package.json` 或 CI；未 commit、push、合 main、部署或跑 migration。

## 发现与修复

| 类别 | 可触发路径与结果 |
| --- | --- |
| D：节点页粗指针筛选输入控件高度不足 | 粗指针设备访问节点页时，搜索框和筛选下拉框命中 `#page-nodes .input` 的 40px 高度规则；通用 `.input` 的 44px 规则因 specificity 较低无法覆盖，触控目标不足。`static/style.css:1536` 将节点页输入控件纳入 44px 粗指针规则；`tests/frontend-panel-touch-targets.test.mjs:41` 增加回归断言。 |

## 误报与未修

- 节点页地区、协议、来源筛选在没有额外选项时只显示“全部”项；该项只表示此维度不筛选，不会伪装节点数据。选项会随数据补入，失效值保留为 0 项且可用“清除筛选”恢复；未确认有用户可触发的功能损害，不记为发现。
- 批量编辑字段查找、来源卡片异步更新、静态 helper 未见运行时消费者等疑点未形成可触发的用户影响路径；已有 epoch/状态守卫和独立 helper 测试不支持扩大为发现，未修改。
- 其余 HTML sink 插值、属性引号转义、`href`/`src` 协议、DOM/本地存储/日志敏感值、异步取消/失败收尾与监听解绑检查未确认风险。未做真实浏览器、移动设备或读屏器人工验收。

## 测试与预算

- 粗指针专项 `flock ~/workspace/agent-runs/subhub-verify.lock node --test tests/frontend-panel-touch-targets.test.mjs`：**1 pass / 0 fail / 0 skip**。
- 完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify`：**4,205 pass / 0 fail / 1 skip**（4,206 项）；TypeScript 检查、完整测试和脚本语法检查通过，语法扫描覆盖 221 个 JavaScript 文件。唯一 skip 为 Windows Unicode checkout 测试所需环境条件缺失。
- `git diff --check` 与修改的前端测试 `node --check tests/frontend-panel-touch-targets.test.mjs` 通过。
- `static/app.js` 未修改；按测试同款 `node:zlib.gzipSync` 实测 **45,941 / 46,000 字节**，余量 59 字节。

## 改动文件

- 静态资源（1）：`static/style.css`。
- 前端回归（1）：`tests/frontend-panel-touch-targets.test.mjs`。
- 文档（1）：`docs/panel-check-round14.md`。

总计 3 个工作区改动文件；改动限于 `static/`、`tests/frontend-*` 与本轮文档。
