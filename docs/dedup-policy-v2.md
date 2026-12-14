# 节点跨来源去重策略二期

`buildDedupPolicyV2` 是一个有界、确定性的只读规划器。它按节点身份指纹生成候选保留者，报告字段冲突、字段缺口与同端点不同身份的冲突，但不会删除、改写、转移节点，也不会改变来源归属。每个端点冲突报告 `identityCount`，即该端点下不同身份指纹的数量，以及`distinctSources`，即冲突节点关联的不同来源数量；Phase 14 增加 `sharedSourceCount`，表示至少关联到两个不同身份的来源数。只暴露计数，不暴露指纹或来源 ID。每个候选组附带`keeperSourceCount`，表示所选保留节点当前关联的来源数量；0表示来源归属未知或未映射，且不影响优先级选择。每个候选组附带固定 `keeperReason` 码，指出决定保留者的首个排序条件：`manual_priority`、`pinned_priority`、`configured_source_priority`、`created_order` 或最终确定性 `stable_id`。`fieldGaps` 仅返回字段名及缺失/存在节点 ID；`fieldCoverage` 为六个固定字段分别汇总存在数、缺失数及 `complete`/`partial`/`absent` 状态，不包含实际字段值。`sourceCoverage` 只给出跨来源成员关系的总量：不同来源数、来源链接数、单来源成员数、多来源成员数与未归属成员数；成员数按0/1/多来源分区统计，不额外返回来源明细或链接值。上述解释不包含端点、指纹或实际字段值，便于面板解释计划但不授予自动合并语义。

默认保留优先级为手动节点、非订阅节点、置顶节点、来源优先级、创建时间和节点 ID。`pinned-first` 可显式将置顶置于手动归属之前，`most-complete-first` 可先按六个固定连接字段中已定义字段数量选择保留者，字段数相同再按手动、置顶、来源优先级、创建时间和节点 ID 决胜；`sourcePriority` 只接受安全来源 ID。字段冲突仅返回字段名和节点 ID，不返回服务器、密码、来源 URL 或指纹。

输入最多 5,000 个节点，每个身份/端点候选组最多 100 个成员，候选组总数最多 100。来源仅接受安全 ID；`sub:<id>` 会投影为 `<id>`，其他带凭据的来源文本不会进入输出。规划结果供人工审核或后续面板消费，当前不接入生产同步或测活队列。

`GET /api/nodes/dedup-plan-v2` 先对完整的至多 5,000 节点库存规划，不按节点 ID 截取样本；超出上限拒绝。来源 ID 从订阅成员关系表和规范 `sub:<id>` 节点来源字段推导，不从任意来源 URL 解析。旧来源无法映射时归入 `legacy`，不会错误提升为手动优先。管理员鉴权与重型限流由 API 层执行。

Phase 10 adds `membersWithConfiguredSourcePriority` to each candidate group. It
counts members that reference at least one source in the configured priority
list, without exposing the list through this field. It is diagnostic only and
does not change keeper ranking or source membership.

Phase 11 adds `distinctValueCount` to each reported `fieldConflicts` item. It
counts the distinct values among present members without returning those values.
The summary is diagnostic only and does not change candidate or keeper
selection.

Phase 12 adds `fullyPopulatedConflictFields`, the number of conflicted fields
whose values are present on every member in the candidate group. Conflicts with
missing values remain visible in `fieldConflicts` but are excluded from this
count, which helps separate complete-value disagreement from partial data. It
does not expose field values or change keeper selection.

An earlier addition introduced `keeperMissingFieldCount`, the count of the six
fixed node fields that are absent (`undefined`) on the selected keeper. Null
values count as present, matching `fieldCoverage`. This bounded summary does
not expose field values or alter keeper ranking.

Phase 13 adds `keeperConflictingFieldCount`, the number of reported conflicting
fields where the selected keeper has a defined value that differs from at
least one other defined member value. Undefined keeper fields and equal values
are excluded; null is a defined value. It exposes no values and does not alter
keeper ranking or merge behavior.

Phase 15 adds `identitiesWithMultipleSources` to endpoint conflict summaries.
It counts distinct endpoint identities whose members collectively reference
more than one source. The count complements `sharedSourceCount`: it describes
multi-source coverage within identities, while the latter counts sources
shared across different identities. Neither field exposes source IDs or
changes keeper selection.

Phase 16 adds `sourceCoverage.multiSourceMemberPercent` to each candidate group:
the percentage of members linked to more than one distinct source, rounded to
one decimal place. Candidate groups always contain at least two members; this
is an aggregate only and does not alter keeper selection.

## 十七期 来源归属复核

`counts.conflictGroupsWithSharedSources` 统计同端点、不同身份的冲突组中，至少有一个来源同时关联多个身份的组数。每组只计一次，即使有多个共享来源。当前 D1 库存对 `fingerprint` 设有唯一约束，即使没有重复身份候选组，仍可能出现此类端点冲突。

`counts.groupsWithDuplicateOnlySources` 统计至少有一个来源尚未关联候选保留者的候选组数。审核这些组时，可查看 `groups[].sourceCoverage` 的两个计数。

- `duplicateOnlySources` 统计组内仅关联非保留成员的不同来源数。来源同时关联候选保留者时不计入。
- `singleDuplicateSources` 统计上述来源中仅关联一个非保留成员的来源数。同一来源关联多个非保留成员时仅计入前一项。

每个成员的规范化来源标识先去重。API 将手动、粘贴及批次来源归为 `manual`，将没有可用归属的历史来源归为 `legacy`。这些标记参与计数，无法区分同一标记下的多个批次或历史来源。直接调用规划器时，来源标识列表为空的成员不贡献来源数。统计以当前候选组为范围，其他组的成员关系不影响本组计数。新增字段仅返回数量，规划器保持只读，不改变保留者选择或转移来源关系。

## 十八期 同端点重名与保留者字段一致性

在 `GET /api/nodes/dedup-plan-v2` 中，先看 `counts.conflictGroupsWithSharedNames`。它统计同一端点下存在多个身份使用相同名称的冲突组。`conflicts[].sharedNameCount` 统计组内由至少两个身份共用的不同名称数，`identitiesWithSharedNames` 统计涉及的不同身份数。可通过组内 `ids` 复核节点，再决定是否改名。接口不返回名称或指纹。

名称按原字符串精确比较，区分大小写，忽略缺失、非字符串和纯空白名称。单一身份内部重名不计。名称统计只涵盖当前端点组，未应用导出模板或名称后缀。D1 库存中即使没有重复身份候选，也能排查这类冲突。

每组的 `fieldConflicts` 按字段说明有多少成员与候选保留者取值一致。`keeperValuePresent` 表示保留者是否有该字段。当它为 `true` 时，`keeperValueMembers` 统计取值相同的成员数，包含保留者本人。`otherValueMembers` 统计取值不同的成员数。两者之和等于该字段的 `fieldCoverage.presentNodes`。`keeperAgreementPercent` 是取值相同成员占有值成员的百分比，四舍五入至一位小数。缺失字段的成员不计入分母。

如果保留者缺少该冲突字段，`keeperValuePresent` 为 `false`，其余三个字段为 `null`。`null` 本身算作已定义的输入值。数字 `443` 与字符串 `"443"` 分别计数。直接调用规划器时，这六个字段仅接受缺失值、`null`、布尔值、有限数字或不超过 512 个 UTF-16 码元的字符串。每组仍最多 100 个成员，新增摘要不返回实际字段值，不更改保留者选择或来源归属。

## 十九期 保留者的相邻决策依据

每个重复组增加 `keeperDecision`，将选出的保留者与排序后紧随其后的唯一次选对照。`runnerUpId` 是该成员 ID，`comparedMembers` 固定为 2。`decisiveCriterion` 是此次比较中第一个产生差异的排序规则，沿用 `keeperReason` 的枚举。`precedingTieBreaks` 按原排序顺序列出此前两方取值相等的规则。它表示局部相邻决策，不表示保留者战胜组内每个其他成员所需的共同理由。

单成员不形成候选重复组，API 不输出对应的 `keeperDecision`。内部计算保留对缺少次选成员的防御性处理。空候选计划的各原因计数均为零；`counts.keeperReasons` 统计实际重复组中各决定规则的数量，五项之和等于 `candidateGroups`。

报告只返回相邻节点 ID 与规则类型，不返回排名字段的值、来源 ID 或指纹。排序规则、保留者、来源归属与规划器只读属性都不变；这些数值只用于人工复核 dry-run。

## 二十七期 字段完整度优先的保留者策略

候选去重规划支持 `keeperPriority: "most-complete-first"`。系统按 `name`、`country`、`node_group`、`server`、`port`、`type` 六个固定字段，先选定义字段最多的成员作为保留者，降低默认手动优先策略遇到稀疏手动节点时的字段损失风险。完整度相同时按手动/无来源优先、置顶、配置来源优先级、创建时间和节点 ID 稳定决胜；`keeperDecision.decisiveCriterion` 可说明差异由 `field_completeness` 决定，或由后续排序项决定。

此策略只改变候选保留者的排序与计划内容，不自动合并字段、删除节点或转移来源。`null` 与原有覆盖规则一致，视为字段已定义；不完整度相同的成员不会因为策略选择改变原有稳定决胜顺序。规划报告仍不暴露字段值。

## 二十期 字段信息互补性

每个重复组新增 `fieldAvailability`，对六个固定字段报告保留者是否有值、其他重复成员中有值的成员数，以及信息是 `keeperOnly`（仅保留者有值）、`duplicateOnly`（仅重复成员有值）还是 `shared`（双方都有值）。未定义字段不算有值；`null` 按现有字段覆盖规则视为已定义。输出不包含字段内容或具体缺失成员 ID。

全局 `groupsWithKeeperOnlyFields`、`groupsWithDuplicateOnlyFields` 分别统计至少有一个相应字段的候选组；`groupsWithComplementaryFields` 统计同一组同时包含保留者独有字段和重复成员独有字段的情况。这样可快速发现候选合并会丢失互补信息的组，再结合现有 `fieldGaps`、`fieldCoverage` 进行人工复核。此为只读提示，不改变保留者排序，也不表示系统会合并或迁移字段。

二十一期在 `counts.fieldComplementarity` 中，按六个固定字段汇总 `keeperMissingGroups`（保留者缺失字段的候选组数）、`duplicateAvailableGroups`（至少一个重复成员有值的组数）以及 `fillableKeeperGaps`（两种情况同时成立的组数）。三项均以候选组为单位计数，不统计成员或输出字段值；`null` 按已定义字段计算，因此不会被误报为空缺。该摘要限定于当前最多 100 个候选组，不改变保留者选择或字段数据。

## 二十二期 同来源同名身份冲突

同端点不同身份冲突增加 `sameSourceNameCount` 与 `sourcesWithNameCollisions`。前者统计至少有两个身份在同一来源下共用名称的不同名称数；后者统计存在此类重名的来源数。`counts.conflictGroupsWithSameSourceNameCollisions` 统计至少出现一个此类重名的端点组数。必须由身份不同的成员在同一来源上共现同名才计入；跨来源同名或同来源异名不计。输出仅有计数，不返回名称、来源 ID 或指纹，不改变保留者选择与归属。

这里的来源沿用 API 的归属分类。手动导入的不同批次可同属 `manual`，无法映射的旧记录可同属 `legacy`。这两类重名只能提示人工复核，不能据此认定节点来自同一份订阅。

## 二十三期 保留者的冲突值占比

`counts.keeperConflictBalance` 将所有候选组的冲突字段按保留者在已定义值成员中的位置分类：`missing` 表示保留者缺少该字段；否则以保留者取值成员数和取其他值成员数比较，分别归入 `minority`、`tied` 或 `majority`。四项之和等于所有 `groups[].fieldConflicts.length` 的总和。`null` 继续视为已定义值；未参与字段冲突的组不计。它提供全局复核排序线索，不泄露字段值，也不改变保留者选择或自动合并语义。

## 二十四期 同端点冲突的共同来源

`counts.conflictGroupsWithCommonSources` 统计至少有一个来源关联组内全部身份的端点冲突组数。管理员可以优先复核这些组的来源配置。每组的 `commonSourceCount` 表示覆盖全部身份的来源数，`maxIdentitiesPerSource` 表示单个来源最多关联的不同身份数。若三个身份分别属于 A 和 B、B 和 C、C 和 A，则 `sharedSourceCount` 为 3，`commonSourceCount` 为 0，`maxIdentitiesPerSource` 为 2。

同一端点内，同一身份的成员先合并来源并去重。同一来源对该身份只计一次。直接调用规划器时，没有来源的身份仍计入身份总数，整组没有来源时两个新计数均为 0。API 中 `manual` 和 `legacy` 仍表示归属分类，无法证明属于同一订阅。新字段仅返回数量，不影响保留者选择。

## 二十五期 冲突身份的来源覆盖

每个端点冲突增加 `identitiesWithoutSource` 与 `identitiesWithExactlyOneSource`。它们与 `identitiesWithMultipleSources` 一起把不同身份按来源数 0、1、多分成互斥组，三项之和等于 `identityCount`。它们帮助区分来源归属缺失、单一来源和多来源身份，避免仅看共享来源计数而忽略缺少归属的身份。

先按身份指纹合并成员来源，再在该身份内去重来源。同一身份的所有成员均无来源才计入 `identitiesWithoutSource`。相同来源在重复节点上出现多次仍仅计一个。API 的 `manual` 和 `legacy` 各算一个来源分类，不能据此推断实际订阅数量。新增统计不输出来源 ID、指纹或节点字段值，不改变保留者选择。

## 二十六期 身份对来源重叠

每个端点冲突新增 `identityPairSourceOverlap`：`possiblePairs` 是所有不同身份的无序对数，`overlappingPairs` 是至少共享一个去重后来源分类的身份对数，`disjointPairs` 是没有共同来源的身份对数，`overlappingPairPercent` 是重叠对占比（百分比保留一位小数，无身份对时为 0）。两类身份对之和等于 `possiblePairs`。先将相同指纹成员的来源合并，再比较身份对；只返回数量，不泄露来源或节点资料，也不影响保留者决策。
