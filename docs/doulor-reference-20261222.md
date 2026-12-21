# Doulor/SubHub 参考补充（2026-12-22）

参考 https://github.com/Doulor/SubHub 的功能思路（未复制其代码），对照 WZ 现状后本批补充：

1. **订阅响应头**：新增 `profile-title`（客户端导入后显示的订阅名，UTF-8 原文字节，不用 `base64:` 前缀）与 `subscription-userinfo`（聚合各订阅源流量快照的 upload/download/total/expire；无源报告正总量时不发，不编造配额）。原有 `profile-update-interval` 保留。
2. **协议分布概览**：新增管理员接口 `GET /api/overview/protocol-distribution`，返回启用节点的协议计数与占比，供面板概览展示协议口味分布。

未做（原因）：设备↔节点账号绑定与按人流量曲线（需 kr 节点侧采集与新表/migration，部署前单独决策）；分组嵌套与附属来源动态并入（WZ 已有 smart groups，改造面大）；`/me/<token>` 终端用户页与二维码（WZ 已有普通用户五入口，价值重叠）。以上仅记录，不在本批实现。
