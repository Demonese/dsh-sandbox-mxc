# 架构与运行流程

本文面向维护者，说明 `@local/dsh-sandbox-mxc` 的目标边界、DSH seam 接入、策略映射（本文是该主题的规范来源）、runner 执行、DSH 子进程控制通道与生命周期模型。范围只覆盖 `ctx.sandbox` seam；`sandbox-policy`、`pwsh-sandbox`、`fs-sandbox` 等消费者保持原样。当前插件版本 `0.1.3`，MXC SDK `1.3.0`；live `web` profile 已安装 `0.1.3`（`file:` dist 包，安装包版本已核对），live PTC `code run` 端到端仍待复测，实时状态与验证记录见 [TESTING.md](TESTING.md) 与 [DEVELOPMENT.md](DEVELOPMENT.md)。相关文档清单见文末。

## 1. 目标与边界

用 Microsoft Execution Containers（MXC）的 ProcessContainer + BaseContainer（T1）实现替换 DSH 在 Windows 上的内置沙箱提供方（`@deepseek-ai/dsh-sandbox-local` → `windows-acl`）。

| 项 | 约定 |
| --- | --- |
| 包 | `@local/dsh-sandbox-mxc` |
| Bundle | `cordis.patch.yml`；`dsh.bundle.platforms: ["win32"]` |
| DSH | `>=0.3.0-rc.1`（`engines.dsh`） |
| Node.js | `^24.22.3 \|\| >=26.13.1`（`engines.node`） |
| 后端依赖 | `@microsoft/mxc-sdk@1.3.0`（精确锁定） |
| 主机 | 仅 Windows（`win32`）；是否可用以运行时 host T1 探测为准 |
| 隔离档 | 仅 ProcessContainer + BaseContainer（T1）；不支持 T2/T3（AppContainer BFS / DACL）以及 ProcessContainer 之外的 backend |

不变量：

- 所有受限执行都以 runner wrapper 运行：`confine()` 不返回调用方原始 argv；任何无法满足约束的情况都在启动前 fail closed。
- 不降级到其他隔离档或 backend，不回退到未受限执行，也不执行未受限 argv。
- T1 校验有两层：provider 在返回 argv 前验证 host/backend 能力；runner 每次启动前对实际 `ContainerRequest` 执行 `probe()` 并验证 T1 事实（见第 3、5 节）。
- `danger-full-access` 不经过 provider（消费者不调用 `confine()`）；误传给 `confine()` 时以 `TypeError` 拒绝。
- 实现只使用 MXC 进程内 FFI 的 ProcessContainer 路径，不使用 PTY 传输或外部 `wxc-exec`；不创建常驻容器或守护进程。

## 2. 组合与替换

DSH base 中与 sandbox seam 相关的行为：`sandbox`（`@deepseek-ai/dsh-sandbox-local`）提供 `ctx.sandbox`，在 Windows 上选择 `windows-acl`；`sandbox-policy`（`@deepseek-ai/dsh-sandbox-policy`，解析每次调用的模式、workspace 与额外可写根）、`pwsh-sandbox`（`@deepseek-ai/dsh-pwsh-sandbox`，Windows 上消费 `ctx.sandbox` 的 shell 执行器）与 `fs-sandbox`（`@deepseek-ai/dsh-fs-sandbox`，按策略约束文件工具）是消费者，本插件不替换它们。本 bundle 的 `cordis.patch.yml`：

```yaml
- id: sandbox
  disabled: true

- insert:
    - id: sandbox-mxc
      name: '@local/dsh-sandbox-mxc'
```

原因与约束：

- 在 Windows 上禁用内置 provider 行，并插入 `sandbox-mxc` 行注册 `ctx.sandbox`。非 Windows 由 `dsh.bundle.platforms: ["win32"]` 在组合前跳过整个 bundle，内置提供方继续工作。
- 不得同时启用内置 `sandbox` 行：两个提供方会竞争同一个 `sandbox` 服务。bundle 的 patch 已禁用该行，手工修改 profile 时也不应恢复。
- 禁用内置 `sandbox` 行的附带影响：其随包提供的 Windows ACL 诊断 skill 也不会加载；本插件不提供替代诊断 skill。
- 以 linked checkout 安装时，`@deepseek-ai/dsh-sandbox` 同时声明在 `peerDependencies` 与 `devDependencies` 中：DSH 运行时使用宿主安装副本中的该包，`dsh plugin add` 的 peer 警告可忽略；`devDependencies` 供仓库开发/测试解析。该解析路径已在隔离 profile 中验证。

## 3. Seam 契约与 provider

`@deepseek-ai/dsh-sandbox` 的 `SandboxProvider` 要求 `confine(argv, policy, signal)` 返回 `ConfinedArgv`（`argv`、`enforcement`、`denialSignatures`、`runnerFailureRules`），且不得对受限策略静默返回未受限 argv。`MxcSandboxProvider`（`src/provider.js`）只返回 runner wrapper 或抛错。

### 3.1 confine() 步骤

1. **取消与模式检查**：先执行 `signal?.throwIfAborted()`；只接受 `read-only` / `workspace-write`。其余模式（包括误传的 `danger-full-access`）立即以 `TypeError` 拒绝，不启动任何探测或工作负载。
2. **调用方 argv 校验**：`toWindowsCommandLine(argv)` 检查 argv 为非空数组、所有元素为字符串、不含 NUL、`argv[0]` 非空，且序列化后不超过 Windows 命令行上限；不合法时抛 `TypeError` / `RangeError`。
3. **策略映射、Host hint 与 payload**：`buildRunnerPolicy(policy)` 生成映射；每次 `confine()` 都读取 Host 的 `LOCALAPPDATA`，仅当它是存在的本地非卷根目录时附加为 `hostLocalAppData`；payload 校验后编码为单个 base64url JSON 参数。非法路径以 `SandboxInvalidRootError` 拒绝（细节见第 4 节）。
4. **完整 wrapper 长度**：构造 `[process.execPath, runnerPath, '--policy', encodedPolicy, '--', ...argv]` 后再调用 `toWindowsCommandLine()` 校验整行。即使调用方 argv 单独合法，node、runner 脚本与 payload 的开销也可能让整行超过 32766 个 UTF-16 码元；超限必须在这里以 `RangeError` 拒绝，不能等到 DSH spawn 才报 `ENAMETOOLONG`。
5. **首次 host 级 T1 校验**：若本 Node 进程尚未缓存成功校验，动态 `import('@microsoft/mxc-sdk/v1')` 并执行 host 预检（`loadMxcSdk()` / `preflightBaseContainerHost(sdk)`；并发见 3.3）。检查 `win32` 平台、`getPlatformSupport()` 的 `isSupported` / `availableMethods` / `isolationTier` / 10 项 `uiCapabilities`，以及 `getAvailableBackends()` 至少提供一个 `processcontainer` 且**所有** `processcontainer` 条目的 `tier` 与 `ingressHostLoopbackAllow` 能力符合要求。完整判定字段与规则见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。
6. **返回**：再次执行 `signal?.throwIfAborted()`，返回 wrapper argv 以及 `enforcement: 'partial'`、`denialSignatures` 和 `runnerFailureRules` 的独立副本。

返回的 argv 形状：

```text
[process.execPath, <runner.js 绝对路径>, '--policy', <base64url(JSON)>, '--', ...callerArgv]
```

错误分类：host/SDK 不可用（SDK 加载失败、平台不支持、探测失败或异常）包装为 `SandboxUnavailableError(mode, detail)`（`SANDBOX_UNAVAILABLE`），不返回 argv；策略、argv 或长度不可强制执行时在 provider 侧以 `SandboxInvalidRootError`、`TypeError`、`RangeError` 等错误拒绝，不伪装成后端不可用。两类失败都发生在工作负载启动前。

警告语义：MXC 的 isolation/backend/request `warnings` 只作为可选能力诊断，不参与 T1 放行判断；tier、DACL、BaseContainer API、loopback 与 10 项 UI 能力均逐项显式校验。若未来 SDK 用 warnings 表示 tier 降级，需要在升级时重新评估为拒绝。

### 3.2 describe()

`describe()` 未覆写，继承 `SandboxProvider` 的默认实现并返回 `undefined`。DSH 的 `SandboxBackendDescription.runner` 类型是封闭联合 `bwrap | landlock | seatbelt | windows-acl`，没有 MXC 身份；本插件不能把自身虚构为 `windows-acl` 或其他内置 runner。因此 headless JSON 也不呈现 `describe()` 或 `enforcement`；拒绝结果仍会得到 `[sandbox: file access denied under <mode> mode]` 标注。

### 3.3 Host 校验缓存、并发与 abort

- 缓存是 provider 进程级模块状态，只缓存**成功**的 host/backend 发现；失败不缓存，后续 `confine()` 会重新尝试并 fail closed。缓存粒度是 Node 进程，不是持久配置。
- 并发冷启动共享同一个在途校验 Promise（single-flight）：多个同时到达的 `confine()` 只执行一次 SDK 加载与 host 预检；在途状态在成功或失败后清除，因此失败后可以重试。
- 每个调用方都在等待共享校验前后检查自己的 `signal`：单个调用方 abort 不会取消其他调用方共享的校验，它自身以 abort 错误返回。
- 性能：MXC 的 `getPlatformSupport()` / `getAvailableBackends()` 在本机每次耗时约 2–4 秒；3 个并发冷调用实测约 7.6 秒（修复前约 19.1 秒）。成功校验后，后续调用不再做 host 查询，但 runner 每次仍加载 SDK、构建请求并做数毫秒级的请求级 `probe()`；MXC 容器启动约 0.2–0.5 秒（本机）。真实 DSH headless 的首个受限命令在 host 校验优化前约 16.7 秒，优化后整轮（含 DSH 启动与 mock）约 10.6–11.1 秒；首个受限命令因此明显慢于后续命令。
- 缓存只覆盖 host/backend 发现，不是对具体请求的保证：runner 每次启动前对实际 `ContainerRequest` 做 `probe()` 并重新校验 T1/UI 事实，host 状态变化后仍会 fail closed。

### 3.4 返回的执行事实与失败契约

`src/contract.js` 是 provider 与 runner 共享的协议来源：

- 启动前失败：退出码 `127`，stderr 单行前缀 `mxc-runner: `。
- `RUNNER_FAILURE_RULES`：`[{ allowedExitCodes: [127], fatalSignatures: ['mxc-runner: '] }]`。
- `DENIAL_SIGNATURES`：`access is denied`、`access to the path`、`permission denied`、`operation not permitted`。
- `ENFORCEMENT`：`'partial'`。

DSH 消费者先按 rule 检查退出码门，再对 stderr 的非 informational 行做大小写不敏感匹配：runner failure 要求退出码与 fatal signature 同时命中；denial 仅在非零退出且某条 stderr 行匹配签名时成立。工作负载自身退出 127 不带前缀，因此不会被误判为启动失败（判定细节见 5.2）。命中该 rule 的 runner 启动前失败，DSH 在前台归类为 `SANDBOX_UNAVAILABLE`（`SandboxUnavailableError`），且工作负载未启动；MXC 启动错误中的路径等原生诊断会进入该错误详情。

`enforcement: 'partial'` 是事实而非保守声明：只读模式下容器 temp/profile 仍可写，且宿主目录上 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 可能造成额外可写；这些例外不随调用变化，因此固定报告 `partial`。

## 4. 策略映射与 runner payload

本节是 DSH `SandboxPolicy` 到 MXC 文件系统/环境/UI/网络策略的规范来源。provider 负责把 DSH 策略映射为 runner payload；runner 不重新解析 DSH 策略，只校验并执行 payload（runner 是独立 Node 进程，不依赖 DSH 宿主 peer 解析）。实现分布在 `src/policy.js`（provider 映射）、`src/runner-policy.js`（payload）与 `src/runner-request.js`（runner 请求）。

### 4.1 模式与字段映射

| 输入 / 字段 | 映射与约束 |
| --- | --- |
| `read-only` | `readwritePaths: []`。`readonlyPaths` = 当前存在的本地盘符根（`A:\`–`Z:\` 中实际存在的目录）+ 未被覆盖的物理 workspace；runner 还会补充未被覆盖的 cwd。忽略 `additionalWritableRoots`。按设计接受缺失或卷根 workspace（只是不加入只读根）；非绝对路径或解析到 UNC 的 workspace 拒绝。只读语义是 **ambient 读**，不是最小权限读集合。 |
| `workspace-write` | `readwritePaths` = canonical workspace + `additionalWritableRoots`（来自 DSH `workspaceWritableRoots`）；`readonlyPaths` = 当前存在的本地盘符根。workspace 必须存在、为目录、非卷根、非 UNC，且不能解析到 UNC。 |
| `cwd` | runner 构建请求时，若 cwd 未被任何读/写根覆盖，则把物理 cwd 追加到 `readonlyPaths`（不会使其可写）；原始或解析后的 UNC/网络 cwd 拒绝；cwd 必须是现存物理目录。 |
| `additionalWritableRoots` | 仅在 `workspace-write` 进入 `readwritePaths`，并在沙箱子进程层生效；`read-only` 忽略。缺失、非目录、符号链接或 8.3 短路径由 DSH 的 `workspaceWritableRoots` 拒绝；卷根或 UNC 由本插件以 `SandboxInvalidRootError` 拒绝。 |
| `danger-full-access` | 消费者不调用 `confine()`，工作负载不经过本插件；若误传给 `confine()` 则以 `TypeError` 拒绝。 |
| `sessionId` | 无 MXC 等价物；不复刻内置 Windows backend 的按会话私有 temp。容器 temp 语义见“环境”一行。 |
| 超时 / 取消 | 不设置 MXC `timeoutMs`；由 DSH 消费者管理超时与取消，取消通过 DSH Job 终止（原因见 7.2）。 |
| 网络 | 固定 `egress.default: 'allow'`、`ingress.default: 'allow'`、`hostLoopback: 'allow'`。DSH `SandboxMode` 不表达网络；该映射保持内置 Windows backend 不限网络的行为，不提供 egress 过滤。 |
| UI | 固定 `ui: { disable: false }`，其余 UI 字段保持 MXC 默认拒绝；这是依赖 Win32k 的 `node.exe` / `pwsh.exe` 能启动的前提。host 必须报告全部 10 项 `uiCapabilities` 为 `true`，否则 fail closed。 |
| 环境 | 完整转发 runner 环境，`inheritDefaultEnvironment: false`。`SystemRoot` 必须由调用方提供且非空/非纯空白；`LOCALAPPDATA` 缺失时依次使用 provider 每次 `confine()` 读取的 Host 值（payload 的 `hostLocalAppData`）与用户已知目录 `os.homedir()\AppData\Local`；调用方已提供时以调用方为准；显式空/纯空白值仍拒绝；`TEMP` / `TMP` 可能指向任意位置，明确不参与推导。PSEC 仍会把 `TEMP` / `TMP` / `LOCALAPPDATA` 重写为每轮容器 profile（`%LOCALAPPDATA%\Packages\sandbox.{GUID}\AC`），调用方传入的 `TEMP` / `TMP` 不生效。 |
| `deniedPaths` | 省略，不生成 deny 列表（无插件级配置）。只读模式的读取范围是 ambient 读；容器 temp/profile 仍可写，宿主上带 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 的目录也可能可写，因此 `enforcement` 固定报告 `'partial'`。 |

### 4.2 卷根、UNC、物理路径与 8.3/符号链接

- **卷根**：`workspace-write` 下 workspace 或额外根为卷根时 fail closed（`SandboxInvalidRootError`），不静默放行或截断。MXC 的 `readwritePaths` 不把卷根级联授予写权限，无法表达“可写整个卷”；`read-only` 的本地盘符根则依赖只读卷根级联读来提供 ambient 读。
- **UNC / 网络路径**：workspace、额外根或 cwd 为 UNC / 网络路径（普通 `\\server\share`、`//server/share`、扩展 `\\?\UNC\...`、大小写变体）时在启动前拒绝；解析到 UNC 的目录符号链接同样拒绝。不把 UNC 位置降级为只读根。
- **物理路径**：`readwritePaths` 必须是物理目录路径。runner 启动前重新检查路径存在、是目录、非卷根，并要求 `canonicalizeExistingDirectory(path)` 的结果与传入路径一致（拒绝 junction、8.3 短路径等不一致形式）。DSH 在额外根层面也会拒绝 8.3 短路径与符号链接（`SandboxInvalidRootError`）。
- **cwd**：原始 cwd 必须绝对、存在且为物理目录；解析后不得为 UNC（与 4.1 一致）。
- **设备命名空间**：`\\.\`、`\\?\GLOBALROOT\`、`\\?\PIPE\` 等设备或不支持的扩展命名空间不被接受为受限根；`\\?\C:\...` 形式的本地扩展路径与 `\\?\Volume{GUID}\` 保留在路径识别层中。相关识别函数包括 `isAbsoluteWindowsPath`、`isDeviceNamespacePath`、`isUncWindowsPath` 与 `isWindowsVolumeRoot`；`\foo`、`C:foo` 这类非完全限定路径会被拒绝。

### 4.3 runner payload schema v1

provider 将映射结果编码为**单个 argv 参数**的 base64url（无填充）JSON，runner 通过 `--policy <payload> --` 接收：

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

- **字段**：`version`、`mode`、`workspaceRoot`、`readwritePaths`、`readonlyPaths`，以及可选 `hostLocalAppData`。
- **大小与编码**：JSON 上限 16384 字节；编码参数长度设上限（约 21.9k 字符）。单个 payload 的编码可能占据 wrapper 32766 字符预算的主要部分，因此实际可用的调用方 argv 明显小于 32766（完整 wrapper 校验见 3.1）。
- **路径**：所有路径必须是绝对 Windows 路径、无 NUL、非设备命名空间、非 UNC；数组去重；未知字段在规范化时丢弃。
- **模式不变量**：`read-only` 不得携带 `readwritePaths`；`workspace-write` 至少有一个写根且必须包含 `workspaceRoot`；写根不得为卷根。
- **`hostLocalAppData`**：可选，必须是绝对本地非卷根路径。provider 在每次 `confine()` 读取 Host `LOCALAPPDATA`，仅当它是存在的本地非卷根目录时附加；runner 仅在调用方环境缺少 `LOCALAPPDATA` 时使用（调用方显式值优先；显式空/纯空白仍是启动前错误）。`TEMP` / `TMP` 不作为来源。该字段使 PTC `code run` 清理环境后仍能拿到真实 Host LocalAppData。
- **严格 CLI**：只接受 `node runner.js --policy <payload> -- <argv...>`；`--policy`、payload、`--` 的位置错误、argv 为空或含非字符串 token 都在启动前拒绝；分隔符 `--` 之后的调用方 argv 原样保留，包括本身看起来像 `--policy` 或 `--` 的 token。

## 5. Runner 执行流程

`runner.js` 是 DSH spawn 的直接子进程；它只依赖 Node 内置模块与仓库本地模块，不解析 DSH peer，MXC SDK 在需要时动态加载。

### 5.1 流水线

1. **CLI**：`parseRunnerArguments` 严格解析 `--policy <payload> -- <argv...>`（见 4.3），失败即启动前错误。
2. **Payload**：`decodeRunnerPolicy` 解码并校验 schema v1、模式不变量与路径；失败即启动前错误。
3. **模式判定**：若 `DSH_SUBPROCESS_CONTROL=pipe`，标记控制模式，命令改为在 MXC 内启动 bridge（第 6 节）；否则保持普通模式。
4. **ContainerRequest**：`buildWorkloadRequest` 重新校验 payload，序列化命令（普通模式为调用方 argv；控制模式为 `[node, control-bridge.js, '--', ...callerArgv]`），以 runner 当前目录为 cwd 并转换为物理目录，把未被覆盖的 cwd 加入 `readonlyPaths`，并对每个写根执行启动时物理校验（存在、目录、非卷根、物理路径一致）。请求显式指定 `containment: { type: 'processcontainer' }`；完整字段、固定值与省略项（不发送 `deniedPaths`、`timeoutMs`、`containerName`、learning/capture 与 PTY 选项等）见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 的请求构造章节。

5. **SDK 加载与请求 probe**：`loadMxcSdk()` 动态加载 SDK；`probeBaseContainerRequest(sdk, request)` 对实际请求执行 `probe()`，并要求 `error` 缺失、`tier === 'base-container'`、`needsDaclAugmentation === false`、`probes.baseContainerApiPresent === true`、`probes.baseContainerSupportsIngressHostLoopbackAllow === true`，以及 `probes.uiCapabilities` 的 10 项全为 `true`。任何失败都在启动前。
6. **启动**：安装 `SIGINT` / `SIGTERM` / `SIGBREAK` 处理器；普通模式以 `spawnWithExtendedOptions(request, { stdio: 'inherit' })` 启动；控制模式先打开继承的 fd 7（失败即启动前错误），再以 `stdio: 'pipes'` 启动 bridge。`spawn` 返回后 `started` 置为 `true` 并取得 `handle`。
7. **等待**：普通模式 `await handle.wait()`；控制模式 `await runBridgedWorkload({ handle, controlSocket })`。结果必须是对象且 `exitCode` 为整数，否则按生命周期错误处理。
8. **退出与释放**：把工作负载 `exitCode` 写入 `process.exitCode`；`finally` 中移除信号处理器、销毁遗留的控制 socket，并调用 `handle.dispose()`（dispose 异常被吞掉，以保留已取得的工作负载退出码）。父 Node 不会自动采用 `wait()` 的退出码，runner 必须显式设置。

MXC 通过进程内 FFI（`mxc_spawn_extended_json`）启动工作负载，不经过外部 `wxc-exec.exe`；因此工作负载的 MXC Job 在 runner 进程内创建（见第 7 节）。实现只使用继承 stdio 或控制模式的 MXC pipes，不使用 PTY。

### 5.2 启动前失败与已启动后错误

以下分类仅适用于 runner 内部；provider 在 DSH spawn 前抛出的策略、argv 或 wrapper 错误不会产生 runner 的 `mxc-runner:` stderr 行。

| 判定 | 条件 | 输出 / 退出码 |
| --- | --- | --- |
| 启动前失败 | CLI/payload 非法；请求构造、路径或环境校验失败；SDK 加载失败；请求 `probe()` 不满足 T1；MXC spawn 拒绝（例如找不到可执行文件）；控制模式下 marker 存在但继承的 fd 7 缺失/无效（在 MXC 启动前打开失败） | 工作负载不启动；stderr 单行 `mxc-runner: <detail>`；退出码 `127` |
| 已启动后生命周期错误 | `spawnWithExtendedOptions` 成功返回后，`wait()` 或控制模式 bridge proxy 抛错、`wait()` 返回非对象或非整数 `exitCode`；`finally` 中的 `dispose()` 异常会被吞掉并保留已有退出码 | stderr 中性消息 `mxc: workload lifecycle error: <detail>`；退出码 `1`；不带 `mxc-runner:` 前缀 |
| 工作负载自身非零退出 | 包括工作负载自己退出 `127`、`0xC0000142`、`-1`、`0x100000007` 等 | 按工作负载退出码转发；不添加 `mxc-runner:` 前缀；退出 `127` 也不会被 DSH 误判为启动失败 |
| 控制模式真实目标启动失败 | MXC 工作负载（bridge）已启动，但 target 不存在、无法启动或被信号终止 | bridge 输出 `mxc-control-bridge: ...` 诊断并以 `1` 退出；runner 转发退出码 `1`，不带 `mxc-runner:` 前缀（见第 6 节） |

判定以 `spawnWithExtendedOptions` 是否成功返回为界：`probe`、SDK 加载、请求构造与 spawn 拒绝都在启动前；`wait()` 的错误或非法结果在启动后。Windows 父进程可能观察到退出码的无符号 32 位形式（例如 `3221225794` 对应 `0xC0000142`）。

错误详情经 `errorDetail` 处理：折叠为单行、优先保留错误 code 与 message、最长 512 字符，避免原生多行诊断破坏行协议。`finally` 中的 `dispose()` 异常被忽略，不会覆盖已经得到的工作负载退出码。

判定边界假设：如果 MXC SDK 在原生进程已经创建后才抛错（例如进程对象构造失败），runner 无法取得句柄，仍会按启动前失败分类；SDK 自身的失败清理路径（如 `beginFailedSpawnCleanup` / `createSandboxProcess`）与异步释放负责回收资源。该契约假设及验证状态见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 与 [LIMITATIONS.md](LIMITATIONS.md)。

### 5.3 环境与路径校验

runner 在启动前独立重做以下检查，不假设 provider 的结果在启动时仍然成立：

- **路径**：workspace、写根与 cwd 拒绝 UNC；写根必须存在、为目录、非卷根且物理路径一致；原始 cwd 必须为绝对现存物理目录。
- **payload**：重新校验 schema、模式不变量与所有路径（见 4.3）。
- **环境（`buildChildEnvironment`）**：复制 runner 环境并丢弃 `undefined`；拒绝非字符串值、空 key 以及 key/value 中的 NUL；保留原键名（例如 `SystemRoot`）。`SystemRoot` 与 `LOCALAPPDATA` 按大小写不敏感检查存在和非空/非纯空白。`LOCALAPPDATA` 缺失时依次使用 payload 的 `hostLocalAppData` 与 `os.homedir()\AppData\Local`，两者都不可用时报 `environment is missing required MXC variable LOCALAPPDATA`；存在但为空/纯空白（例如 `LOCALAPPDATA=''` 或 `'   '`）时报 `environment variable ... must not be empty`。`TEMP` / `TMP` 可能指向任意位置，明确不作为 LocalAppData 来源。

因此 PTC `code run` 的最小环境（只保留 `PATH` / `PATHEXT` / `SYSTEMROOT` / `WINDIR` / `TEMP` / `TMP`）在 provider 提供 Host hint 时可以启动真实工作负载；容器内 PSEC 仍会把 `TEMP` / `TMP` / `LOCALAPPDATA` 重写为每轮容器 profile。

### 5.4 Windows 命令行序列化

MXC ProcessContainer 请求接收单个 Windows 命令行字符串而不是 argv 数组。`src/win32-command.js` 按 MS C runtime / `CommandLineToArgvW` 规则序列化：含空白或双引号的 token 加引号；嵌入双引号前的反斜杠加倍；结尾反斜杠在闭合引号前加倍；空参数写成 `""`。覆盖空格、制表符/换行、引号、尾随反斜杠、空参数与 Unicode；`argv[0]` 使用相同规则；不隐式包 `cmd.exe /c`。

总长度上限为 32766 个 UTF-16 码元（`CreateProcessW` 的 32767 个码元含终止 NUL，预留 1 个码元余量）。provider 校验完整 wrapper（3.1），runner 校验实际 `ContainerRequest.command`；控制模式下序列化的是 bridge 包装后的命令，不包含 payload，通常短于外层 wrapper。

DSH 的 pwsh 执行器把脚本作为单个 `-Command` 参数；已评估将末尾参数改为 `-EncodedCommand <UTF-16LE base64>` 以简化转义，但**未采用**：需要额外 `-OutputFormat Text` 才能避免 pwsh 7 的 CLIXML 错误/进度输出，Windows PowerShell 5.1 上即使追加该参数仍输出 CLIXML，base64 约 2.67 倍膨胀并压低脚本长度上限，而且只覆盖 pwsh 7 的精确 argv 形状，其他 argv 仍需要通用序列化器。因此保留通用 `win32-command` 路径，详细评估见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。

## 6. DSH 子进程控制通道（fd 7 / PTC `code run`）

### 6.1 根因与启用条件

DSH PTC runtime 除标准三流外，还在 Windows 上使用一个额外继承的 **fd 7** 作为控制通道：环境标记为 `DSH_SUBPROCESS_CONTROL=pipe`，`dsh-subprocess-local` 以 Node `'overlapped'` stdio 模式创建该管道。MXC 的 `spawnWithExtendedOptions(..., { stdio: 'inherit' })` 只转发 stdin/stdout/stderr，不把 fd 7 传入容器。若只把 marker 环境原样交给工作负载，PTC worker 在容器内执行 `new Socket({ fd: 7 })` 会得到 `ERR_INVALID_FD_TYPE: Unsupported fd type: UNKNOWN`，DSH 侧表现为 `code run failed (worker-exit)`。错误调用栈位于 `dsh-ptc-runtime-node/lib/process.js` 的 `openInheritedControlChannel()`。

控制模式仅在 `process.env.DSH_SUBPROCESS_CONTROL === 'pipe'`（`isSubprocessControlRequested()`）时启用；没有 marker 的工作负载仍走 `stdio: 'inherit'`，行为不变。marker 继续传给容器内 bridge，bridge 启动 target 时再次将其设为 `pipe`，让 target 知道新的 fd 7 已就绪。

### 6.2 结构与流映射

MXC ProcessContainer 只向工作负载暴露 stdin/stdout/stderr，因此控制模式在容器内运行 bridge，由 bridge 为真实 target 创建新的 fd 7，并通过 MXC 的 stdio pipes 中继：

```text
DSH ── fd 7（overlapped）──▶ runner.js / control-proxy.js
                                   │  MXC stdio pipes
                                   ▼
                        MXC 工作负载：control-bridge.js
                                   │  新 fd 7（overlapped）
                                   ▼
                              target（PTC worker）
```

- **runner**：在 MXC 启动前打开继承的 fd 7（`new Socket({ fd: 7, readable: true, writable: true, allowHalfOpen: true })`）；把调用方 argv 包装为 `[process.execPath, control-bridge.js 绝对路径, '--', ...callerArgv]`（由 `src/runner-request.js` 调用 `buildControlBridgeArgv()` 构造），以 MXC `stdio: 'pipes'` 启动。调用方 argv 在 `--` 后原样传递，引用与边界由同一 Windows 序列化器处理。
- **bridge**：在容器内以**新的** fd 7 启动真实 target（fd 7 使用 `'overlapped'`，与 DSH 一致）；bridge 保留 marker 环境，并把 target 退出码作为工作负载退出码返回。
- target 是 MXC 工作负载 bridge 的子进程，仍在 MXC Job 内；bridge 不创建额外 Job 或持久进程。

逻辑通道到承载流的映射：

| 逻辑通道 | 承载方式 |
| --- | --- |
| DSH → target 控制 | DSH fd 7 → runner Socket → bridge stdin（原始字节）→ target fd 7 |
| target 控制 → DSH | target fd 7 → bridge stderr 帧（type=1）→ runner 解码 → 继承的 DSH fd 7 |
| target stdout | target stdout → bridge stdout（原始字节）→ runner stdout |
| target stderr | target stderr → bridge stderr 帧（type=2）→ runner stderr |
| target stdin | 忽略（bridge 的 stdin 已用于控制流） |

bridge 自己的诊断也作为 type=2 帧写入 bridge stderr，前缀为 `mxc-control-bridge: `，再由 runner 转发到 stderr。

### 6.3 帧格式与 raw fallback

bridge stdin 与 stdout 已分别用于 DSH→target 控制原始字节和 target stdout 原始字节，因此 target 的控制输出与 stderr 共享 bridge stderr，并以帧区分：

```text
MXC1（4 字节 ASCII 魔数） | type（1 字节：1=control，2=stderr） | 大端 payload 长度（4 字节） | payload
```

- 单帧 payload 上限为 16 MiB（16 × 1024 × 1024 字节），用于防止损坏或伪造的长度触发无界分配。
- runner 侧解码器增量处理 bridge stderr，可处理拆分的帧与单块内的多帧。
- 遇到非法魔数、非法类型、超过上限的长度，或 bridge 崩溃产生的非帧字节时，解码器进入 **raw 透传模式**并停止协议解析；原始字节按普通 stderr 输出，不会被当作控制帧。流结束时未完成的尾部数据也按 raw 刷出。
- raw fallback 避免把 bridge 崩溃栈误解析为协议帧，或按错误长度进行大额分配。

### 6.4 背压、排空与关闭

- **双向背压**通过 `pause()` / `resume()` 与 `drain` 传递：bridge stdin 受阻时 runner 暂停继承的控制 socket；target fd 7 写入受阻时 bridge 暂停自身 stdin；target stdout 与 runner stdout 之间同样逐级暂停/恢复；target stderr 与 target 控制共享 bridge stderr，写端受阻时 bridge 暂停 target stderr 与 fd 7，runner 侧则在 stderr 或 control socket 的任一写端未排空时暂停 bridge stderr。
- 如果 runner 的 stdout/stderr 写入失败（例如 DSH 已关闭对应管道），proxy 会终止工作负载；如果 DSH 关闭控制 socket，proxy 结束 bridge stdin。
- **排空与关闭顺序**：target 退出后，bridge 返回退出码，MXC 工作负载结束，runner 的 `wait()` 完成。proxy 先恢复被暂停的 stdout/stderr，等待两者结束（stderr 结束时 flush 解码器），然后关闭继承的控制 socket；关闭过程最多等待 2 秒（`finish` / `close` / `error`），超时后强制销毁。
- proxy 不等待 DSH 先关闭控制 socket：DSH 通过 runner 进程退出感知 worker-exit，等待会造成 worker-exit 死锁。
- runner 在 `finally` 中移除监听器、销毁任何遗留控制 socket，并 dispose MXC handle；正常退出与控制模式清理都沿这一路径。

### 6.5 失败分类、清理与依赖

- **控制通道打开失败**：marker 存在但继承的 fd 7 缺失或无效时，runner 在 MXC 启动前打开通道失败，按启动前失败处理（`mxc-runner: ...` + `127`），工作负载不启动。
- **真实目标启动失败**：MXC 工作负载（bridge）已启动后，target 不存在、无法启动或被信号终止时，bridge 输出 `mxc-control-bridge: target start failed: ...` 并以 `1` 退出；runner 原样转发退出码 `1`，不带 `mxc-runner:` 前缀，避免被误判为 `SANDBOX_UNAVAILABLE`。target 的正常退出码原样返回。
- **清理**：直接终止 runner 时，MXC Job 关闭会清理 bridge 与 target，并清理每轮容器 temp/profile。控制模式下 MXC spawn 拒绝时，runner 的 `finally` 会销毁启动前已打开的继承控制 socket，仍按启动前失败分类。
- **overlapped 依赖**：DSH 必须以 `'overlapped'` 模式创建并继承 fd 7（验证时 DSH `0.3.0-rc.3` 的 `dsh-subprocess-local` 如此；当前 `0.3.0-rc.5` 源码核对仍使用 `'overlapped'`）。普通 `'pipe'` 句柄在 Windows Node 上可能延迟写回调/数据，并可能让 `end()` 阻塞；非 overlapped 的第三方调用方不在支持范围。
- **插件目录可读**：bridge 脚本必须由容器内 Node 读取，因此插件安装目录必须位于 MXC 只读根下且容器内可读（ambient 本地盘符根通常已覆盖）；否则 bridge 无法启动。
- **target stdin**：控制模式不支持 target stdin；DSH PTC runtime 本身以 `stdin: 'ignore'` 启动 worker，因此不影响 `code run`。需要 stdin 的其他控制通道调用方未验证。
- **额外开销**：相比 inherit，控制模式额外经过一层 Node 进程（bridge）与 MXC stdio pipes，并多一层目标父子关系，启动与转发均有额外开销。

控制通道的验证状态与 live PTC 端到端复测状态见 [TESTING.md](TESTING.md)；相关边界与未验证场景见 [LIMITATIONS.md](LIMITATIONS.md)。

## 7. 生命周期、并发、超时与取消

### 7.1 双层 Job 所有权

本插件不设内部超时、不创建 detached 进程、不自行调用 `taskkill`；生命周期由两层 Job 管理。

| 层 | 创建者 / 所有者 | 目标 | 标志 | 终止 |
| --- | --- | --- | --- | --- |
| DSH Job | `dsh-subprocess-local` 的私有 runner | MXC runner 及其后代 | `KILL_ON_JOB_CLOSE \| BREAKAWAY_OK` | 超时/取消时向私有 runner 发 terminate，由私有 runner 调用 `TerminateJobObject`，同时终止 MXC runner 与 MXC 工作负载 |
| MXC Job | MXC SDK（在 runner 进程内创建） | MXC 工作负载（控制模式为 bridge，target 为其子进程） | `KILL_ON_JOB_CLOSE`；禁止 breakaway | 直接终止 MXC runner 会关闭 MXC Job 句柄并杀掉工作负载；正常结束后由 runner 的 `dispose()` 释放 Job 句柄 |

DSH 在 Windows 上不把目标直接放进宿主 Job；`dsh-subprocess-local` 私有 runner 创建匿名 Job，以 `CREATE_SUSPENDED` 创建目标、Assign 后 Resume，terminate 时调用 `TerminateJobObject` 并等待 Job 为空。DSH Job 允许 breakaway，MXC Job 禁止 breakaway；当前“不可逃逸”依赖 MXC 自己的 Job。若未来 MXC 路径不再为工作负载创建 Job，需要重新评估并补回归。

清理可靠性来自 Job，不依赖 JS `exit` 钩子（强杀不会执行它们）。Job 终止、强杀、逃逸尝试、MXC 内部 timeout 与直接终止后的清理实验证据见 [TESTING.md](TESTING.md)；MXC 的 Job 排空与释放语义见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。

### 7.2 超时、取消与 runner 信号

- **原因**：DSH `pwsh` 工具默认 `promoteOnTimeout: true`——前台工具超时后，长命令可能转为后台任务继续运行。如果插件擅自设置 MXC `timeoutMs`，会静默杀掉这类长命令。因此插件不设置 MXC timeout；超时、取消与终止由 DSH 消费者控制，取消通过 DSH Job 终止。
- **runner 信号**：runner 在信号可送达时监听 `SIGINT` / `SIGTERM` / `SIGBREAK`，收到后标记 interrupted 并调用 `handle.kill()`；若信号在 `spawn` 完成前到达，`spawn` 返回后会立即 kill。`finally` 中移除这些监听器。
- DSH 的正常终止路径直接终止 Job，不依赖这些 JS 信号处理器。自动化测试用 fake SDK 的 `process.emit('SIGINT')` 模拟信号；真实 OS 控制台信号（Ctrl+C）与 DSH Job 超时/取消自动化的验证状态见 [TESTING.md](TESTING.md)。

### 7.3 并发与清理

- 每次调用创建独立的 MXC 进程与每轮容器 profile；provider/runner 没有共享的容器名或守护进程状态。3 个并发工作负载会得到 3 个不同 profile，且写入互相隔离。provider 侧唯一共享状态是 3.3 所述的 host 校验缓存与 single-flight。
- 正常退出时，每轮 profile 被清理；销毁 runner 时，工作负载由 MXC Job 清理，容器 temp/profile 同样被清理；控制模式下 target 也随 MXC Job 清理。
- 强杀会跳过 MXC 的优雅 teardown（例如审计/捕获收尾）；在受测路径上没有观察到持久容器、守护进程或残留工作负载，但不能把强杀当作完整清理保证。边界见 [LIMITATIONS.md](LIMITATIONS.md)。
- 实验证据与自动化覆盖（三并发 profile 隔离、直接终止清理、Job 终止与超时）见 [TESTING.md](TESTING.md)。

## 8. 相关文档

- [README.md](../README.md)：项目定位、概览与快速入口。
- [INSTALLATION.md](INSTALLATION.md)：安装、卸载、隔离 profile 与 live profile 操作。
- [MXC-INTEGRATION.md](MXC-INTEGRATION.md)：MXC T1 的详细判定规则、实测事实、PowerShell 评估与升级记录。
- [DECISIONS.md](DECISIONS.md)：设计决策及其理由。
- [LIMITATIONS.md](LIMITATIONS.md)：已知限制、与 DSH 的差异及验证缺口。
- [TESTING.md](TESTING.md)：测试套件、结果、覆盖率、隔离 headless 与生命周期/取消实验证据。
- [DEVELOPMENT.md](DEVELOPMENT.md)：目录结构、模块职责、打包、实现清单与升级重验清单。
