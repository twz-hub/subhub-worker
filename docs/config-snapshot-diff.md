# 配置快照比较

`compareConfigSnapshots(left, right)` 比较两个严格校验的非密钥策略快照，或配置历史中的单个 `{revision,at,policies}` 条目。策略只接受 `distributionOrder`、`smartGroups`、`retention`、`exportTemplate` 四个已定义策略。每个输入最多 120 KiB；未知根字段、未知策略字段、无效版本或异常历史元数据均拒绝。

输出包含 `fromRevision`、`toRevision`、固定策略路径 `changedPolicies` / `unchangedPolicies` 及汇总计数，不回显策略正文、名称、规则值或其他配置。直接比较策略对象时版本字段为 `null`。对象键顺序不影响结果，数组顺序仍按策略规范语义处理。

此函数只计算配置快照差异，不持久化、不修改配置、不恢复密钥，也不声称提供完整数据库/运行状态差异。调用 API 时仍应由管理员鉴权并复用配置历史的有界版本入口。
# API 接入

`GET /api/config/compare?fromRevision=0&toRevision=1` 要求两个保留历史版本都存在，返回 `changedPolicies`、`unchangedPolicies` 与汇总，不返回四策略正文。版本必须是非负安全整数，不接受额外或重复参数。管理员接口沿用配置历史20条/120KiB边界，不做恢复或持久化操作。
