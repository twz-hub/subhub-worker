# 节点去重预览二期

`buildDedupPreview(nodes)` 是只读后端契约，版本为 `1`，不查库、不写库。调用方必须先执行管理员鉴权及既有 API 限流。输入来自内部库存，不接受客户端提供身份指纹替代真实库存。

每项输入包含 `id`、完整节点身份的 `fingerprint`，可选 `source`、`created`、`pinned` 和 `endpointFingerprint`。指纹为 64 位十六进制，大小写归一。`endpointFingerprint` 必须由后端对协议、规范化地址、端口构成的端点键进行哈希，仅用于识别同端点的不同凭据、TLS 或传输配置。未提供该字段时不执行端点冲突检查。

返回 `version`、`candidates`、`conflicts`、`counts`。候选项为 `{keeperId, duplicateIds, memberCount, reason: "same-fingerprint"}`，仅完整身份相同才推荐去重。保留顺序为手动来源优先、已固定优先、创建时间字符串升序、ID 升序。保留手动来源可避免后续来源撤回误删手动节点；执行合并时仍须沿用现有固定/禁用合并、关联迁移和历史保留规则。此接口只预览，不执行合并。

冲突项为 `{ids, reason: "same-endpoint-different-identity"}`，表示端点相同但身份不同，绝不因端点相同自动合并。某个完整身份候选组也可出现在端点冲突中，前者表示组内身份一致，后者提示端点下仍有其他独立身份。响应仅返回节点 ID、原因及计数，不返回地址、端口、凭据、来源 URL 或任何指纹。

输入最多 5000 个节点，每组最多 100 个成员，候选组与冲突组合计最多 100 组。重复 ID、非法字段或超限均抛出公开校验错误，不截断生成不完整计划。结果按稳定 ID 顺序输出；输入不会被修改。`counts` 为 `{nodes, candidateGroups, redundantNodes, conflictGroups}`。这是有界的库存预览，不保存预览结果，也不改变现有同步合并策略。
# API 接入

`GET /api/nodes/dedup-preview` 是管理员只读重型限流接口。候选来自真实库存，最多 5000 节点，超限拒绝；不接受客户端提供的指纹。服务器内部以协议、规范化主机名和端口生成端点哈希，响应只保留节点 ID 与冲突原因，不返回哈希或端点。响应 `{ok:true,version:1,candidates,conflicts,counts}`。本期仅生成预览，不自动删除跨来源节点，以保留来源同步的所有权和后续可回滚性。

