# 架构与实现

> **状态：** provider/runner 已实现；仓库版本 0.1.3 将 MXC SDK 升级到 1.3.0；0.1.2 在 MXC SDK 1.2.0 下通过 136 项自动化测试（单元、假 SDK 失败分类、真实 MXC 集成、DSH 形状控制通道、PTC 最小环境、三并发与直接终止清理）、此前隔离 DSH headless profile 端到端验证（离线 mock 模型）以及超时/取消/清理实验。当前 0.1.3 工作树（`@microsoft/mxc-sdk@1.3.0`）已在 MXC 沙箱外、独立 `DSH_HOME` 中通过同一完整 136 项（DSH `0.3.0-rc.5`，136 pass / 0 fail / 0 skip，约 55.9 秒）与覆盖率模式（136 pass / 0 fail / 0 skip，约 53.4 秒；98.96% 行 / 96.03% 分支 / 98.95% 函数，与 1.2.0 基线一致）；typed V1 接口与 T1 探测字段核对无破坏性变化。0.1.2 在 0.1.1 的 PTC `LOCALAPPDATA` 修复之上，桥接 DSH 子进程控制通道（fd 7）；live `web` profile 仍为 0.1.2（由仓库 `dist/local-dsh-sandbox-mxc-0.1.2.tgz` 快照安装）；0.1.3 发布包已生成、待手动安装，live `code run` 端到端尚未在该 profile 上复测。决策记录、MXC 实测与未覆盖项见 [MXC 接入与实现记录](MXC-INTEGRATION.md)。

## 1. 目标与边界

用自定义 `ctx.sandbox` 提供方替换 DSH 在 Windows 上的内置 `windows-acl` 实现。范围只覆盖 sandbox seam；`sandbox-policy`、`pwsh-sandbox`、`fs-sandbox` 等消费者保持原样。

- 包：`@local/dsh-sandbox-mxc`
- bundle：`cordis.patch.yml`，仅 `win32`
- 运行时：DSH `>=0.3.0-rc.1`，Node `^24.22.3 || >=26.13.1`
- 后端：Microsoft Execution Containers（MXC），`@microsoft/mxc-sdk@1.3.0`（精确锁定；已在 MXC 沙箱外独立 `DSH_HOME` 中通过完整 136 项，1.2.0 基线同样通过）
- 硬性范围：仅 ProcessContainer + BaseContainer（T1）；不支持 T2/T3（AppContainer BFS / DACL）或 ProcessContainer 之外的 backend；不降级、不回退、不执行原始 argv

## 2. 组合与替换

DSH base 中的相关行：

| id | 包 | 作用 |
| --- | --- | --- |
| `sandbox` | `@deepseek-ai/dsh-sandbox-local` | 提供 `ctx.sandbox`，在 Windows 上选择 `windows-acl` |
| `sandbox-policy` | `@deepseek-ai/dsh-sandbox-policy` | 解析每次调用的模式、workspace 与额外可写根 |
| `pwsh-sandbox` | `@deepseek-ai/dsh-pwsh-sandbox` | Windows 上消费 `ctx.sandbox` 的 shell 执行器 |
| `fs-sandbox` | `@deepseek-ai/dsh-fs-sandbox` | 按策略约束文件工具 |

本 bundle 的 patch：

```yaml
- id: sandbox
  disabled: true
- insert:
    - id: sandbox-mxc
      name: '@local/dsh-sandbox-mxc'
```

结果：Windows 上内置 `sandbox-local` 不加载，`windows-acl` 不会被选择；`sandbox-mxc` 注册 `ctx.sandbox`。非 Windows 由 `dsh.bundle.platforms: ["win32"]` 在组合前跳过整个 bundle。

注意事项：

- 不要同时启用内置 `sandbox` 行，否则两个提供方会竞争同一个 `sandbox` 服务。
- 禁用内置行也会使其附带的 Windows ACL 诊断 skill 不加载；本插件不提供替代诊断 skill。
- linked checkout 需在 `peerDependencies` 与 `devDependencies` 中声明 `@deepseek-ai/dsh-sandbox`，让 DSH 运行时使用安装副本；已在隔离 profile 中验证该解析路径。

## 3. Seam 契约与 provider

`SandboxProvider`（`@deepseek-ai/dsh-sandbox`）要求 `confine(argv, policy, signal)` 返回 `ConfinedArgv`：`argv`、`enforcement`、`denialSignatures`、`runnerFailureRules`；不能静默返回未受限 argv。

`MxcSandboxProvider`（`src/provider.js`）的 `confine()`：

1. 检查 `signal`；只接受 `read-only` / `workspace-write`（其余，包括误传的 `danger-full-access`，直接拒绝）。
2. 先调用 `toWindowsCommandLine(argv)` 校验 argv 形状、NUL 与 Windows 命令行长限制，再进行策略/主机工作。
3. `buildRunnerPolicy(policy)` 映射为 runner payload（见第 4 节）；非法路径抛 `SandboxInvalidRootError`，卷根写授权等 fail closed。
4. 构建完整 runner argv 后再用 `toWindowsCommandLine()` 校验整行长度；调用方 argv 单独合法仍可能因 node/runner/payload 开销超过 32766 字符，必须在 host 校验前拒绝，避免到 DSH spawn 才报 `ENAMETOOLONG`。
5. 首次调用时动态加载 MXC SDK，执行 host 级 T1 校验：Windows、`isSupported`、`availableMethods` 含 `processcontainer`、`isolationTier === 'base-container'`、**所有** `processcontainer` 条目均为 `base-container` 且具备 `ingressHostLoopbackAllow`、10 项 UI 限制能力均为 true。并发冷启动共享一次在途校验；任何失败抛 `SandboxUnavailableError`（`SANDBOX_UNAVAILABLE`），不返回 argv。
6. 返回完整 runner argv（见下）、`enforcement: 'partial'`、denial 签名副本和 runner failure 规则副本。

```text
[process.execPath, <runner.js 绝对路径>, '--policy', <base64url(JSON)>, '--', ...callerArgv]
```

`describe()` 未覆写，返回 `undefined`。原因：`SandboxBackendDescription.runner` 的类型只允许 `bwrap | landlock | seatbelt | windows-acl`；MXC 没有对应身份。可选后续：推动 DSH seam 增加自定义 runner 标识；不映射为 `windows-acl` 或其他内置 runner。

### 3.1 Host 校验缓存与并发合并

MXC host 能力查询在本机每次约 2–4 秒。provider 把**成功**的 host 校验缓存在进程级模块变量中：

- 只缓存成功；失败保持不缓存，后续调用仍会重新尝试并 fail closed。
- 并发冷启动共享同一个在途校验 Promise（single-flight）：多个并发 `confine()` 只执行一次 `loadMxcSdk + preflightBaseContainerHost`，成功/失败后清除在途状态；每个调用方仍等待共享结果后检查自己的 `signal?.throwIfAborted()`，因此单个调用方 abort 不会取消其他调用方共享的校验。本机 3 个并发冷调用实测约 7.6 秒（修复前约 19.1 秒）；假 SDK 测试覆盖并发成功、共享失败后重试，以及校验在途时 abort 单个调用方。
- 缓存仅覆盖 provider 的 host/backend 发现；runner 每次启动前都对实际 `ContainerRequest` 调用快速 `probe()` 并校验 T1 事实（tier、`needsDaclAugmentation: false`、BaseContainer API、host loopback、10 项 UI 能力），因此 host 状态变化后仍会拒绝启动。
- `PlatformSupport.isolationWarnings`、`ProbeOutput.warnings` 与 `AvailableBackend.warnings` 是可选能力的诊断信息，当前 MXC 仅用于 identity-less loopback proxy 查询失败；它们不作为 T1 事实。T1 所需的 tier、DACL、API、loopback 与 UI 能力已逐项显式校验；若未来 SDK 把降级写入 warnings，需在升级时重新评估是否改为拒绝。
- 代价：首个受限命令支付一次 host 查询；后续命令只做请求级 probe。缓存粒度是 Node 进程，不是持久配置。

### 3.2 Runner failure 与 denial 契约

`src/contract.js` 定义共享常量：

- 启动前失败：退出码 `127`、stderr 单行前缀 `mxc-runner: `。
- `RUNNER_FAILURE_RULES`：`[{ allowedExitCodes: [127], fatalSignatures: ['mxc-runner: '] }]`。
- `DENIAL_SIGNATURES`：`access is denied`、`access to the path`、`permission denied`、`operation not permitted`。
- `ENFORCEMENT = 'partial'`。

DSH 消费者先按退出码门检查 runner failure，再对 stderr 各非 informational 行做大小写不敏感匹配；denial 仅在非零退出且 stderr 匹配签名时成立。工作负载退出 `127` 不带 `mxc-runner: ` 前缀，因此不会被误判为启动失败（已有测试）。

## 4. 策略映射

实现位于 `src/policy.js`（provider）与 `src/runner-policy.js` / `src/runner-request.js`（runner）。确认的语义：

| DSH 输入 | 映射 |
| --- | --- |
| `read-only` | `readwritePaths: []`；`readonlyPaths` = 当前存在的本地盘符根 + 未被覆盖的 workspace（物理路径）；忽略 `additionalWritableRoots`。缺失或卷根 workspace 按设计接受，只是不加入只读根；非绝对路径或解析到 UNC 的 workspace 拒绝。 |
| `workspace-write` | `readwritePaths` = canonical workspace + `additionalWritableRoots`（`workspaceWritableRoots(policy)`，DSH 校验存在/目录/非符号链接）；`readonlyPaths` = 当前存在的本地盘符根。workspace 必须存在、为目录、非卷根、非 UNC 且不能解析到 UNC。 |
| cwd | runner 构建请求时把未覆盖的物理 cwd 加入 `readonlyPaths`（不会使其可写）；原始或解析后的 UNC/网络 cwd 直接拒绝。 |
| `additionalWritableRoots` | 仅在 `workspace-write` 进入 `readwritePaths`；卷根或 UNC 由本插件拒绝（`SandboxInvalidRootError`）；`read-only` 忽略。 |
| `danger-full-access` | 消费者不调用 `confine`；误传时拒绝。 |
| `sessionId` | 无 MXC 等价物；不复刻 per-session 私有 temp。 |
| 超时 / 取消 | 不设置 MXC `timeoutMs`；由 DSH 消费者外部终止（Job）。 |
| 网络 | 固定 `egress.default: allow`、`ingress.default: allow`、`hostLoopback: allow`。 |
| UI | 固定 `ui: { disable: false }`；其余字段保持默认拒绝；host 的 10 项 `uiCapabilities` 必须全部为 true。 |
| 环境 | 完整转发 runner 环境；`SystemRoot` 要求调用方提供且非空/非纯空白；`LOCALAPPDATA` 缺失时依次使用 provider 每次 `confine()` 读取的 Host 值（`hostLocalAppData`）、用户已知 `AppData\Local`；`TEMP`/`TMP` 可能指向任意位置，明确不参与推导；显式空/纯空白仍拒绝；`inheritDefaultEnvironment: false`。 |
| `deniedPaths` | 省略（无插件配置，不生成 deny 列表）。 |

卷根限制：MXC 1.2.0 实测中 `readwritePaths` 的卷根不级联授予写权限，无法表达“可写整个卷”。`workspace-write` 下 workspace 或额外根为卷根时 fail closed；`read-only` 的只读卷根是 ambient 读的实现方式。`readonlyPaths` 卷根级联读是 1.2.0 的实测行为，1.3.0 升级后尚未单独复核该语义。

### 4.1 Runner payload

provider 编码为单参数 base64url JSON；schema v1：

```json
{
  "version": 1,
  "mode": "workspace-write",
  "workspaceRoot": "C:\\work",
  "readwritePaths": ["C:\\work", "D:\\extra"],
  "readonlyPaths": ["C:\\", "D:\\"],
  "hostLocalAppData": "C:\\Users\\u\\AppData\\Local"
}
```

- 最大 JSON 16384 字节；编码长度设上限；校验绝对 Windows 路径、无 NUL、拒绝 UNC、去重、未知字段丢弃。
- `hostLocalAppData` 是可选字段：provider 在每次 `confine()` 读取 Host 的 `LOCALAPPDATA`，仅当它是存在的本地非卷根目录时写入。runner 校验其为绝对本地非卷根路径，并仅在调用方环境缺少 `LOCALAPPDATA` 时使用；调用方显式值优先，显式空/纯空白仍是启动前错误。该字段使 PTC `code run` 的最小环境（仅保留 PATH/PATHEXT/SYSTEMROOT/WINDIR/TEMP/TMP）能够拿到真实 Host LocalAppData。
- `read-only` 不得携带 `readwritePaths`；`workspace-write` 至少一个写根且必须包含 `workspaceRoot`；写根不得为卷根。
- runner 严格解析 `--policy <payload> -- <argv...>`；payload 无效、分隔符缺失、argv 为空等一律启动前失败。调用方 argv 原样保留（包括 `--policy`、`--` 等 token）。

## 5. Runner 执行流程

`runner.js` + `src/runner-request.js`：

1. 解析 CLI → 解码/校验 payload → 构建 MXC 请求。
2. 重新校验写路径：必须存在目录、物理路径一致（拒绝 junction/短路径混用）、非卷根；cwd 必须为现有物理目录。
3. 序列化 `ContainerRequest.command`（Windows 规则）；`workingDirectory` 显式设置为物理 cwd（不依赖 MXC 默认选择）。
4. 加载 MXC SDK；`probe(request)` 并强制 T1 事实（tier、DACL、API、loopback、10 项 UI 能力）。异常/不满足 → 启动前失败。
5. 安装 `SIGINT`/`SIGTERM`/`SIGBREAK` 处理器；普通模式 `spawnWithExtendedOptions(request, { stdio: 'inherit' })`；若检测到 `DSH_SUBPROCESS_CONTROL=pipe`，先打开继承的 fd 7、把请求命令包成 `src/control-bridge.js -- <caller argv...>`，再以 `stdio: 'pipes'` 启动（见 5.2）。
6. `spawn` 成功后置 `started = true`；普通模式 `await handle.wait()`，控制模式 `await runBridgedWorkload()`；校验结果为对象且 `exitCode` 为整数（否则按生命周期错误处理，不能静默退出 0）；把 `exitCode` 写入 `process.exitCode`；`finally` 移除信号处理器、关闭遗留控制 socket 并 `dispose()`。
7. 仍未启动时的任何错误 → 单行 `mxc-runner: ` + 退出 127；已启动后的错误（含 wait 失败、无效 wait 结果、dispose 失败）→ 中性 `mxc: workload lifecycle error: ...` + 退出 1，不带 fatal 前缀。

Windows 命令行规则（`src/win32-command.js`）：按 MS C runtime / `CommandLineToArgvW` 规则转义，覆盖空格、制表符/换行、引号、尾随反斜杠（含引号前反斜杠加倍）、空参数、Unicode；总长度上限 32766 字符。不隐式包 `cmd.exe /c`。测试包括单元与实际 MXC roundtrip（含空串、引号、尾随反斜杠、换行、Unicode）。

已评估针对 DSH `pwsh` 固定 argv 使用 `-EncodedCommand`（UTF-16LE base64）以省去脚本参数转义的方案：pwsh 7 需附加 `-OutputFormat Text` 才避免 stderr CLIXML，Windows PowerShell 5.1 仍输出 CLIXML，且 base64 约 2.67 倍膨胀、只覆盖 pwsh 7；其他 argv 和引导仍须通用序列化器。因此未引入专用路径；完整实测见 [MXC 接入与实现记录](MXC-INTEGRATION.md) 的 4.7。

路径/环境校验：workspace、写根与 cwd 拒绝 UNC/网络路径；原始 cwd 非绝对/设备命名空间/缺失时拒绝；写根必须是物理路径、存在目录且非卷根。`buildChildEnvironment` 过滤 `undefined`，拒绝非字符串、空 key、NUL，原样保留键名（例如 `SystemRoot`），大小写不敏感校验必需变量存在且非空/非纯空白。`LOCALAPPDATA` 缺失时依次使用 payload 的 `hostLocalAppData` 和 `os.homedir()\AppData\Local`；都不可用时仍按 `environment is missing required MXC variable LOCALAPPDATA` 拒绝。`TEMP`/`TMP` 可能指向任意位置，明确不参与推导。PTC `code run` 的最小环境因此可在 provider 提供 Host hint 时启动。PSEC 仍会把 `TEMP`/`TMP`/`LOCALAPPDATA` 覆盖为每轮容器 profile（`...\Packages\sandbox.{GUID}\AC`，temp 在其 `\Temp`）。

### 5.1 启动失败的判定

- `probe` 失败、请求构造失败、SDK 加载失败、`spawnWithExtendedOptions` 拒绝（包括 MXC `CreateProcessW` 失败）：`started` 仍为 `false` → 127 + `mxc-runner: `。
- `spawnWithExtendedOptions` 在返回前失败时，SDK 走自身的失败清理路径（`beginFailedSpawnCleanup` / `createSandboxProcess`）；本机实测不存在的可执行文件返回 `mxc-runner: backend_error: CreateProcessW failed ...` 且退出 127，未观察到可运行工作负载残留。
- spawn 成功后的 `wait`/`kill`/`dispose` 失败或 `wait()` 返回非法退出码属于已启动后错误，输出中性诊断并退出 1；工作负载正常退出后 `dispose()` 抛错仍保留工作负载退出码。
- 假设 MXC SDK 的 `spawnWithExtendedOptions` 拒绝代表工作负载未启动/已清除。若 SDK 在原生进程已创建后（例如 `MxcProcess` 构造失败）抛错，runner 无法获得句柄，仍会按启动失败分类，由 SDK 异步释放 driver；该极低概率边界未在真实主机观察到，记录于 MXC 文档 8.1。

### 5.2 DSH 子进程控制通道（PTC `code run`）

DSH 的 PTC runtime 需要额外继承的 fd 7 控制管道（环境 `DSH_SUBPROCESS_CONTROL=pipe`）；`dsh-subprocess-local` 在 Windows 上以 Node `'overlapped'` stdio 模式创建该管道。MXC 的 `stdio: 'inherit'` 只转发标准三流，**不转发 fd 7**，因此 0.1.1 及之前版本会把 marker 原样交给工作负载，PTC worker 在容器内 `new Socket({ fd: 7 })` 得到 `ERR_INVALID_FD_TYPE: Unsupported fd type: UNKNOWN`，DSH 报 `code run failed (worker-exit)`。

0.1.2 的结构（仅当 `isSubprocessControlRequested(process.env)` 为 true 时启用）：

```text
DSH ── fd 7 (overlapped) ── runner.js proxy ── MXC pipes ── control-bridge.js (MXC workload) ── fd 7 (overlapped) ── target (PTC worker)
```

- **runner**（`runner.js` + `src/subprocess-control.js` + `src/control-proxy.js`）：打开继承的 fd 7；请求命令由 `src/runner-request.js` 用 `buildControlBridgeArgv()` 包装；MXC `stdio: 'pipes'`。proxy 把继承 socket 的字节写到 bridge stdin，把 bridge stdout 原始字节写到 runner stdout，解码 bridge stderr 帧后把 control 帧写到继承 socket、stderr 帧写到 runner stderr；处理双向背压、目标退出后的流排空和 control socket 关闭。DSH PTC 自身的 stdin 为 ignore，控制模式不支持 target stdin。
- **bridge**（`src/control-bridge.js`）：在 MXC 工作负载内启动 target，target 的 fd 7 使用 `'overlapped'`（与 DSH 一致；普通 `'pipe'` 在 Windows Node 上可能延迟写/阻塞 `end()`），env 继续包含 marker。桥接关系：bridge stdin → target fd 7（原始字节）；target stdout → bridge stdout（原始字节）；target stderr 与 target fd 7 读到的数据 → bridge stderr 帧。target 退出码原样返回；target 启动失败/被信号终止返回 1 并输出 `mxc-control-bridge: ...` 诊断。
- **帧格式**（`src/control-frames.js`）：`MXC1` 魔数（4 字节）+ 类型（1 字节：1=control、2=stderr）+ 大端 payload 长度（4 字节）+ payload；单帧上限 16 MiB。解码器遇到非法魔数/类型/超长或 bridge 崩溃产生的原始 stderr 时进入 raw 透传模式，不再按协议解释。
- **关闭顺序**：target 退出后，proxy 等待 MXC stdout/stderr 排空与解码器 flush，再关闭继承的 control socket；不等待 DSH 先关闭，因为 DSH 通过 runner 进程退出感知 worker-exit。bridge 的 target 是 MXC 工作负载的子进程，仍在 MXC Job 内；直接终止 runner 时 MXC Job 清理 bridge 与 target。
- **失败分类**：marker 存在但 fd 7 缺失/无效时，在 MXC 启动前失败（`mxc-runner: ...` + 127，工作负载不启动）；bridge 在已启动的 MXC 工作负载内启动 target 失败时，走工作负载退出码 1，不带 `mxc-runner:` 前缀，避免被 DSH 误判为 `SANDBOX_UNAVAILABLE`。
- **依赖**：DSH 必须以 overlapped 模式创建/继承 fd 7（验证于 `0.3.0-rc.3`；当前 `0.3.0-rc.5` 源码核对仍使用 `'overlapped'`）；bridge 脚本必须能由容器内 Node 读取（插件目录位于 ambient 只读根下）；目标 argv 仍由 `buildWorkloadRequest` 校验 MXC 命令行长度（bridge 包装命令不包含 payload，通常短于外层 runner wrapper）。

## 6. 进程生命周期与清理

本插件不设内部超时、不创建 detached 进程、不自行调用 `taskkill`；生命周期由两层 Job 管理：

1. **DSH Job**：`dsh-subprocess-local` 使用私有 runner 创建 Job（`KILL_ON_JOB_CLOSE | BREAKAWAY_OK`），把 MXC runner 作为直接目标。超时/取消时向私有 runner 发 terminate，私有 runner 调用 `TerminateJobObject`，同时终止 MXC runner 与其后代（MXC 工作负载）。
2. **MXC Job**：MXC 在 runner 进程内 `CreateProcessW(CREATE_SUSPENDED)` 启动工作负载后加入自己的 `UiJobObject`（仅 `KILL_ON_JOB_CLOSE`，**禁止 breakaway**）。直接强杀 MXC runner 会关闭 MXC Job 句柄并杀掉工作负载；MXC 的 `dispose()`/`wait` 超时路径也管理进程树。

本机实测结论：

- 通过真实 DSH private runner 发 terminate：工作负载心跳停止，MXC runner 与工作负载均退出。
- 直接 `TerminateProcess` MXC runner、强杀 DSH private runner、`TerminateJobObject`、关闭自建 DSH-like Job：工作负载均被清理，无残留进程。
- 工作负载内尝试 `CREATE_BREAKAWAY_FROM_JOB`：失败（Win32 error 5），无子进程生成。
- MXC 自身 `timeoutMs`：约 1.3 秒终止 12 秒工作负载并返回 `timedOut: true`。
- 正常/超时退出后无持久 `wxc-*`/`mxc-*` 守护进程；正常退出的每轮容器 profile 被清理。
- DSH headless 硬超时端到端：`promoteOnTimeout: false`、`timeoutMs=5000` 的 20 秒工作负载返回 `[timed out after 5000ms]`、`[exit code: 1]`；工作负载未写结束标记，未见残留进程。
- 自动化集成测试（`runner.test.mjs`）：正常退出后断言容器 temp/profile 路径消失；直接终止 runner 后断言工作负载心跳停止且容器 temp/profile 清理；三并发工作负载使用不同 profile 且相互写入隔离。
- 控制模式集成测试（`runner-control.test.mjs`）：在真实 MXC 中通过 overlapped fd 7 模拟 DSH 启动 runner；目标先发控制帧、双向 ping/pong、96 KiB 控制消息、128 KiB stdout/96 KiB stderr、PTC 最小环境 + Host hint、退出码 7/0、target 启动失败、缺少 fd 7 fail-closed、直接终止后 target 心跳停止与容器 temp/profile 清理均已覆盖。

已知边界（非本插件可完全控制）：

- DSH Job 允许 breakaway；不可逃逸当前依赖 MXC 自己的 Job。若未来 MXC 路径不再创建 Job，需要重新评估并增加回归测试。
- DSH 的 `WindowsJobOwner` 在 grace 后第二次 `SIGKILL` 对 Job owner 是 no-op；若私有 runner 卡死，DSH 没有强制杀它的 Job 路径（仅 IPC 失败路径会强杀）。本机 terminate 路径迅速，未观察到卡死。
- 强杀会跳过 MXC 的优雅 teardown（审计/捕获/代理清理等）；本机相关计数为 0 且无残留，但不能作为崩溃清理的完整保证。
- 控制模式下 target 是 MXC 工作负载 bridge 的子进程；它仍在 MXC Job 内，但 `kill()`/信号/清理依赖 bridge 与 MXC Job 传递，未引入额外 Job。直接终止 runner 的清理已自动化；崩溃/启动窗口强杀仍未覆盖。
- DSH 自身的“创建→Assign”窗口若被外部强杀，可能遗留挂起 target；这是 DSH 既有局限。
- ProcessContainer PTY 路径（`node-pty`/`wxc-exec`）未使用、未验证；本实现只使用进程内 FFI + 继承 stdio。

## 7. 并发、超时与取消

- 每次调用创建独立 MXC 进程/每轮 profile；provider/runner 无共享容器名或 daemon 状态。`npm test` 以串行方式运行测试以避免并发干扰，但包含一个三并发工作负载集成测试（不同 profile、写入隔离、清理）；provider 侧并发冷启动由 single-flight 合并 host 校验。超过 3 个并发或高负载压力未系统验证。
- provider 省略 MXC `timeoutMs`。DSH `pwsh` 工具默认 `promoteOnTimeout: true`：前台工具超时后可能转为后台任务继续运行；若插件擅自设置 MXC timeout，会把这类长命令静默杀掉。因此由 DSH 控制超时；取消/终止通过 DSH Job 清理。
- runner 的控制台信号处理器仅在信号实际送达 runner 时生效；DSH 正常终止不一定经过它们。清理可靠性来自 Job，不依赖 JS `exit` 钩子（强杀不执行）。
- `enforcement: partial` 是跨调用的事实：只读模式下容器 temp 仍可写，`ALL_APPLICATION_PACKAGES` 隐式写 ACE 可能导致宿主目录可写；`deniedPaths` 未使用。

## 8. 已知限制与安全取舍

- **ambient 读**：只读模式仍可读当前用户可读的本地卷内容；不提供最小读集合或额外只读根配置。这是为保持 DSH 读取语义的用户确认取舍，不是 MXC 推荐的最小权限配置。
- **无 Config Schema**：读取范围、额外只读根、网络、deny 列表、内部 timeout、是否遵守额外可写根均不可配置；当前固定实现。
- **额外可写根与 DSH 提示不一致**：本插件在进程层遵守 `additionalWritableRoots`；DSH `sandbox-policy` 的 Windows 提示仍说只对文件工具生效。提示在上游，无法由本插件修改；已在 DSH headless 中用 `--add-dir` 实测进程层可写。
- **pwsh 语义与 DSH 提示不一致**：MXC 只读实测为 `FullLanguage`、命名管道与管道 stdio 可用；DSH `pwsh` 工具描述称只读为 `ConstrainedLanguage`、两种受限模式都禁止命名管道/管道 stdio。不要依赖该提示作为 MXC 下的安全边界。
- **未采用 `-EncodedCommand`**：该方案只简化 pwsh 脚本参数转义，不能替代通用序列化器，并引入 CLIXML、5.1 回退与长度上限问题。
- **额外根物理路径要求**：DSH 拒绝 8.3 短路径/符号链接形式的额外根；本插件在 runner 侧也拒绝物理路径不一致的写根。
- **无额外只读根 / UNC fail closed**：ambient 读仅覆盖本地盘符根与未覆盖的 workspace/cwd；UNC/网络路径的 workspace、额外根与 cwd 被明确拒绝（fail closed）；映射网络驱动器（按盘符出现时仍按本地盘符处理）、`\\?\Volume{GUID}` 与长路径未完整验证。
- **网络**：固定 allow-all；loopback 已验证，真实互联网未验证。
- **UI 能力与告警**：host 必须报告全部 10 项 UI 能力为 true；probe/isolation/backend warnings 仅作可选能力诊断，不阻止启动。当前 MXC 的 warning 仅与 identity-less loopback proxy 查询失败有关；未来 SDK 若用 warnings 表达 tier 降级，需升级时重验。
- **`describe()` 为 `undefined`**：headless JSON 不呈现 runner 身份或 `enforcement`；拒绝文本中的 `[sandbox: file access denied under <mode> mode]` 仍正常生成。
- **控制通道依赖**：依赖 DSH 的 overlapped fd 7 与容器内可读的 bridge；非 overlapped 调用方可能出现写入延迟/`end()` 阻塞，不在支持范围。控制模式忽略 target stdin（PTC runtime 本身忽略 stdin），且额外经过 bridge 进程与 MXC pipes，存在少量启动/转发开销。真实 live PTC `code run` 在 0.1.2 上仍未复测（live profile 已安装 0.1.2，但该路径尚未验收）。
- **DSH 版本范围**：声明 `>=0.3.0-rc.1`；完整 136 项在 rc.3 真机环境与当前 rc.5（MXC 沙箱外、独立 `DSH_HOME`）通过，`provider/policy/provider-failure` 在 rc.3 CLI peer 与 rc.4 仓库 devDependency peer 下均通过，rc.1/rc.2 未运行。真实 OS 控制台信号（Ctrl+C）未自动化，信号测试用 fake SDK 的 `process.emit` 模拟；DSH Job 超时/取消路径目前为手动/headless 实验，不由 `npm test` 自动化。
- **单行错误细节限长 512 字符**：MXC 错误可能包含路径与原生诊断；保留 code/message，折叠空白并截断，不输出结构化 details。

## 9. 验证现状

已覆盖（MXC SDK `1.2.0` 基线与 `1.3.0` 升级后 `npm test` 均 136 pass / 0 fail / 0 skip；1.3.0 在 MXC 沙箱外、独立 `DSH_HOME` 中 `npm test` 约 55.9 秒；覆盖率模式重跑同样 136 pass / 0 fail / 0 skip，约 53.4 秒，覆盖率 98.96% 行 / 96.03% 分支 / 98.95% 函数，与 1.2.0 基线一致）：

- 单元测试：命令行序列化（含 fuzz 语料）、路径/卷根/设备命名空间/扩展 UNC/去重/覆盖/junction、`local-app-data`（Host `LOCALAPPDATA` 读取、用户目录兜底、忽略 TEMP/TMP 与无效值）、T1 host/backend/request 校验（含全部 UI 能力与警告语义）、payload/CLI（含可选 `hostLocalAppData`）、请求构建（cwd 补齐、环境非空与特殊字符、Host hint/已知目录兜底与调用方优先、UNC/设备路径、写路径物理校验）、错误详情。
- 控制通道单元测试：`subprocess-control`（marker、bridge 路径、argv 包装、非法输入）、`control-frames`（魔数/类型/长度、拆分与合并帧、空 payload、截断/非法帧 raw fallback、上限）、`control-proxy`（双向转发、缺失 stdio、wait 失败、双向背压与 drain、退出时强制 resume、writer/control 错误分支）。
- 假 SDK 失败分类测试：provider 冷启动 host/backend/UI/import 失败、成功缓存与失败重试、并发合并、在途 abort、wrapper 命令行超限；runner 的 wait/dispose/spawn/probe/import/不完整 SDK/空环境/PTC 最小环境（Host hint）/错误 UNC payload、模拟信号与非法 wait 结果。
- provider 测试：`ctx.sandbox` 注册与 `describe() === undefined`；read-only/workspace-write payload 映射；每次 `confine()` 读取 Host `LOCALAPPDATA`（含环境切换与不可用值忽略）；额外根被授予、只读忽略；卷根/缺失/相对/符号链接/UNC/解析到 UNC 的 symlink/无效 argv/abort 拒绝；deny 测试断言实际观察到 EPERM/EACCES；provider→runner 真实 roundtrip。
- runner 集成（真实 MXC）：退出码 7/127、0xC0000142、-1、0x100000007 与直接 Node 子进程对照；缺失可执行文件；read-only 写拒绝（EPERM/EACCES）/ambient 读/容器 temp 写；workspace-write 工作区与额外根可写、外部拒绝；特殊 workspace/cwd（空格、中文、emoji、shell 元字符、workspace 外 cwd）；argv 引号/空串/反斜杠/换行/Unicode/fuzz；环境精确转发与 TEMP/TMP/LOCALAPPDATA 重写；PTC 最小环境（仅 PATH/PATHEXT/SYSTEMROOT/WINDIR/TEMP/TMP）配合 Host `LOCALAPPDATA` hint 的真实启动；loopback 网络；三并发 profile 隔离；直接终止清理；cmd 与 PowerShell。
- 控制通道集成（真实 MXC，DSH 形状 overlapped fd 7）：控制 RPC 双向转发、target 先发、大控制消息、大 stdout/stderr、PTC 最小环境、退出码透传、target 启动失败、缺少 fd 7 fail-closed、直接终止清理。
- 隔离 DSH headless（离线 mock 模型，修复前基线）：workspace-write 基线；read-only 读允许/写拒绝；workspace-write 外部拒绝；`--add-dir` 额外根写成功且 read-only 忽略；缺失 `LOCALAPPDATA` 的 `SANDBOX_UNAVAILABLE` 分类；硬超时杀工作负载树且无残留。修复后的 PTC `LOCALAPPDATA` 路径未重跑 headless，已由上述自动化覆盖。
- 生命周期实验：见第 6 节；DSH Job + MXC Job、取消/强杀/逃逸/timeout；直接终止 runner 的清理已自动化。
- 手动核对：pwsh 7 / Windows PowerShell 5.1 的 `-Command` 与 `-EncodedCommand` 输出差异；MXC 只读下的 pwsh 语言模式、命名管道与管道 stdio。详见 MXC 文档 4.7。

测试注意：在 MXC 沙箱会话内运行 `npm test` 时，真实 MXC 集成用例会因嵌套 MXC 启动失败（`CreateProcessSecurityEnvironment failed (HRESULT = 0x800706D9)`）；完整 136 项需在 MXC 沙箱外的宿主终端运行。当前工作树依赖 MXC SDK 1.3.0，本次会话内结果为 110 pass / 20 fail / 6 skip，失败均为上述嵌套 MXC 启动失败；同一工作树在 MXC 沙箱外、独立 `DSH_HOME` 中已通过完整 136 项（DSH `0.3.0-rc.5`，约 55.9 秒）；覆盖率模式重跑同样 136 pass / 0 fail / 0 skip，约 53.4 秒，覆盖率与 1.2.0 基线一致。

未覆盖/有限覆盖：

- 真实模型 key 的 DSH 运行；修复后的 live `code run` 端到端（live profile 已安装 0.1.2，但该路径仍待复测；控制通道已由真实 MXC + 模拟 DSH fd 7 的自动化验证）；日常 Web/Desktop profile 启用与 UI 呈现；`describe()` 自定义身份。
- 真实互联网访问（仅 loopback）；超过 3 个并发或高负载压力；崩溃/启动窗口强杀；映射网络驱动器、`\\?\Volume{GUID}`、长路径、`\\?\` 扩展路径与 8.3 路径的完整矩阵（UNC 与解析到 UNC 的 symlink 已覆盖）。
- 可写根内部创建指向外部的符号链接/junction 后的写入行为（重解析点逃逸）；已覆盖额外根自身为 junction 时 DSH 的拒绝。
- MXC SDK / DSH 升级后的行为回归（升级时需重跑主机探测、T1/UI 能力校验、卷根级联读、容器 temp、Job 清理与全部测试）；当前 MXC 1.3.0 + DSH rc.5 已在 MXC 沙箱外、独立 `DSH_HOME` 中通过完整 136 项，`rc.1`/`rc.2` 未运行。
- 真实 OS 控制台信号、DSH Job 超时/取消的自动化端到端；SDK 在原生进程创建后抛错的启动边界（仅记录假设）。
- 覆盖率剩余：未覆盖行包括 `paths.js` realpath 后 stat 竞争、`runner-policy.js` 不可达 Buffer 解码 catch、`local-app-data.js` 的 `os.homedir()` 抛错分支、`runner.js` 控制通道启动失败时的 finally 清理分支，以及 `control-proxy.js` 的少量防御性 catch/超时分支；分支缺口主要在 `runner.js`（76.92%）、`control-proxy.js`（86.25%）、`errors.js`（94.12%）、`local-app-data.js`（93.94%）与 `control-frames.js`（96.97%）。
- pwsh 语言模式、命名管道/管道 stdio 与 `-EncodedCommand` 相关行为目前是手动核对，尚未加入自动化测试。
- PTY 路径与其他 backend（不在支持范围）。

## 10. 参考资料

- MXC 项目与文档：<https://github.com/microsoft/mxc>、<https://learn.microsoft.com/windows/apps/develop/mxc/>
- MXC 快速入门：<https://learn.microsoft.com/windows/apps/develop/mxc/quickstart>
- 本仓库：[MXC 接入与实现记录](MXC-INTEGRATION.md)、[README](../README.md)
- DSH 插件发布与 linked checkout 解析：安装目录中的 `docs/user/develop/basic/publish.md`
- DSH sandbox 子系统：安装目录中的 `docs/subsystems/sandbox.md`
