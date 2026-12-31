# 限制与验证缺口

本文列出安全与语义限制、与 DSH 及内置 Windows backend 的已知差异，以及尚未覆盖的验证场景。测试命令、自动化覆盖、结果与覆盖率说明见 [TESTING.md](TESTING.md)；D1–D13 决策及取舍理由见 [DECISIONS.md](DECISIONS.md)；实现与请求细节见 [ARCHITECTURE.md](ARCHITECTURE.md) 和 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。

## 1. 安全与语义限制

- **ambient 读不是读隔离**：只读模式仍可读取当前用户可读的本地卷内容（现有盘符根，以及未被覆盖的 workspace/cwd）；本插件不提供最小读集合或额外只读根配置。该语义与内置 Windows backend 一致，但比 MXC 推荐的最小授权更宽；这是经确认的取舍（[DECISIONS.md](DECISIONS.md) D1）。
- **`enforcement: partial` 是真实结论**：只读模式下容器 temp/profile 仍可写；配置 `sessionTempRoot` 后，会话临时目录在只读模式下也会作为宿主持久写根；宿主目录上的 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 也可能使本应只读的位置可写；当前插件固定不配置 deny 列表（one-shot 配置中 `deniedPaths: []`）。因此不满足“宿主绝对零写”，不要把它当作完整写隔离（见 D3、D13）。
- **插件配置范围有限**：`Config` 只提供 `sessionTempRoot`（默认关闭）；读取范围、额外只读根、网络、deny 列表、内部 timeout、是否遵守额外可写根均固定，不能通过配置改变；`additionalWritableRoots` 的进程层支持固定开启。需要最小权限、网络拒绝、deny 列表或额外只读根时仍需要重新设计配置与测试（见 D6、D13）。
- **额外可写根的路径约束**：额外根必须是物理目录路径；DSH 会拒绝 8.3 短路径或符号链接形式的额外根，runner 也会拒绝物理路径不一致的写根。UNC 路径（workspace、写根、cwd，含扩展 UNC 与解析到 UNC 的目录符号链接）被 fail closed 拒绝；映射网络驱动器、Volume GUID、长路径与 8.3 路径的完整矩阵仍未验证（见第 3 节）。额外可写根的模型提示文本对齐见第 2 节。
- **pwsh 语义与 DSH 提示不一致**：MXC 只读实测 `LanguageMode` 为 `FullLanguage`（`[math]::Sqrt(4)` 成功），Node 命名管道服务器与 `spawnSync` 管道 stdio 均可用；DSH `pwsh` 工具描述称只读为 `ConstrainedLanguage`、两种受限模式都禁止命名管道/管道 stdio。不要依赖该提示作为 MXC 下的安全边界；文件与网络约束仍由 MXC 强制。该观察为 MXC `1.3.0` 环境下的手工核对，不计入 2026-12-28 测试快照，见 [TESTING.md](TESTING.md) 第 4 节。
- **未采用 `pwsh -EncodedCommand` 专用路径**：该方案需要额外 `-OutputFormat Text` 才能避免 pwsh 7 的 stderr CLIXML，Windows PowerShell 5.1 上仍会输出 CLIXML；UTF-16LE base64 约 2.67 倍膨胀会显著压低脚本长度上限，而且只覆盖 pwsh 7；其他 argv 仍需要通用序列化器。当前保留通用 Windows 命令行序列化。
- **临时目录语义取决于配置**：默认每轮容器 temp 不跨调用保留；`LOCALAPPDATA` 始终是每轮容器 profile。配置 `sessionTempRoot` 后，仅带 `sessionId` 的调用获得持久目录 `<root>\<hash>\tmp`；同一会话的所有调用共享该目录、不按调用隔离，数据不会自动清理（包括 DSH 会话删除时），没有 `sessionId` 的调用继续使用临时容器 temp。依赖固定 `%LOCALAPPDATA%` 或跨命令共享用户 profile 的工具仍不可靠（重定向语义见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 3.3，差异对比见第 2 节）。
- **持久临时目录没有配额、清理或回收策略**：`sessionTempRoot` 下的数据由用户管理，磁盘占用可能持续增长；哈希只避免把原始 session id 放入路径，并不提供额外访问控制，同一宿主用户仍可读取这些目录。配置后普通模式会额外启动一个容器内 Node 包装进程，控制模式原本已有 bridge；该包装不改变 target 自身退出码，但 target 启动失败时的诊断由 `exec-bridge` 给出。不要依赖这些目录作为长期存储或跨用户隔离。
- **网络固定 allow-all**：`egress.default: allow`、`ingress.default: allow`、`hostLoopback: allow`，没有 egress 过滤能力；容器内访问宿主 loopback 已有自动化覆盖，真实互联网访问未验证（见第 3 节）。
- **`describe()` 解析为 `undefined`**：DSH 的 `SandboxRunner` 联合类型没有 MXC 身份；headless JSON 不呈现 `describe()`/`enforcement`；拒绝结果中的 `[sandbox: file access denied under <mode> mode]` 仍能正确生成。
- **错误文本**：runner 诊断折叠为单行、上限 512 字符（保留 code/message、折叠空白并截断），不输出结构化 details；wxc-exec 的原始诊断可能包含路径与原生文案。`cmd.exe` 在中文系统上的本地化/编码拒绝文本可能无法匹配英文 denial 签名（与内置 Windows backend 的方言限制类似）。
- **CPU 架构限制**：仅支持 x64 与 arm64；随包分别提供 `bin/wxc-exec.exe`（x64）与 `bin/arm64/wxc-exec.exe`（arm64），并按 `process.arch` 选择。微软未提供 32 位 x86（`ia32`）的 `wxc-exec.exe` 构建；其他架构会在 probe 或启动前报错，不回退到 x64。
- **warnings 不参与 T1 判定**：`wxc-exec --probe` 的 `warnings` 仅作可选能力诊断，不作为 T1 事实、不阻断启动；未来执行器若用 warnings 表达 tier 降级，升级时需重新评估。当前请求不依赖捕获、deny、其他 backend 或可选 UI 能力字段。
- **`wxc-exec` dispatch failure 分类存在固有歧义**：runner 只依据退出码 `1`/`0xFFFFFFFF` 与最终非空 stderr 行是否为完整 MXC 错误信封来归一化启动失败。工作负载自身以这些退出码退出并在最后一行打印相同信封时，会被误判为启动失败；最终行超过 262144 个字符或不是合法信封、或执行器自身以其他状态崩溃时，则会被当作工作负载退出/普通生命周期结果，不会被 DSH 归类为 `SANDBOX_UNAVAILABLE`（细节见 [ARCHITECTURE.md](ARCHITECTURE.md) 5.2）。
- **provider 的 Host 探测是同步且不可中断的**：Host 检查通过 `spawnSync` 运行 `wxc-exec --probe`，最长等待 5 秒并限制输出为 4 MiB；`confine()` 开头的 abort signal 检查无法中断正在执行的探测，探测结束后也不再检查同一个 signal。支持状态页使用异步探测，不阻塞 Host 事件循环。
- **直接终止 runner 的清理依赖进程/Job 级联**：在 Windows 上，Node/libuv 的全局 kill-on-close Job 直接包含 runner 的子进程 `wxc-exec`；`wxc-exec` 创建的后代不自动加入该 Job，而由 MXC Job 约束。当前自动化验证了直接终止 runner 后工作负载停止与容器 profile/temp 清理，但该结果依赖 Node、libuv 与 `wxc-exec` 的当前行为；任一组件升级后需重验，不能把 JS `finally` 视为强杀时的清理机制。
- **控制通道的依赖与取舍**：依赖 DSH 以 `"overlapped"` 模式创建并继承 fd 7、插件安装目录在 MXC 只读根下且容器内可读、忽略 target stdin 与 bridge 的额外转发开销（完整说明见 [ARCHITECTURE.md](ARCHITECTURE.md) 6.5）；非 overlapped 的第三方调用方与需要 stdin 的调用方不在支持范围。
- **调用方环境约束**：`SystemRoot` 必须由调用方提供；`LOCALAPPDATA` 缺失时依次使用 provider 的 Host hint 与 runner 的用户已知目录兜底，调用方已提供时以调用方为准；两者的显式空/纯空白值均拒绝。`TEMP`/`TMP` 不作为 `LOCALAPPDATA` 来源，且调用方传入的 `TEMP`/`TMP` 会被 PSEC 覆盖。
- **DSH 版本声明与验证范围**：`engines.dsh`/peer 声明 `>=0.3.0-rc.1`；DSH 的插件兼容检查在插件 `package.json` 存在 `engines.dsh` 时只按该字段判定（预发布版本也纳入范围匹配），忽略 `peerDependencies`，peer 范围仅在缺少该字段时参与判定。2026-12-28 的完整测试快照覆盖 DSH `0.3.0-rc.5` 与 `0.4.0-rc.1`（两组各 156 项，见 [TESTING.md](TESTING.md)）。声明范围内的其他版本仍未由这 156 项测试集验证；DSH 升级后需重验 fd 7 控制通道、PTC worker 协议、runner failure/denial 分类、`describe()` 行为，以及 `sandbox:policy` 提示文本中描述 Windows 额外可写根限制的固定句是否仍与 `src/prompt.js` 匹配。
- **可写性探测在 T1 下报只读（JDK 与 MXC 的兼容性差异，手工核对）**：T1 的 `readwritePaths` 授权只在容器层生效，插件按契约不写任何 NTFS ACE（`needsDaclAugmentation === false`）；工作负载运行在 AppContainer 令牌下，而 Windows 访问检查要求 DACL 中另有授予容器身份（package SID 或 capability SID）的 ACE 才放行。因此 workspace、额外可写根及其下新建的对象上，`Files.isWritable` 与 Win32 `AccessCheck` 一律判为不可写（`AccessCheck` 对读与执行同样拒绝，但 `Files.isReadable` 仍为真），真实写入却正常。手工核对（MXC `1.3.0`、JDK 25，不计入 2026-12-28 快照；见 [TESTING.md](TESTING.md) 第 4 节）：workspace、`.gradle`、`.m2` 上 `isWritable=false` 且 `Files.write` 成功；容器自己的 `AC`/`AC\Temp`（带 package SID 的完全控制 ACE 与 Low 标签）为 `true`；JDK zipfs 因此把 jar 判为只读，Loom 合并 Minecraft jar 时抛 `ReadOnlyFileSystemException`。Node 的 `fs.accessSync(W_OK)` 不受影响（同一手工核对为真），其他工具的探测行为未系统验证。
- **上述可写性探测差异不修**：package SID 每轮容器都不同，capability SID 虽跨启动稳定（MXC `1.3.0` 手工核对 5 次启动完全一致，不计入 2026-12-28 快照）但由 MXC 容器共享；让授权对 DACL 可见需要宿主侧写入 ACE，会削弱这些根的按调用策略（含 `read-only`），容器自身也改不了 DACL（`WRITE_DAC` 被拒、`SetNamedSecurityInfo` 静默丢弃）。判定为 JDK 与 MXC 的兼容性问题，不在插件修复范围；需要 JDK/Gradle 类工作负载时在沙箱外运行，或改用内置 `windows-acl`（它把授权写入 DACL，但忽略 `additionalWritableRoots`，见第 2 节）。

## 2. 与 DSH / 内置 Windows backend 的已知差异

下表从限制与影响角度列出差异；决策理由与 D1–D13 见 [DECISIONS.md](DECISIONS.md)，本文件不复制决策表。

| 项目 | DSH 内置 Windows backend（`windows-acl`） | 本插件（MXC BaseContainer T1） |
| --- | --- | --- |
| 额外可写根 | 进程沙箱不授予 `additionalWritableRoots`；DSH 上游提示文本称这些授权只对文件工具生效 | `workspace-write` 下通过 `readwritePaths` 在进程层授予 workspace 与额外可写根；`read-only` 忽略额外根；插件从模型上下文中移除 DSH 描述 Windows 额外可写根限制的固定句，避免提示与进程层实际授权矛盾（macOS/Linux 的 DSH 原生文本仍包含该句；上下文归属名在该场景为 `sandbox:policy:mxc`；固定句依赖 DSH 文案，升级需重验） |
| temp | 每会话私有 temp 目录并通过 ACL 授权 | 默认每轮容器 profile 重写 `TEMP`/`TMP`/`LOCALAPPDATA`，跨调用不保留；只读下容器 temp 仍可写。配置 `sessionTempRoot` 后，同一会话使用持久目录（只读下也授予宿主写），但 `LOCALAPPDATA` 仍每轮重写、无会话调用仍临时 |
| `enforcement` | `windows-acl` 报告 `partial` | 固定报告 `partial`；具体缺口为容器 temp 与 `ALL_APPLICATION_PACKAGES` 隐式写 ACE |
| 额外只读根 / deny / 网络配置 | DSH 策略不提供这些配置；内置 Windows backend 不限制网络 | 插件 `Config` 只有 `sessionTempRoot`：读取范围、额外只读根、deny、网络、内部 timeout 均固定；网络固定 allow-all |
| 可写性探测（`AccessCheck`、`Files.isWritable`） | workspace 通过写 SID 的 ACE 与 Low 标签把授权落到 DACL 与标签层（该后端下的探测结果未实测） | 授权只在容器层：DACL 无容器身份 ACE，探测判为不可写而真实写入成功；已知影响 JDK zipfs（见第 1 节） |

## 3. 验证缺口

- **arm64 实机**：当前没有 arm64 Windows 设备，未在 arm64 上运行真实 MXC 集成、完整测试或 DSH PTC 端到端；仅由单元测试覆盖架构到随包可执行文件的映射、打包哈希与不支持架构的启动前拒绝。arm64 上的 BaseContainer 行为、性能与兼容性仍需实机验证。
- **真实 DSH PTC `code run` 端到端**：尚未在当前实现上验收。自动化以真实 MXC + 模拟 DSH 形状 fd 7 验证控制通道，并以真实 PTC worker + 测试侧宿主协议覆盖 worker 与中继（见 [TESTING.md](TESTING.md)），但不经过 DSH 宿主侧 PTC runtime：真实 `confine()`/`subprocess.spawn()` 启动链、DSH 私有 runner 的 Job 与 fd 7 句柄继承、DSH 侧超时/取消、打包版 embedded 启动仍未覆盖，不能替代端到端验收。
- **真实 DSH 会话与 Job 生命周期**：当前 `npm test` 不启动 DSH 宿主进程；DSH Job 超时/取消、真实 OS 控制台信号（Ctrl+C）与 runner 的交互未自动化。自动化覆盖直接终止 runner、控制模式直接终止 runner，以及 fake wxc-exec 的进程内信号模拟。当前 DSH 的 Job owner 在发出 terminate 后不会再响应后续 `SIGKILL`；若私有 runner 卡死且 IPC 未报错，DSH 不会再次强制终止它。DSH 在目标创建（挂起）到加入 Job 的窗口被外部强杀时，也可能遗留挂起的 target。这些是 DSH 上游边界，不由本插件引入。
- **隔离 headless 端到端**：当前测试集不包含隔离 headless profile 的离线 mock 或真实模型 key 会话；当前实现未重新验证该场景。
- **真实互联网**：仅验证了容器访问宿主 loopback；网络固定 allow-all 且无 egress 过滤，真实互联网访问未验证。
- **日常 Web/Desktop profile 的插件展示与升级流程**：插件详情/UI 呈现、后续升级流程及日常使用体验尚未专项验收。
- **路径与文件系统矩阵**：映射网络驱动器（若以盘符形式出现，会被当作本地盘符处理）、`\\?\Volume{GUID}`、`\\?` 扩展本地路径、长路径、8.3 短路径、非 `C:`/`D:` 盘符等未完整验证。UNC（普通/扩展/大小写、解析到 UNC 的目录符号链接）已 fail closed 并有自动化覆盖；额外根自身为 junction 时被 DSH 拒绝已覆盖；可写根内部创建符号链接/junction 指向外部的重解析点逃逸未做专项验证。
- **并发与压力**：测试覆盖三并发 profile 隔离；超过 3 个并发或高负载场景未系统验证。
- **会话级持久临时目录**：自动化覆盖目录生成/隔离、provider 策略附加、runner 物理与重叠校验、普通/控制模式目标环境、后代继承、数据保留以及退出码/stdin；未覆盖真实 DSH 配置加载、长会话并发写入、`sessionTempRoot` 的磁盘配额与清理策略，以及目录被其他宿主进程并发修改的场景。
- **崩溃与启动窗口强杀**：强杀会跳过 `wxc-exec`/MXC 的优雅 teardown；受测的直接终止路径无残留，但不构成崩溃清理的完整保证。DSH 创建→Assign 窗口与 MXC 启动窗口强杀未覆盖。
- **MXC / DSH / Node 升级回归**：2026-12-28 的验证使用 `@microsoft/mxc-sdk@1.3.0` 的随包执行器、DSH `0.3.0-rc.5` 与 `0.4.0-rc.1`、Node `v26.15.0` 与 Windows 11 26H2 的环境快照；后续升级仍需重验 host/request probe、T1/UI 能力、卷根级联、容器 temp、Job 清理、dispatch failure 分类、控制通道与全套测试。重验清单见 [DEVELOPMENT.md](DEVELOPMENT.md)，执行器升级步骤见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 第 5 节。
- **覆盖率**：2026-12-28 的两组 156 项测试快照均尚未包含覆盖率运行；覆盖率命令见 [TESTING.md](TESTING.md)，不沿用其他测试集的历史百分比。
- **PTY 与其他 backend**：`wxc-exec` 的 ProcessContainer PTY 路径未使用、未验证；T2/T3（AppContainer BFS / DACL）以及 `wslc`、`isolation_session`、`hyperlight` 等其他 backend 不在支持范围。
- **Windows build 覆盖**：2026-12-28 的快照只在 Windows 11 26H2（build `26300.10253`）上验证；24H2、25H2 与 26H1 等受支持 build 的实际行为仍需按 [INSTALLATION.md](INSTALLATION.md) 的要求和运行时 probe 复核。

## 相关文档

- [README](../README.md)：项目概览与入口
- [ARCHITECTURE.md](ARCHITECTURE.md)：架构、策略映射、控制通道、生命周期与失败分类
- [MXC-INTEGRATION.md](MXC-INTEGRATION.md)：MXC 执行器、T1 校验、行为约束与 one-shot 配置
- [DECISIONS.md](DECISIONS.md)：D1–D13 决策与已知差异
- [TESTING.md](TESTING.md)：测试命令、覆盖范围与验证记录
- [DEVELOPMENT.md](DEVELOPMENT.md)：开发命令、打包与升级重验流程
