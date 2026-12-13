# 节点标签规则引擎

`NodeTagPolicy` 为版本 1 的声明式配置：`{version:1,enabled,rules}`。规则按数组顺序匹配，匹配字段采用 AND，规则可以是 country、protocol、status、pinned、sourceKind 或 latency_ms 范围。每条规则输出一个短 tag；同一节点去重保序。

引擎是纯函数，不执行表达式、脚本、正则、模板或网络请求，不改节点内容、`node_group`、`export_groups` 或连接详情。只附加独立 `rule_tags` 投影，调用者决定是否将该投影用于展示。标签是服务端派生结果，不持久化节点记录。

默认关闭，非法持久策略归一化为关闭状态。上限 32 条规则、每节点 16 个不同标签、最多 5000 个节点。条件只引用节点中已存在的安全分类字段；源匹配只判断 `manual` 或 `sub:` 所有权，不返回源地址。延迟条件要求有效的非负测活延迟，未知延迟不匹配。
# API 接入

管理员通过 `GET/POST /api/nodes/tag-rules` 读取/替换 DO 中的策略，POST 正文 `{policy}`；`GET /api/nodes/tag-rules/preview` 返回有界 `{id,tags}` 投影。标签仅是计算字段，不加入用户分组或导出协议，因此规则变化不会改分发内容。修改策略只产生 DO 状态写，不使用 D1 写租约。
