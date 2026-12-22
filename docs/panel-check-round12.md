# 管理面板检查 lane：第 12 轮复核

## 范围与结论

- 基线：`wz/subhub-check-panel-20261222`，`HEAD d3f851c`（第 11 轮）。先阅读第 11、10 轮记录，再逐文件复核 `static/` 的全部 JS、CSS、HTML、offline 与 worker 资产；本轮换角度深挖异步交错/会话、XSS/敏感数据、空态真实性、焦点/粗指针目标，以及前轮修复的禁用态恢复、焦点恢复和守卫可达性回归。
- 确认并修复 **2 项**有可触发路径的问题：分享快照审核过期定时器在预览替换、重绘、清除或注销后仍保留旧闭包；设置页动态 accordion 在粗指针下命中高度不足 44px。均补充前端回归，未改变桌面布局尺度，也未增加面板。
- 其余复核未发现可触发的旧请求覆盖、busy/epoch 守卫导致的永久加载态或功能不可达、重复监听、定时器/观察者泄漏、XSS/危险 URL/敏感持久化、无效果控件、单选空控件、缺测伪装或死组件/未引用资产问题。前轮修复的禁用态恢复和焦点恢复路径保持可用。
- `962c604` 未登录首屏门控未发现回归。未修改 `static/app.js`，也未修改 `src/`、migrations、wrangler、`package.json` 或 CI；未 commit、push、合 main、部署或跑 migration。

## 发现与修复

| 类别 | 可触发路径与结果 |
| --- | --- |
| A：分享预览审核定时器保留旧闭包 | 生成分享预览会注册 10 分钟审核过期定时器；随后再次生成、切换选项触发重绘、清除预览、注销或角色变化隐藏面板时，旧定时器原先仍会存活到截止时间并保留旧面板闭包。虽有 revision/generation 守卫避免大多数旧状态覆盖，仍会执行过期回调并延长旧 DOM/来源引用的生命周期。`static/panel-share-page-v2.js:13` 增加可取消的定时器句柄与调度包装，`static/panel-share-page-v2.js:80`、`:87`、`:164`、`:207` 在清除、重绘、失效和重新生成时取消旧定时器，`:171`、`:215` 保留当前代际保护；`tests/frontend-share-page-v2.test.mjs:231` 覆盖替换、重绘、清除和注销隐藏路径。 |
| D：设置页粗指针命中目标 | 粗指针用户点击设置页动态分组 accordion 的 `h3` 按钮时，原有 padding 形成的命中高度约 39px，小于面板要求的 44px。`static/settings-browser.css:685` 仅在 `@media (pointer: coarse)` 下补 `min-height: 44px`，不影响桌面布局；`tests/frontend-panel-touch-targets.test.mjs:60` 将该选择器纳入 44px 回归断言。 |

## 误报与未修

- 其余 A 类 JS/worker/offline 路径未发现可复现的旧请求污染、重复绑定、永久 busy、未释放观察者或取消后仍发布结果；分享页旧过期回调在修复前已有代际守卫，未把理论上的状态覆盖扩大为额外发现。
- B 类动态 HTML、属性插值、`href`/`src` 协议及敏感数据落 DOM、`localStorage` 或日志路径未发现可触发问题；C 类空态/无效值/缺测展示与死资产检查也未找到依据充分的缺陷。
- 其他焦点/Tab/roving、禁用后恢复和 `epoch` 守卫路径没有确认可触发回归；不因理论上的重复操作或未做真实设备/读屏器验收而扩展修复。
- 未做真实浏览器、移动设备或读屏器人工验收；Node/VM 回归不替代实际设备验收。

## 测试与预算

- 受影响前端专项在 `flock ~/workspace/agent-runs/subhub-verify.lock` 下串行执行：**23 pass / 0 fail / 0 skip**（`tests/frontend-panel-touch-targets.test.mjs` 与 `tests/frontend-share-page-v2.test.mjs`）。
- 完整 `flock ~/workspace/agent-runs/subhub-verify.lock npm run verify` 最终结果：**4,205 pass / 0 fail / 1 skip**（4,206 项）；TypeScript 检查、完整测试与脚本语法检查通过，语法扫描覆盖 221 个 JavaScript 文件。唯一 skip 为 Windows Unicode checkout 测试所需环境条件缺失。此前同锁首次运行唯一失败为 `tests/health-alerts-api.test.ts:489` 的 1ms 时间戳非确定性断言，与本轮改动无关，未修改越界代码，随后重跑通过。
- `git diff --check` 和本轮修改的 JS/MJS `node --check` 通过。
- `static/app.js` 未修改；按测试同款 `node:zlib.gzipSync` 实测 **45,941 / 46,000 字节**，预算余量 59 字节。

## 改动文件

- 静态资源（2）：`static/panel-share-page-v2.js`、`static/settings-browser.css`。
- 前端回归（2）：`tests/frontend-share-page-v2.test.mjs`、`tests/frontend-panel-touch-targets.test.mjs`。
- 文档（1）：`docs/panel-check-round12.md`。

总计 5 个工作区改动文件；范围限于 `static/`、`tests/frontend-*` 与本轮文档。
