# SubHub Worker 修复与复测报告

## 2026-11-19 安全修复跟进

本轮增加并复测以下修复：

- 未知内部异常现在返回通用 HTTP 500；只有明确标记的用户输入错误保留原有提示。D1 运行失败返回固定 HTTP 503 文案，不再把底层错误文字回显给调用方。
- D1 Free 额度错误经过错误封装后仍保留额度信号，调度器继续暂停到 UTC 日界线；读取、写入、`first()` 和 `batch()` 的数据库异常都有统一处理。
- 健康测活先校验 DNS 返回的公网数值 IP，再连接该数值地址，避免连接阶段按原域名重新解析。订阅 HTTP 抓取没有把检查到的 IP 固定到 hostname 连接；Cloudflare 部署后的出站边界仍待合成验收，见安全审查报告 F-03。
- 大请求 HTTP 回归改用 `Expect: 100-continue`，避免为验证拒绝结果而先上传完整请求体。

### 本轮最终验证

| 验证 | 结果 | 范围 |
| --- | --- | --- |
| `npm test` | 159/159 通过 | 含错误回显、D1 失败分类、DNS 测活、Free 调度、鉴权、恢复及协议回归。 |
| `npm run check` | 通过 | TypeScript 类型检查。 |
| `npm audit --omit=dev --audit-level=moderate` | 0 个生产依赖漏洞 | 依赖审计。 |
| JavaScript 语法检查 | 通过 | `static/app.js`、`tests/cloud-alarms.mjs`、`tests/http-regression.mjs`。 |
| Wrangler `deploy --dry-run` | 通过，未发布 | Worker 与静态资产构建。 |
| 隔离 Worker HTTP 回归 | 14/14 组通过 | 权限、数据脱敏、导入导出、备份恢复、8 MiB 普通请求拒绝、大于 8 MiB 的合法备份恢复与下载。 |
| Ego 浏览器检查 | 通过 | 管理员登录、4 个合成节点加载、320 CSS px 窄屏无横向溢出。 |

最终 HTTP 回归通过 8,388,762 字节普通 API 请求的 413 拒绝；8,969,618 字节备份恢复和 9,012,605 字节备份下载均通过。数据与配置位于新的本地隔离 QA 目录 `.wrangler/qa-security-fixes-20261119-verified/`，未访问生产 D1。真实 Cloudflare Socket 出站行为、Cron、生产账号额度仍需部署后验证；F-03 的应用层连接 IP 未固定，云端平台出站边界尚未验证。

此前一次大请求检查因测试脚本先行上传完整请求体而被本地 workerd 中断；这是测试传输方式问题，不是应用 413 路径失败。脚本调整后，新建隔离数据库重测通过。

## 2026-11-19 后续安全加固

- Cloudflare Worker 开启 `global_fetch_strictly_public`，避免同一区域的外连 URL 使用内部路由；配置回归测试确保开关保留。
- 订阅上游从 HTTPS 重定向到 HTTP 时现在会被拒绝，避免 HTTPS 源经跳转后降级到明文传输；直接配置 HTTP 源仍按原有设置工作。
- 解析器改为逐行扫描，不再为 URI 导入创建整份行数组；在 200,000 行、256 KiB 单行和 5,000 节点边界前拒绝超限输入，并保留 5,000 节点 Base64 导入。VLESS `security` 与 URI `type` 值改为不区分大小写。
- DNS 测活失败现在明确显示为“已跳过/解析失败”；订阅预览及密钥列表只应用最新请求结果，防止迟到的旧响应覆盖新状态。
- 订阅域名的 DNS 检查与 Worker 原生 `fetch()` 实际解析仍无法绑定为同一 IP；F-03 记录为应用层 IP 未固定、部署环境的 Cloudflare 出站边界待验证，未标记为完全修复。

### 本次修复后复测

| 验证 | 结果 |
| --- | --- |
| `npm test` | 172/172 通过，包含 HTTPS 降级拒绝、导入边界、协议大小写、前端乱序响应及 Worker 配置回归。 |
| `npm run check` | 通过。 |
| `npm audit --omit=dev --audit-level=moderate` | 0 个生产依赖漏洞。 |
| JavaScript 语法检查 | `static/app.js`、`tests/cloud-alarms.mjs`、`tests/http-regression.mjs` 均通过。 |
| `npx wrangler deploy --dry-run` | 通过，Worker 与静态资源打包成功，未发布。 |

独立复核未发现其他可明确复现的高风险 API、鉴权、D1、备份恢复或配额问题。`global_fetch_strictly_public` 会改变同区域目标的请求路径，部署后应确认订阅源或控制器地址没有因此回调到当前 Worker。订阅抓取没有把 DoH 结果固定到后续 hostname 连接；这属于应用层检查/使用间隙，但本地证据不足以证明它能绕过 Cloudflare 的出站边界。首次导入真实订阅前需在独立 Worker 中以合成 DNS 重绑定目标验证实际行为。

本地隔离目录 `.wrangler/qa-security-fixes-20261119-verified/` 中的临时测试凭据文件仍在；执行环境拒绝了定向删除操作。目录已被 `.gitignore` 排除，最终 HTTP 结果仍保留，且 QA 端口当前没有监听服务。不要分享该目录。

## 2026-11-19 最终全量复核

- 独立安全复核再次覆盖解析器、订阅抓取、健康测活、鉴权/API、D1 计量、备份恢复和前端 DOM 使用，未发现新的可明确复现漏洞或回归。
- `npm test`：172/172 通过；`npm run check`：通过；生产依赖审计：0 个漏洞；`node --check`：通过；`npx wrangler deploy --dry-run`：通过。
- 新建隔离本地 D1 和 Worker（`127.0.0.1:8798`）后，HTTP 回归 `tests/http-regression.mjs --large`：14/14 通过。包含权限脱敏、协议导入/导出、备份往返、8 MiB 普通请求拒绝，以及 8 MiB 以上合法备份恢复和下载。
- 回归脚本的 `Expect: 100-continue` 客户端清理逻辑已收紧：收到预期 413 后，workerd 随后重置上传连接不再被误判为产品失败；接口仍必须先返回预期状态才算通过。
- Ego 只读验收再次通过：管理员登录、4 个合成节点加载、320 CSS px 下 `scrollWidth=305`、无横向溢出，页面无错误提示。QA Worker 已停止，8798 当前无监听服务。

最终隔离证据位于 `.wrangler/qa-final-20261119-v3/`，包含临时 QA 凭据和本地状态，仅用于本轮验证，不应提交或分享。

初版日期：2026-11-18；本次跟进：2026-11-19  
项目：`D:\节点\subhub-worker`

## 结果

已修复此前审查确认的全部 7 项问题，并补充修复节点详情弹窗在异步保存期间切换节点或账号的竞态。本轮自动测试、独立本地 Worker HTTP 集成、容量验证和 Ego 浏览器复测全部通过，未发现新的阻断问题。

此结论仅覆盖本报告列出的代码与本地验证范围，不代表不存在任何未知漏洞。未部署 Cloudflare，未执行远端数据库迁移；云端 Cron、真实公网 TCP 测活、D1 跨实例锁竞争及生产资源限额仍需上线验收。

## 已完成修复

| 原编号 | 优先级 | 修复结果 | 主要文件 |
| --- | --- | --- | --- |
| 01 | P1 | 普通用户仅取得安全来源标签，不返回原始来源 URL、连接详情和指纹；旧备份来源映射到内部订阅 ID，无法可靠匹配时清理为恢复来源。 | `src/node-view.ts`、`src/backups.ts`、`src/api.ts` |
| 02 | P1 | 任一订阅条目解析失败即取消整次同步，在节点写入或删除前报错；保留旧节点、订阅关联和检测历史。 | `src/parser.ts`、`src/store.ts` |
| 03 | P2 | 指纹纳入 TLS、证书校验、VMess alterId 等连接参数，规范默认值并保留有冲突的 SNI 字段；加入持数据写锁的一次性存量迁移和关联合并。 | `src/parser.ts`、`src/identity.ts`、`src/index.ts`、`src/store.ts` |
| 04 | P2 | 登录与初始化在密码哈希前原子预留限流额度；成功仅退回本次额度，不清除并发失败记录。24 个并发错密请求得到 10 个 401 和 14 个 429。 | `src/auth.ts` |
| 05 | P2 | 管理员恢复、手动备份及自动备份统一采用 32 MiB 的 UTF-8 紧凑 JSON 上限，超限明确拒绝；普通 API 与外部订阅仍为 8 MiB。 | `src/backup-format.ts`、`src/backups.ts`、`src/api.ts`、`src/index.ts` |
| 06 | P2 | SS obfs 导出正确生成 sing-box 的 `obfs-local` 与 SIP003 参数；分享链接复用同一转换逻辑，保留其他插件的原有参数语义。 | `src/exporter.ts`、`src/parser.ts` |
| 07 | P3 | Clash 控制 API 按路径追加端点并保留查询参数；只有合法的版本 JSON 才判定可达，拒绝 HTML 200、无效 JSON 和数组形式的代理结果。 | `src/clash.ts`、`src/store.ts` |

额外修复：`static/app.js` 保存分组或置顶时捕获节点、详情请求和账号版本，防止节点 A 的延迟响应关闭后来打开的节点 B 详情，或在切换账号后更新旧视图。

指纹迁移按页读取并复用元数据，避免对每组重复节点逐次查询；批量迁移在同一事务中检查锁租约。合并保留手工来源、分组、置顶/禁用状态和最近检测历史，重映射订阅及测活关联。过去已经被旧去重逻辑丢弃的配置需要重新导入或同步，迁移无法重建丢失内容。

## 复测结果

| 验证 | 结果 | 范围 |
| --- | --- | --- |
| `npm test` | 96/96 通过 | 鉴权与网络 22、解析与导出 38、订阅同步 10、备份恢复 9、指纹迁移 12、普通用户视图 5。使用合成数据与内存 SQLite。 |
| `npm run check` | 通过 | TypeScript 类型检查。 |
| `node --check static/app.js` | 通过 | 前端 JavaScript 语法检查。 |
| Wrangler `deploy --dry-run` | 通过，退出码 0 | 使用独立 QA 配置完成 Worker 与静态资产打包，未发布。 |
| 独立本地 Worker HTTP 集成 | 14/14 组通过 | 初始化、管理员/普通用户权限、10 个管理接口拒绝、旧备份迁移、脱敏、TLS 区分与去重、4 种导出、备份恢复及账号保留、普通请求 8 MiB 边界与大于 8 MiB 的合法恢复。 |
| 独立本地 Worker 容量验证 | 通过 | 5,000 个节点，每节点 40 条检测历史，共 200,000 条；HTTP 恢复、下载、再次恢复成功。请求 15,076,808 字节，下载 16,740,985 字节；结束后恢复为 4 个合成节点。 |
| Ego 管理员交互 | 通过 | 实际延迟 A 节点的分组/置顶保存响应，打开 B 节点再释放 A 响应，B 详情保持打开；320 宽度无横向溢出，无捕获到的页面异常。 |
| Ego 普通用户交互 | 通过 | 退出管理员后旧账号状态清空；普通用户可查看 4 个节点，详情无凭证和私有字段，管理控件不可见；320 和 1440 宽度无横向溢出，无捕获到的页面异常。 |

容量验证使用真实本地 workerd HTTP 服务和独立 D1，而非仅内存模拟。样本使用无效域名和合成连接参数，没有尝试连接真实代理服务。sing-box 输出通过结构与参数断言验证，未使用真实 sing-box 客户端建立连接。

浏览器测试曾因导航后测试监听变量丢失、跨 CLI 调用后视口覆盖复原而调整测试脚本；重新安装监听并在同轮显式设置、断言视口后复测通过。最终结果文件采用修正后的测试结果。

## 验证隔离与证据

HTTP 与浏览器仅访问本轮 QA 服务 `http://127.0.0.1:8798`，使用独立 QA 配置、合成账号和独立 D1 数据目录。没有读取真实 `.dev.vars` 或真实备份，没有对原 Python/Go 数据、原有 8797 预览数据或云端数据库执行恢复。

证据保留在已忽略的 `.wrangler/qa-security-fixes-20261118/` 目录：

- `http-regression-result.json`：14 组 HTTP 集成结果。
- `capacity-http-result.json`：5,000 节点、200,000 条历史的实际 Worker 结果。
- `ego-admin-results.json`、`ego-reader-results.json`：最终浏览器检查结果。
- `admin-nodes-320.png`、`reader-detail-320.png`：已人工查看的移动端截图。

此目录包含仅供测试的私密配置，不应整体提交或公开。

## 2026-11-19 部署前准备

- 新增 `npm run secrets:init:production`：仅在文件不存在且 `.gitignore` 忽略规则有效时创建两个独立 32 字节随机密钥；不覆盖已有文件，也不打印密钥。
- 新增 `npm run deploy:preflight` 与 `npm run deploy:check`：检查 Wrangler 的 Worker、D1、SQLite DO、Assets 和 Cron 配置，验证生产 secrets 文件格式并检查环境变量覆盖；完整检查会运行类型检查、自动化测试、生产依赖审计、脚本语法检查和 Wrangler dry-run。`npm run deploy` 先通过完整检查才会发布，不执行远端 D1 迁移。
- 新增的预检和密钥初始化测试覆盖 JSONC、secret 环境覆盖、错误 Assets 绑定、占位 D1 ID、随机值不输出及生成器不覆盖已有文件。
- 首次 `npm run deploy:check` 的代码与本地检查全部通过，但 D1 ID 尚未配置，因此按预期未通过部署门禁。
- 随后 Wrangler 登录状态有效，账号中没有已有 D1。创建了空的 `subhub` D1 并将 ID 写入 `wrangler.jsonc`；应用 `0001_initial.sql` 和 `0002_free_indexes.sql`。再次检查远端迁移状态返回无待应用迁移。
- 最终 `npm run deploy:check`：176/176 测试通过，TypeScript 检查通过，生产依赖审计 0 个漏洞，前端/回归/告警脚本语法检查通过，Wrangler dry-run 成功并识别 DO、D1、Assets 与 secrets 绑定，完整预检退出码为 0。
- 仅创建了空数据库并应用表结构；没有导入节点或其他业务数据，也没有部署 Worker。
- F-03 已重新表述为“应用层 DNS 结果未固定到后续 hostname 连接、Cloudflare 生产出站边界尚待合成环境验证”。目前未证明这会绕过 Cloudflare 平台出站限制，也未将其标记为已完全解决。

下一步可以运行 `npm run deploy` 发布 Worker。首次上线后创建管理员并删除 `SETUP_TOKEN`；在独立云端 Worker 用合成 DNS 重绑定场景验证实际出站拒绝行为后，再导入真实订阅。

## 部署前后边界

Cloudflare 部署步骤已整理在 [README 的 Cloudflare 部署章节](README.md#cloudflare-部署)，包含 D1 创建与远端迁移、生产 secrets、首次发布、自定义域名、初始化后移除令牌和数据迁移步骤。当前已配置 D1 并完成迁移；Worker 尚未发布。

32 MiB 是备份和恢复的明确资源边界；5,000 个节点若包含足够大的连接配置，仍可能超过该上限。系统会拒绝生成超限备份，需要先减小库存。恢复会覆盖业务数据，不应将一份超大备份简单拆成多次覆盖恢复。

已有实例升级前应保留独立备份；上线后核对管理员与普通用户权限、节点总量、订阅输出、无效密钥拒绝，再检查 Cron、真实公网测活和 Cloudflare 资源使用。D1 内的自动备份不能代替数据库之外的备份副本。
