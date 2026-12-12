# 同步冲突解决

`node_merge_policy.nameConflict` 新增 `preserve-pinned`：来源只能修改属于自己的未置顶节点名称；置顶节点的名称与随名称派生的国家保持原值。默认 `source-owned` 保持既有行为；`preserve-existing` 和 `unshared-source-owned` 继续可用。国家策略 `preserve-existing` 独立保护国家；连接凭据、TLS、手动分组、健康历史、禁用与置顶状态不随标签更新。手动节点和其他来源拥有的节点始终不被当前来源改名。

策略通过已有管理员 settings API 的 `node_merge_policy` 配置。相同正文哈希仍先返回零 D1 写；修改策略不会使相同正文自动重新同步，需下一次正文发生变化才按新策略处理。

`GET /api/subs/conflicts/preview` 为管理员只读重型限流接口，可选 `sourceId` 筛选现存来源；`limit` 为1–100，默认50，`after` 为节点ID游标，响应 `nextCursor` 为null时结束。未知、重复和非法查询参数拒绝。响应包含 `version:1`、`scope:current_inventory_ownership_policy_preview`、当前 `policy`、`nodes`、当前页 `summary`、`limits`、`coverage`。每节点只返回 `id`、`sourceIds`、`ownership`（manual/source/orphaned）、`ownerSourceId`、`shared`、`pinned` 及名称/国家处理决定；不返回名称、端点、URL、指纹或凭据。

当前库存不保存每来源原始名称和国家，本接口明确返回 `coverage:source_original_field_values_not_retained`，不能推断已经丢弃的源字段差异。它提供现存归属及策略处理预览，不重新抓取来源或自动处理冲突。最多100来源、5000节点、20000成员关系；每来源成员正文最多262144字符并在SQL投影中限制，超限或损坏成员列表整体拒绝，避免生成不完整的冲突决定。API不增加D1写入。
