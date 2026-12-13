# 订阅异常检测

管理员只读接口 `GET /api/subs/anomalies`，支持同义 `/api/v1/subs/anomalies`。最多检测 100 个现存来源，使用 DO 已保留的同步观测，不抓取订阅、不写 D1、不自动关闭来源。来源 ID 外不返回名称、地址、正文、错误详情或凭据。

响应为 `{ok:true,version:1,scope,generatedAt,rules,sources,summary}`。`generatedAt` 为 Unix 毫秒；每来源包含 `sourceId,state,attempts,successes,failures,hashHits,failureRate,hashHitRate,findings`。`findings` 只包含固定 `code` 与 `severity:notice|alert`。不足五次尝试且无明确异常的来源为 `unknown`；达到样本量且没有发现项为 `clear`，不表示远端健康保证。

| 代码 | 条件 | 严重性 |
| --- | --- | --- |
| SYNC_FAILURE_RATE_HIGH | 至少五次尝试，累计失败率不低于 50% | alert |
| SYNC_SUCCESS_STALE | 自动同步实际可运行，已观测的最后成功距今至少七天 | alert |
| SYNC_NEVER_SUCCEEDED | 自动同步实际可运行，有尝试且从首次观测起至少七天没有成功 | alert |
| SYNC_HASH_HIT_HIGH | 至少十次成功，正文未变比例不低于 95% | notice |
| SYNC_HASH_HIT_LOW | 至少十次成功，正文未变比例不高于 5% | notice |

哈希比例只是订阅变动特征，不作为失败或自动降级依据；内容长期稳定也可完全正常。失败率是保留观测的累计比例，不是滚动时间序列，不能推断近期突变。关闭远程抓取或自动同步周期为零时，不生成长期未成功告警，失败计数的历史提示仍保留。未来时间戳不用于证明已经过了等待窗口；损坏计数按已有观测模块规范夹紧。

响应按来源 ID 稳定排序，`summary` 包含 `sourceCount,alerts,notices,unknown`，各状态统计按来源计数，单个来源可能有多个 finding。接口沿用管理员鉴权和统一只读限流。
