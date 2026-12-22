# 导出格式与字段契约

当前导出 API 的 `format` 只有 `clash`（默认）、`singbox`、`links`、`base64`。`base64` 是 UTF-8 分享链接正文的 Base64 包装，节点选择和跳过规则与 `links` 相同。

| 消费端 / 格式 | 本项目实际输出 | 兼容边界 |
| --- | --- | --- |
| Clash / Mihomo | 原生 YAML | 保留节点详情字段；具体协议、XHTTP、AnyTLS、ECH、pin 等能力取决于客户端内核版本 |
| sing-box | 原生 JSON | 仅转换可表示的字段；返回 `proxy_count` 与 `skipped`，不完整转换的节点会跳过。导入器也接受受限的 sing-box 节点 outbound |
| Shadowrocket / v2rayN | `links` / `base64` 分享链接订阅 | 客户端需支持对应 URI 协议与扩展；不是专用客户端配置文件 |
| Surge | 无原生配置导出 | 未实现 Surge 配置语法，不承诺分享链接导入兼容性 |
| Quantumult X | 无原生配置导出 | 未实现 Quantumult X 配置语法，不承诺分享链接导入兼容性 |

## 协议矩阵

下表的“支持”指转换器已实现映射；未知连接字段或无法表示的保护参数仍会使转换跳过节点。导入已识别的 sing-box 节点 outbound 时，值为非 `null` 且无法保留的未知连接字段会使该项报无效，不会静默丢弃；`null` 值按缺失处理，路由和 selector 不是节点导入内容。Clash YAML 保存原始字段，不为目标客户端验证运行时协议支持。

| 协议 | Clash / Mihomo 字段保留 | sing-box | 分享链接 |
| --- | --- | --- | --- |
| Shadowsocks | 是 | 支持 SIP003 插件 | 支持 SIP003 插件 |
| ShadowsocksR | 是 | 跳过 | 支持 |
| VMess | 是 | 支持 TCP/WS/gRPC/HTTP/H2 | 支持；无法表示的 TLS 选项跳过 |
| VLESS | 是 | 支持 TCP/WS/gRPC/HTTP/H2、Reality | 支持上述传输、Reality、XHTTP |
| Trojan | 是 | 支持 TCP/WS/gRPC/HTTP/H2 | 支持 |
| Hysteria | 是 | 支持认证、混淆、上下行带宽 | 支持；带宽必须能精确表示为整 Mbps |
| Hysteria2 | 是 | 支持认证、混淆；证书 pin 跳过 | 支持 `pinSHA256`、认证、混淆 |
| TUIC | 是 | 支持 UUID、密码、拥塞控制、UDP relay 模式 | 支持 |
| AnyTLS | 是 | 支持 TLS、uTLS、ECH | 支持基本 TLS；ECH、uTLS、ALPN 跳过 |
| HTTP / SOCKS5 | 是 | 支持认证；HTTP 支持 TLS，SOCKS5 TLS 跳过 | 跳过 |
| Snell | 是 | 跳过 | 跳过 |

## 防止静默丢字段

- 除 Clash 原样保留外，转换器使用字段白名单，未知连接字段（例如证书密钥、pin 或新增扩展）会让节点跳过。`tfo: false`、`mptcp: false` 属于显式关闭的优化，可忽略。
- sing-box 不启用 TLS 的节点若携带 SNI、ALPN、客户端指纹或开启的跳过验签设置，会跳过，避免丢弃 TLS 策略。冲突的 `sni` / `servername` 同样跳过。
- Reality 选项必须带非空公钥并显式启用 TLS；URI ALPN 以逗号分隔，因此逗号型元素仅保留在结构化格式中。
- 结构化节点的 `udp` 仅接受布尔值（缺省或 `null` 放行），错型会拒绝导入或跳过导出，不将字符串 `"false"` 当成开启。
- SS 方法名中的冒号、SSR 方法/协议/混淆字段中的冒号或 `/?` 无法无损编码到分享链接，链接格式会跳过，结构化格式保留原值。
- 分享链接跳过含孤立 Unicode 代理项的节点或名称，避免编码抛错影响相邻节点；导入名称的 256 字符单元上限不会切断有效 emoji。
- HTTP / SOCKS5 的用户名和密码独立保留，包括空用户名配非空密码。HTTP/H2 传输的单个 Host 会转换为 sing-box 的 host 数组。
- Shadowsocks 导入与所有导出均要求 `plugin-opts` 为映射，非空映射必须绑定非空插件名；标量、数组或孤儿选项不会作为可用节点接收或导出。
- SIP003 插件名、键、值若含会改变分段含义的分隔符，或值为对象/数组等不可表示内容，会跳过；Clash/Mihomo 可无损保留这类原始值并重新导入，不套用 SIP003 字符串编码限制。布尔真值输出裸标志，布尔假值输出 `=false`。
- VMess 导出显式空 `sni` 时重新导入不会将 WS Host 当作 SNI。没有 `sni` 的旧链接仍保留 TLS Host 回填规则；未启用 TLS 的链接不会从 Host 推导 SNI。
- 导出不会为了增加节点数而删除保护参数。需要保留无法转换的参数时，应使用 Clash/Mihomo 字段保留输出，并确认目标内核支持。

## 验证范围

`tests/export-format-audit.test.ts` 检查 YAML、链接、Base64 的连接指纹往返及名称编码，并验证 sing-box 结构中的 TLS、Reality、transport 与认证字段；`tests/parser-export.test.ts` 覆盖受限的 sing-box 节点 outbound 导入和支持字段往返。`tests/protocol-roundtrip.test.ts` 另以固定种子生成合法链接覆盖多协议编码组合。

这些测试校验项目内转换逻辑，不替代具体客户端版本的配置加载和联网测试。
