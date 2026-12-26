# MXC 接入与实测记录

本文只记录与 Microsoft Execution Containers（MXC）直接相关的事实：BaseContainer（T1）判定与 fail-closed、MXC 1.2.0 实测行为、DSH → MXC 请求字段与约束、1.2.0 → 1.3.0 升级记录及调研来源。DSH 模式到读写根的规范映射见 [ARCHITECTURE.md](ARCHITECTURE.md) 的“策略映射与 runner payload”；安装与使用见 [README.md](../README.md) 与 [INSTALLATION.md](INSTALLATION.md)；决策记录见 [DECISIONS.md](DECISIONS.md)；安全限制与验证缺口见 [LIMITATIONS.md](LIMITATIONS.md)；测试分类、结果与覆盖率见 [TESTING.md](TESTING.md)；模块职责、打包与升级重验清单见 [DEVELOPMENT.md](DEVELOPMENT.md)。本文不重复这些内容。

> **当前状态：** 仓库版本 `0.1.3`，依赖精确锁定 `@microsoft/mxc-sdk@1.3.0`；MXC 1.2.0 基线为 136 pass / 0 fail / 0 skip，1.3.0 在 MXC 沙箱外、独立 `DSH_HOME` 中为 136 pass / 0 fail / 0 skip。live `web` profile 已安装 `0.1.3`（`file:` 安装自 `dist/local-dsh-sandbox-mxc-0.1.3.tgz`，安装版本已核对）；live PTC `code run` 端到端仍待复测。

## 1. 验证对象与口径

- **MXC 1.2.0 基线**（0.1.2 历史验证环境）：`@microsoft/mxc-sdk@1.2.0`；本地 MXC checkout `D:\Project\sandbox\mxc`（tag `v1.2.0`，commit `d666552e`，2026-12-04）；DSH `0.3.0-rc.3`；Windows 11 26H2 build `26300.10248`；Node `v26.15.0`。
- **MXC 1.3.0 升级**：`@microsoft/mxc-sdk@1.3.0`；本地 MXC checkout（tag `v1.3.0`，commit `6ed7dd96`，2026-12-18）；当前主机 DSH `0.3.0-rc.5`；已核对其 `dsh-subprocess-local` 仍以 `'overlapped'` 创建 fd 7。2026-12-26 在 MXC 沙箱外、独立 `DSH_HOME` 中完成完整测试。
- 除非特别说明，本文“实测”指本机真实运行 MXC/DSH 的结果；DSH 端到端验证使用离线 mock 模型，未使用真实模型 key。真实互联网、映射网络驱动器、可写根内重解析点逃逸与 live PTC `code run` 等未验证项见 [LIMITATIONS.md](LIMITATIONS.md)。

## 2. T1 判定与 fail-closed

### 2.1 MXC 1.2.0 基线事实（含 1.3.0 核对结果）

- `getPlatformSupport()`：`isSupported: true`；`availableMethods` 含 `processcontainer`、`isolation_session`、`hyperlight`、`wslc`；`isolationTier: 'base-container'`。
- `getPlatformSupport().uiCapabilities`：10 项 UI 限制能力全部为 `true`：`canBlockClipboardRead`、`canBlockClipboardWrite`、`canBlockInputInjection`、`canBlockInputMethodChanges`、`canBlockExternalUiObjects`、`canBlockGlobalUiNamespace`、`canBlockDesktopSwitching`、`canBlockLogoffOrShutdown`、`canBlockSystemParameterChanges`、`canBlockDisplaySettingsChanges`；`isolationWarnings` 缺失（probe 无 warning）。
- `getAvailableBackends()`：本机只有 `processcontainer` 报告 `tier: 'base-container'`；其 `capabilities` 含 `ingressHostLoopbackAllow` 等；`warnings` 为空。
- `probe(request)`：对显式 `containment: { type: 'processcontainer' }` 的请求返回 `tier: 'base-container'`、`needsDaclAugmentation: false`、`probes.baseContainerApiPresent: true`、`probes.baseContainerSupportsIngressHostLoopbackAllow: true`、`probes.uiCapabilities` 全为 `true`、`warnings: []`。
- SDK 1.2.0 没有 AppContainer/BFS 或 host-DACL fallback 路径；本插件仍显式校验 tier 与 `needsDaclAugmentation`，防止未来版本或主机差异造成静默降级。
- 必须显式传 `containment: { type: 'processcontainer' }`；不要使用抽象 `process` 或 `wslc`/`isolation_session`/`hyperlight`/`microvm`/`windows_sandbox`。

**1.3.0 核对结果：** 对照本地 checkout `v1.3.0` 的 typed V1 接口、T1 探测字段与 ProcessContainer 文档，未发现破坏性变化；本插件调用点无需改动。1.3.0 工作树已在 MXC 沙箱外通过完整测试；真实 MXC 集成测试的主机检测继续要求 `processcontainer` 为 `base-container`、具备 loopback 与全部 10 项 UI 能力。1.2.0 实测的 `readonlyPaths` 卷根级联读语义在 1.3.0 升级后尚未单独复核（见 §3.2）。

### 2.2 Provider 侧校验

`src/provider.js` + `src/t1.js` 在首次调用时动态加载 SDK，校验失败一律抛 `SandboxUnavailableError`（`SANDBOX_UNAVAILABLE`），不返回 argv，工作负载不启动：

- `process.platform === 'win32'`。
- `getPlatformSupport()`：`isSupported === true`；`availableMethods` 数组包含 `processcontainer`；`isolationTier === 'base-container'`；10 项 `uiCapabilities` 全部严格等于 `true`。
- `getAvailableBackends()`：至少一个 `backend === 'processcontainer'`；且**每个** `processcontainer` 条目的 `tier === 'base-container'`、`capabilities` 数组包含 `ingressHostLoopbackAllow`（重复或混合的坏条目也会拒绝）。
- `PlatformSupport.isolationWarnings` 只作可选能力诊断，不阻断启动；当前 MXC 的 probe warning 仅来自 identity-less loopback proxy 查询失败，该可选能力不在批准策略内。若未来 SDK 用 warnings 表达 tier 降级，升级时需复核并改为拒绝。
- SDK 加载、host 探测异常或字段缺失，同样包装为 `SandboxUnavailableError`（`SANDBOX_UNAVAILABLE`）。

### 2.3 Runner 请求级 probe

runner 每次启动前对实际构建的 `ContainerRequest` 调用 `probe(request)`，逐项校验：

- `error` 不存在（`undefined`/`null`/空串视为无错误）；出现非空错误即拒绝。
- `tier === 'base-container'`。
- `needsDaclAugmentation === false`；为 `true` 或未确认都拒绝。
- `probes` 对象存在，且 `probes.baseContainerApiPresent === true`。
- `probes.baseContainerSupportsIngressHostLoopbackAllow === true`（固定请求使用 `ingress.hostLoopback: 'allow'`）。
- `probes.uiCapabilities` 存在且 10 项均为 `true`（固定 `ui: { disable: false }` 依赖其余字段默认拒绝）。
- `warnings` 不参与判定；T1 事实由上述显式字段校验。

`probe` 抛错、返回缺失或任一项不满足时，runner 在启动前以 `mxc-runner: ` + 退出码 `127` 拒绝，工作负载不启动。runner 的请求固定为 `containment: { type: 'processcontainer' }`，因此不存在“抽象 backend 被解析成其他 backend”的路径。

### 2.4 为什么 runner 不重复 host 发现

MXC 的 `getPlatformSupport()`/`getAvailableBackends()` 在本机每次约 2–4 秒；若 provider 与 runner 都做 host 发现，每条命令会额外增加约 8 秒。实际实现中 provider 在进程内缓存**成功**的 host 校验，并合并并发冷启动（single-flight）；失败不缓存。runner 只做毫秒级的请求级 `probe()`，直接校验本次工作负载实际会获得的 tier、DACL、BaseContainer API、loopback 与 UI 事实，因此主机状态变化时仍会 fail closed。缓存粒度、single-flight、并发实测与 abort 语义见 [ARCHITECTURE.md](ARCHITECTURE.md) 的“Host 校验缓存、并发与 abort”。

### 2.5 启动失败分类摘要

- **启动前**：CLI/payload 非法、策略/路径/环境校验失败、请求 `probe()` 不满足 T1、SDK 加载失败、MXC `spawnWithExtendedOptions` 拒绝（如 `CreateProcessW` 找不到可执行文件）→ 单行 `mxc-runner: <detail>`、退出码 `127`，工作负载不启动。本机实测缺失可执行文件时 stderr 形如 `mxc-runner: backend_error: CreateProcessW failed ...`，未观察到可运行的工作负载残留。provider 的完整 wrapper 命令行超限也在 host 校验与启动前拒绝（见 §4.2）。
- **启动后**：`wait()` 抛错、返回非法退出码，或控制模式 bridge proxy 在已启动后抛错 → 中性 `mxc: workload lifecycle error: ...`、退出码 `1`，不带启动失败前缀；`finally` 中的 `dispose()` 异常会被吞掉并保留已有退出码。工作负载自身退出码（包括 127、负值、`0xC0000142` 等）原样转发；DSH 仅在非零退出且 stderr 含前缀时认定为 runner failure，因此不会把工作负载的 127 误判为启动失败。
- **控制通道边界**：marker 存在但继承的 fd 7 缺失/无效时，runner 在 MXC 启动前失败；bridge 已启动后 target 启动失败属于工作负载退出码 `1`，不带 `mxc-runner:` 前缀。完整分类见 [ARCHITECTURE.md](ARCHITECTURE.md) 的“返回的执行事实与失败契约”和“启动前失败与已启动后错误”。

## 3. MXC 实测事实

以下事实来自 MXC 1.2.0 本机验证（Windows 11 26H2 build `26300.10248`）；1.3.0 的升级核对见 §2.1，未在 1.3.0 单独复核的语义会就地注明。完整实验表与测试覆盖见 [TESTING.md](TESTING.md)。

### 3.1 UI

- MXC `ui` 默认全拒绝（Win32k 禁用）时，`node.exe`、`pwsh.exe`、.NET 程序以 `0xC0000142`（`STATUS_DLL_INIT_FAILED`）退出。
- 本机实测：`ui: { disable: false }` 下 `node.exe`、`cmd.exe`、`pwsh.exe`、.NET 均可启动；clipboard/input injection 保持默认拒绝。
- 请求固定 `ui: { disable: false }`；这是 DSH shell 可工作的硬性前提，也是用户已确认的安全取舍（见 [DECISIONS.md](DECISIONS.md)）。
- 请求不设置其余 UI 字段，依赖 MXC/typed V1 的默认拒绝：clipboard `none`、injection/IME 关闭、isolation `container`、`desktopSystemControl` 关闭、`systemSettings` `none`。本机 host 报告对应的 10 项 `uiCapabilities` 全为可强制；provider 与 runner 都要求这 10 项为 `true`，host 无法保证默认拒绝 UI 姿态时 fail closed。
- probe 的 `warnings`/`isolationWarnings` 在本机为空；当前 MXC 源码中的 probe warning 仅来自 identity-less loopback proxy 查询失败，属于本策略未使用的可选能力。告警作为操作诊断保留，不替代显式 T1/UI 校验。

### 3.2 文件系统

- `readonlyPaths` 中的本地卷根（如 `C:\`、`D:\`）会级联授予后代读取；`readwritePaths` 中的卷根**不**级联授予写入。
- 只读模式下写 workspace/其他未授权位置失败；`workspace-write` 下 workspace 与额外根可写，外部写失败。
- UNC/网络路径在 workspace、写根或 cwd 层面被直接拒绝（fail closed）：普通 `\\server\share`、`//server/share`、扩展 `\\?\UNC\...`，大小写不敏感；解析到 UNC 的目录符号链接同样拒绝。此前对 `\\localhost\C$` 子目录“尽量加入只读根”的行为已移除，因为 MXC/CMD 的报错不匹配 denial 签名，且无法可靠保证语义。
- 额外根自身是 junction/符号链接时由 DSH 拒绝；可写根内部再创建指向外部的链接后的写入行为未做专项逃逸验证（见 [LIMITATIONS.md](LIMITATIONS.md)）。
- 宿主目录上的 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 可绕过显式只读策略：给目录授予该 ACE 后，即使 `readwritePaths: []` 也可写。MXC 的 `deniedPaths` 可覆盖它，但本版本不使用 `deniedPaths`；因此 `enforcement: partial` 是真实结论。
- 本机 `cmd.exe` 的本地化拒绝文本可能不匹配英文 denial 签名；Node/PowerShell 的英文 `Access to the path ... is denied` 可匹配。这与内置 Windows backend 的方言限制类似。
- DSH 传入的 `--add-dir`/额外根必须是物理目录路径；8.3 短路径或符号链接在 DSH 层被拒绝（本机 `--add-dir` 短路径返回 `SandboxInvalidRootError`），本插件也会校验写根的物理路径一致性。
- 1.2.0 实测的 `readonlyPaths` 卷根级联读在 1.3.0 升级后尚未单独复核；1.3.0 核对与测试结果见 §2.1。

### 3.3 环境与临时目录

- 每次 MXC 运行由 PSEC 把 `TEMP`、`TMP`、`LOCALAPPDATA` 重定向到每轮容器 profile：`%LOCALAPPDATA%\Packages\sandbox.{GUID}\AC`，temp 在其 `\AC\Temp`。调用方传入的 `TEMP`/`TMP` 不生效；容器 temp/profile 即使 `readwritePaths: []` 仍可写。
- 正常退出后该 profile 目录被清理；直接终止 runner 后也断言工作负载心跳停止且 profile/temp 被清理；三并发工作负载获得 3 个不同 profile。每轮 profile 不跨调用保留。
- 环境需包含 `SYSTEMROOT`；`LOCALAPPDATA` 由本插件在调用方缺失时补齐：provider 在**每次 `confine()`** 读取 DSH Host 的 `process.env.LOCALAPPDATA`（仅当为存在的绝对本地非卷根目录），编码为 runner payload 的可选 `hostLocalAppData` 字段；runner 若发现调用方环境没有 `LOCALAPPDATA`，依次使用该 Host 值与 `os.homedir()\AppData\Local`。两者都不可用时按缺失拒绝；显式空/纯空白值仍拒绝。调用方已提供 `LOCALAPPDATA` 时以调用方为准。`TEMP`/`TMP` 可能指向任意位置，明确不作为 `LOCALAPPDATA` 来源。PSEC 仍会覆盖 `TEMP`/`TMP`/`LOCALAPPDATA` 为每轮容器 profile。
- 本机 `process.env` 键名为 `SystemRoot`、`LOCALAPPDATA`；MXC 大小写不敏感接受；runner 大小写不敏感校验必需变量并原样转发键名。`LOCALAPPDATA` 缺失且 Host hint 与已知目录兜底都不可用时，错误文案为 `environment is missing required MXC variable LOCALAPPDATA`；存在但为空/纯空白时为 `environment variable <NAME> must not be empty`（均以 `mxc-runner:` + 127 启动前拒绝）。
- PTC `code run` 背景：DSH PTC 的 worker 只保留 `PATH`/`PATHEXT`/`SYSTEMROOT`/`WINDIR`/`TEMP`/`TMP`，其余环境变量被清空（`dsh-ptc-runtime-node` 的 `STARTUP_ENVIRONMENT_NAMES`）。此前本插件要求 `LOCALAPPDATA` 必须由调用方提供，导致 `code run` 在 PTC worker 启动前即以 `Node process exited (127, signal null): mxc-runner: environment is missing required MXC variable LOCALAPPDATA` 失败；该文案来自本插件 runner，并非 MXC 原生错误。MXC 的 `environment` 字段支持追加/覆盖，但追加发生在 runner 构建请求阶段，无法恢复已被 DSH 上游裁掉的值；因此需要 provider 侧读取 Host 真值并跨进程传递。`inheritDefaultEnvironment` 仍保持 `false`。
- `SystemRoot` 缺失/为空分支只能由单测/假 SDK 覆盖：Node v26 会重注入 `SYSTEMROOT`，空/缺失时 node.exe 自身先以 134 崩溃，无法从外部构造真实 runner 场景。
- 实测边界：PTC 最小环境（只带 `PATH`/`PATHEXT`/`SystemRoot`/`WINDIR`/`TEMP`/`TMP`）在 provider 提供 Host `LOCALAPPDATA` 时已启动真实 MXC 的 Node 工作负载，且 PSEC 仍将工作负载内的 `LOCALAPPDATA`/`TEMP`/`TMP` 重写为每轮容器 profile；provider 单测验证连续两次 `confine()` 会读取变化后的 Host 值；控制模式下该最小环境也已由真实 MXC 集成测试验证（`runner-control.test.mjs`）。live `web` profile 已安装 0.1.3，但 live PTC `code run` 端到端仍待复测。
- 不把宿主 temp 或 `getTemporaryFilesPolicy()` 返回目录加入 `readwritePaths`；不尝试让 `TEMP` 指回 DSH 私有 temp。

### 3.4 网络

- MXC 默认拒绝网络；仅允许 egress 时宿主 loopback 仍超时；同时允许 `egress`、`ingress` 与 `hostLoopback` 后 loopback 可通。
- DSH `SandboxMode` 不表达网络；内置 Windows backend 不限制网络。按固定决策使用 allow-all：`egress.default: allow`、`ingress.default: allow`、`hostLoopback: allow`；runner 测试已验证容器内 `fetch("http://127.0.0.1:<port>/")` 访问宿主测试服务器成功。
- 真实互联网访问未实测；allow-all 映射意味着没有 egress 过滤能力。

### 3.5 进程、stdio 与退出

- `spawnWithExtendedOptions(request, { stdio: 'inherit' })` 走进程内原生 FFI（`mxc_spawn_extended_json`），不是外部 `wxc-exec.exe`；继承 stdout/stderr；`wait()` 返回 `{ exitCode, timedOut }`。
- 控制模式是唯一例外：`DSH_SUBPROCESS_CONTROL=pipe` 时使用 `stdio: 'pipes'` 与容器内 `control-bridge.js`，因为 MXC 的 `inherit` 不转发 DSH 的 fd 7（MXC 侧事实见 §3.8）。
- 父 Node 默认不会因 `wait()` 的退出码退出；runner 显式设置 `process.exitCode`，并在 `finally` 中 `dispose()`。
- 负的 Windows 状态码可由 MXC `wait()` 返回；runner 直接写入 `process.exitCode`。Windows 父进程最终观察到无符号 32 位值（例如工作负载 `process.exit(-1073741502)` 经 runner 后父进程看到 `3221225794`/`0xC0000142`）。
- 已对照工作负载退出 `0xC0000142`、`-1`、`0x100000007` 与直接 Node 子进程的父进程观察值；`wait()` 返回非对象或非整数 `exitCode` 时按生命周期错误退出 1，而不是静默退出 0。
- 不传 `timeoutMs`。原因：DSH `pwsh` 工具默认会在超时后把长命令转入后台继续运行，插件内部超时会与此冲突。硬超时/取消由 DSH Job 终止；MXC 自身 timeout 在独立实验中能杀整棵进程树（实验表见 [TESTING.md](TESTING.md)）。

### 3.6 生命周期与 MXC Job

- DSH 在 Windows 上通过 `dsh-subprocess-local` 私有 runner 将 MXC runner 放入匿名 Job（`KILL_ON_JOB_CLOSE | BREAKAWAY_OK`）；超时/取消时向私有 runner 发 terminate，由其调用 `TerminateJobObject`。
- MXC 在 runner 进程内以 `CreateProcessW(CREATE_SUSPENDED)` 启动工作负载，将其加入自己的 `UiJobObject`（仅 `KILL_ON_JOB_CLOSE`，无 `BREAKAWAY_OK`）后才恢复运行，因此工作负载在加入 Job 前不会生成任何后代；清理时调用 `TerminateJobObject`。MXC 进程树只有 runner、工作负载及其 `conhost.exe`，未观察到 `wxc-*`/`mxc-*` 持久守护进程。
- 直接 `TerminateProcess(mxcRunner)` 时 MXC Job 关闭并杀掉工作负载；工作负载内尝试 `CreateProcessW(CREATE_BREAKAWAY_FROM_JOB)` 失败（Win32 error 5），无子进程生成。MXC 自身 timeout 路径也能终止整棵进程树。DSH 正常终止路径直接杀 Job，不依赖 runner 的 JS 信号处理器。
- 正常退出时 runner 在 `finally` 中 `dispose()`，每轮容器 profile 被清理；强杀会跳过 MXC 的优雅 teardown（审计/捕获/代理/防火墙清理等）。受测路径未发现持久容器/守护进程残留，但不能把强杀当作完整的崩溃清理保证。
- 风险/边界：DSH Job 允许 breakaway，当前“不可逃逸”依赖 MXC 自己的 Job 不允许 breakaway；若未来 MXC 路径不再创建 Job，需要重新评估。SDK 契约假定 `spawnWithExtendedOptions` 拒绝代表工作负载未启动/已清除；若 SDK 在原生进程已创建后才抛错（如 `MxcProcess` 构造失败），runner 无句柄可用，仍按启动失败分类，由 SDK 异步释放；该边界未在真实主机观察到。
- DSH Job 与 MXC Job 的完整实验矩阵见 [TESTING.md](TESTING.md)；控制模式的 target 仍在 MXC Job 内，直接终止 runner 时由 MXC Job 清理。

### 3.7 PowerShell 行为与 `-EncodedCommand` 评估

DSH 的 pwsh 执行器固定用 `[executable, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ENCODING_PREAMBLE + command]` 启动，命令文本是单个 argv 元素。理论上可把最后一个参数改为 `-EncodedCommand <base64(UTF-16LE(script))>`，从而消除 PowerShell 脚本在 MXC 命令行里的引号转义。已评估但**未采用**，依据如下（本机 pwsh 7.6.11、Windows PowerShell 5.1.26100.10248）：

| 检查 | 结果 |
| --- | --- |
| 输出/退出码/stdin | pwsh 7 的 `-EncodedCommand`（附加 `-OutputFormat Text`）与 `-Command` 在简单输出、`exit 7`、`throw`、`Write-Error`、语法错误、中文/emoji、stdin `$input`/`[Console]::In` 上观测一致（对象输出中的动态值除外） |
| 错误/进度 stderr | pwsh 7 单用 `-EncodedCommand` 且 stderr 被管道捕获时，`throw`/`Write-Error`/`Write-Progress` 输出 `#< CLIXML ...>` 与 ANSI 转义，而非 `-Command` 的纯文本；附加 `-OutputFormat Text` 后测试用例恢复一致 |
| Windows PowerShell 5.1 | 即使附加 `-OutputFormat Text`，`-EncodedCommand` 的 stderr 仍为 CLIXML；DSH 的 executable 解析在 pwsh 7 不可用时回退到 `powershell.exe` |
| MXC 只读实测 | 附加 `-OutputFormat Text` 的 encoded `Set-Content` 写 workspace 被拒；stderr 为纯文本 `Set-Content: Access to the path ... is denied.`，文件未创建，可被 denial 签名匹配 |
| 长度 | `-EncodedCommand` 要求 UTF-16LE 的标准 base64，约为脚本字符数的 2.67 倍；12,000 字符脚本约 32,000 字符 base64，再加可执行路径、固定参数与 preamble 即可能超过 32,766 上限；当前通用路径的脚本容量约为其 2–3 倍 |
| 覆盖面 | 只适用于 pwsh 7 的该精确 argv 形状；其他 DSH 工具/任意 argv、runner 引导和 `powershell.exe` 回退仍需通用 `win32-command`；需要探测 argv、增加双路径与回退，并与 DSH argv 形状耦合 |

**结论：** 该方案能简化 pwsh 脚本这一项的转义，但无法删除通用序列化器，并引入 CLIXML、5.1 回退、长度回退与双路径测试成本；目前未发现通用序列化器在真实 MXC/DSH 下的保真问题，因此保留通用 `win32-command` 路径。若未来实现，应放在 runner 侧命令构建处（保持 `ConfinedArgv` 的调用方 argv 形状），严格限制为 pwsh 7 精确匹配 + `-OutputFormat Text` + 超限时回退，并补齐 DSH 端到端回归。

**PowerShell 语义与 DSH 提示的差异（手动实测，尚未自动化）**：MXC 只读下 `$ExecutionContext.SessionState.LanguageMode` 为 `FullLanguage`、`[math]::Sqrt(4)` 成功；Node 创建命名管道服务器成功；容器内 `spawnSync` 管道 stdio 捕获成功。DSH `pwsh` 工具描述仍称只读为 `ConstrainedLanguage`、两种受限模式都禁止命名管道/管道 stdio。这些是 ProcessContainer 与 ACL 受限令牌的语义差异，`-EncodedCommand` 不改变它们；文件与网络策略仍由 MXC 强制。完整限制见 [LIMITATIONS.md](LIMITATIONS.md)。

### 3.8 控制通道（MXC 侧事实）

DSH PTC runtime 在 Windows 上使用额外继承的 fd 7 控制通道（环境标记 `DSH_SUBPROCESS_CONTROL=pipe`）。MXC 侧事实：

- `spawnWithExtendedOptions(..., { stdio: 'inherit' })` 只转发标准三流，**不会传递 fd 7**；手动探测确认真实 MXC 的 `stdio: 'inherit'` 不传 fd 7（容器内 fd 7 关闭/无效），`stdio: 'pipes'` 可用；MXC 容器内 Node 子进程创建 fd 7 可行。
- 因此仅当 marker 存在时，0.1.2 起的实现改用 `stdio: 'pipes'`，并让 MXC 工作负载运行容器内 `src/control-bridge.js`；bridge 为目标创建新的 fd 7。普通工作负载仍走 `stdio: 'inherit'`。
- bridge 是 MXC 工作负载，target 是其子进程，仍在 MXC Job 内。

完整实现（帧格式、背压、关闭顺序、失败分类与依赖）见 [ARCHITECTURE.md](ARCHITECTURE.md) 的“DSH 子进程控制通道（fd 7 / PTC `code run`）”；本文不复制。

## 4. DSH → MXC 请求构造

DSH 模式到 MXC 读写根的规范语义（read-only/workspace-write、workspace/额外根/cwd、卷根与 UNC 拒绝）见 [ARCHITECTURE.md](ARCHITECTURE.md) 的“策略映射与 runner payload”，本文不复制该映射表。本节只列出 runner 实际发送的 `ContainerRequest` 字段、固定值与约束。

### 4.1 固定字段与省略项

runner（`src/runner-request.js`）对每次调用构造如下固定字段：

```json
{
  "containment": { "type": "processcontainer" },
  "command": "<Windows command line built from argv>",
  "workingDirectory": "<physical cwd>",
  "environment": { "...": "full runner environment" },
  "inheritDefaultEnvironment": false,
  "ui": { "disable": false },
  "network": {
    "egress": { "default": "allow" },
    "ingress": { "default": "allow", "hostLoopback": "allow" }
  },
  "filesystem": {
    "readwritePaths": ["..."],
    "readonlyPaths": ["..."]
  }
}
```

- `containment` 固定 `{ type: 'processcontainer' }`，不携带 `processContainer.config`；`workingDirectory` 显式设置为物理 cwd，不依赖 MXC 默认值。
- 省略 `deniedPaths`、`timeoutMs`、`containerName`、learning/capture 选项与 PTY 相关选项；不传旧版 fallback/experimental 参数。`clearPolicyOnExit` 不显式设置，使用 MXC 默认（正常退出时清理每轮 profile）。
- `filesystem` 只发送 `readwritePaths` 与 `readonlyPaths`。请求层约束：写根必须是现有物理目录、非卷根，路径解析后须与物理路径一致；cwd 未被任何读写根覆盖时加入 `readonlyPaths`，已覆盖时不重复追加，`readwritePaths` 已覆盖 cwd 时不加入只读。模式映射见 [ARCHITECTURE.md](ARCHITECTURE.md) 的“策略映射与 runner payload”。
- `environment` 为完整 runner 环境，`inheritDefaultEnvironment: false`；环境过滤与必填规则见 §4.2。

### 4.2 命令行、payload 与环境约束

- `command` 由 `src/win32-command.js` 按 MS C runtime/`CommandLineToArgvW` 规则从 argv 构造；不隐式包 `cmd.exe /c`；覆盖空格、引号、尾随反斜杠、空参数、制表符/换行与 Unicode。Windows 总命令行长度上限为 32766 字符。
- provider 校验调用方 argv 的合法性，并校验**完整 wrapper 命令行**（node + runner.js + `--policy <base64url>` + caller argv），因此实际 caller 预算小于 32766；超限在 host 校验与 DSH spawn 之前拒绝，不会等到 `ENAMETOOLONG`。
- payload 为单参数 base64url JSON，最大 JSON 16384 字节，编码长度也设上限；仅 base64url 编码就可能约 21.9k 字符，是可用 caller 预算的主要开销来源；可选的 `hostLocalAppData` 会占用少量额外预算（wrapper 长度测试按包含该字段的实际 payload 构造）。路径去重、未知字段丢弃等 schema 规则见 [ARCHITECTURE.md](ARCHITECTURE.md) 的“runner payload schema v1”。
- 环境规则：`environment` 完整转发 runner 环境，`inheritDefaultEnvironment: false`；过滤 `undefined`，拒绝非字符串值、空 key 与 NUL；原样保留键名（如 `SystemRoot`）；`SystemRoot` 必须存在且非空/非纯空白；`LOCALAPPDATA` 缺失时依次使用 payload 的 `hostLocalAppData` 与用户已知目录兜底（不使用 `TEMP`/`TMP`）；显式空/纯空白仍拒绝；调用方提供的 `LOCALAPPDATA` 优先。PSEC 最终仍会把 `TEMP`/`TMP`/`LOCALAPPDATA` 覆盖为每轮容器 profile。完整行为与 PTC 背景见 §3.3。
- `hostLocalAppData` 不进入 MXC `ContainerRequest`；它是 provider → runner 策略 payload 的可选字段（payload 形如 `{ version, mode, workspaceRoot, readwritePaths, readonlyPaths, hostLocalAppData? }`）。provider 在每次 `confine()` 读取 Host `LOCALAPPDATA`，仅当值为存在、绝对、本地、非卷根目录时附加；runner 仅在调用方环境缺少 `LOCALAPPDATA` 时使用。

### 4.3 请求示例

runner 实际生成的 `ContainerRequest` 示例（workspace-write）：

```json
{
  "containment": { "type": "processcontainer" },
  "command": "\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -NoLogo -Command \"Get-Date\"",
  "workingDirectory": "C:\\work",
  "environment": { "SystemRoot": "C:\\Windows", "LOCALAPPDATA": "C:\\Users\\u\\AppData\\Local", "...": "..." },
  "inheritDefaultEnvironment": false,
  "ui": { "disable": false },
  "network": {
    "egress": { "default": "allow" },
    "ingress": { "default": "allow", "hostLoopback": "allow" }
  },
  "filesystem": {
    "readwritePaths": ["C:\\work", "D:\\extra"],
    "readonlyPaths": ["C:\\", "D:\\"]
  }
}
```

示例中 cwd `C:\work` 已被 `readwritePaths` 覆盖，因此不会加入 `readonlyPaths`；`readonlyPaths` 已覆盖 cwd 时不重复追加，`readwritePaths` 已覆盖 cwd 时不加入只读。`hostLocalAppData` 不出现在该 `ContainerRequest` 中，仅用于 provider → runner 的环境补齐（见 §4.2）。

## 5. 1.2.0 → 1.3.0 升级记录

升级对象：`@microsoft/mxc-sdk@1.3.0`，对照本地 MXC checkout `D:\Project\sandbox\mxc`（1.2.0 基线 tag `v1.2.0`/commit `d666552e`，2026-12-04；1.3.0 tag `v1.3.0`/commit `6ed7dd96`，2026-12-18）。本插件调用点无需改动。

- **typed V1 兼容**：`getPlatformSupport`/`getAvailableBackends`/`probe`/`spawnWithExtendedOptions` 与 `MxcProcess` 的 typed V1 接口、V1 wire、T1 探测字段（tier、DACL、BaseContainer API、loopback、10 项 UI 能力）和 ProcessContainer 的 `stdio: 'inherit' | 'pipes'` 支持均无破坏性变化；1.2.0 下的 136 项测试基线保持不变。
- **环境变量覆盖限制（安全）**：`MXC_FFI_DIR` 必须为完全限定路径，相对路径/根相对/卷相对路径会直接导致原生库加载失败；`MXC_BIN_DIR` 仅完全限定路径生效，否则被忽略。仓库与插件未引用这两个变量；外部测试/CI 若设置需改为绝对路径或移除。
- **ProcessContainer PTY**：请求传输从命令行 `--config-base64` 改为环境变量 `MXC_CONFIG_BASE64`（`wxc-exec --config-env`），并要求与 SDK 同版本的 `wxc-exec`。插件仅使用进程内 FFI 的非 PTY 路径，不受影响。
- **新增 dev-only services 策略**：`processContainer.services.enumerateVisible` 仅在 `1.1.0-alpha` 开发契约 / V1.Dev 中提供，任何存在该段的请求都要求 PSEC 1.3；typed V1 不暴露该字段。本插件不发送该段，维持 1.2.0 的 PSEC 兼容范围。
- **终止语义文档**：新增 `docs/backends/process-container/process-termination.md` 记录现有行为（不是 1.3.0 新引入）：`wait()` 返回退出码不等于 Job 全部子进程已排空；Job 句柄在 `dispose()`/释放时关闭；未排空时宿主 stderr 可能输出 `sandbox job did not fully drain within the teardown window (continuing)` 警告。runner 继续在 `finally` 中 `dispose()`、不设 MXC timeout，由 DSH Job 终止；现有生命周期与失败分类设计不变。
- **依赖与验证**：Node engine 仍为 `>=24.0.0`；MXC SDK 对 `koffi`/`node-pty` 的声明范围不变，本插件 lock 版本未变（`koffi` 3.5.1、`node-pty` 1.1.0）；可选 `@microsoft/mxc-sdk-nvx-runtime-win32-x64` peer 同步为 `1.3.0`。本插件 lockfile 与 `test/manifest.test.mjs` 断言已更新为 `1.3.0`。2026-12-26 在 MXC 沙箱外、独立 `DSH_HOME`（DSH `0.3.0-rc.5`）中运行完整测试：136 pass / 0 fail / 0 skip；1.2.0 基线同样 136 pass / 0 fail / 0 skip。测试分类、覆盖率与其他验证记录见 [TESTING.md](TESTING.md)。
- **未采用的变更**：不启用 `services`、不使用 PTY、不设置 `timeoutMs`，也不改变 T1-only、ambient 读、固定 allow-all 网络与 UI 策略。

## 6. 调研来源

- MXC 官方：<https://github.com/microsoft/mxc>、<https://learn.microsoft.com/windows/apps/develop/mxc/>、快速入门 <https://learn.microsoft.com/windows/apps/develop/mxc/quickstart>
- Node SDK：<https://www.npmjs.com/package/@microsoft/mxc-sdk>
- 本地 MXC checkout（只读调研）：`D:\Project\sandbox\mxc`（`v1.2.0` 为实测基线，`v1.3.0` 为升级评估）
  - `docs/backends/process-container/filesystem.md`、`os-version-support.md`、`networking.md`、`UIPolicy_Schema.md`
  - `docs/backends/process-container/common-filesystem-baseline.json`、`docs/troubleshooting.md`、`docs/learning-mode.md`
  - `docs/containment-policy/1.0.0/policy.md`、`docs/development/plans/backend-support-probe-api.md`
  - `tests/regression_tests/test_cases/Invoke-Issue1109-BaseContainerVolumeRoot.ps1`
  - 1.3.0 升级评估：`sdk/node/CHANGELOG.md`、`sdk/node/README.md`、`sdk/node/src/v1/platform.ts`、`sdk/node/src/native-library.ts`、`docs/api-reference/node/v1/api.md`、`docs/backends/process-container/process-termination.md`、`docs/schema.md`
- DSH 安装版本文档（`D:\DevelopmentTool\nodejs\node_modules\@deepseek-ai\dsh\docs` 中的 `subsystems/sandbox.md`、`user/develop/basic/publish.md`、`config-catalog.md`、`tool-catalog.md`）与运行时源码（`dsh-subprocess-local` / `dsh-win32-process`、`dsh-pwsh-local` / `dsh-tool-pwsh`、`dsh-sandbox`）的调研来源见 [DEVELOPMENT.md](DEVELOPMENT.md)。
- 本仓库：[README.md](../README.md)、[ARCHITECTURE.md](ARCHITECTURE.md)；其他主题文档见下节。

## 7. 相关文档

- [README.md](../README.md) — 项目概览与文档入口
- [INSTALLATION.md](INSTALLATION.md) — 环境要求、安装、验证、升级与卸载
- [ARCHITECTURE.md](ARCHITECTURE.md) — 架构、策略映射、控制通道、生命周期与失败分类
- [DECISIONS.md](DECISIONS.md) — 已确认决策及与内置 Windows backend 的差异
- [LIMITATIONS.md](LIMITATIONS.md) — 安全/语义限制与验证缺口
- [TESTING.md](TESTING.md) — 测试方式、覆盖范围与验证记录
- [DEVELOPMENT.md](DEVELOPMENT.md) — 开发、打包、目录职责与升级重验流程
