# Incremental export manifest

`buildNodeExportManifest(nodes,target,policyVersion)` constructs a deterministic, per-node SHA-256 export manifest for up to 5,000 existing inventory rows. It hashes only fields that can affect the supported exporters; probe history is deliberately excluded. Names, endpoints and connection details are never included in the manifest response. The top-level ETag is opaque; it binds target, caller-supplied policy version and sorted node identifiers with their hashes.

`diffNodeExportManifests(previous,current)` reports added, changed and removed node IDs. Diffs are comparable only when target and policy version agree. `pageExportManifest(manifest,after,limit)` paginates at most 100 entries per page using the lexically sorted node ID cursor. This is inventory metadata, not node configuration output or an authorization token.

This helper does not itself persist state, perform database writes, or convert configurations. To build a manifest, the caller still reads the bounded inventory from D1. An integration can compare a cached manifest before running expensive format conversion and can return an ETag/304 to a client, but a conditional request still requires authorization and checking the current inventory. It does not yet provide a partial client configuration: deleting or filtering nodes changes exporter semantics, so delta IDs must not be substituted for a complete subscription body. No reduction in D1 reads is claimed.

Inputs are limited to 5,000 unique IDs, 64 KiB canonical data per node, maximum canonical nesting depth 16 and four known output targets. Hashing is deterministic over JSON object key order; array order remains meaningful. Empty inventory is valid. There are no credentials, network requests or persistent side effects in the module.
# API 接入

`GET /api/export/manifest?format=clash&limit=100&after=<id>` 是管理员重型限流接口，格式支持 clash/singbox/base64/links，响应仅每节点 ID 与不透明 hash，并有 `nextCursor`。策略版本随导出分组/模板/排序变化失效。它依然读取有界完整 D1 库存并计算 hash，不声称节省 D1 读或替代完整订阅正文；不要将差异 ID 当成客户端订阅配置。
