# 管理面板检查 lane：第 13 轮复核

## 范围与结论

- 基线：`wz/subhub-check-panel-20261222`，`HEAD 1667cb5`（第 12 轮）。先阅读第 12、11 轮记录，再逐文件复核 `static/` 全部 JS、CSS、HTML、offline 与 worker 资产；本轮换角度深挖异步交错/会话、XSS/敏感数据、空态真实性、焦点/粗指针目标，以及前轮修复的禁用态恢复、焦点恢复和守卫可达性回归。
- 确认并修复 **1 项**有可触发路径的问题：窄屏移动导航通过方向键或 Home/End 将焦点移到 `tabindex="-1"` 的 roving 项时，高优先级 `outline: none` 覆盖会隐藏该项的键盘焦点框。删除该覆盖后，现有 `:focus-visible` 规则恢复可见反馈；不改布局尺度，也未增加面板。
- 其余复核未发现可触发的旧请求污染、永久 busy、重复绑定、定时器/观察者泄漏、XSS/危险 URL/意外敏感持久化、无效果按钮、无意义单选控件、缺测伪装或真实死组件问题。前轮修复的禁用态恢复、焦点恢复及会话守卫可达性均未发现回归。
- `962c604` 未登录首屏门控未发现回归。未修改 `static/app.js`，也未修改 `src/`、migrations、wrangler、`package.json` 或 CI；未 commit、push、合 main、部署或跑 migration。

## 发现与修复

| 类别 | 可触发路径与结果 |
| --- | --- |
| D：移动导航 roving 焦点框被隐藏 | 窄屏下聚焦移动底部导航，再按方向键或 Home/End 将焦点移到当前非激活项时，roving tabindex 会令该项变为 `tabindex="-1"`；原来的高 specificity `.nav.mobile-bottom-nav .nav-item[tabindex="-1"] { outline: none; }` 覆盖 `.nav-item:focus-visible`，键盘焦点框消失。`static/mobile-ux.css:92` 保留现有可见焦点规则并删除覆盖；`tests/frontend-mobile-nav-v2.test.mjs:14` 增加回归断言，禁止该覆盖重新引入。 |

## 误报与未修

- `static/import-recovery-core.mjs` 没有静态运行时消费者，但它是已有文档和独立测试的 helper，未找到管理面板用户可触发的失效功能路径；因此不记为死组件问题，也不删除。
- 按需加载请求期间父容器断开可能留下旧按钮的忙碌属性属于理论疑点；复核的实际分页/注销路径保留父节点并以会话守卫失效旧请求，未确认可触发的用户问题，未修改。
- 其余异步/会话、HTML/URL 安全、敏感数据持久化、空控件/空态真实性、触控目标及焦点恢复路径均未确认有依据充分的缺陷；不为理论可能性扩展修复。未做真实浏览器、移动设备或读屏器人工验收。

## 测试与预算

- 移动导航专项 `flock ~/workspace/agent-runs/subhub-verify.lock node --test tests/frontend-mobile-nav-v2.test.mjs`：**4 pass / 0 fail / 0 skip**。
- 完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify` 最终结果：**4,205 pass / 0 fail / 1 skip**（4,206 项）。TypeScript 检查、完整测试与脚本语法检查通过；语法扫描覆盖 221 个 JavaScript 文件。唯一 skip 为 Windows Unicode checkout 测试所需环境条件缺失。
- `git diff --check` 与本轮修改的前端测试 `node --check tests/frontend-mobile-nav-v2.test.mjs` 通过；额外检查 `static/app.js`、`static/mobile-ux.js` 的 `node --check` 也通过。
- `static/app.js` 未修改；按测试同款 `node:zlib.gzipSync` 实测 **45,941 / 46,000 字节**，预算余量 59 字节。

## 改动文件

- 静态资源（1）：`static/mobile-ux.css`。
- 前端回归（1）：`tests/frontend-mobile-nav-v2.test.mjs`。
- 文档（1）：`docs/panel-check-round13.md`。

总计 3 个工作区改动文件；范围限于 `static/`、`tests/frontend-*` 与本轮文档。
