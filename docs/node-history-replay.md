# 节点历史回放契约

`GET /api/nodes/history/replay` 为管理员只读接口，沿用集中鉴权、限流与 `/api/v1/` 版本别名。它读取现有节点保留的 TCP 测量记录，不开启探测，不写入 D1，也不改变当前节点状态。

参数 `days` 可取 `1`、`7`、`14`、`30`，默认 `7`；窗口从相应 UTC 自然日起点开始。`limit` 为 `1`–`100`，默认 `50`，与 `after` 节点 ID 游标配合分页；或者提供逗号分隔的 `ids`，最多 100 个唯一 ID，此时不能提供 `limit` 或 `after`。未知、重复参数和非法 ID 均返回 400。

可选 `at` 是窗口内且不晚于当前时间的 UTC ISO 时间，例如 `2026-12-12T10:00:00Z`，秒与大写 `Z` 必须存在，可带 1–3 位毫秒；默认当前时间。返回 `{ok:true,version:1,scope,generatedAt,window,at,nodes,nextCursor,limits}`，`window.through` 等于回放时间点。每节点只有 `id`、`samples`、`stateAt` 与 `coverage`，不包含名称、服务器、指纹、来源地址或凭据。

`samples` 最多 40 条，每条为 `{at,status,ok,latencyMs}`，只包含窗口内且不晚于 `at` 的有效记录，并按时间排序。平台限制和不支持的 UDP 测量为 `status:skipped`、`ok:null`，不会伪装成成功或失败。`stateAt` 是这些保留记录中最后一条的副本；没有记录为 `null`，`coverage.state` 为 `unknown`。同一时间的记录按原始保存顺序决定最后一条。无时区的旧记录按北京时间解释。

库存查询最多返回 100 节点；每节点历史正文超过 65,536 字符则不加载，`coverage.historyOversized:true`。历史只保留最后 40 个位置，并过滤畸形、未来与非法日期。该接口提供有限证据回放，不能恢复已经过 TTL 清理或截断的历史，也不能推断两次测量之间的真实连接状态。`stateAt` 因此不是完整历史快照或配置回滚。
