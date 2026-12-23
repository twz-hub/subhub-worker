# 管理面板检查 lane：第 20 轮全量复查

## 范围与结论

- 基线为分支 `wz/subhub-check-panel-20261222`、`HEAD db4688c`。首任执行者从干净工作区开始，已阅读第 19、18 轮并完成全量扫描；本次承接平台 `SIGTERM` 中断，接手时有 16 个遗留改动文件和本篇草稿。按第 16 轮口径逐项复核遗留，不重复已完成的全量扫描，并独立复核未改入口、CSS 与离线资产。
- 本轮逐文件复查 `static/` 全部 136 个资产：71 个 JS、1 个 MJS、59 个 CSS、2 个 HTML，以及 `_headers`、离线图标和 `panel.webmanifest`；包含 offline 页面、注册逻辑与 Worker。检查范围为 A 异步/会话、B XSS/敏感值、C 控件/空态、D 焦点/无障碍/粗指针，以及 E 未登录首屏门控 `962c604`。
- 复核确认 7 项同类合并后的可触发问题：导入重复项渲染异常、来源重试焦点目标、健康日历 roving 停靠点、7 个单选项选择器、模板复制成功失焦、本机备份排队操作跨会话/预览污染，以及检查点完成后的禁用焦点目标。保留全部 16 个有依据的遗留差异，并补齐遗留测试尚未实现的 `import-templates.js` 与 `panel-settings-backup.js` 修复；专项与完整验证均通过。
- 不回退前轮单来源禁用、失效来源可重选、复制回退和日历/地区焦点恢复。未改布局尺度、未加面板；未改 `src/`、migrations、Wrangler、依赖或 CI；未 commit、push、合 main、部署或跑 migration。

## 发现与修复

| # | 类别 | 可触发路径与修复 |
| --- | --- | --- |
| 1 | A：导入重复项渲染抛错 | 导入同批存在重复且有可对比名称的链接时，`import-preview-v2.js` 在关联差异说明处调用 `row.children.find()`；真实 DOM 的 `HTMLCollection` 没有该方法，渲染中断。改用 `Array.from(row.children).find()`；回归使用没有 `find/map/forEach` 的可迭代 HTMLCollection 夹具，确认差异描述和覆盖决策都可用。 |
| 2 | D：单来源重试成功后焦点丢失 | 管理员进入导入页，来源列表读取失败；Tab 聚焦“重试”并激活，成功响应仅含一个有效来源。第 19 轮已正确禁用没有其他可选项的来源 `<select>`，但 `loadSources()` 仍聚焦该禁用控件，重试按钮隐藏后焦点落到 `body`。保留单来源禁用，改选可操作的来源/格式/刷新目标，并要求旧请求仍拥有控制权；回归模拟 disabled 控件不能聚焦，覆盖单/多/空来源、移走焦点、关闭重开和换账号。 |
| 3 | D：健康日历刷新后的 roving 停靠点不一致 | 在健康日历用 ArrowRight 等方向键移到第 2 个或更后的日期，再等待节点刷新调用 `update()`。第 19 轮恢复焦点后该按钮仍是 `tabIndex=-1`，唯一 `tabIndex=0` 退回第 1 日；Shift+Tab 会在网格内跳回第 1 日，离开再进入也回错日期。同步恢复日期及唯一 roving 停靠点，保留无样本时标题回退和不抢外部焦点守卫。 |
| 4 | C：7 个单选项选择器 | 只有一个订阅密钥时，`signed-links.js` 与 `sub-links-ux.js` 的密钥选择器仍可交互；只保存一个导航宏、字段预设、收录字段、模板旧版本或冲突趋势快照时也相同。7 个选择器改为不足 2 个有效选项时禁用，新增/恢复多项时重新启用；生成、复制、执行、套用、删除、回滚、下载等独立动作不被禁用。保存/移动后的焦点改落到有效动作，保留空态与筛选后的恢复路径。 |
| 5 | D：模板复制成功失焦 | 键盘聚焦分享码、续期码或批量续期的复制按钮并激活时，共用 busy 会禁用按钮并使焦点落到 `body`；原实现仅失败时恢复到手动复制文本，成功后没有恢复。记录禁用前的发起焦点，在释放 busy 后仅当原请求、可见展开面板、有效按钮及空白焦点均成立时恢复；整组续期保留既有取消按钮焦点。回归覆盖成功、失败、移焦、折叠/隐藏、输出/选择变化、换账号及非聚焦触发。 |
| 6 | A：本机备份等锁旧操作污染 | 另一标签页持有 Web Lock 时，本页保存/删除/恢复会排队；等待期间注销重挂或替换预览，旧 callback 原只读取当前全局状态，可写入新会话、替新会话首次删除点击完成确认，或清掉新预览；旧锁拒绝也会覆盖新状态。`withStorageLock()` 在入队前捕获 epoch、generation、revision，并在获锁及拒绝时检查归属，失效操作不写、不反馈、不清新预览。回归覆盖同/异 epoch 重挂、两种删除、替换预览、拒锁，以及当前会话正常等锁后仍能执行。 |
| 7 | D：检查点完成后的禁用焦点目标 | 恢复检查点成功后目标值与当前一致，恢复按钮已 disabled，旧代码仍聚焦它；删除最后一个检查点后也聚焦已 disabled 的选择器。记录原发起焦点，完成后按可用的原动作/检查点选择器/保存按钮回退，并检查面板可见性和用户是否移走焦点。夹具真实应用恢复值，覆盖快捷键、外观、两分区、最后一项删除及等锁期间主动移焦。 |

## 遗留 16 文件逐项复核

| # | 遗留文件 | 复核结论 |
| --- | --- | --- |
| 1 | `static/import-preview-v2.js` | 保留：真实 HTMLCollection 不能直接调用数组 `find()`。 |
| 2 | `static/panel-health-calendar.js` | 保留：刷新恢复日期时必须同步唯一 `tabIndex=0`。 |
| 3 | `static/panel-keyboard-macros.js` | 保留：单宏无其他可选项；执行/删除保持可用，多宏会恢复选择。 |
| 4 | `static/settings-browser.js` | 保留：字段预设、收录字段单选禁用；保存/移动后不得聚焦禁用项。 |
| 5 | `static/signed-links.js` | 保留：单有效密钥选择器禁用，签发动作保持可用。 |
| 6 | `static/sub-links-ux.js` | 保留：单密钥选择器禁用，链接/复制保持可用，选项增加后恢复。 |
| 7 | `static/subscription-tools.js` | 保留：重试成功选择可聚焦目标；旧请求不得恢复新页面焦点。 |
| 8 | `tests/frontend-import-preview-v2.test.mjs` | 保留：浏览器型集合可稳定触发原渲染异常。 |
| 9 | `tests/frontend-import-templates.test.mjs` | 保留并补齐生产实现：历史/快照单选和复制成功焦点测试均有真实触发路径；增加批量边界覆盖。 |
| 10 | `tests/frontend-panel-health-calendar.test.mjs` | 保留：验证方向键移位后的刷新恢复及唯一 roving 入口。 |
| 11 | `tests/frontend-panel-keyboard-macros.test.mjs` | 保留：验证单宏动作及新增/删除后选择器恢复。 |
| 12 | `tests/frontend-panel-settings-backup.test.mjs` | 保留并补齐生产实现：锁队列跨会话、预览归属及禁用焦点目标均可触发；恢复夹具改为真实应用值。 |
| 13 | `tests/frontend-settings-browser.test.mjs` | 保留：禁用控件不可聚焦的夹具与单/多项回归；同步另外一处旧的“聚焦单选项”断言到预览按钮。 |
| 14 | `tests/frontend-signed-links.test.mjs` | 保留：有效密钥过滤、单/多/空及注销后状态均覆盖。 |
| 15 | `tests/frontend-sub-links-ux.test.mjs` | 保留：单/多/空密钥切换、实际复制及注销清理均覆盖。 |
| 16 | `tests/frontend-subscription-tools.test.mjs` | 保留：模拟禁用失焦并覆盖成功回退、不抢焦点、旧请求与会话隔离。 |

续接新增 `static/import-templates.js`、`static/panel-settings-backup.js`，补齐遗留回归对应的生产修复；无无依据遗留项需要回退。

## 全量复查记录

- JS/会话：检查所有脚本的入口、事件绑定、请求归属、busy/epoch、失败/取消收尾、定时器/观察者、关闭重开和账号清理；对第 18、19 轮改动另做交叉复核。
- XSS/敏感值：检查 `innerHTML`/`insertAdjacentHTML` 等 sink 的插值和属性引号转义、`href`/`src` 协议、剪贴板/下载暂存、`localStorage` 与日志；检查离线 Worker 的固定公开缓存白名单和资源摘要。
- 控件/空态：检查按钮和 select 的入口、单来源/失效来源、空数据控件、未知测量值，以及静态资产引用/懒加载路径。
- 焦点/布局：检查 CSS 的 `:focus-visible` 与 hover 合并规则、Tab/roving、焦点恢复目标、粗指针 44px 命中区域；未改变桌面布局尺度。
- 首屏门控：复核 `index.html`、readiness/兜底认证、延迟资源及受保护面板入口；保留 `962c604` 匿名首屏不展示受保护 shell、不提前读取管理员数据的行为。

## 误报与未修

- 单来源选择器不能直接重新启用：它没有可改变的有效选项，第 19 轮禁用本身正确；本轮只修复其与重试焦点恢复的组合回归，失效旧来源需要重新选择替代项的例外继续保留。
- Worker 仅缓存固定公开离线资产，三个公开文件的 SHA-256 与既有 `PUBLIC_DIGESTS` 匹配；未发现缓存认证响应或敏感值的新路径，不改。
- 第 18、19 轮记录的理论风险不直接计作本轮发现；没有可触发依据的不做推测性修补。
- CSS 的 `.panel-accessibility-skip:focus` 仅用于显示跳过链接，焦点轮廓仍由 `:focus-visible` 控制，不属于焦点框回归；不改。
- 未做真实浏览器、粗指针设备或读屏器人工验收；Node/VM 与 CSS/HTML 静态断言不替代设备实测。

## 测试与预算

- 正式专项分片及完整 `npm run verify` 均在 `flock ~/workspace/agent-runs/subhub-verify.lock` 独占锁内执行，不等待内存门槛。
- 最终三个专项分片串行通过：**479 pass / 0 fail / 0 skip**（129 + 204 + 146 项）；覆盖 9 个改动功能测试文件，以及 readiness、认证焦点、无障碍、延迟资源、性能预算、离线/PWA 和布局。前任另记录 CSS/HTML/离线及入口 10 文件专项 **184 pass / 0 fail / 0 skip**，未混入本次 479 项计数。
- 续接首次锁内受影响专项为 **193 pass / 16 fail / 0 skip**，暴露未完成的模板/备份生产修复与一处旧焦点断言，已补齐并由最终分片覆盖。
- 早期未加锁的探索性专项、误把过滤参数放在 npm test 文件列表之后而启动后取消的运行，以及续接子任务一次未加锁探索，不计入正式通过结果。设置浏览器测试曾因失败断言生成大型循环 DOM 差异而停在文件级失败，单独终止一次；已定向定位旧断言，修正后整文件锁内 **124 pass / 0 fail / 0 skip**。
- 完整验证：`npm run verify`（持有上述独占锁）中 `tsc --noEmit` 通过；测试 **4,276 pass / 0 fail / 1 skip**（4,277 项）；`check:scripts` 通过并覆盖 **221 个 JavaScript 文件**。唯一 skip 为 `tests/verify-isolated.test.mjs` 的 Windows Unicode checkout 用例，本机非 Windows 环境；未复现 `backup-comparison` 时间边界失败。
- `static/app.js` 未修改，`node:zlib.gzipSync` 实测 **45,935 / 46,000 字节**，余量 65 字节。首屏 **37 / 50 个文件**、总 gzip **193,163 / 193,256 字节**，余量 93 字节；未放宽任何预算。`index.html`、readiness 及认证兜底资产均未修改。
- 所有改动 JS/MJS 与前端测试的 `node --check`、`git diff --check` 均通过；最终差异范围确认仅含 18 个允许路径文件与本轮文档。

## 改动清单

- 静态资源（9）：`static/import-preview-v2.js`、`static/import-templates.js`、`static/panel-health-calendar.js`、`static/panel-keyboard-macros.js`、`static/panel-settings-backup.js`、`static/settings-browser.js`、`static/signed-links.js`、`static/sub-links-ux.js`、`static/subscription-tools.js`。
- 前端回归（9）：`tests/frontend-import-preview-v2.test.mjs`、`tests/frontend-import-templates.test.mjs`、`tests/frontend-panel-health-calendar.test.mjs`、`tests/frontend-panel-keyboard-macros.test.mjs`、`tests/frontend-panel-settings-backup.test.mjs`、`tests/frontend-settings-browser.test.mjs`、`tests/frontend-signed-links.test.mjs`、`tests/frontend-sub-links-ux.test.mjs`、`tests/frontend-subscription-tools.test.mjs`。
- 文档：`docs/panel-check-round20.md`。

共 **19 个**最终工作区改动文件；改动限于 `static/`、`tests/frontend-*` 与本轮文档。
