# 订阅分发契约

公开订阅入口仍为 `/sub/<订阅密钥>`，每次请求先鉴权再读取共享导出缓存。格式选择不影响授权范围。

显式 `target=clash|singbox|base64|links` 优先；没有 `target` 时接受同名 `format`。`target=auto` 或未指定格式时识别前 512 个 User-Agent 字符：sing-box/singbox 使用 sing-box JSON，Clash/Mihomo/Stash 使用 Clash YAML，Shadowrocket/v2rayN/v2rayNG 等其他非空 UA 使用通用 Base64。完全没有 UA 或空白 UA 保留历史 Clash 默认值；无效显式格式也保留历史 Clash 回退。UA 仅用于格式建议，不能证明客户端身份。需要固定输出的调用方应显式传 `target`。

## 分格式缓存与条件请求

四种格式分别使用已有 `export-<format>` DO 内存缓存，TTL 为五分钟，库存或设置修改沿用现有缓存失效机制。缓存条目同时保存正文、UTF-8 长度及格式加正文的 SHA-256 强 `ETag`，不会将过期的摘要与新正文混用。这个摘要只用于版本匹配，不证明供应商真实性，也不是安全密钥。

订阅 GET 每次先做限流与实时密钥/个人审批校验，再读取缓存并比较 `If-None-Match`。支持单个或逗号列表 validator、弱 validator 的 GET 比较及 `*`；超过 8192 字符的条件头被忽略。匹配返回无正文的 `304`，否则返回 `200`。撤销、轮换或删除密钥后的条件请求仍返回 `403`，不能凭旧 validator 绕过鉴权。格式不同的 validator 不混用。

响应仍为 `Cache-Control: no-store, private` 和 `Vary: User-Agent`，不会开放 CDN 或浏览器自动存储订阅密钥与凭证正文。客户端需要主动保留已授权正文及 validator 并显式发送条件头；`304` 只减少本次响应正文，不免除 Worker 请求、授权 D1 读或原有稀疏 hits 写。普通管理员导出也返回 validator，但仅公开订阅入口处理条件请求。

## 聚合访问观测

管理员汇总 API 的 `runtime.cloud.distribution` 返回白名单聚合字段：`scope` 为 `this_coordinator_observed_subscription_requests`，`day` 为 UTC 日期，`requests/served/denied/failed/throttled` 为当天观测次数，`formats` 为四种成功输出格式的次数，`window` 为当前固定一分钟的开始时间及请求、拒绝、限流次数，`alerts` 为固定告警码列表。客户端每次刷新可造成多次访问，这些数值不是独立用户数。

`bodyBytes` 是当日已成功输出 `200` 正文的 UTF-8 字节累计，`notModified` 是成功 `304` 次数；`served/formats` 同时计入 `200` 与 `304`。这两个新增字段存于同一 DO 聚合对象，旧状态归零兼容，安全整数饱和，UTC 换日清零。字节值不含 HTTP 头、压缩、网络重试或失败响应，不能代替 Cloudflare 流量账单，也不虚构历史节省量。

`requests` 统计订阅入口的全局 admission，不重复计算账户第二层 admission。`served` 仅记录成功构建的输出；授权拒绝记录 `denied`，构建失败记录 `failed`。个人与管理员订阅均可计入聚合。非订阅的授权申请、更新个人订阅操作仍共用 admission 保护，可能影响请求/限流聚合；统计范围不作为计费或精确审计依据。

一分钟内 30 次限流触发 `DISTRIBUTION_RATE_LIMIT_BURST`；20 次授权拒绝且不低于该窗口请求数一半时触发 `DISTRIBUTION_INVALID_ACCESS_BURST`。告警会随窗口滚动消退。原始 UA、IP、URL、订阅密钥、账户 ID 均不会进入聚合状态或报告，告警不代表已确认密钥泄漏。

聚合保存在现有 DO `download-budget` 状态中，跨重启恢复，UTC 换日清零，新增 D1 写入为零。原有管理员密钥稀疏 `hits/last_hit` 写入保持每密钥至少间隔十分钟、全局至少一分钟、每天最多 500 次尝试；聚合不是每个密钥的精确计数。限流的单密钥内存窗口仍可能在 DO 重启后重建，不宣称持久精确限流。
