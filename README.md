# dsh-sandbox-mxc

用 Microsoft Execution Containers（MXC）**BaseContainer（T1）**实现替换 DeepSeek Harness（DSH）在 Windows 上的内置沙箱提供方（`windows-acl`）。本仓库包含可用的 provider 与 runner：受限命令通过 MXC ProcessContainer 启动，不满足 T1 条件时一律 fail closed，不回退到未受限执行或其他 backend。

> **状态：已实现；仓库版本 0.1.3 将 MXC SDK 升级到 1.3.0（0.1.2 包含 PTC `code run` 的两项修复：0.1.1 补齐 `LOCALAPPDATA`，0.1.2 桥接 DSH 子进程控制通道（fd 7））。** 0.1.3 发布包已生成（`dist/local-dsh-sandbox-mxc-0.1.3.tgz`），待手动安装。当前工作树依赖 `@microsoft/mxc-sdk@1.3.0`；已在 MXC 沙箱外、独立 `DSH_HOME` 中通过完整 `npm test`（DSH `0.3.0-rc.5`，136 pass / 0 fail / 0 skip，约 55.9 秒）与覆盖率模式（136 pass / 0 fail / 0 skip，约 53.4 秒；全文件 98.96% 行 / 96.03% 分支 / 98.95% 函数，与 1.2.0 基线一致）。live `web` profile 仍为 0.1.2（由 `dist/local-dsh-sandbox-mxc-0.1.2.tgz` 快照安装），live PTC `code run` 端到端仍待复测；待手动安装 0.1.3 后更新 live profile。真实模型路径需要 `DEEPSEEK_API_KEY`，未实测；真实互联网、映射网络驱动器、可写根内部重解析点指向外部的逃逸、DSH Job 超时自动化仍存在验证缺口，详见本文“已知限制”与 [MXC 接入与实现记录](docs/MXC-INTEGRATION.md)。

## 功能范围

- 在 Windows 上用 MXC ProcessContainer **BaseContainer（T1）**替换 DSH 自带的 `@deepseek-ai/dsh-sandbox-local`（Windows 实现为 `windows-acl`）。
- 只支持 **Windows + BaseContainer（T1）**：不支持 T2/T3（AppContainer BFS / DACL），不支持 ProcessContainer 之外的 backend（`wslc`、`isolation_session`、`hyperlight` 等）；不降级、不回退到未受限执行。
- 通过 DSH bundle 的 `cordis.patch.yml` 禁用内置 `sandbox` 行并插入 `sandbox-mxc` 行；`sandbox-policy`、`pwsh-sandbox`、`fs-sandbox` 等消费者保持不变。
- 仅 Windows：bundle 声明 `dsh.bundle.platforms: ["win32"]`；其他平台跳过本 bundle，内置提供方继续工作。
- `danger-full-access` 不经过 provider；若意外把该模式传给 `confine()`，会 fail closed。

## 已确认的设计决策

以下决策已写入实现并验证；本轮不再作为待确认项：

| 项目 | 决策 |
| --- | --- |
| 读取范围 | **ambient 读**：`readonlyPaths` 包含当前存在的本地盘符根（如 `C:\`、`D:\`）以及未被覆盖的 workspace；runner 还会把未覆盖的 cwd 加入只读根。不提供额外只读根配置，也不做最小权限读集合。 |
| 网络 | **固定 allow-all**：`egress.default: allow`、`ingress.default: allow`、`hostLoopback: allow`。DSH 的 `SandboxMode` 不表达网络；这保持了内置 Windows backend 不限网络的行为。 |
| `additionalWritableRoots` | **在 MXC 进程层遵守**：`workspace-write` 下 workspace 与 DSH 授予的额外可写根都进入 `readwritePaths`；`read-only` 下忽略（DSH 语义）。只接受物理目录路径；卷根、缺失、非目录或符号链接由 DSH/本插件拒绝。 |
| 只读模式的 temp / ACL | **接受** MXC 的每轮容器 temp/profile 可写，以及宿主目录上 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 造成的例外；`enforcement` 如实报告为 `partial`。 |
| temp 语义 | 接受 PSEC 每轮把 `TEMP`/`TMP`/`LOCALAPPDATA` 重定向到容器 profile；不尝试复刻内置 backend 的 per-session 私有 temp。 |
| UI | 固定 `ui: { disable: false }` 以允许 Win32k（否则 `node.exe`/`pwsh.exe` 无法启动）；其余 UI 字段保持默认拒绝。host 必须报告全部 10 项 `uiCapabilities` 为 true，否则 fail closed。probe 的告警仅作可选能力诊断，不作为 T1 事实（当前 MXC 仅用于 identity-less loopback proxy 查询失败），但升级 SDK 时需复核告警语义。 |
| 工作区/额外根为卷根 | `workspace-write` 下 fail closed（`SandboxInvalidRootError`）；不静默放行或截断。 |
| `describe()` | 继承默认实现，返回 `undefined`。DSH 的 `SandboxRunner` 目前是封闭联合类型，没有 MXC 身份。 |

## 版本要求

| 项 | 要求 |
| --- | --- |
| DSH | `>=0.3.0-rc.1`（`engines.dsh`）；0.1.2 历史验证版本 `0.3.0-rc.3`；当前主机安装 `0.3.0-rc.5`（已在沙箱外独立 `DSH_HOME` 通过完整 136 项） |
| Node.js | `^24.22.3 \|\| >=26.13.1`（`engines.node`）；本机验证 Node `v26.15.0` |
| MXC | `@microsoft/mxc-sdk@1.3.0`（精确锁定）；已在 MXC 沙箱外独立 `DSH_HOME` 中通过完整 136 项（`1.2.0` 基线同样通过）；仅 BaseContainer T1；可选 NVX runtime 不需要 |
| Host | Windows（`win32`）；MXC ProcessContainer 要求受支持的 Windows 11 24H2+ build（26H2 ≥ `26300.9550`）；以运行时探测为准 |

0.1.2 历史验证环境（MXC SDK `1.2.0`）：Windows 11 26H2 build `26300.10248`、Node `v26.15.0`、npm `12.2.3`、DSH `0.3.0-rc.3`。当前工作树依赖 MXC SDK `1.3.0`，已核对 typed V1 接口、T1 探测字段与 ProcessContainer 文档（无破坏性变化）；当前主机安装 DSH `0.3.0-rc.5`，已核对其 `dsh-subprocess-local` 仍以 `'overlapped'` 创建 fd 7。2026-12-26 已在 MXC 沙箱外、独立 `DSH_HOME` 中通过完整 `npm test`（136 pass / 0 fail / 0 skip，约 55.9 秒）与覆盖率模式（136 pass / 0 fail / 0 skip，约 53.4 秒；98.96% 行 / 96.03% 分支 / 98.95% 函数，与 1.2.0 基线一致）。`koffi`/`node-pty` 的安装脚本被 npm 12 阻止，但 ProcessContainer、继承 stdio 与真实 DSH 调用均正常；runner 不使用 PTY。

## 工作方式

1. DSH 在选择 `read-only` / `workspace-write` 后调用 `ctx.sandbox.confine(argv, policy, signal)`。
2. provider（`src/provider.js`）校验并映射策略（`src/policy.js`），并在每次 `confine()` 读取 Host 的 `LOCALAPPDATA`（若可用，作为可选 `hostLocalAppData` 字段随 payload 传给 runner，供 PTC `code run` 等裁剪环境兜底）；把结果编码为单参数 base64url JSON（`src/runner-policy.js`），校验**完整 wrapper 命令行**长度（不只是调用方 argv），再执行 host 级 T1 校验（平台、所有 `processcontainer` 条目均为 `base-container` 且具备 loopback capability、10 项 UI 限制能力）。成功后返回：
   ```text
   [process.execPath, <runner.js 绝对路径>, '--policy', <payload>, '--', ...callerArgv]
   ```
   同时返回 `enforcement: 'partial'`、Windows denial 签名与 runner failure 规则。并发冷启动共享同一次在途 host 校验，每个调用方仍保留自己的 abort 语义。
3. 消费者按返回的 argv 启动 runner。runner（`runner.js`）重新解析/校验 payload 与调用方 argv，构建完整 MXC `ContainerRequest`（`src/runner-request.js`），对**实际请求**执行 `probe()` 的 T1 校验。普通调用以 `spawnWithExtendedOptions(request, { stdio: 'inherit' })` 启动工作负载；若环境含 `DSH_SUBPROCESS_CONTROL=pipe`（PTC `code run`），则改为 `stdio: 'pipes'` 并把调用方包进 `src/control-bridge.js`，由 bridge 在容器内创建目标进程并桥接继承的 fd 7 控制通道（见下文）。
4. runner 等待工作负载结束并转发退出码；启动前失败输出单行 `mxc-runner: ...` 并以 `127` 退出；工作负载启动后的错误不带该前缀。
5. DSH 按 `runnerFailureRules` 与 `denialSignatures` 分类“未启动”与“已启动但被拒绝”。

性能相关实现细节：MXC 的 host 能力查询（`getPlatformSupport()` / `getAvailableBackends()`）在本机每次耗时约 2–4 秒；provider 首次调用做一次 host 校验并在进程内缓存成功结果，后续调用不做 host 查询；并发冷启动通过 single-flight 共享一次在途校验（本机 3 个并发冷调用实测约 7.6 秒，修复前约 19.1 秒），失败不缓存。runner 每次仍会加载 SDK、重建请求并做快速的请求级 `probe()`（本机约数毫秒）。因此首个受限命令会明显慢于后续命令；host 状态变化时由 runner 请求级 probe 继续 fail closed。

## 当前行为

### 成功路径

- `read-only`：`readwritePaths` 为空；可读 ambient 本地卷、workspace 与 cwd；容器 temp/profile 可写；宿主上未授权位置写入失败。
- `workspace-write`：`readwritePaths` 为 workspace 与 `additionalWritableRoots`（均为物理目录）；其他位置写入失败。
- 参数按 Windows `CommandLineToArgvW`/MS C runtime 规则序列化为单个命令行字符串；覆盖空格、引号、尾随反斜杠、空参数、制表符、换行与 Unicode。
- 环境变量完整转发给 MXC；启动前要求（大小写不敏感）`SystemRoot` 存在且非空/非纯空白。`LOCALAPPDATA` 缺失时，runner 依次使用 provider 在每次 `confine()` 读取的 Host 值（随 payload 的 `hostLocalAppData` 传递，覆盖 PTC `code run` 的最小环境）与用户已知目录 `os.homedir()\AppData\Local`；两者都不可用才按缺失拒绝；显式空/纯空白值仍拒绝。调用方已提供 `LOCALAPPDATA` 时以调用方为准。`TEMP`/`TMP` 不参与推导（它们可能指向任意位置）。PSEC 仍会覆盖 `TEMP`/`TMP`/`LOCALAPPDATA` 为每轮容器 profile。
- 没有 MXC `timeoutMs`；由 DSH 消费者控制超时/取消。

### DSH 子进程控制通道（PTC `code run`）

DSH PTC runtime 除标准三流外，还在 Windows 上通过额外继承的 **fd 7** 与 worker 通信（环境标记 `DSH_SUBPROCESS_CONTROL=pipe`；DSH 的 `dsh-subprocess-local` 以 `'overlapped'` 模式创建该管道）。MXC `spawnWithExtendedOptions(..., { stdio: 'inherit' })` 只转发标准三流，**不会传递 fd 7**；若把 env 原样交给工作负载，PTC worker 在 `new Socket({ fd: 7 })` 时会得到 `ERR_INVALID_FD_TYPE: Unsupported fd type: UNKNOWN`，DSH 侧表现为 `code run failed (worker-exit)`。0.1.2 的处理仅在该 marker 存在时启用，普通工作负载仍走 `stdio: 'inherit'`：

- runner 打开继承的 fd 7（`new Socket({ fd: 7, readable: true, writable: true, allowHalfOpen: true })`），以 `stdio: 'pipes'` 启动 MXC 工作负载；工作负载命令为 `node src/control-bridge.js -- <caller argv...>`。bridge 在容器内用新的 fd 7 启动真实目标（PTC worker），并把后续 DSH 传入的 marker 环境继续置为 `pipe`。
- 四条单向通道映射到 MXC 的三条流：DSH→target control 走 bridge stdin 原始字节；target stdout 走 bridge stdout 原始字节；target stderr 与 target→DSH control 共享 bridge stderr，使用 `MXC1` 魔数 + 类型（control/stderr）+ 大端 4 字节长度的帧（单帧上限 16 MiB）。runner 侧 proxy 解码后分别写入 runner stderr 与继承的 fd 7；bridge 崩溃时产生的非帧 stderr 进入 raw 透传模式，避免把崩溃栈误解析成协议或大长度分配。
- bridge 以 `'overlapped'` 模式创建 target 的 fd 7（与 DSH 自身一致）；普通 `'pipe'` 句柄在 Windows Node 上可能延迟写回调/数据，并可能让 `end()` 阻塞。测试中的 DSH 侧 fd 7 mock 同样使用 `'overlapped'`。
- 控制模式下 target 的 stdin 被忽略（bridge stdin 已用于控制流）；DSH PTC runtime 本身以 `stdin: 'ignore'` 启动 worker，因此不影响 `code run`。该模式要求 DSH 以 overlapped 模式继承 fd 7，且插件安装目录在 MXC 只读 ambient 根下可读（bridge 脚本需由容器内 Node 读取）。
- target 退出后，proxy 先排空 stdout/stderr 与解码帧，再关闭继承的 control socket；DSH 通过 runner 退出感知 worker-exit，proxy 不等待 DSH 先关闭，避免死锁。bridge 返回 target 的退出码；target 启动失败或异常终止时 bridge 返回 1。target 是 MXC 工作负载 bridge 的子进程，仍在 MXC Job 内。

### 失败与分类

- host 不支持 T1、SDK 不可用、host 能力探测失败：provider 抛出 `SandboxUnavailableError`（`SANDBOX_UNAVAILABLE`），不启动工作负载。
- 策略不可强制执行（非绝对路径、UNC/网络路径、`workspace-write` 下缺失/非目录/卷根 workspace、卷根写授权、额外根缺失/非目录/符号链接、无效 argv、只读却携带写根等）：在启动前拒绝；策略错误使用 `SandboxInvalidRootError` 或 `TypeError`/`RangeError`，不伪装成“后端不可用”。`read-only` 按设计仍接受缺失或卷根 workspace，只是不把它加入只读根。
- runner 启动前失败（payload/CLI 非法、路径/环境校验失败、请求 probe 不满足 T1、MXC spawn 拒绝）：单行 `mxc-runner: <detail>` + 退出码 `127`。DSH 会把它归类为 `SANDBOX_UNAVAILABLE`，且工作负载未启动。已实测：空/纯空白值得到 `mxc-runner: environment variable LOCALAPPDATA must not be empty`；PTC `code run` 的最小环境（`PATH`/`PATHEXT`/`SYSTEMROOT`/`WINDIR`/`TEMP`/`TMP`）在 provider 提供 Host hint 时已由真实 MXC 集成测试验证可启动；UNC 路径在 workspace、额外根或 cwd 层面被明确拒绝；不存在的可执行文件得到 `mxc-runner: backend_error: CreateProcessW failed ...`。单测覆盖调用方缺少 `LOCALAPPDATA` 且无 Host hint、用户目录兜底也不可用时的错误文案 `environment is missing required MXC variable LOCALAPPDATA`。
- 控制通道 marker 存在但 fd 7 缺失/无效时，runner 在 MXC 启动前打开控制通道失败，按启动前失败处理（`mxc-runner: ...` + 127），目标不会启动。若控制模式下的真实目标（由 bridge 启动）不存在或无法启动，bridge 在已启动的 MXC 工作负载内输出 `mxc-control-bridge: target start failed: ...` 并返回 1，runner 原样转发退出码 1，**不带** `mxc-runner:` 前缀，避免被误判为后端不可用。
- 工作负载已启动后的非零退出（包括工作负载自己退出 `127`、`0xC0000142`、`-1`、`0x100000007` 等）按真实退出码转发，不带 `mxc-runner: ` 前缀；自动化测试将其与直接 Node 子进程的退出码对照。Windows 父进程看到的可能是无符号 32 位值（例如 `3221225794` 对应 `0xC0000142`）。
- 拒绝分类沿用 Windows 方言：`access is denied`、`access to the path`、`permission denied`、`operation not permitted`（大小写不敏感）。Node/PowerShell 的英文拒绝可匹配；`cmd.exe` 在中文系统上的本地化/编码输出可能与内置 Windows backend 一样无法匹配。
- 工作负载启动后的生命周期错误输出中性 `mxc: workload lifecycle error: ...` 并退出 1，不使用启动失败前缀；`wait()` 返回非法退出码也按生命周期错误处理，不再静默成功。

### 生命周期与清理

- 无 MXC timeout；DSH 取消/超时由 `dsh-subprocess-local` 的 Windows Job 管理：超时或取消时 `TerminateJobObject` 杀掉 runner 与 MXC 工作负载，runner/工作负载的退出由 Job 保证。
- MXC 自身在 runner 进程内为工作负载创建独立的 Job（`KILL_ON_JOB_CLOSE`，禁止 breakaway）。因此直接强杀 MXC runner 时，MXC Job 关闭也会杀掉工作负载；实测尝试 `CREATE_BREAKAWAY_FROM_JOB` 失败（Win32 error 5），未发现存活残留。
- runner 在控制台信号可送达时监听 `SIGINT`/`SIGTERM`/`SIGBREAK` 并调用 `handle.kill()`；但 DSH 的正常终止路径直接杀 Job，不依赖 JS 信号处理器。自动化测试用 fake SDK 的 `process.emit('SIGINT')` 模拟信号到达（不是真实 OS 控制台信号）；真实 Ctrl+C 未自动化。
- 正常退出时 runner 调用 `dispose()`；正常完成的容器每轮 profile 会被清理（自动化断言 temp/profile 消失）。**直接终止 runner** 已有自动化测试：工作负载心跳停止，容器 temp/profile 被清理；另有三并发独立 profile 隔离测试。强杀会跳过 MXC 的优雅 teardown（例如其内部审计/捕获收尾）；实测受测路径无持久容器/守护进程残留，但不能把强杀当作完整清理保证。
- 控制模式下真实目标（如 PTC worker）由 MXC 工作负载 bridge 启动，仍位于 MXC Job 内；自动化验证直接终止 runner 时 target 心跳停止，容器 temp/profile 与临时文件被清理。bridge 不创建额外 Job 或持久进程。
- DSH Job 允许 breakaway；当前“不可逃逸”依赖 MXC 自己的 Job 不允许 breakaway。DSH 自身的已知限制（创建到 Assign 之间的窗口、第二次 `SIGKILL` 对 Job owner 是 no-op）不在本插件控制内。

## 已知限制与与 DSH 的差异

- **ambient 读不是读隔离**：只读模式仍可读取当前用户可读的本地卷内容；这与内置 Windows backend 的读语义一致，但比 MXC 推荐的最小授权更宽。
- **`enforcement: partial` 是真实结论**：容器 temp/profile 在只读模式下可写；带 `ALL_APPLICATION_PACKAGES` 写 ACE 的宿主目录也可能可写。未使用 `deniedPaths`；要求“宿主绝对零写”时当前方案不满足。
- **无插件 Config Schema**：读取范围、额外只读根、网络策略、deny 列表、内部 timeout、是否遵守额外可写根均不可配置；当前为固定实现。`additionalWritableRoots` 的进程层支持已固定开启。
- **与 DSH 提示文本的已知差异**：DSH `sandbox-policy` 的 Windows 提示仍称额外可写根只对文件工具生效、不作用于沙箱子进程；本插件实际上在进程层也授予它们（已通过 `--add-dir` 端到端验证）。提示文本位于 DSH 上游，本插件无法修改；用户应知悉这一差异。
- **pwsh 语义也和 DSH 提示文本不一致**：DSH `pwsh` 工具描述称 Windows 只读沙箱中 PowerShell 运行在 `ConstrainedLanguage`，且两种受限模式都禁止命名管道/管道 stdio。本机 MXC 只读模式实测：`LanguageMode` 为 `FullLanguage`（`[math]::Sqrt(4)` 成功），Node 命名管道服务器与 `spawnSync` 管道 stdio 均成功。这与 MXC 只读容器 temp 可写（`enforcement: partial`）及 ProcessContainer 并非 ACL 受限令牌有关；`-EncodedCommand` 不会改变这些行为。不要依赖上述 DSH 提示作为 MXC 下的安全边界；文件与网络约束仍由 MXC 强制。
- **未采用 `pwsh -EncodedCommand` 专用路径**：评估过用 UTF-16LE base64 消除 PowerShell 脚本参数的引号问题，但需额外 `-OutputFormat Text`（否则 stderr 变成 CLIXML）、Windows PowerShell 5.1 上仍会输出 CLIXML、base64 约 2.67 倍膨胀会显著压低脚本长度上限，而且只覆盖 pwsh 7；其他 argv 仍需要通用序列化器。因此保留通用 `win32-command` 路径，详见 [MXC 接入与实现记录](docs/MXC-INTEGRATION.md) 的 PowerShell 评估。
- **额外可写根必须是物理路径**：DSH 会拒绝 8.3 短路径/符号链接形式的额外根（实测 `--add-dir` 短路径返回 `SandboxInvalidRootError`）；UNC workspace、写根与 cwd（含扩展 UNC、大小写变体，以及解析到 UNC 的目录符号链接）已 fail closed 拒绝；映射网络驱动器、`\\?\Volume{...}` 与长路径未完整实测。
- **工作区内的重解析点未做专项逃逸验证**：workspace 内部创建符号链接/junction 指向外部后再写入的行为依赖 MXC 对 reparse point 的解析；本轮只验证了 DSH 对额外根自身为 junction 的拒绝，未测试“可写根内部的链接指向外部”场景。
- **每轮容器 temp**：`TEMP`/`TMP`/`LOCALAPPDATA` 指向每轮容器 profile，跨调用不保留；依赖固定 `%LOCALAPPDATA%` 或跨命令 temp 的工具需单独验证。
- **无额外只读根配置**：ambient 读仅覆盖当前存在的本地盘符根与未被覆盖的 workspace/cwd；UNC/网络路径的 workspace、写根与 cwd 被拒绝，未映射位置不能通过配置授予。映射网络驱动器（按盘符出现时仍按本地盘符处理）、`\\?\Volume{GUID}` 与长路径的读写行为未完整验证。
- **网络仅验证 loopback**：allow-all 映射已固定，DSH 容器内访问宿主 loopback 已通过测试；真实互联网访问未验证。
- **`describe()` 返回 `undefined`**：DSH 的 runner 身份联合类型没有 MXC；headless JSON 中也不呈现 `enforcement`/`describe()`。拒绝结果的 `[sandbox: file access denied under <mode> mode]` 仍能正确生成。
- **真实模型与 live PTC 未验证**：DSH 端到端曾使用离线 mock Messages 服务；真实 `DEEPSEEK_API_KEY` 路径仍需用户自行验证。live `web` profile 已更新到 0.1.2（含控制通道桥接；0.1.0 时期已手动验证基本 MXC 读写），但 live `code run` 尚未在该 profile 上复测，不能据此断言已修复。
- **控制通道的实现约束**：依赖 DSH 以 overlapped 模式创建/继承 fd 7（验证时 DSH `0.3.0-rc.3` 的 `dsh-subprocess-local` 即如此；当前 `0.3.0-rc.5` 源码核对仍使用 `'overlapped'`）；非 overlapped 的第三方调用方可能出现控制写入延迟或 `end()` 阻塞。插件安装目录必须位于 MXC 只读根下且容器内可读（ambient 本地盘符根默认满足）。控制模式不支持 target stdin；PTC runtime 本身忽略 stdin。桥接额外经过一层 Node 进程与 MXC `'pipes'`，工作负载启动比 `inherit` 多一次进程/管道开销。控制通道只在 Node `v26.15.0`、DSH `0.3.0-rc.3` 上实测；`stdin` 非忽略的其他潜在控制通道调用方未验证。
- **live PTC `code run` 尚未在 0.1.2 上复测**：live `web` profile 已从 0.1.1 更新到 0.1.2（控制通道桥接已随包安装，安装时未做 live `code run` 验收）；真实 live `code run` 端到端仍待复测。自动化已用真实 MXC 工作负载与 DSH 形状的 fd 7 控制管道验证双向控制、PTC 最小环境、大消息/大输出、失败分类与直接终止清理，但尚未在 live profile 上运行真实 `code run`。
- **DSH 最低版本声明未全量实测**：`engines.dsh`/peer 声明 `>=0.3.0-rc.1`；完整 136 项在 DSH `0.3.0-rc.3` 真机环境与当前 `0.3.0-rc.5`（MXC 沙箱外、独立 `DSH_HOME`）通过，`provider/policy/provider-failure` 在 `0.3.0-rc.3`（CLI 安装）与 `0.3.0-rc.4`（仓库 devDependency / 无 `DSH_INSTALL_DIR` 时的回退 peer）下均通过；`rc.1`/`rc.2` 未运行。

## 安装与卸载

建议先在**隔离的 DSH home + 测试 profile** 中验证，不要直接启用日常 profile。以下命令已在本机验证（PowerShell）：

```powershell
$dshHome = Join-Path $env:TEMP ("dsh-mxc-test-" + [guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $dshHome | Out-Null
$env:DSH_HOME = $dshHome          # 必须覆盖；否则会使用当前 live DSH_HOME
$ws = Join-Path $dshHome 'workspace'
New-Item -ItemType Directory -Path $ws | Out-Null
Push-Location $ws

# 首次会初始化 headless profile，并链接本仓库
dsh plugin --profile headless add 'D:/DevelopmentTool/dsh-plugins/dsh-sandbox-mxc'

# 检查组合：应看到 sandbox 被本 bundle 禁用，并插入 sandbox-mxc
dsh --profile headless --dump-config | Select-String 'sandbox'
```

`dsh plugin add` 使用 pnpm `link:`，仓库后续改动会在下次运行时生效；`peerDependencies` 警告可忽略（DSH 运行时使用宿主自己的 `@deepseek-ai/dsh-sandbox`）。`file:` 安装首次可能因 `koffi`/`node-pty` 构建脚本被 pnpm 阻止而失败；如需固定快照，可用 `--ignore-scripts`。

使用示例（headless 需要模型凭据；离线 mock 时由 mock 注入 dummy key 与 base URL）：

```powershell
# 只读：workspace 写入被拒，读取仍允许
dsh --profile headless --permission-mode read-only --approval-policy never `
  --json "Use pwsh to try writing a file in the workspace"

# 工作区可写；--add-dir 必须是物理绝对目录
dsh --profile headless --permission-mode workspace-write --approval-policy never `
  --add-dir 'C:\path\to\extra' --json "Use pwsh to write inside the workspace and the extra directory"
```

- 真实模型运行需要 `DEEPSEEK_API_KEY`（启动环境、`<cwd>/.env` 或 `$DSH_HOME/.env`）；headless 不使用 Web/GUI 中保存的登录凭据。
- 额外可写根只接受物理绝对目录；8.3 短路径或符号链接会被 DSH 拒绝。
- 卸载（先停止使用该 profile 的进程）：

```powershell
dsh plugin --profile <profile> remove @local/dsh-sandbox-mxc
```

移除后内置 `sandbox` 行恢复。安装前确认该 profile 能接受 MXC T1 的上述限制；回滚即移除 bundle。

## 开发与测试

```powershell
npm install
$env:DSH_INSTALL_DIR = 'D:\DevelopmentTool\nodejs\node_modules\@deepseek-ai\dsh'
npm test
```

### 发布打包

```powershell
npm run pack:dist
```

产物写入 `dist/local-dsh-sandbox-mxc-<version>.tgz`。脚本使用仓库内 `.npm-cache/`，不依赖全局 npm cache；`dist/` 与 `.npm-cache/` 均被 git 忽略。

- 测试使用 Node 内置模块与 DSH peer：优先从 `DSH_INSTALL_DIR` 指向的已安装 DSH 解析；未设置或无法解析时回退到仓库 devDependencies（当前为 `dsh-sandbox@0.3.0-rc.4`），避免 provider/policy 测试静默跳过。MXC 集成测试在本机 BaseContainer 不可用时跳过（`test/support/mxc-host.mjs` 独立于被测代码，并要求所有 `processcontainer` 条目为 BaseContainer、具备 loopback 与全部 UI 限制能力）。`npm test` 以 `--test-concurrency=1` 运行，避免并发 MXC 容器互相干扰。
- 注意：在 MXC 沙箱会话内（例如启用本插件的 live `web` profile）运行 `npm test` 时，真实 MXC 集成用例会尝试嵌套启动 MXC 并以 `CreateProcessSecurityEnvironment failed (HRESULT = 0x800706D9)` 失败；完整 136 项需在 MXC 沙箱外的宿主终端运行。
- 当前工作树（MXC SDK `1.3.0` + DSH `0.3.0-rc.5`）在 MXC 沙箱外、独立 `DSH_HOME` 中运行 `npm test`：136 pass / 0 fail / 0 skip，约 55.9 秒；覆盖率模式同样 136 pass / 0 fail / 0 skip，约 53.4 秒，全文件 98.96% 行 / 96.03% 分支 / 98.95% 函数，与 1.2.0 基线一致。
- 同一工作树（MXC SDK `1.3.0`）在本次 MXC 沙箱会话内运行 `npm test`：110 pass / 20 fail / 6 skip；20 项失败与升级前一致，均为嵌套 MXC 启动失败（`CreateProcessSecurityEnvironment failed (HRESULT = 0x800706D9)`），非 MXC 用例（含 manifest/T1/假 SDK/失败分类）通过。
- 在 MXC SDK `1.2.0` 验证机上 136 项测试全部通过，正常约 65–75 秒；覆盖：清单/行尾/语法；Windows 命令行序列化；路径/卷根/设备命名空间/扩展 UNC/覆盖；T1 校验（含 UI 能力与警告语义）；payload/CLI；请求构建；Host `LOCALAPPDATA` 读取与用户目录兜底（明确忽略 TEMP/TMP）；provider 映射、拒绝、并发冷启动合并（single-flight）与 abort；provider→runner roundtrip；真实 MXC 读写/退出码（含负值和大 32 位值）/特殊 cwd/env/argv fuzz/loopback/cmd/PowerShell/PTC 最小环境；三并发 profile 隔离；直接终止 runner 后的工作负载与 profile 清理；启动失败、生命周期错误与工作负载失败区分；DSH 控制通道帧编解码、proxy 背压/错误分支、真实 MXC 中 DSH 形状 fd 7 的双向控制与大消息/大输出、控制模式 PTC 最小环境、目标启动失败分类、缺少 fd 7 的 fail-closed 与控制模式直接终止清理。
- 覆盖率（MXC SDK `1.3.0` 升级后重跑，与 `1.2.0` 基线一致；`node --test --experimental-test-coverage --test-concurrency=1 "test/*.test.mjs"`）：全文件行覆盖 98.96%、分支 96.03%、函数 98.95%。未覆盖行包括 `paths.js` 的 realpath 后 stat 竞争、`runner-policy.js` 的不可达 Buffer 解码 catch、`local-app-data.js` 的 `os.homedir()` 抛错分支、`runner.js` 控制通道启动失败时的 finally 清理分支，以及 `control-proxy.js` 的少量防御性 catch/超时分支；分支缺口主要在 `runner.js`（76.92%）、`control-proxy.js`（86.25%）、`errors.js`（94.12%）、`local-app-data.js`（93.94%）与 `control-frames.js`（96.97%）。`--experimental-test-coverage` 会给 Node 子进程注入 `NODE_V8_COVERAGE`，测试仅在覆盖率模式下忽略由此产生的“无法写宿主 coverage 目录”stderr 噪声，其余 stderr 仍逐字断言。
- runner 手动接口（`src/runner-cli.js`）为 `node runner.js --policy <base64url-json> -- <argv...>`；无效输入会以 `mxc-runner: ...` + 127 拒绝且不启动工作负载。
- 文档与行尾由 `test/manifest.test.mjs` 检查；`.gitattributes` 强制 LF。修改后可用 `git add --renormalize .` 与 `git ls-files --eol` 核对。

### 验证摘要

本机已验证：

- `npm test`（MXC SDK `1.3.0` + DSH `0.3.0-rc.5`，MXC 沙箱外独立 `DSH_HOME`；`1.2.0` 基线同样通过）：136 项测试全部通过（136 pass / 0 fail / 0 skip，升级后约 55.9 秒；含真实 MXC 集成测试、PTC 最小环境启动测试与 DSH 形状 fd 7 控制通道端到端测试）。覆盖率模式重跑同样 136 pass / 0 fail / 0 skip（约 53.4 秒），全文件 98.96% 行 / 96.03% 分支 / 98.95% 函数，与 1.2.0 基线一致。
- 控制通道（0.1.2）：真实 MXC 中通过 overlapped fd 7 模拟 DSH 启动 runner；验证 target 先发控制帧、双向 ping/pong、96 KiB 双向大控制消息（sha256 精确校验）、128 KiB stdout 与 96 KiB stderr 原样转发、PTC 最小环境 + Host `LOCALAPPDATA` hint、退出码 7/0 透传、target 启动失败分类、缺少 fd 7 时启动前 fail-closed，以及直接 kill runner 后 target 心跳停止与容器 temp/profile 清理。帧编解码与 proxy 背压/错误分支另有单元测试；目标进程的 stdin 在控制模式下不支持（PTC 使用 `stdin: 'ignore'`）。
- 隔离 headless profile + 离线 mock Messages 服务（未使用真实 key）：`workspace-write` 基线、`read-only` 写拒绝与读允许、`workspace-write` 工作区/额外根可写与外部拒绝、`read-only` 忽略额外根、`--add-dir`、（修复前基线）缺失 `LOCALAPPDATA` 的 runner failure 分类、硬超时杀进程树且无残留。该 mock 验证工具为一次性本地脚本，未纳入仓库；修复后的 PTC `LOCALAPPDATA` 路径由 `npm test` 与真实 MXC PTC 最小环境测试覆盖，隔离 headless 未重跑；自动化验证以 `npm test` 与上述 runner 集成测试为准。
- DSH Job / MXC Job 生命周期实验：超时/取消终止 runner 与工作负载；直接杀 MXC runner 时 MXC Job 清理工作负载（其中直接终止清理已自动化）；强杀 DSH Job owner；breakaway 逃逸被拒；MXC 内部 timeout；未发现 `wxc-*`/`mxc-*` 持久守护进程或残留工作负载。
- 额外手动核对（尚未加入自动化测试）：MXC 只读下 pwsh 为 `FullLanguage`、命名管道与管道 stdio 可用；`pwsh 7` 的 `-EncodedCommand` 错误/进度输出行为及 `-OutputFormat Text` 的影响，见 [MXC 接入与实现记录](docs/MXC-INTEGRATION.md)。
- 真实模型路径、真实互联网、映射网络驱动器/`\\?\Volume{GUID}`/长路径、可写根内重解析点逃逸、DSH Job 超时自动化与真实 OS 控制台信号未完整实测；UNC 路径已改为 fail closed 并有自动化覆盖。live `web` profile 已安装 0.1.2，但尚未运行 0.1.2 的 live `code run`；控制通道只用真实 MXC + 模拟 DSH fd 7 的自动化与手动探测验证，真实 DSH PTC runtime 端到端仍待复测。见上文限制。

## 目录结构

```text
.
├─ index.js                 # 插件入口：导出 MxcSandboxProvider
├─ runner.js                # MXC runner 入口（payload → request → probe → spawn → exit）
├─ src/
│  ├─ provider.js           # ctx.sandbox 提供方：策略映射、T1 host 校验、runner argv
│  ├─ policy.js             # DSH SandboxPolicy → runner 策略（ambient 读、可写根）
│  ├─ runner-policy.js      # runner payload 编码/校验
│  ├─ runner-cli.js         # runner 参数严格解析
│  ├─ runner-request.js     # runner 侧 MXC ContainerRequest 构建（argv/cwd/env/UI/网络）
│  ├─ subprocess-control.js # DSH 控制 marker/fd 7 检测、继承 Socket、bridge argv
│  ├─ control-frames.js     # bridge 帧编解码与 raw fallback
│  ├─ control-bridge.js     # 容器内 bridge：目标 fd 7、stdout/stderr/控制转发
│  ├─ control-proxy.js      # runner 侧 MXC pipes ↔ 继承 fd 7 代理与背压
│  ├─ local-app-data.js     # Host LOCALAPPDATA 读取与用户目录兜底（忽略 TEMP/TMP）
│  ├─ t1.js                 # BaseContainer T1 校验器 + 动态 SDK 加载
│  ├─ win32-command.js      # Windows 命令行精确序列化
│  ├─ paths.js              # Windows 路径完全限定/卷根/覆盖/去重/盘符枚举
│  ├─ contract.js           # 127/前缀、denial 签名、runner failure 规则、partial
│  └─ errors.js             # 单行、限长错误详情
├─ cordis.patch.yml         # 禁用内置 sandbox，插入 sandbox-mxc
├─ locale/{en,zh}.json      # Plugin Manager 显示元数据
├─ docs/
│  ├─ ARCHITECTURE.md       # 实际架构、seam、生命周期与验证
│  └─ MXC-INTEGRATION.md    # 决策记录、MXC 实测、实现细节、验证与未覆盖项
├─ test/                    # 清单/行尾、单元、provider、runner 集成测试与支持文件
├─ icon.svg
└─ package.json
```

## 实现清单

- [x] 安装并精确锁定 `@microsoft/mxc-sdk@1.2.0`；核对 Node/OS 要求与可选 NVX runtime。
- [x] 调研 MXC 1.2.0 的 BaseContainer T1 边界、DSH 模式映射与实测行为（UI、文件系统、ACL、temp、网络、拒绝分类）。
- [x] 将依赖升级并精确锁定 `@microsoft/mxc-sdk@1.3.0`，同步 lockfile 与 manifest 断言；核对 typed V1 API、T1 探测字段、环境变量覆盖限制、PTY 传输变化与新增 dev-only services 策略（无破坏性变化；见 MXC 记录 8.4）。
- [x] 实现 provider/runner 共享的 T1-only 校验；不可用时 fail closed，不降级；host 校验缓存成功结果并合并并发冷启动，runner 每次做请求级 probe。
- [x] 处理 PTC `code run` 最小环境：provider 每次 `confine()` 读取 Host `LOCALAPPDATA` 并随 payload 传递；runner 缺省时按 Host hint → 用户 `AppData\Local` 兜底（不使用可能指向任意位置的 `TEMP`/`TMP`）；新增 PTC 最小环境真实 MXC、假 SDK、provider per-confine 与路径辅助测试。
- [x] 把 DSH `SandboxPolicy` 映射为 runner 策略与 MXC `ContainerRequest`（ambient 读、workspace/额外可写根、UI、固定 allow-all 网络、路径校验、卷根拒绝）。
- [x] 实现 runner：策略解析、Windows argv/命令行转换、继承 stdio、退出码转发、信号处理、dispose。
- [x] 桥接 DSH 子进程控制通道（PTC `code run` 的 fd 7）：仅对 `DSH_SUBPROCESS_CONTROL=pipe` 启用，容器内 bridge + runner 侧 proxy，`MXC1` 帧编解码、raw fallback、双向背压、target 启动失败分类、缺少 fd 7 的启动前 fail-closed；真实 MXC 端到端（overlapped fd 7、PTC 最小环境、大消息/大输出、直接终止清理）与单元/代理测试通过。
- [x] 校准 `denialSignatures`、`runnerFailureRules` 与 `enforcement: partial`；区分启动前失败与工作负载拒绝/退出。
- [x] `describe()` 保持 `undefined`（受 DSH 封闭 runner 联合类型限制）。
- [x] 添加单元/假 SDK/真实 MXC 集成测试（含并发冷启动合并 single-flight、wrapper 长度、空环境、UNC fail closed、三并发、直接终止清理、退出码/cwd/argv/env 边界）、隔离临时 profile 的 DSH headless 端到端验证（离线 mock）、额外可写根、启动失败分类、超时/取消/清理验证。
- [x] 评估 `pwsh -EncodedCommand` 专用处理；确认其输出格式/长度/5.1 回退代价后未采用，保留通用 Windows 命令行序列化。
- [ ] MXC 专属 Config Schema（读取范围、额外只读根、网络、deny 列表、内部 timeout 等）；当前为固定决策实现。
- [ ] 真实模型 key、真实互联网、映射网络驱动器/`\\?\Volume{GUID}`/长路径、崩溃/启动窗口、可写根内重解析点逃逸与 DSH Job 超时自动化的完整矩阵。
- [ ] DSH 上游提供 MXC runner 身份后再决定 `describe()` 返回值。
- [x] 将插件版本升至 `0.1.3` 并生成 `dist/local-dsh-sandbox-mxc-0.1.3.tgz`。
- [ ] 手动安装 `dist/local-dsh-sandbox-mxc-0.1.3.tgz` 到 live `web` profile，复测真实 PTC `code run` 端到端并更新 live profile 版本记录。
- [x] 在 MXC 沙箱外、独立 `DSH_HOME` 中完成 DSH `0.3.0-rc.5` + MXC SDK `1.3.0` 的完整 136 项 `npm test` 与覆盖率模式（两者均 136 pass / 0 fail / 0 skip；覆盖率 98.96% 行 / 96.03% 分支 / 98.95% 函数）。

## 参考

- 本仓库：[MXC 接入与实现记录](docs/MXC-INTEGRATION.md)、[架构与实现](docs/ARCHITECTURE.md)
- DSH（安装版本）文档：`docs/subsystems/sandbox.md`、`docs/user/develop/basic/publish.md`
- `@deepseek-ai/dsh-sandbox`：`SandboxProvider`、`ConfinedArgv`、`SandboxUnavailableError`、`SandboxInvalidRootError`
- `@deepseek-ai/dsh-sandbox-local`：内置 Windows ACL backend 的替换目标
- Microsoft MXC：<https://learn.microsoft.com/windows/apps/develop/mxc/>、<https://github.com/microsoft/mxc>
