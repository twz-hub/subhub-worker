'use strict';

(() => {
  const pairs = [
    ['WZ PROXY · 订阅管家', 'WZ PROXY · Subscription manager'], ['订阅管家', 'Subscription manager'],
    ['总览', 'Overview'], ['节点管理', 'Nodes'], ['导入', 'Import'], ['订阅', 'Subscriptions'], ['设置', 'Settings'], ['我的订阅', 'My subscription'],
    ['加载中…', 'Loading…'], ['正在读取订阅状态...', 'Loading subscription status…'], ['加载中', 'Loading'], ['加载中...', 'Loading…'],
    ['申请说明', 'Application note'], ['审核说明', 'Review note'], ['更新时间', 'Updated'], ['申请说明（选填）', 'Application note (optional)'],
    ['申请订阅', 'Request subscription'], ['订阅格式', 'Subscription format'], ['Base64 通用链接', 'Universal Base64 links'], ['专属订阅链接', 'Personal subscription link'],
    ['复制链接', 'Copy link'], ['下载订阅', 'Download subscription'], ['运行总览', 'Runtime overview'], ['正在读取运行状态...', 'Loading runtime status…'],
    ['立即测活', 'Probe now'], ['导入节点', 'Import nodes'], ['生成订阅', 'Create subscription'], ['节点总数', 'Total nodes'], ['存活', 'Alive'], ['失效', 'Unavailable'],
    ['未检测', 'Untested'], ['国家 / 地区', 'Countries / regions'], ['订阅密钥', 'Subscription keys'], ['健康检查', 'Health checks'], ['正在检测节点…', 'Probing nodes…'],
    ['上次检查', 'Last check'], ['上次结果', 'Last result'], ['下次自动检查', 'Next automatic check'], ['调整定时', 'Adjust schedule'], ['订阅流量', 'Subscription traffic'],
    ['各地区节点状态', 'Node health by region'], ['存活 / 失效 / 未检测', 'Alive / unavailable / untested'], ['暂无数据，先去导入节点吧', 'No data yet. Import nodes to begin.'],
    ['节点工作区', 'Node workspace'], ['筛选节点，查看质量并管理当前结果。', 'Filter nodes, inspect quality and manage the current results.'], ['测活当前列表', 'Probe current list'],
    ['刷新', 'Refresh'], ['搜索节点', 'Search nodes'], ['地区或分组', 'Region or group'], ['不限地区或分组', 'All regions or groups'], ['协议', 'Protocol'], ['全部协议', 'All protocols'],
    ['来源', 'Source'], ['全部来源', 'All sources'], ['质量等级', 'Quality grade'], ['全部质量等级', 'All quality grades'], ['优秀', 'Excellent'], ['良好', 'Good'],
    ['一般', 'Fair'], ['较差', 'Poor'], ['待评估', 'Unrated'], ['全部', 'All'], ['排序', 'Sort'], ['默认排序', 'Default order'], ['质量评分优先', 'Quality first'],
    ['延迟优先', 'Latency first'], ['名称 A-Z', 'Name A–Z'], ['清除筛选', 'Clear filters'], ['保存与复用筛选视图', 'Save and reuse filtered views'],
    ['将常用筛选保存在当前浏览器', 'Save frequent filters in this browser'], ['筛选视图', 'Filtered view'], ['选择已保存视图', 'Choose a saved view'], ['视图名称', 'View name'],
    ['保存当前筛选', 'Save current filters'], ['应用', 'Apply'], ['更新', 'Update'], ['全选当前结果', 'Select current results'], ['测活所选', 'Probe selected'],
    ['导出所选清单', 'Export selected inventory'], ['置顶所选', 'Pin selected'], ['批量分组', 'Set group'], ['启用所选', 'Enable selected'], ['禁用所选', 'Disable selected'],
    ['删除所选', 'Delete selected'], ['当前结果 0 个', '0 current results'], ['还没有节点', 'No nodes yet'], ['可以粘贴分享链接导入，或载入示例体验功能', 'Paste share links to import, or load sample nodes.'],
    ['去导入', 'Import nodes'], ['载入示例节点', 'Load sample nodes'], ['全部节点维护', 'Maintain all nodes'], ['清空操作影响全部节点，不受当前筛选条件限制。', 'Clearing affects all nodes, regardless of the current filters.'],
    ['清空全部节点', 'Clear all nodes'], ['当前部署已暂停远程抓取。可选择本地文件或粘贴订阅正文。已保存的订阅源会保留，远程同步已暂停。', 'Remote fetching is paused by deployment policy. Choose a local file or paste subscription content. Saved sources are retained; remote synchronization is paused.'],
    ['订阅链接', 'Subscription URL'], ['粘贴配置', 'Paste configuration'], ['本地文件', 'Local file'], ['抓取并预览', 'Fetch and preview'], ['配置内容', 'Configuration content'],
    ['支持分享链接、Clash YAML 和 Base64。先预览识别结果，确认后才会添加节点。', 'Supports share links, Clash YAML and Base64. Preview the parsed results before confirming the import.'],
    ['解析并预览', 'Parse and preview'], ['Clash YAML / Base64 / 节点链接列表', 'Clash YAML / Base64 / node link list'], ['选择文件', 'Choose file'], ['UTF-8 · 最大 8 MiB', 'UTF-8 · maximum 8 MiB'],
    ['已保存的订阅源', 'Saved subscription sources'], ['正在加载订阅源...', 'Loading subscription sources…'], ['订阅生成', 'Subscription export'], ['客户端格式', 'Client format'],
    ['Clash / Mihomo（分组配置）', 'Clash / Mihomo (grouped configuration)'], ['sing-box（分组配置）', 'sing-box (grouped configuration)'], ['Base64（节点列表）', 'Base64 (node list)'],
    ['Clash / Mihomo 完整配置，按订阅来源或导入批次分组，保留自定义分组和自动测速组。', 'Complete Clash / Mihomo configuration grouped by subscription source or import batch, preserving custom groups and automatic latency groups.'],
    ['一键打包', 'Package export'], ['将包含节点', 'Included nodes'], ['生成分组', 'Generated groups'], ['sing-box 未转换', 'Not converted to sing-box'], ['分享链接未生成', 'Share links not generated'],
    ['打包时排除「已失效」节点', 'Exclude unavailable nodes from export'], ['附带 DNS 配置（fake-ip，新设备开箱即用）', 'Include DNS configuration (fake-ip for new devices)'],
    ['下载 Clash 配置', 'Download Clash configuration'], ['复制节点链接', 'Copy node links'], ['刷新预览', 'Refresh preview'], ['分组结构预览', 'Group structure preview'], ['访问密钥', 'Access keys'],
    ['订阅链接必须携带密钥才能访问', 'Subscription links require an access key'], ['每个密钥对应一条订阅链接，可直接导入客户端。订阅链接包含节点凭据，请仅分享给信任的设备。', 'Each key provides a subscription URL for clients. Links contain node credentials; share only with trusted devices.'],
    ['生成新密钥', 'Generate key'], ['导入效果说明', 'Client import guide'], ['节点选择', 'Node selection'], ['总入口，可选择订阅来源、导入批次或自定义分组', 'Main entry for selecting a source, import batch or custom group'],
    ['自动选择', 'Automatic selection'], ['全部节点按测速自动切换到最快节点', 'Automatically selects the fastest node by latency'], ['导入批次 · Auto', 'Import batch · Auto'],
    ['同一来源或批次的节点自动测速（每 5 分钟）', 'Automatically measures nodes in the same source or batch every 5 minutes'], ['订阅来源', 'Subscription source'],
    ['各订阅来源和导入批次分别保留手动选择分组', 'Preserves manual selection groups for each source and import batch'], ['漏网之鱼', 'Fallback'], ['未匹配规则的流量兜底入口', 'Fallback route for traffic not matched by other rules'],
    ['局域网直连', 'Direct LAN access'], ['内网 IP 段与 localhost 自动 DIRECT', 'Private IP ranges and localhost use DIRECT'], ['运行与调度', 'Runtime and scheduling'], ['数据与备份', 'Data and backups'], ['用户与审批', 'Users and approvals'],
    ['当前部署已暂停订阅抓取、订阅同步和 Clash 远程调用。原有源记录与设置会保留，备份、导出和 TCP 测活可继续使用。', 'Deployment policy pauses subscription fetching, synchronization and remote Clash calls. Existing sources and settings are retained; backups, exports and TCP probes remain available.'],
    ['D1 应用用量', 'D1 application usage'], ['等待用量数据', 'Waiting for usage data'], ['行读取', 'Rows read'], ['暂不可用', 'Unavailable'], ['行写入', 'Rows written'], ['今日巡检预算', 'Daily probe budget'],
    ['预算保护恢复', 'Budget protection resumes'], ['恢复倒计时', 'Resume countdown'], ['当前未暂停', 'Not paused'], ['正在读取应用预算状态。', 'Loading application budget status.'],
    ['这是本应用可观察到的 D1 行读写与应用软预算比例，不代表 Cloudflare 账号实际总量；其他应用或控制台操作可能不在此处统计。观测计数每天北京时间 08:00 换日清零；因预算保护而暂停的后台任务会在 08:01 后恢复。', 'These are observed D1 row operations and application soft-budget percentages, not total Cloudflare account usage. Other apps and console actions may be excluded. Counters reset daily at 08:00 Beijing time; budget-paused tasks resume after 08:01.'],
    ['后台任务状态', 'Background tasks'], ['测活运行情况', 'Probe execution'], ['最近执行阶段', 'Latest phase'], ['下次测活调度', 'Next probe schedule'], ['最近异常', 'Latest issue'], ['异常发生时间', 'Issue time'],
    ['这里显示最近一次读取的云端状态。关闭页面不会停止任务；任务按部署策略和各自设置执行，暂停的远程调用会被跳过。', 'This is the last retrieved cloud state. Closing the page does not stop tasks. Tasks follow deployment policy and their settings; paused remote calls are skipped.'],
    ['定时测活', 'Scheduled probes'], ['检查间隔', 'Check interval'], ['关闭', 'Off'], ['每 1 分钟', 'Every minute'], ['每 5 分钟', 'Every 5 minutes'], ['每 10 分钟', 'Every 10 minutes'],
    ['每 15 分钟', 'Every 15 minutes'], ['每 30 分钟', 'Every 30 minutes'], ['每 60 分钟', 'Every 60 minutes'], ['单节点超时', 'Per-node timeout'], ['2 秒', '2 seconds'], ['3 秒（推荐）', '3 seconds (recommended)'], ['5 秒', '5 seconds'],
    ['自动禁用', 'Automatic disabling'], ['连续失效 3 次', '3 consecutive failures'], ['连续失效 5 次', '5 consecutive failures'], ['连续失效 10 次', '10 consecutive failures'],
    ['备份和测活在 Cloudflare 云端执行。远程同步遵守部署策略；自动测活间隔会根据节点数量延长，以减少免费额度消耗。', 'Backups and probes run in Cloudflare. Remote synchronization follows deployment policy. Automatic probe intervals increase with node count to reduce free-tier usage.'],
    ['测活检查公网节点的 TCP 端口连通性，并记录连接延迟。Hysteria、Hysteria2、TUIC 使用 UDP，会跳过检测；本机、内网及受平台限制的端点也会跳过，跳过不会计为失效。开启自动禁用后，连续失效达到次数的节点会被移出订阅，可手动重新启用。', 'Probes check public TCP port reachability and connection latency. UDP protocols Hysteria, Hysteria2 and TUIC are skipped, as are local, private and platform-restricted endpoints. Skips are not failures. Automatic disabling removes nodes after the configured consecutive failures; they can be enabled manually.'],
    ['保存设置', 'Save settings'], ['重新读取', 'Reload'], ['Clash 真实延迟同步', 'Clash client latency synchronization'], ['填入可从公网访问的 Clash HTTPS 接口，并设置访问密钥。云端无法连接本机或内网接口。', 'Enter a publicly reachable Clash HTTPS endpoint and its access key. The cloud cannot access local or private endpoints.'],
    ['自动同步', 'Automatic synchronization'], ['关闭（手动）', 'Off (manual)'], ['保存', 'Save'], ['立即同步延迟', 'Synchronize latency now'], ['数据', 'Data'], ['节点', 'Nodes'], ['订阅源', 'Sources'], ['密钥', 'Keys'], ['存储', 'Storage'],
    ['导出备份', 'Export backup'], ['恢复备份', 'Restore backup'], ['管理自动备份', 'Manage automatic backups'], ['每日自动备份（保留最近 7 份）', 'Daily automatic backups (last 7 retained)'], ['订阅自动同步', 'Automatic source synchronization'],
    ['每 1 小时', 'Every hour'], ['每 6 小时', 'Every 6 hours'], ['每 12 小时', 'Every 12 hours'], ['到期后排队增量同步，每分钟处理一个订阅源', 'Queues incremental synchronization when due; processes one source per minute'],
    ['节点维护', 'Node maintenance'], ['清空会移除全部节点，不受当前筛选限制。建议先导出备份。', 'Clearing removes every node regardless of filters. Export a backup first.'], ['清空全部节点数据', 'Clear all node data'],
    ['用户管理', 'User management'], ['普通用户', 'User'], ['管理员', 'Administrator'], ['创建用户', 'Create user'],
    ['普通用户可自行注册，订阅权限须单独审核。修改用户密码后，该用户已有登录会话将全部失效。云端面板必须保留至少一个管理员。', 'Users can register, but subscription access requires approval. Changing a password revokes all existing sessions for that user. At least one administrator must remain.'],
    ['账户安全', 'Account security'], ['等待加载安全状态', 'Waiting for security status'], ['撤销账号会话', 'Revoke account sessions'], ['选择其它账号', 'Choose another account'], ['撤销会话', 'Revoke sessions'], ['订阅申请', 'Subscription requests'], ['关于', 'About'],
    ['WZ PROXY · 订阅管家 —— Cloudflare Worker 订阅管理工具。节点、订阅与密钥保存在 Cloudflare D1，请勿将订阅密钥泄露给不信任的人。', 'WZ PROXY subscription manager for Cloudflare Workers. Nodes, subscriptions and keys are stored in Cloudflare D1. Keep subscription keys private.'],
    ['确认操作', 'Confirm action'], ['确定要执行该操作吗？', 'Proceed with this action?'], ['取消', 'Cancel'], ['确定', 'Confirm'], ['本人账户安全', 'My account security'],
    ['修改密码或退出所有会话后，所有设备都需要重新登录。会话最长有效期为 7 天。', 'Changing your password or revoking all sessions signs out every device. Sessions last at most 7 days.'], ['当前密码', 'Current password'], ['新密码', 'New password'], ['确认新密码', 'Confirm new password'], ['修改密码并退出', 'Change password and sign out'],
    ['发现异常登录时，可立即使当前账号的所有登录会话失效。', 'If you suspect unauthorized access, revoke all sessions for this account immediately.'], ['退出所有会话', 'Sign out all sessions'],
    ['订阅管家 · 自托管节点订阅中心', 'Subscription manager · Self-hosted node subscriptions'], ['导入节点并自动去重分组', 'Import nodes with automatic deduplication and grouping'], ['定时测活监控，失效节点自动剔除', 'Scheduled probes with automatic removal of unavailable nodes'],
    ['密钥订阅分发，Clash / sing-box / v2ray 全支持', 'Key-protected subscriptions for Clash / sing-box / v2ray'], ['登录保护，凭密钥分发订阅', 'Protected login and key-based subscription access'], ['WZ PROXY · 让每一份订阅井井有条', 'WZ PROXY · Keep every subscription organized'],
    ['欢迎回来', 'Welcome back'], ['本面板已开启访问保护，请登录后继续', 'This panel is protected. Sign in to continue.'], ['登录', 'Sign in'], ['注册', 'Register'], ['初始化令牌', 'Setup token'], ['用户名', 'Username'], ['访问密码', 'Password'], ['确认密码', 'Confirm password'], ['解锁面板', 'Unlock panel'],
    ['忘记密码请联系站点管理员重置；重置后所有旧会话都会失效。', 'Forgot your password? Ask the site administrator to reset it. A reset revokes all old sessions.'], ['注册后可申请订阅，管理员审核通过后即可获取个人订阅链接。', 'After registering, request a subscription. Approval provides a personal subscription link.'],
    ['节点详情', 'Node details'], ['快速信息', 'Quick facts'], ['保存分组', 'Save group'], ['置顶', 'Pin'], ['复制参数 JSON', 'Copy parameters as JSON'], ['复制分享链接', 'Copy share link'], ['导入预览', 'Import preview'], ['确认导入', 'Confirm import'], ['自动备份管理', 'Automatic backups'],
    ['每日自动备份保留最近 7 份；可在此下载或手动清理。', 'The last 7 daily backups are retained. Download or delete them here.'],
    ['名称、地址、地区或分组', 'Name, address, region or group'], ['视图名称', 'View name'], ['输入名称', 'Enter a name'], ['清除选择', 'Clear selection'], ['主导航', 'Main navigation'], ['筛选节点', 'Filter nodes'], ['检测状态', 'Probe status'],
    ['当前结果的选择与批量操作', 'Selection and batch actions for current results'], ['筛选后的节点列表', 'Filtered node list'], ['删除筛选视图', 'Delete saved view'], ['选择筛选视图', 'Choose a saved view'], ['全选当前筛选结果', 'Select all current filtered results'],
    ['自定义分组名称', 'Custom group name'], ['自定义分组（留空按来源或批次分组）', 'Custom group (leave blank for source or batch grouping)'], ['导入批次或分组名称', 'Import batch or group name'], ['批次名称（可选，留空自动生成）', 'Batch name (optional; generated when blank)'],
    ['访问密钥备注（可选）', 'Access-key note (optional)'], ['密钥备注（可选，例如：我的手机）', 'Key note (optional, e.g. my phone)'], ['刷新运行状态', 'Refresh runtime status'], ['刷新订阅状态', 'Refresh subscription status'], ['退出登录', 'Sign out'],
    ['界面语言', 'Interface language'], ['语言', 'Language'], ['语言偏好保存在当前浏览器。', 'Language preference is saved in this browser.'],
    ['定时测活状态', 'Scheduled probe status'], ['当前登录用户', 'Signed-in user'], ['切换亮色 / 暗色主题', 'Switch light / dark theme'], ['切换亮色或暗色主题', 'Switch light or dark theme'],
    ['填写订阅用途或需要补充的信息', 'Describe your subscription use or provide additional information'], ['查看全部节点', 'View all nodes'], ['查看存活节点', 'View alive nodes'], ['查看失效节点', 'View unavailable nodes'],
    ['查看未检测节点', 'View untested nodes'], ['查看地区分布', 'View regional distribution'], ['管理订阅密钥', 'Manage subscription keys'], ['保存的筛选视图', 'Saved filtered views'], ['置顶所选节点', 'Pin selected nodes'],
    ['导入来源', 'Import source'], ['订阅源备注名', 'Subscription source note'], ['备注名（可选）', 'Note (optional)'], ['在这里粘贴配置；多个分享链接请每行一个。', 'Paste configuration here; put each share link on a separate line.'],
    ['清空粘贴内容', 'Clear pasted content'], ['本地配置文件', 'Local configuration file'], ['刷新订阅源列表', 'Refresh subscription sources'], ['设置分类', 'Settings category'], ['Clash 接口地址', 'Clash API URL'],
    ['Clash 访问密钥', 'Clash access key'], ['secret（没有可留空）', 'secret (leave blank if none)'], ['新用户名', 'New username'], ['用户名（≥2 位，字母/数字/下划线/中划线）', 'Username (at least 2 letters, digits, underscores or hyphens)'],
    ['新用户密码', 'New user password'], ['密码（至少 12 位）', 'Password (at least 12 characters)'], ['新用户角色', 'New user role'], ['刷新安全状态', 'Refresh security status'], ['刷新订阅申请', 'Refresh subscription requests'],
    ['登录或注册', 'Sign in or register'], ['请输入访问密码', 'Enter your password'], ['显示密码', 'Show password'], ['再次输入密码', 'Enter your password again'],
    ['请输入用户名', 'Enter a username'], ['请输入密码', 'Enter a password'], ['密码需为 12 至 256 位', 'Password must contain 12 to 256 characters'], ['两次输入的密码不一致', 'Passwords do not match'],
    ['正在验证…', 'Verifying…'], ['复制失败，请检查浏览器剪贴板权限后重试', 'Copy failed. Check clipboard permissions and retry.'], ['已复制到剪贴板', 'Copied to clipboard'], ['已复制', 'Copied'],
    ['当前部署已暂停远程抓取，请选择本地文件或粘贴订阅正文。', 'Remote fetching is paused. Choose a local file or paste subscription content.'], ['该节点类型不支持分享链接', 'This node type does not support share links'],
    ['分组已保存', 'Group saved'], ['已置顶，该节点在分组内排最前', 'Pinned; this node appears first in its group'], ['已取消置顶', 'Unpinned'], ['已重命名并重新识别国家', 'Renamed and region detected again'],
    ['已重新启用，节点回到订阅中', 'Enabled; the node is included in subscriptions again'], ['已禁用，节点不再进入订阅', 'Disabled; the node is excluded from subscriptions'], ['节点已删除', 'Node deleted'],
    ['删除节点', 'Delete node'], ['删除', 'Delete'], ['批量测活预览', 'Batch probe preview'], ['加入测活队列', 'Queue probes'], ['删除所选节点', 'Delete selected nodes'], ['全部删除', 'Delete all'],
    ['将删除节点库中的全部节点（订阅源与密钥保留）。确定继续吗？', 'Delete every node in the inventory? Subscription sources and keys will be retained.'],
    ['当前没有节点', 'There are no nodes'], ['当前列表没有节点', 'There are no nodes in the current list'], ['请输入订阅链接', 'Enter a subscription URL'], ['抓取中…', 'Fetching…'],
    ['暂时无法读取进度，云端任务继续执行', 'Progress is temporarily unavailable; the cloud task continues'], ['测活任务已开始，正在检测节点…', 'Probe task started; checking nodes…'],
    ['仅展示新增、重复及解析跳过；当前 API 不提供更名或删除差异。确认后会保留现有节点。', 'Shows additions, duplicates and parse skips only. The API does not provide rename or removal differences. Existing nodes are retained.'],
    ['跳过项详情', 'Skipped items'], ['错误详情最多返回 50 项，实际跳过数量可能更多。请修正上方格式问题后重新预览。', 'At most 50 error details are returned; more items may have been skipped. Correct the formatting issues and preview again.'],
    ['未能解析出节点', 'No nodes could be parsed'], ['请确认粘贴的是配置正文或节点链接列表，而不是订阅 URL；修正内容后可重新预览。', 'Paste configuration content or a node-link list rather than a subscription URL, then preview again.'],
    ['导入中...', 'Importing…'], ['未能确认导入结果', 'Import result could not be confirmed'], ['预览内容仍保留。请先刷新节点核对，再重试；已有指纹重复会跳过。', 'The preview is retained. Refresh nodes to check the result before retrying; existing fingerprints will be skipped.'],
    ['请先粘贴节点内容', 'Paste node content first'], ['解析中…', 'Parsing…'], ['读取中…', 'Reading…'], ['示例节点已存在', 'Sample nodes already exist'], ['订阅源已更新', 'Subscription source updated'], ['同步中...', 'Synchronizing…'],
    ['删除订阅源', 'Delete subscription source'], ['订阅源已删除', 'Subscription source deleted'], ['生成中…', 'Generating…'], ['没有可导出的节点', 'No nodes to export'], ['同步中…', 'Synchronizing…'],
    ['打包时将排除失效节点', 'Unavailable nodes will be excluded from exports'], ['打包时包含全部节点', 'Exports will include all nodes'], ['生成的配置将附带 DNS（fake-ip）设置', 'Exported configurations will include DNS (fake-ip) settings'],
    ['生成的配置不再附带 DNS 设置', 'Exported configurations will no longer include DNS settings'], ['✅ Clash API 配置已保存', '✅ Clash API settings saved'], ['删除备份', 'Delete backup'], ['备份已删除', 'Backup deleted'],
    ['删除密钥', 'Delete key'], ['密钥已删除', 'Key deleted'], ['新密钥已生成，订阅链接立即可用', 'New key generated; the subscription URL is ready'], ['重置密码', 'Reset password'], ['重置中...', 'Resetting…'],
    ['用户管理', 'User management'], ['删除用户', 'Delete user'], ['创建中…', 'Creating…'], ['生成中...', 'Generating…'], ['保存中…', 'Saving…'], ['删除中...', 'Deleting…'], ['设置已保存，定时任务已按新配置运行', 'Settings saved; scheduled tasks use the new configuration'],
    ['节点概况', 'Node overview'], ['地址', 'Address'], ['来源类型', 'Source type'], ['自定义分组', 'Custom group'], ['未知', 'Unknown'], ['未设置', 'Not set'], ['来源未提供或已脱敏', 'Source unavailable or anonymized'],
    ['粘贴导入', 'Pasted import'], ['手动添加', 'Manually added'], ['链接导入', 'URL import'], ['备份恢复', 'Restored backup'], ['示例', 'Sample'], ['近期 TCP 健康记录', 'Recent TCP health observations'],
    ['暂无有效测活历史，运行测活后可查看曲线。', 'No valid probe history. Run probes to view the chart.'], ['延迟未提供', 'Latency unavailable'], ['失败', 'Failed'], ['查看每次测活的时间与延迟', 'View each probe time and latency'],
    ['单节点导出预览', 'Single-node export preview'], ['分享链接包含连接凭证，请勿泄露。', 'The share link contains connection credentials. Keep it private.'], ['此节点当前没有可用分享链接；可使用订阅导出。', 'No share link is available for this node. Use subscription export instead.'],
    ['显示或隐藏分享链接', 'Show or hide share link'], ['包含凭证的分享链接', 'Share link containing credentials'], ['分享链接已复制；包含连接凭证，请勿粘贴到不可信位置。', 'Share link copied. It contains credentials; paste it only in trusted locations.'],
    ['复制未完成。请展开链接手动复制，或检查浏览器剪贴板权限。', 'Copy did not complete. Expand the link and copy manually, or check clipboard permissions.'], ['查看原始连接参数（可能含凭证）', 'View original connection parameters (may contain credentials)'],
    ['结构无法序列化，请刷新节点详情重试。', 'Parameters could not be serialized. Refresh node details and retry.'], ['正在读取节点…', 'Loading nodes…'], ['无法读取节点', 'Unable to load nodes'], ['筛选条件已保留，请重试。', 'Your filters are retained. Try again.'],
    ['重新加载', 'Retry loading'], ['没有符合筛选条件的节点', 'No nodes match these filters'], ['清除筛选可返回完整列表。', 'Clear filters to return to the full list.'], ['可以导入节点或载入示例', 'Import nodes or load samples'], ['暂无节点', 'No nodes'],
  ];
  const catalog = Object.freeze(Object.fromEntries(pairs));
  const textRecords = new WeakMap();
  const attributeRecords = new WeakMap();
  const captured = new Set();
  const permittedAttributes = ['aria-label', 'aria-description', 'title', 'placeholder', 'alt'];
  const language = value => value || window.SubHubI18n?.getLang?.() || 'zh-CN';
  const templates = Object.freeze({
    summary: ['{total} 个节点 · {alive} 存活 · {dead} 失效 · {unknown} 未检测', '{total} nodes · {alive} alive · {dead} unavailable · {unknown} untested'],
    selected: ['已选 {count} 个节点', '{count} nodes selected'],
    results: ['当前结果 {count} 个', '{count} current results'],
    more: ['显示更多（已显示 {shown} / {total}）', 'Show more ({shown} / {total} shown)'],
    healthHistory: ['最近 {count} 条有效记录，{alive} 次存活；跳过项不计失败，不代表长期可用率或代理网速。', 'Latest {count} valid observations, {alive} successful; skips are not failures. This is not long-term availability or proxy throughput.'],
    aliveRate: ['存活 · {rate}%', 'Alive · {rate}%'],
    checking: ['{count} 检测中', '{count} being probed'],
    disabled: ['{count} 已禁用', '{count} disabled'],
    deleted: ['已删除 {count} 个节点', 'Deleted {count} nodes'],
    imported: ['已导入 {count} 个节点', 'Imported {count} nodes'],
    probeComplete: ['测活完成：{alive} 存活 / {dead} 失效 / {skipped} 跳过', 'Probes complete: {alive} alive / {dead} unavailable / {skipped} skipped'],
    quality: ['质量：{score} · {grade}。{reasons}', 'Quality: {score} · {grade}. {reasons}'],
  });

  function format(key, parameters = {}, selectedLanguage) {
    if (!Object.hasOwn(templates, key)) return String(key ?? '');
    const template = templates[key][language(selectedLanguage) === 'en' ? 1 : 0];
    return template.replace(/\{([a-zA-Z]+)\}/g, (match, name) => Object.hasOwn(parameters, name) &&
      (typeof parameters[name] === 'string' || typeof parameters[name] === 'number' && Number.isFinite(parameters[name])) ? String(parameters[name]) : match);
  }

  function text(value, selectedLanguage) {
    return language(selectedLanguage) === 'en' && typeof value === 'string' && Object.hasOwn(catalog, value) ? catalog[value] : value;
  }

  function capture(root) {
    if (!root) return;
    const nodes = [root, ...Array.from(root.querySelectorAll?.('*') || [])];
    for (const node of nodes) {
      if (node.nodeType === 3 || ['SCRIPT', 'STYLE', 'TEXTAREA', 'PRE', 'CODE'].includes(node.tagName)) continue;
      for (const child of Array.from(node.childNodes || [])) {
        if (child.nodeType !== 3 || textRecords.has(child)) continue;
        const trimmed = child.nodeValue?.trim();
        if (!trimmed || !Object.hasOwn(catalog, trimmed)) continue;
        textRecords.set(child, { original: child.nodeValue, label: trimmed }); captured.add(child);
      }
      for (const attribute of permittedAttributes) {
        const original = node.getAttribute?.(attribute);
        if (!original || !Object.hasOwn(catalog, original)) continue;
        let records = attributeRecords.get(node);
        if (!records) { records = new Map(); attributeRecords.set(node, records); captured.add(node); }
        if (!records.has(attribute)) records.set(attribute, original);
      }
    }
  }

  function apply(root, selectedLanguage) {
    for (const node of captured) {
      if (node.isConnected === false) { captured.delete(node); continue; }
      if (root && root !== node && typeof root.contains === 'function' && !root.contains(node)) continue;
      const record = textRecords.get(node);
      if (record) {
        const translated = text(record.label, selectedLanguage);
        const expected = record.original.replace(record.label, catalog[record.label]);
        if (node.nodeValue === record.original || node.nodeValue === expected) node.nodeValue = record.original.replace(record.label, translated);
      }
      for (const [attribute, original] of attributeRecords.get(node) || []) {
        const current = node.getAttribute?.(attribute);
        if (current === original || current === catalog[original]) node.setAttribute(attribute, text(original, selectedLanguage));
      }
    }
  }

  function qualityReason(reason, selectedLanguage) {
    if (language(selectedLanguage) !== 'en' || typeof reason !== 'string') return reason;
    const exact = {
      '暂无有效测活数据，请测活后再评估': 'No valid probe evidence. Probe this node before rating it.',
      '近期 TCP 测活表现良好，无扣分项': 'Recent TCP probes look good; no deductions.',
      '最近一次测活失败（−55）': 'Latest probe failed (−55)',
      '当前可用状态尚未确认（−10）': 'Current availability is unconfirmed (−10)',
      '缺少有效 TCP 延迟（−15）': 'Valid TCP latency is missing (−15)',
      '缺少可信测活时间（−10）': 'A trustworthy probe time is missing (−10)',
    };
    if (Object.hasOwn(exact, reason)) return exact[reason];
    const templates = [
      [/^TCP 延迟超过 (200|500|1000|3000) ms（−(5|15|25|35)）$/, (limit, points) => `TCP latency exceeds ${limit} ms (−${points})`],
      [/^有效历史仅 ([0-2]) 次，稳定性证据不足（−10）$/, count => `Only ${count} valid historical probes; insufficient stability evidence (−10)`],
      [/^最近 (\d{1,2}) 次测活有 (\d{1,2}) 次失败（−(\d{1,2})）$/, (count, failures, points) => `${failures} failures in the latest ${count} probes (−${points})`],
      [/^连续失败 (\d+(?:\.\d+)?(?:e\+?\d+)?) 次（−(\d{1,2})）$/, (count, points) => `${count} consecutive failures (−${points})`],
      [/^测活数据已超过 (7 天|3 天|24 小时)（−(5|15|25)）$/, (age, points) => `Probe evidence is older than ${{ '7 天': '7 days', '3 天': '3 days', '24 小时': '24 hours' }[age]} (−${points})`],
    ];
    for (const [pattern, format] of templates) {
      const match = pattern.exec(reason);
      if (match) return format(...match.slice(1));
    }
    return reason;
  }

  function translateQuality(result, selectedLanguage) {
    if (!result || typeof result !== 'object') return result;
    return { ...result, label: text(result.label, selectedLanguage),
      reasons: Array.isArray(result.reasons) ? result.reasons.map(reason => qualityReason(reason, selectedLanguage)) : [],
      deductions: Array.isArray(result.deductions) ? result.deductions.map(item => ({ ...item, reason: qualityReason(item.reason, selectedLanguage) })) : [] };
  }

  window.SubHubBusinessCopy = Object.freeze({ catalog, text, format, templates, capture, apply, qualityReason, translateQuality });
  capture(document);
})();
