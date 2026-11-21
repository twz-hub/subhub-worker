# 2026-11-21 真实订阅手动导入验收

本次使用用户指定订阅，在 `127.0.0.1:8798` 的独立本地 D1 / Durable Object 状态中实际完成网页预览、确认导入、重复预览及三个导出接口检查。没有向线上项目导入节点，没有部署或访问 Cloudflare 账号资源。报告不保存订阅地址、令牌或节点凭据。

## 已复现并修复

1. **AnyTLS 被误当无效配置跳过。** 原始 Clash 配置共 141 项；旧代码识别 132 项，跳过的 9 项均为 AnyTLS。现支持 Clash YAML / AnyTLS URI 导入，保持 TLS 身份和去重语义；Clash 导出保留原有 ECH 参数。sing-box 转换支持基础 AnyTLS 和 ECH，将 Base64 ECH 配置转换为完整 PEM。对于尚不能映射的证书保护、外层 TLS 或未知连接字段，明确跳过对应转换，不生成会丢失保护参数的配置。
2. **部分导入失败的提示不明显。** 预览分别显示解析成功、跳过、新增和重复数，错误放入独立区域并转义。错误列表达到 50 项上限时显示“至少 50 项”；零节点响应禁止确认，保留错误展示。
3. **VLESS xhttp 分享链接会丢传输参数。** 编码器不能保留 `xhttp-opts` 的 mode/extra 等字段，现跳过此类链接，完整参数继续保留在 Clash YAML 中。带 ECH 等扩展的 AnyTLS 也不生成不完整的标准 URI。
4. **打包面板缺少不同格式的未转换数量。** `/api/preview` 现在返回 sing-box 与分享链接的未转换计数，面板分别展示；计数使用相同的启用/失效过滤条件，并复用 Clash 分组构建结果。

## 实际订阅结果

| 检查 | 结果 |
| --- | --- |
| 原始代理项 | 141 |
| 修复后识别 / 解析错误 | 141 / 0 |
| 协议构成 | VLESS 81、Hysteria2 33、SS 11、AnyTLS 9、Hysteria 3、Trojan 2、VMess 2 |
| 首次网页确认（旧解析器） | 新增 132 |
| 修复后网页补入 | 新增 9、跳过重复 132，库存 141 |
| 再次网页预览同一配置 | 新增 0、重复 141、解析跳过 0 |
| 手动来源记录 | 订阅源 0；节点来自粘贴正文 |
| 最终 Clash YAML | 141 项；再次解析 141 项、0 错误 |
| 最终 sing-box JSON | 126 项；跳过 15 个 VLESS xhttp；9 个 AnyTLS 的 ECH 配置均保留 |
| 最终分享链接 / Base64 | 117 项；跳过 15 个 VLESS xhttp 与 9 个带 ECH 的 AnyTLS，共 24 项 |

网页实测已确认 YAML、sing-box、链接接口返回 HTTP 200；最终 xhttp 收口之后的导出数量由同一测试库存、实际导出器与 API 回归再次核对。没有进行 sing-box 客户端协议认证或流量转发；TCP 端口可达也不代表代理协议可用。

## 验证

- 当前源码隔离快照的 `npm run deploy:check`：**253 / 253 通过**；TypeScript、所有前端脚本语法、生产依赖审计（0 vulnerabilities）和 Wrangler dry-run 全部通过。
- 部署检查只使用合成 D1 配置、合成 secrets、隔离 npm 配置，Cloudflare API 地址指向本机不可用端口；不使用生产 secrets。
- 新增回归覆盖 AnyTLS 字段保留、TLS 指纹、标准 URI、ECH PEM、未映射证书保护参数、xhttp 链接跳过、格式计数 API、部分失败提示及错误转义。针对性用例先复现失败，再修复通过。
- 已安装的 Mihomo Meta v1.19.32 使用合成 AnyTLS/ECH 配置运行 `-t`，配置检查通过；这是配置解析验证，不是节点连接验证。
- `git diff --check` 通过。

## 实测边界与清理

测试开始时我未提前覆盖应用默认的 10 分钟测活配置，库存更新触发了本地 Durable Object 自动测活；观察到 33 个 alive、26 个 dead、82 个 unknown。不能把这 82 项全部称为已测试或已跳过，也不能据此判断代理认证或 UDP 可用性。此后确认没有运行中的测活任务，在停止服务的独立 QA 库里关闭了自动测活、同步、Clash 同步和自动备份，并停止本地服务。

Ego TaskSpace 在最后一次页面复验前已关闭；没有另建窗口绕过此状态。因此新增打包计数的最终页面视觉验收未完成，API/前端回归已通过；此前实际网页导入、重复预览和导出接口检查已完成。

本地服务已停止。本轮 QA 目录 `.wrangler/manual-import-qa-20261121` 的递归清理及随后更窄的指定文件清理均被自动审批拒绝，返回原因只有 `blocked by policy`；没有继续绕过。该目录里的订阅令牌临时脚本、本地测试 D1 和运行状态目前仍保留，均被 `.gitignore` 排除，不进入提交。原有 QA 状态和线上库存没有被清空。

本轮修复解决导入兼容与导出丢参；未实现默认手动部署模式，也未关闭 `outbound-security.md` 中 DNS 校验与实际 hostname 连接未固定的 F-03。它仍需单独的出站策略实施和验收。

## 格式依据

- AnyTLS 官方 `anytls-go/docs/uri_scheme.md`：标准 URI 的密码、SNI、insecure 与默认端口。
- Mihomo 官方 AnyTLS 配置及 `adapter/outbound/anytls.go`：AnyTLS 的 TLS / ECH 字段范围。
- sing-box 官方 AnyTLS / TLS 配置与 `common/tls/ech_shared.go`：AnyTLS outbound、ECH PEM 和 `ECH CONFIGS` 标签。
