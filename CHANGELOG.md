# Changelog

## 1.7.0

- 两台 Windows 电脑首次连接经主机批准后，可选择记住设备，支持自动重连、逐台关闭与撤销。修复系统时钟有偏差时误报认证过期的问题。
- 支持文件夹拖放、上传时间、可选哈希摘要与桌面悬停预览。
- 共享文字历史可按来源设备查看、复制、清空与折叠。优化设置页、业务弹窗和动效，修正 iPhone 浏览器的设备识别。

## 1.7.0-preview.5（开发预览）

- 修复两台电脑系统时钟有偏差时，手动连接和自动重连误报认证过期的问题。主机仍检查挑战有效期、单次使用和会话权限。
- 浏览器申请连接时按主机提供的时长显示倒计时，兼容旧版主机。

## 1.7.0-preview.4（开发预览）

- 桌面端并排显示共享文字和本机草稿。仅共享历史可折叠，刷新后保留偏好，收起时仍可收发文字。
- 优化共享历史、配对详情和弹窗动效，减少大批量文件的动画开销，适配系统“减少动态效果”设置。

## 1.7.0-preview.3（开发预览）

- 每台桌面客户端首次启动生成独立 Ed25519 设备身份；私钥仅保存在本机，Windows 上由当前用户的 DPAPI 加密，发现广播不新增密钥、配对码、token、文件名或路径。
- 主机首次批准电脑连接时可选“记住此设备”；主机和客户端分别保存公钥、指纹、显示名、配对时间与最近连接时间，设置页可全局或逐台关闭自动连接、重命名或忘记设备。
- 自动连接使用 30 秒有效的一次性随机挑战、双方 Ed25519 签名和临时 X25519 ECDH；会话密钥经 HKDF-SHA256 派生，1 小时短期 token 通过 AES-256-GCM 加密返回。
- 未匹配、自动连接已关闭、撤销或更换密钥的设备不会自动通过；忘记设备后本机发给该设备的短期 token 立即失效。未知版本或未升级主机自动回退到原有“请求主机允许”流程。
- “附近电脑”会在专用网络内后台尝试已匹配设备的自动认证，完成后显示“已自动连接”；主机切到 Public 时停止发现、Hub 与自动连接，切回 Private 后重新建立。浏览器免安装路径、明文 LAN 提示和主机显式批准继续保留。
- Node Hub 与 Rust Hub 同步实现身份、挑战、自动连接和信任管理协议，并通过同一套跨端合约测试覆盖防重放、错误签名、关闭/恢复自动连接与撤销旧 token。
- 设置页在中继/局域网视图切换时保持挂载与本地状态；iPhone/iPad UA 先于 Mac 匹配，修复浏览器误显示“Mac 电脑”。
- 业务确认/输入弹窗统一复用应用内弹窗视觉壳，替换原生 `confirm/prompt`，不再暴露 `tauri.localhost` 或出现 WebView2 原生弹框。
- 文字同步新增按设备分组的共享历史：按 SHA-256 去重，最多 50 条/4 MiB，Hub 本地持久化，支持查看、复制、清空与来源设备展示；旧 `/api/clipboard` 协议保持兼容。
- 文件栏支持桌面端悬浮预览完整元数据/哈希；内联哈希改为紧凑展示；“发给手机”并入文件操作栏，不再跳出独立栏；中继与网页端确认连接界面压缩为克制的工作台样式。
- 浏览器支持直接拖拽文件夹，保留完整路径与目录校验；文件夹上限提升至 2,000 个文件（总大小仍 100 GiB），读取大目录时分批让出事件循环并显示已发现数量。
- 新增 portable 数据隔离骨架、自动更新/回滚边界文档与 Android 接入预研；现有 Windows x64 NSIS 构建保持不变。

## 1.7.0-preview.2（开发预览）

- 文件列表显示 Hub 接收完成时的上传时间（本地时间，精确到秒）；顶层文件直接显示，文件夹组行只显示该组最新完成文件的时间，展开后的成员行不重复显示。
- SHA-256 摘要改为默认隐藏，可在“设置 → 文件列表”开启；开启后仍显示前 10 位摘要，并在悬停时提供完整哈希。偏好按浏览器/客户端本地保存。

## 1.7.0-preview.1（开发预览）

- 支持在文件列表选择文件夹，确认文件数和总大小后逐文件上传。每次最多 100 个文件、100 GiB，保留根目录和子目录，不含空目录。
- 同一次上传的文件可整组选择。桌面端保存时恢复目录，浏览器下载所选时生成带目录结构的 ZIP。单行下载仍取原文件。
- 文件列表中的文件夹默认收起，名称与整组选择分开操作；只选择一个文件夹时，ZIP 使用原文件夹名。
- 本机保存同名文件时核对大小和 SHA-256，内容不同则自动编号，保留原文件。

- 浏览器端可将剪贴板文字读入草稿，点击“发送”后才共享。局域网 HTTP 页面若无法直接读取，会聚焦输入框，方便使用系统粘贴。
- 收到的文字可点击“复制到剪贴板”。不支持直接写入的浏览器会尝试兼容复制，失败时选中文字方便手动复制。
- 共享文字和本机草稿可分别清空。读取文字时按光标插入或替换选区，合并超过 256 KiB 时保留原草稿；支持 Ctrl+Enter 或 ⌘+Enter 发送。
- 修复重连时自动打开已关闭的文字同步、迟到的响应覆盖新内容，以及电脑手动发送或清空后被旧剪贴板内容覆盖的问题。
- 浏览器切到后台时暂停文字查询，回到前台后刷新共享文字，同一连接的草稿保留。刷新失败可以重新读取。
- 修复主机返回响应头后正文停传导致操作一直等待的问题。发送、清空或切换同步时若未收到完整回执，会重新查询共享状态，不自动重发操作。
- 电脑端在文件列表勾选文件后，可按收件编号向指定的已配对浏览器发送提醒。
- 手机保持页面打开，点一次即可下载原文件；多个文件仍打包为一个 ZIP。不会自动下载，也不提供后台推送。
- 收件提醒不会复制文件或改变原共享列表的权限；未处理的提醒 15 分钟后过期，主机重启或重新生成配对码会清空提醒。

## 1.6.2

- 浏览器多选时，一次点击即可将所选文件打包下载为一个 ZIP（含 iPhone Safari）；单选仍下载原文件。
- 多选操作复用文件区工具栏，取消选择后恢复上传与文件夹操作。
- Windows 客户端连接附近电脑后，接收文件经原生保存确认写入本机配置的下载目录，校验大小与 SHA-256，不覆盖同名文件。
- 安装器严格检查本程序的专用/域入站规则，并减少防火墙规则较多时的检查开销。
- 拆分前端业务与 Node/Rust Hub 模块，加入共享协议测试并对齐连接申请、续传偏移响应。
- README 增加项目 Logo、稳定版下载与系统要求，并优先说明局域网连接方式。

## 1.6.2-preview.3 - Draft Preview (2026-11-28)

安装器防火墙 N+1 查询修复版本；应用功能、协议、加密、大小限制、TTL、Public/Private 门禁不变。

- 修复 `.2` 安装器在规则较多的机器上静默升级后长时间不退出、留下两个 PowerShell `-Mode check` 子进程的问题
- `Test-ProgramAllowRules` 改为一次 `Get-NetFirewallApplicationFilter -Program $resolvedExe`，只解析关联规则，不再枚举全部规则并逐条查 Program
- 严格条件不变：该程序仅两条启用、入站、Allow、Domain/Private、精确路径/协议/端口；check/apply 共用
- `test:firewall` 增至 11 个场景：断言不调用全量 `Get-NetFirewallRule`、`-Program` 恰好一次、500 条无关规则 6 秒内退出
- 未运行安装器；安装退出/UAC/升级仍需人工复核
- `v1.6.2-preview.1` / `.2` 的 tag、Draft 与资产保持不变

## 1.6.2-preview.2 - Draft Preview (2026-11-27)

安装器防火墙修复版本；应用功能、协议、加密、大小限制、TTL、Public/Private 门禁不变。

- 安装器不再用 `netsh`/`findstr` 匹配路径和端口文本，安装前后调用嵌入脚本的严格 `-Mode check`
- 校验唯一、启用、入站 Allow、精确程序路径、TCP 42080/UDP 42081、仅 Domain,Private
- 该程序只允许两条启用入站 Allow 规则；旧 Any/Public、禁用、重复、错误协议/端口、额外旧规则会触发修复
- 写入后同一严格校验；失败分支不显示“专用 + 域”成功
- `test:firewall` 改为 10 个 mock 规则场景，不读取/写入真实防火墙、不执行 apply
- 未运行安装器；安装器/UAC/升级、真机、Safari、完整传输、Public 计时仍待验收
- `v1.6.2-preview.1` 的 tag、Draft 与资产保持不变

## 1.6.2-preview.1 - Draft Preview（构建 2026-11-21；验收更新 2026-11-27）

架构维护 Preview，不新增产品功能、不做视觉改版。

- Relay 前端分层：`features/relay/`（relayApi/crypto/types/service/controller/两面板），`RelayTransfer` 604 → 110；新增 9 个服务测试
- Rust Hub 拆分：`hub/{mod,auth,connect,clipboard,uploads,files,events}`，HTTP 行为不变
- Node Hub 拆分：`server/hub.mjs` 1281 → 61 行入口，业务进入 `server/hub/`
- 新增 `npm run test:contract`：同一套断言验证 Node/Rust Hub（info/401/Host/Origin/主机批准/过期/重复决定/pending/上传 409 offset/续传/SHA-256/Range/剪贴板/SSE）
- 修复双端差异：Rust connect 创建 200 → 201；Rust 409 补 `offset` 字段
- Rust 端口冲突测试改用临时端口，运行中的 FileBridge UDP 42081 不再干扰
- 人工验收（2026-11-27，宿主机+Windows 虚拟机，同版本）：Private 发现/显式批准/连接、Public 门禁、切回 Private 后新请求与连接通过；真实双物理机、本包 Safari/实际文件传输/安装器仍待验收（见 `docs/ACCEPTANCE-1.6.2-preview.1.md`）
- 无协议、加密、大小限制、TTL、Public/Private 门禁变更；安装包未签名，真机验收见发布说明

## 1.6.1 - 2026-11-15

1.6.1 稳定版，基于通过验收的 1.6.1-preview.1 代码，仅做版本与发布文档变更。

- 修复二维码/分享链接错误选择 VirtualBox Host-Only 等虚拟网卡地址的问题（1.6.0 因此废弃）
- Rust Hub 只公布真实可用局域网接口：驱动描述 + 已知虚拟厂商 MAC 前缀识别，VirtualBox / TAP / Hyper-V / VMware / VPN / WSL / Docker / Wi-Fi Direct 不再出现
- 地址优先级：默认路由网卡优先（`GetBestInterface`）→ Windows `InterfaceMetric` → 地址；物理 Wi-Fi/Ethernet 切换、断网仅有局域网、只有虚拟网卡等情况均有覆盖
- Node Hub 新增 `server/lan-ips.mjs`，与 Rust 使用同一策略与同一共享夹具 `scripts/fixtures/lan-ips.json`
- 发现服务的定向广播不再向 VirtualBox Host-Only 等虚拟子网发送
- 前端 `pickPhoneHost/listPhoneHosts` 兜底，多地址时显示「其它可用地址」
- 保留 1.6.0 已完成的文字同步、Safari 分块续传、SHA-256/.part、断线提示、电脑互联、Public 门禁、安装器防火墙与图标
- 实机验证：VirtualBox Host-Only「以太网 4」保持 Up 时 `/api/info.ips` 只返回 WLAN `192.168.2.53`，二维码与手机连接正常
- Windows 10 21H2+ / Windows 11 x64；安装包未签名；跨网络中继仍为实验性；局域网连接为 HTTP 明文

## 1.6.1-preview.1 - Preview

修复 1.6.0 的发布阻断缺陷：局域网地址与二维码指向 VirtualBox Host-Only。

- `/api/info.ips` 改用真实局域网接口（驱动描述 + 已知虚拟厂商 MAC 前缀）生成，VirtualBox Host-Only / TAP / Hyper-V / VMware / VPN / WSL / Docker / Wi-Fi Direct 不再出现
- 地址排序：默认路由网卡优先（`GetBestInterface`），其次 Windows `InterfaceMetric`，最后按地址；不再按 `192.168/10/172` 前缀排序
- Rust Hub 不再使用未过滤的 `list_afinet_netifas()`；`get_info()` 直接返回已排序候选
- Node Hub 新增 `server/lan-ips.mjs`，与 Rust 使用同一策略与同一份共享夹具
- 前端新增 `pickPhoneHost()` / `listPhoneHosts()` 兜底：跳过回环/链路本地/多播，VirtualBox 默认网段 `192.168.56.0/24` 延后；多地址时在二维码下方列出「其它可用地址」
- 发现服务的定向广播只基于真实局域网接口，不再向 `192.168.56.0/24` 广播
- 新增 `npm run test:lan`（Node + 前端 14 项），Rust 新增 8 项地址选择/广播测试
- `v1.6.0` Draft 已标记「已废弃，请勿发布」，tag 与资产保留不动

## 1.6.0 - 2026-11-15

首个 1.6.0 稳定版，基于通过验收的 1.6.0-preview.5 代码，仅做版本与发布文档变更。

- 文字剪贴板同步：已批准连接内双向同步纯文本，默认开启、可随时关闭，只存内存；来源由服务端推导，断线/token 失效/关闭同步时清空
- Safari Fetch 分块上传与真实 offset 断点续传；SHA-256 校验与 `.part` 原子转正
- 远端断线提示与 SSE heartbeat；Public 网络暂停与自动恢复；单实例与端口占用恢复
- 附近电脑发现、主机显式批准与电脑互联
- 传输界面重做：上传/下载等高卡片、固定高度文件列表、窗口级拖放、圆形操作按钮
- 安装器内置防火墙配置：规则就绪时静默，缺失时才请求一次授权并以隐藏窗口执行
- 虚拟网卡修复：VirtualBox Host-Only 等不再被误判为真实局域网承载网络
- 新 Logo、favicon、Tauri 与 NSIS 图标
- Windows 10 21H2+ / Windows 11 x64；安装包未签名；跨网络中继仍为实验性
- 不修改 1.6.0-preview.1–preview.5 的 tag、Release 与资产

## 1.6.0-preview.5 - Preview

- 修复虚拟网卡误判：Windows 把 VirtualBox Host-Only 命名为「以太网 2」且不给它网络类型时，不再被当成局域网承载网络（现场导致真实 Private WLAN 被错误阻断）
- 网卡识别改为同时检查驱动描述（`GetAdaptersAddresses::Description`）与已知虚拟厂商 MAC 前缀，不再依赖本地化显示名
- 覆盖 VirtualBox、Hyper-V/vEthernet、VMware、TAP/OpenVPN、WireGuard、Tailscale、ZeroTier、WSL、Docker、Wi-Fi Direct 等虚拟适配器
- 移除「找不到物理网卡就回退到全部 private 接口」的逻辑：只有虚拟网卡或没有真实网络时保持阻断，并给出「没有可用的真实网络」说明
- 真实物理 Wi-Fi 为 Public 时仍阻断；虚拟 Public 不会阻断真实 Private WLAN
- 新增 7 项网络判定回归测试与 1 项网关状态测试，另加 `#[ignore]` 现场诊断测试
- 不改动 v1.5.6 稳定版与已发布的 Preview 资产

## 1.6.0-preview.4 - Preview

- 文字同步安全性：`source` 改由服务端按连接推导（loopback → 电脑，其余 → 手机），客户端无法伪造 desktop 来抑制主机写剪贴板；两端同步补断言
- 文字同步一致性：Node/Rust Hub 检查顺序统一为限流 → 未开启 → 超长 → 格式错误，并补齐 262143 / 262144 / 262145 字节边界、限流、鉴权、去重、清空、no-log 测试
- 文字同步面板：动作顺序改为 最新文本 → 复制 → 发送 → 从剪贴板读取 → 清空 → 关闭同步，低频动作收进分隔线下方的弱化行
- 修复所有按钮常驻 `scale(0.97)` 的样式回归（上一轮清理废弃 CSS 时误留选择器），触控目标恢复真实 44px
- token 失效或断线时立即清空文字并提示重新配对；连接切换时重置面板，不再继承上一连接的文本
- 桌面系统剪贴板超过 256 KiB 时在本地拒绝并提示，不再反复提交到服务端换回 413
- 新增 `npm run test:clipboard`（7 项纯函数测试）并接入 CI 与 release 流程
- 导航改为「传输方式 / 应用」两组：跨网络中继降为侧栏次要入口（带「实验」徽标），浏览器客户端与 ≤1000px 窄屏不再显示入口
- 进入跨网络中继页时显示实验性提示条与「返回局域网直传」
- 触屏选择热区提升到 44×44（复选框与圆形图标按钮），桌面视觉尺寸不变
- 上传已取消/失败时进度块标题分别显示「已取消」「上传失败」，不再一律显示「上传中」
- 统一 Node Hub 与 Rust Hub 的上传响应契约：`/api/upload` 与分块完成的 `201 Created`，分块未收完为 `200`；Rust 侧补断言
- `npm run test:offsets` 加入 CI，`release.yml` 在打包前补跑 offsets / hub / firewall 测试
- 文档补齐：`/api/upload/chunk*` 与 `/api/clipboard*` 端点、文字同步限流细节、状态码契约；ARCHITECTURE 更新到 1.6.0 接口树
- README 六张截图按新界面重拍；安装器防火墙段落改为「规则就绪时静默」的新行为
- 决策记录见 [docs/DECISIONS.md](docs/DECISIONS.md)

## 1.6.0-preview.3 - Preview

- 传输界面重做：上传/下载拆成两张等高卡片，速率读数 + 峰值 + 累计 + 底部速率折线，批量进度只显示「第 X/Y 个」
- 文件列表固定高度、行不再挤压；头部动作改为圆形图标；空列表提示写在列表内；删除文件与进度块带退场动画
- 文件可拖到窗口任意位置上传，拖放提示有编排进出场动画，`prefers-reduced-motion` 下保留静态提示
- 上传完成后进度块保留约 1.6 秒再收起；取消后可用圆形刷新按钮重新上传
- 配对详情默认折叠，复制/刷新配对码改为圆形图标；使用说明改为 6 步上手流程
- 安装器内置防火墙配置：规则已就绪时原生探测静默通过，缺失时才提权一次并以隐藏窗口执行，不再弹 PowerShell 窗口
- `npm run test:version` 增加界面版本标签校验；版本号 1.6.0-preview.3
- 不改动 v1.5.6 稳定版；跨网络中继仍为实验性

## 1.6.0-preview.2 - Preview

- Preview 发布：文字同步、900px 双列工作台、使用说明动效与焦点修复、空闲态调整
- 发布说明明确列出已知 UI 缺陷和尚未完成的真机/桌面验收项
- 不改变 v1.5.6 稳定版；preview.1 的 tag 和 Draft 保持原样

## 1.6.0-preview.1 - Preview

- 新增已批准连接内的纯文本剪贴板同步；默认关闭，仅主机本机可开启，内容仅存内存
- 手机端提供最新文本、复制、从剪贴板读取、手动输入/发送和清空回退；明确浏览器剪贴板权限限制
- Node Hub 与 Rust Hub 新增同协议 `/api/clipboard` 与 `/api/clipboard/enabled`，含 256 KiB 限制、鉴权、限流和哈希去重
- Windows 桌面端新增系统剪贴板读写，仅在同步开启、窗口聚焦、在线且非 Public 暂停时轮询
- 文本不进入发现广播、URL、普通日志或上传诊断；断线/关闭/Public 暂停清理客户端缓存

## 1.5.6 - 2026-11-07

- iPhone Safari 大文件上传与断点续传稳定版收尾；Fetch Blob、响应头后取消响应体、服务端真实 offset 和 SHA-256 校验保持
- 远端离线检测、5 秒级断联提示、SSE heartbeat、离线操作禁用和 Private 自动恢复
- Windows 单实例保护，以及 TCP/UDP 端口占用后的自动重试恢复
- 新 Filebridge-Lan Logo、白色底板 App Icon、favicon、Tauri/NSIS 图标和小尺寸适配
- 真实 Windows 主机 + Windows 虚拟机双机验收通过；不改变已验证的局域网发现、主机批准、Public 门禁和上传逻辑

## 1.5.6-preview.3 - Preview

- Windows 增加单实例保护；第二次启动聚焦已有窗口后退出，不再创建第二套 Hub/发现服务
- Hub/发现服务先绑定端口成功才记录运行；端口占用显示明确原因，释放后自动重试恢复
- 设置页“关于”改用新白色底板 App Icon，删除旧蓝底字母 F 样式
- 显式配置 NSIS `installerIcon`，修复 preview.2 安装器仍显示旧蓝色图标；重新核对 exe、快捷方式、开始菜单和安装器图标
- 上传、断点续传、局域网发现、主机批准和 Public 门禁行为不变

## 1.5.6-preview.2 - Preview

- 启用新的 Filebridge-Lan 标识：手写 F 与局域网信号弧，替换旧字母方块 F
- 黑色透明、白色透明与白色底板 App Icon 来自同一矢量母版；小尺寸 16/20/24px 单独加粗并简化信号弧
- favicon、Tauri 图标集、窗口/任务栏/开始菜单和 NSIS 安装器图标统一更新
- 上传、断点续传、局域网发现与 Public 门禁行为不变

## 1.5.6-preview.1 - Preview

- 修复主机停止服务后远端健康检查长时间挂起：2 秒硬超时、探测串行化、连续两次失败才离线
- Rust/Node Hub 新增每 5 秒 SSE heartbeat；客户端 10 秒无事件主动触发探测和离线
- 远端页面顶部新增主机不可用提示，保留离线缓存并禁用上传、下载、删除和批量操作
- Private 恢复后自动重新探测、刷新列表并解除禁用
- v1.5.5 因远端断联提示未通过真实双机验收而未发布

## 1.5.5 - Draft

- 修复 Hub API 与桌面程序版本不一致：Rust 使用 `CARGO_PKG_VERSION`，Node Hub/Bridge 从 `package.json` 读取
- 新增版本一致性 CI 检查，覆盖配置、锁文件和 Node Hub/Bridge 实际版本接口
- 主机切 Public 或关闭后，远端在数秒内显示主机不可用，不再继续显示绿色在线状态
- 远端离线时保留最后文件列表并标记为离线缓存，禁用上传、下载、删除和批量操作
- EventSource 断开增加短暂重试窗口，恢复 Private 后自动重新探测、恢复在线并刷新列表
- 主机本机暂停文案与远端主机不可达文案明确区分；Public 门禁不变

## 1.5.4 - 2026-11-01 (Preview)

- iPhone Safari 大文件上传改为 Fetch + Blob 2MB 分块；收到响应头后取消响应体，改用服务端真实 offset 继续
- 续传只使用服务端确认 offset；支持向前/向后校正、失败续传和批量队列
- 新增默认折叠的上传诊断面板；电脑端速率卡不再被本机 0 速率覆盖
- Local Workbench 界面重构：侧栏、卡片层级、图标、连接状态、进度区、空/等待/失败/禁用态统一
- Cambria 品牌与重点标题、Microsoft YaHei 中文和 Inter 功能文本分工；设置改为工作区页面
- 390px 手机与 900–1440px 桌面响应式调整；无横向滚动、隐藏滚动条、回到顶部
- Safari 文件/照片连续选择、待上传队列、上传状态与诊断同步

## 1.5.3 - 2026-10-31

- Public 网络下新增独立“安全暂停”状态，不再误报“电脑端服务不可用/应用未启动”
- Public 下隐藏局域网 IP、扫码和手动配对入口，重试连接改为“前往网络设置”
- “已配对”状态补充当前可连接性：在线、服务异常、当前不可连接
- Private 恢复时自动重新探测 Hub，保留在线/扫码/发现功能
- 保留 1.5.2 安装器防火墙修复，不改动已验收的防火墙脚本与安全策略

## 1.5.2 - 2026-10-31

- 修复 NSIS 安装器使用超长 `-Command` 导致防火墙规则被错误创建为 UDP 4 / Profile Any
- 安装器改为释放独立 `install-firewall.ps1`，通过 `-File` + `-ExePath` 执行
- 安装脚本按安装路径删除旧/阻止规则，重建 TCP 42080、UDP 42081，并校验 Profile/Direction/Action/Program
- 新增防火墙安装器静态检查和含空格/`$` 路径的模拟测试

## 1.5.1 - 2026-10-31

- 网络从 Public 切回 Private、Hub 重启后自动通过 loopback 会话码重新配对，不再停在“授权已过期”
- 修复设置页 GitHub 链接无响应，改用 Tauri 外部打开命令
- 设置页由弹窗改为同一工作区内的页面
- 关于区默认仅显示应用名和版本，详细信息折叠到按钮
- 隐藏全部滚动条，保留滚动能力
- 说明文字改为悬浮信息提示
- 增加网络恢复/设置页/自动重新配对回归验证

## 1.5.0 - 2026-10-31

- 电脑端 UDP 42081 局域网发现和“附近电脑”卡片
- 连接请求/主机确认协议（Node + Rust Hub）
- 浏览器免安装页打开后自动等待主机确认
- 主机确认弹窗提升到应用层，切换到中继页也能处理请求
- 附近电脑显示“等待确认/已连接”状态
- 并发 pending 上限测试与 token 重复轮询一致性测试
- 刷新时复用未过期连接请求，避免重复 pending 和主机批准错单
- 请求 ID/secret 随机、60 秒过期、限流、pending 上限、重复批准保护
- 发现广播不含配对码、token、文件名或路径
- 防火墙脚本增加 UDP 42081 Private/Domain
- 网络类型门禁改为服务级：Public/未知网络不启动 UDP 发现和 HTTP Hub
- 网络切回 Private/Domain 后自动恢复，无需重启应用
- 定向广播目标每 5 秒重新枚举，适配 Wi-Fi 重连、IP/前缀变化
- 区分当前发现错误与最近历史错误；真实双机主流程已通过
- 真实双机局域网发现、主机确认和文件传输主流程已由用户验收通过

## 1.4.4 - 2026-10-30

- 修复 861–1050px 桌面窗口下卡片只占左半边的问题
- 删除旧的 1050px 双列覆盖，三张主卡片统一同宽
- 上传/下载速率卡片在正常桌面宽度下并排显示

## 1.4.3 - 2026-10-30

- “扫码连接”移到“文件列表”上方
- 扫码连接、文件列表、传输进度统一为同宽纵向排列
- 保留 1.4.2 的批量操作、速率卡片、设置说明和安全边界

## 1.4.2 - 2026-10-30

- 界面改为浅色卡片仪表盘：侧边导航、文件列表、扫码连接、传输进度分区
- 文件列表支持勾选、多选、全选、批量保存/下载和批量删除
- 文件列表增加高度限制和可拖动滚动条
- 增加上传/下载速率卡片：当前速度、峰值、累计和曲线
- 设置页增加版本、传输原理、存储位置和安全说明
- 修复 Rust 内置 Hub 版本号未同步的问题

## 1.4.1 - 2026-10-25

- 局域网二维码区域增加“显示 code / 隐藏 code”按钮；默认隐藏，点击后可直接查看链接末尾的配对码
- 复制链接始终复制完整链接，不受显示状态影响
- 保留 1.4.0 的配对 token、Host/Origin、防火墙和桌面拖放/打开目录修复

## 1.4.0 - 2026-10-24

移除 WebRTC 房间，HTTP 直传改为“配对码 + bearer token”；UI 改为局域网/跨网络中继两种模式。**Breaking change。**

### 认证与安全

- Hub 启动生成 6 位配对码；桌面通过 loopback + 本机 Origin 读取 `/api/session`
- 二维码 `/#code=...`；手机扫码/输入配对码后 `POST /api/pair`
- 配对成功签发 256-bit token，12 小时过期；文件列表/上传/下载/删除/SSE 只接受 token
- 6 位码不再作为文件 API 凭据；token 校验常量时间
- 失败按 IP 10 次/分钟 + 全局 300 次/分钟限流；轮换会清空所有 token
- Host/Origin 白名单：Tauri、Hub 自身、Vite；拒绝 null Origin、任意域名、伪造 Host、DNS rebinding
- CORS 移除 `*`，只回显允许 Origin
- 防火墙改为程序级 TCP 42080、Private/Domain；移除 Any

### 移除

- WebRTC 房间、`server/signaling.ts`、`src-tauri/src/signaling.rs`
- 42070 信令端口、`?room=` 扫码进房、房间码 UI
- `src/transfer`、`src/network` 死代码
- `tsx` 开发依赖

### 跨网络中继

- 增加 downloadToken；元数据/分片下载鉴权
- 公网实例必须设置 `BRIDGE_ACCESS_TOKEN`；创建传输需要访问令牌
- 非 loopback 强制 HTTPS（426）；可信代理 XFF 右向左解析
- IP + 全局限流、上传/下载并发上限；存储配额原子预留
- 分片预期大小、最终大小和 SHA-256 校验；hash 只在 fragment
- 仍是实验性功能，未完成真实 WAN 验证；不声称生产可用

### 桌面修复

- 关闭 Tauri 原生 drag-drop 拦截，恢复 WebView2 的 HTML5 文件拖放
- 修复“打开所在文件夹”使用 Explorer `/select` 时路径未作为完整带引号绝对路径传递的问题；避免打开“文档”默认目录

### 验证

- Node Hub 冒烟：Host/Origin、配对 token、401、上传/下载/Range/query token/CORS/删除/轮换/配对限流
- Rust Hub：恶意 Origin/Host、配对 token、上传下载、轮换后 token 失效
- 桌面 UI 自动配对；手机无码提示、带 `#code` 自动配对
- `npm run check` / `npm run build` / Tauri NSIS 构建通过
- 42070 不再监听

## 1.3.1 - 2026-10-24

修复 WebRTC 房间一直停在“连接中”。

### 修复

- Tauri WebView2 关闭 mDNS host 候选隐藏（`WebRtcHideLocalIpsWithMdns`），使用局域网 IP 候选，修复 iPhone/Safari 无法解析 `.local`
- 安装器防火墙规则由 TCP 改为 **Any**（TCP/UDP），仍限 Private/Domain
- 手动修复脚本同步支持 UDP
- Rust 信令先发 `room_joined` 再通知 host `peer_joined`

### 验证

- Tauri host + Chromium 手机页 ICE 连接成功
- host 候选由 `xxx.local` 变为 `192.168.2.43`
- 1.3.1 NSIS 构建成功

## 1.3.0 - 2026-10-24

新增跨网络加密中继（实验性）。

### 新增

- `server/bridge.mjs`：独立 Relay（:43000），传输码、上传令牌、TTL、配额、限流
- AES-256-GCM 4MB 分片加密；key 放在 URL fragment，中继只保存密文
- 跨网络发送/接收面板、二维码、进度、取消
- Relay 同时托管 `dist/`，手机打开公网链接即可接收
- `docs/CROSS-NETWORK.md`：API、部署、安全模型

### 验证

- 1MB 文件浏览器 E2E 收发，下载 SHA-256 与源文件一致
- 中继磁盘分片为密文（明文 + 28 字节）
- `npm run test:bridge` 9 项通过
- CI 增加 Bridge smoke test

## 1.2.1 - 2026-10-24

修复安装版下手机无法访问 Rust Hub 的防火墙问题。

### 修复

- 根因：Windows 防火墙存在 `filebridge-lan.exe` 的 Block/Private 入站规则；Node Hub（`node.exe`）有 Allow 规则，所以 `npm run hub` 能访问
- NSIS 安装器新增防火墙 hook：安装结束时请求一次 UAC，移除 Block 规则并添加 Private/Domain TCP Allow
- 新增 `scripts/fix-firewall.ps1` 供已安装 1.2.0 的用户手动修复
- 设置面板与 README 增加“手机打不开”排障说明
- Release workflow 自动把安装包 SHA-256 写入发布正文

### 验证

- App 单独启动时 Hub 监听 `0.0.0.0:42080`，本机 `/` 返回 200
- 防火墙修复后不再有 `filebridge-lan.exe` Block 规则
- 手机与电脑在同一专用网络时可访问 `http://<电脑IP>:42080/`

## 1.2.0 - 2026-10-24

首个以 Filebridge-Lan 名称发布的开源版本（MIT）。

### 改名 / 应用身份

- 项目名 `FileBridge` → `Filebridge-Lan`
- 可执行文件 `filebridge-lan.exe`，应用标识 `com.filebridgelan.desktop`
- 安装目录 `%LOCALAPPDATA%\Filebridge-Lan`
- 数据目录 `Downloads\Filebridge-Lan`，首次启动从旧 `Downloads\FileBridge` 迁移
- 环境变量改为 `FILEBRIDGE_LAN_*`

### 开源 / 工程

- 新增 MIT LICENSE、SECURITY.md、CONTRIBUTING.md、THIRD_PARTY_NOTICES.md
- 新增 Windows GitHub Actions CI
- 移除未使用的 `react-router-dom`
- `npm audit` 0 漏洞；Vite 升级到 6.4.5

### 验证

- 安装后 `/api/info` 返回 `Filebridge-Lan Hub` / `1.2.0`
- 首页“在线”+二维码正常，数据目录迁移保留旧文件
- `npm run check`、`npm run build`、`npm run test:hub`（11 项）、`cargo check`、`cargo test`（2 项）通过

## 1.1.3 - 2026-10-24

大文件下载进度/取消，以及电脑端实时接收进度。

### 新增

- 桌面端下载进度：百分比、速度、剩余时间，支持取消
- 原子写入：先写 `.part`，成功后原子重命名；取消/失败自动清理
- SSE `/api/events`：手机上传时电脑端实时显示接收进度，完成/失败有 Toast
- 新增 `src-tauri/capabilities/default.json`，授予 `core:default` 以监听 Tauri 事件

### 修复

- Hub 在 stdout 不可用时，上传完成日志的 `println!` 可能 panic，导致 HTTP 响应和 `completed` SSE 事件丢失；现已改为安全日志
- 上传响应在后台/无控制台启动时不再出现空响应

### 验证

- 512 MB 下载：进度 0%→42%→57%→100%，约 1.07 GB/s，完成后文件大小 536,870,912 bytes，无 `.part`
- 512 MB 下载取消：返回“已取消”，目标目录为空
- 重复保存：提示“文件已存在，未重复保存”，仍只有 1 份
- 512 MB 上传（限速 30 MB/s）：电脑端显示 41%→100%、约 30 MB/s 和剩余时间；完成 Toast 正常
- Node Hub SSE：`started → progress → completed`
- `npm run test:hub` 11 项、`cargo test` 2 项、`npm run check` 均通过

## 1.1.2 - 2026-10-24

桌面端下载体验与下载目录设置。

### 新增

- 桌面端下载改走 Rust 保存：保存完成/失败显示 Toast，并可直接“打开”所在文件夹
- 首页 **⚙ 设置**：自定义电脑端下载目录、选择文件夹、恢复默认、打开文件夹；设置持久化
- 下载防重复：保存中禁用按钮；目标目录已有同名且大小相同的文件时提示“文件已存在”，不再生成副本
- 文件名不再作为隐式下载链接，避免误点产生多份文件

### 验证

- 1.1.2 覆盖安装 1.1.1 成功
- 保存测试文件后 Toast 显示“下载完成：C:\Users\user\Downloads\...”，文件存在
- 再次点击显示“文件已存在，未重复保存”，Downloads 中仍只有 1 份
- 设置自定义目录后下载写入 `Downloads\FileBridgeTest`，随后恢复默认成功
- `/api/info` 返回 `1.1.2`，42070/42080 由同一进程监听

## 1.1.1 - 2026-10-24

Tauri 安装版连接失败修复。

### 修复

- Tauri 生产页面 origin 是 `http://tauri.localhost`，前端把 API/信令地址拼成了 `tauri.localhost:42080/42070`，被 Tauri 协议截获导致“离线 / 连接失败 / 无二维码”。
- 现在 Tauri 环境固定使用 `http://127.0.0.1:42080` 与 `ws://127.0.0.1:42070`；手机浏览器仍使用当前局域网 IP。

### 验证

- 从 1.1.0 覆盖安装 1.1.1 成功
- 安装版页面 `http://tauri.localhost/` 显示“在线”和首页二维码
- 创建房间成功生成 `http://192.168.1.100:42080/?room=786672` 房间二维码，无连接失败
- 安装版 Hub `/api/info` 返回 `1.1.1`，42070/42080 由同一进程监听

## 1.1.0 - 2026-10-23

首个可安装的 Windows 版本。

### 新增

- HTTP 直传：手机浏览器与电脑之间流式上传/下载，大文件不占手机内存
- 手机扫码：首页二维码打开传输页；房间二维码带 `?room=`，扫码自动加入
- Rust axum 内嵌 Hub（42080）与信令（42070），Tauri 发布包不需要 Node
- Tauri NSIS 安装包，支持当前用户安装
- UI：上传百分比/速度/ETA、复制链接/房间码、状态徽章、文件图标、空状态、移动端适配

### 修复

- WebRTC 大文件接收静默丢数据/卡死：发送错误传播、超时、接收看门狗、日志节流、0 字节/取消处理
- Tauri 多二进制场景下主程序选择错误（`mainBinaryName`）
- release 资源路径与手机端页面加载

### 验证

- 真实手机扫码接收 500 MB 视频、1 GB ISO 成功
- Hub 冒烟测试 11 项、Rust 单测 2 项通过
- 安装包静默安装/启动/卸载验证通过

详细安装包信息见 [docs/RELEASE-1.1.0.md](docs/RELEASE-1.1.0.md)。

## 1.0.0 - 2026-05-31

- 初版 FileBridge（早期原型）
