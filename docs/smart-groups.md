# Subscription smart groups

The optional policy is version 1: `{version:1,enabled:false,dimension:"country"|"protocol"|"health"}`. It is disabled by default and never changes node rows, source membership, credentials, or probe history. When enabled, export grouping derives only the stored country, protocol type, or measured status (`alive`, `dead`, `unmeasured`). Existing manual `node_group` values take precedence. Unknown countries and protocols use bounded `OTHER`/`unknown` labels.

管理员通过 `GET /api/distribution/groups` 读取策略，通过 `POST /api/distribution/groups` 提交 `{policy:{version:1,enabled:true,dimension:"country"}}` 更新策略。策略保存在 DO，跨重启恢复，不增加 D1 写；更新后清除现有导出缓存。智能分组不进入业务备份的可选元数据段。

The pure `applySmartGroups` projection is bounded by the already-limited node inventory and returns cloned nodes. It does not infer carrier, geography, or health scores and does not add unsupported client formats. Links and Base64 preserve their normal ordering; structured exporters consume the same projection.
