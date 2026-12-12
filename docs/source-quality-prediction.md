# Subscription source quality prediction

`sourceQualityReport` derives a bounded, conservative prediction from existing
Durable Object synchronization observations. It never fetches a provider URL,
reads node details, stores credentials, or claims a transport-level health SLA.
At most 100 source IDs are returned. Fewer than three observations have low
confidence; ten or more have high confidence. Empty sources are `unknown` with
no score. A successful sync older than seven days is stale and receives a
recency penalty. Failure rate is completed attempts minus successful attempts;
hash-hit rate is unchanged successful syncs divided by successful syncs.

The score is a planning signal only: healthy is at least 80, degraded is below
80, and stale data cannot become healthy merely because no new failures arrived.
Source identifiers are the only source identity exposed; URLs, names, hashes,
traffic headers and error text are excluded. Persistence, API routing and any
alert threshold remain owned by the coordinator/application layer.
# API 接入

`GET /api/subs/quality` 为管理员只读接口，最多读取 100 个现存来源 ID；响应 `{ok:true,version:1,generatedAt,scope,sources}`，每来源字段遵循 `SourceQualityPrediction`，不含地址、名称或凭据。依据 DO 当前观测作确定性启发式评分，无训练模型；少量或缺失观测必须结合 confidence 判断。不发出探测，也不自动停用来源。

