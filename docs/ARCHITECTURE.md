# 架构与运行流程

本文面向维护者，说明 `@chuikingshek/dsh-sandbox-mxc` 的目标边界、DSH seam 接入、策略映射（本文是该主题的规范来源）、runner 执行、DSH 子进程控制通道与生命周期模型。范围覆盖 `ctx.sandbox` seam 与模型上下文中的 `sandbox:policy` 提示文本对齐；`sandbox-policy`、`pwsh-sandbox`、`fs-sandbox` 等消费者保持原样。运行时只调用随包提供的 `wxc-exec.exe`；`@microsoft/mxc-sdk` 仅作为开发依赖用于提供并校验哈希固定的执行器，不在运行时加载 SDK 或使用其 FFI。验证记录见 [TESTING.md](TESTING.md)，版本与发布流程见 [DEVELOPMENT.md](DEVELOPMENT.md)，相关文档见文末。

## 1. 目标与边界

用 Microsoft Execution Containers（MXC）的 ProcessContainer + BaseContainer（T1）实现替换 DSH 在 Windows 上的内置沙箱提供方（`@deepseek-ai/dsh-sandbox-local` → `windows-acl`）。

| 项 | 约定 |
| --- | --- |
| 包 | `@chuikingshek/dsh-sandbox-mxc` |
| Bundle | `cordis.patch.yml`；`dsh.bundle.platforms: ["win32"]` |
| 版本与环境 | DSH / Node.js / Windows 要求见 [README](../README.md) 与 [INSTALLATION.md](INSTALLATION.md)；是否可用以运行时 host T1 探测为准 |
| 执行器 | 随包提供 x64（`bin/wxc-exec.exe`）与 arm64（`bin/arm64/wxc-exec.exe`）执行器，来自 `@microsoft/mxc-sdk@1.3.0`；只支持 x64/arm64 主机 |
| 隔离档 | 仅 ProcessContainer + BaseContainer（T1）；不支持 T2/T3（AppContainer BFS / DACL）以及 ProcessContainer 之外的 backend |

不变量：

- 所有受限执行都以 runner wrapper 运行：`confine()` 不返回调用方原始 argv；任何无法满足约束的情况都在启动前 fail closed。
- 不降级到其他隔离档或 backend，不回退到未受限执行，也不执行未受限 argv。
- T1 校验有两层：provider 在返回 argv 前运行 host 级 `wxc-exec --probe`；runner 每次启动前对实际 one-shot 配置运行请求级 `wxc-exec --probe`，两层都逐项校验 T1 与 UI 事实（见第 3、5 节）。
- 运行时只调用随包执行器的 one-shot 路径：每次调用启动一个 `wxc-exec --config-env` 进程，由它创建并执行容器；不加载 `@microsoft/mxc-sdk`、不使用进程内 FFI，也不创建常驻容器或守护进程。
- CPU 架构在启动前确定：x64 使用 `bin/wxc-exec.exe`，arm64 使用 `bin/arm64/wxc-exec.exe`；没有随包构建的架构直接失败，不回退到 x64。
- `danger-full-access` 不经过 provider（消费者不调用 `confine()`）；误传给 `confine()` 时以 `TypeError` 拒绝。

## 2. 组合与替换

DSH base 中与 sandbox seam 相关的行为：`sandbox`（`@deepseek-ai/dsh-sandbox-local`）提供 `ctx.sandbox`，在 Windows 上选择 `windows-acl`；`sandbox-policy`（`@deepseek-ai/dsh-sandbox-policy`，解析每次调用的模式、workspace 与额外可写根）、`pwsh-sandbox`（`@deepseek-ai/dsh-pwsh-sandbox`，Windows 上消费 `ctx.sandbox` 的 shell 执行器）与 `fs-sandbox`（`@deepseek-ai/dsh-fs-sandbox`，按策略约束文件工具）是消费者，本插件不替换它们。本 bundle 的 `cordis.patch.yml`：

```yaml
- id: sandbox
  disabled: true

- insert:
    - id: sandbox-mxc
      name: '@chuikingshek/dsh-sandbox-mxc'
```

原因与约束：

- 在 Windows 上禁用内置 provider 行，并插入 `sandbox-mxc` 行注册 `ctx.sandbox`。非 Windows 由 `dsh.bundle.platforms: ["win32"]` 在组合前跳过整个 bundle，内置提供方继续工作。
- 在线重载：bundle 入口具名导出 `apply(ctx)`（`src/plugin.js`），先检查 `sandbox` 服务表；如果旧 provider 的绑定仍存在（包括旧 fiber 正在卸载、严格查询 `ctx.get('sandbox')` 已为 `undefined` 的窗口），该入口所在的插件 fiber 保持激活并监听 `internal/service`，待旧绑定移除后再实例化 `MxcSandboxProvider` 注册 `ctx.sandbox`；服务空闲时（冷启动）立即注册。DSH Loader 并发执行旧行禁用与新行创建，直接注册会产生 `service "sandbox" has been registered at <LocalSandboxProvider>`，该等待逻辑使运行中的安装、升级、卸载后重装无需重启（见 [设计决策](DECISIONS.md) D11）。
- 不得同时启用内置 `sandbox` 行：两个提供方会竞争同一个 `sandbox` 服务。bundle 的 patch 已禁用该行，手工修改 profile 时也不应恢复。
- 禁用内置 `sandbox` 行的附带影响：其随包提供的 Windows ACL 诊断 skill 也不会加载；本插件不提供替代诊断 skill。
- 运行时 npm 依赖只有配置 schema 工具 `@deepseek-ai/schemastery`；`@deepseek-ai/dsh-sandbox` 声明为 peer 依赖，provider 从中导入 `SandboxProvider`、错误类型和策略辅助函数。该包同时出现在 `devDependencies` 中，供仓库开发和测试解析；`dsh plugin add` 的 peer 警告可忽略。

### 2.1 插件详情页支持状态

支持状态页面是纯 Web 客户端功能，不参与 provider 挂载，也不成为 Headless 或 ACP 组合的依赖：

- `src/support-status.js` 将 host 级 `wxc-exec --probe` 原始 JSON 过滤为白名单：保留 `tier`、`needsDaclAugmentation`、`warnings`、`error`、`baseContainerApiPresent`、`nativeCaptureAvailable`、`baseContainerSupportsDenyPaths`、`baseContainerSupportsEnumeratePaths`、`baseContainerSupportsIngressHostLoopbackAllow`、`baseContainerSupportsIdentitylessLoopbackProxy` 与 `uiCapabilities` 的 10 项；`guardedCaptureAvailable`、`bfscfgPresent`、`bfsCompiledIn`、`isolationSessionAvailable`、`hyperlightAvailable` 不发送到浏览器。
- 支持状态按当前 T1 义务计算：`tier` 必须为 `base-container`，`needsDaclAugmentation` 必须为 `false`，`baseContainerApiPresent` 与 `baseContainerSupportsIngressHostLoopbackAllow` 必须为 `true`，10 项 UI 能力必须全部为 `true`；`error` 与探测失败会得到 `error` 状态，探测返回的 `warnings` 只作诊断展示。
- `src/settings-route.js` 在 `ctx.inject(["connection"], ...)` 中注册精确 Fetch 路由 `GET /api/sandbox-mxc/support-status`。Connection 将其限制为 owner Peer 并返回 `no-store` JSON；每次页面刷新都会通过异步 `probeWxcAsync()` 重新运行 host probe（与同步探测共用 5 秒超时与输出上限，不阻塞 Host 事件循环）。没有 `connection` 服务的 headless/ACP 组合不注册该路由，插件正常提供 `ctx.sandbox`。
- 浏览器半侧 `client.js` 通过 `package.json` 的 `dsh.client.platform: "web"` 与 `./client` 导出提供，使用 `plugins.bundle.config`（以包名为 key）只在插件详情页展示，不出现在 DSH 设置导航；只依赖基线 React 与 `ctx.locale`，不导入任何 DSH Client 包。页面按“必需 BaseContainer 字段 / 可选能力 / UI 限制”分组展示，刷新期间保留旧数据并显示检查中状态；刷新请求失败或探测返回 `error` 时，若已有可用数据则在旧数据上方显示错误并保留重试操作，若尚无可用数据则直接展示失败状态。旧数据只在当前组件实例存活期间保留，整页重载/重新进入插件页不会保留；Probe 失败时保留错误详情。
- 支持状态页使用宿主详情页的标题层级：组件标题为 `h4`、卡片标题为 `h5`、可选能力小节为 `h6`；`section` 通过 `aria-labelledby` 指向可见标题，错误卡片使用 `role="alert"`。`unsupported` 状态补充“Windows 11 24H2+ 与 2026 年 10 月或之后的月度累积更新”的要求提示；警告、字段行文本与提示文本允许长词换行。

## 3. Seam 契约与 provider

`@deepseek-ai/dsh-sandbox` 的 `SandboxProvider` 要求 `confine(argv, policy, signal)` 返回 `ConfinedArgv`（`argv`、`enforcement`、`denialSignatures`、`runnerFailureRules`），且不得对受限策略静默返回未受限 argv。`MxcSandboxProvider`（`src/provider.js`）只返回 runner wrapper 或抛错。

### 3.1 confine() 步骤

1. **取消与模式检查**：入口执行 `signal?.throwIfAborted()`；只接受 `read-only` / `workspace-write`。其余模式（包括误传的 `danger-full-access`）立即以 `TypeError` 拒绝，不启动任何探测或工作负载。host 探测是同步调用，开始时检查之后不会再观察同一个 abort signal。
2. **调用方 argv 校验**：`toWindowsCommandLine(argv)` 检查 argv 为非空数组、所有元素为字符串、不含 NUL、`argv[0]` 非空，且序列化后不超过 Windows 命令行上限；不合法时抛 `TypeError` / `RangeError`。
3. **策略映射、Host hint、会话 temp 与 payload**：`buildRunnerPolicy(policy)` 生成映射；每次 `confine()` 都读取 Host 的 `LOCALAPPDATA`，仅当它是存在的本地非卷根目录时附加为 `hostLocalAppData`。若插件配置了 `sessionTempRoot` 且策略带非空 `sessionId`，provider 创建并校验会话目录 `<root>\<sessionId 的 SHA-256 前 32 位十六进制>\tmp`，拒绝与 workspace 重叠，并作为独立字段 `sessionTempDir` 附加到 payload；创建或重定向校验失败映射为 `SandboxPreparationError`（`SANDBOX_PREPARATION_FAILED`），与 workspace 重叠映射为 `SandboxPreparationError`（`SANDBOX_INVALID_TEMP_ROOT`）。payload 校验后编码为单个 base64url JSON 参数。非法路径以 `SandboxInvalidRootError` 拒绝（细节见第 4 节与 D13）。
4. **完整 wrapper 长度**：构造 `[process.execPath, runnerPath, "--policy", encodedPolicy, "--", ...argv]` 后再调用 `toWindowsCommandLine()` 校验整行。即使调用方 argv 单独合法，node、runner 脚本与 payload 的开销也可能让整行超过 32766 个 UTF-16 码元；超限必须在这里以 `RangeError` 拒绝，不能等到 DSH spawn 才报 `ENAMETOOLONG`。
5. **首次 host 级 T1 校验**：若本 Node 进程尚未缓存成功校验，调用 `preflightBaseContainerHost()`（`src/base-container.js`）。它要求 `process.platform === "win32"`，同步运行随包执行器的 `wxc-exec.exe --probe`（无请求配置，超时 5 秒），并用 `assertRequestProbe()` 校验 T1/UI 事实。成功结果在进程内缓存；失败不缓存。完整字段与规则见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 第 2 节。
6. **返回**：返回 wrapper argv 以及 `enforcement: "partial"`、`denialSignatures` 和 `runnerFailureRules` 的独立副本。

返回的 argv 形状：

```text
[process.execPath, <runner.js 绝对路径>, '--policy', <base64url(JSON)>, '--', ...callerArgv]
```

错误分类：host/执行器不可用（平台不支持、执行器缺失或架构不支持、探测失败、字段不满足）包装为 `SandboxUnavailableError(mode, detail)`（`SANDBOX_UNAVAILABLE`），不返回 argv；策略、argv 或长度不可强制执行时在 provider 侧以 `SandboxInvalidRootError`、`TypeError`、`RangeError`、`Error` 等错误拒绝，不伪装成后端不可用；会话 temp 目录创建/校验失败以 `SandboxPreparationError` 拒绝。这些失败都发生在工作负载启动前。

警告语义：`wxc-exec --probe` 的 `warnings` 只作为可选能力诊断，不参与 T1 放行判断；tier、DACL、BaseContainer API、loopback 与 10 项 UI 能力均逐项显式校验。若未来执行器用 warnings 表示 tier 降级，需要在升级时重新评估为拒绝。

### 3.2 describe()

`describe()` 未覆写，继承 `SandboxProvider` 的默认实现，返回解析为 `undefined` 的 Promise。DSH 的 `SandboxBackendDescription.runner` 类型是封闭联合 `bwrap | landlock | seatbelt | windows-acl`，没有 MXC 身份；本插件不能把自身虚构为 `windows-acl` 或其他内置 runner。因此 headless JSON 也不呈现 `describe()` 或 `enforcement`；拒绝结果仍会得到 `[sandbox: file access denied under <mode> mode]` 标注。

### 3.3 Host 校验缓存、并发与 abort

- 缓存是 provider 进程级模块状态（`hostVerified`），只缓存**成功**的 host 发现；失败不缓存，后续 `confine()` 会重新尝试并 fail closed。缓存粒度是 Node 进程，不是持久配置。
- provider 的 host 探测完全同步：`wxc-exec --probe` 通过 `spawnSync` 执行，Node 事件循环内不会出现并行在途探测；除上一行的成功缓存外，没有共享的探测状态或失败缓存。
- 每个调用方只在自己的入口检查 `signal`。同步探测期间不会观察 abort；探测完成后也不会再次检查。
- 缓存只覆盖 host 级检查，不是对具体请求的保证：runner 每次启动前对实际 one-shot 配置运行 `wxc-exec --probe --config-env` 并重新校验 T1/UI 事实，host 状态变化后仍会 fail closed。
- 当前验证环境中的 host 探测耗时和真实启动耗时不构成契约；`wxc-exec --probe` 设有 5 秒超时、4 MiB 输出上限，超时或超限按探测失败处理。

### 3.4 返回的执行事实与失败契约

`src/contract.js` 是 provider 与 runner 共享的协议来源：

- 启动前失败：退出码 `127`，stderr 单行前缀 `mxc-runner: `。
- `RUNNER_FAILURE_RULES`：`[{ allowedExitCodes: [127], fatalSignatures: ["mxc-runner: "] }]`。
- `DENIAL_SIGNATURES`：`access is denied`、`access to the path`、`permission denied`、`operation not permitted`。
- `ENFORCEMENT`：`partial`。

DSH 消费者先按 rule 检查退出码门，再对 stderr 的非 informational 行做大小写不敏感匹配：runner failure 要求退出码与 fatal signature 同时命中；denial 仅在非零退出且某条 stderr 行匹配签名时成立。工作负载自身退出 127 不带前缀，因此不会被误判为启动失败（判定细节见 5.2）。命中该 rule 的 runner 启动前失败（以及从 `wxc-exec` dispatch failure 归一化出的启动失败）由 DSH 归类为 `SANDBOX_UNAVAILABLE`（`SandboxUnavailableError`）；原始 `wxc-exec` 诊断已先转发到 stderr，并以单行 `mxc-runner:` 收尾。

`enforcement: "partial"` 是事实而非保守声明：只读模式下容器 temp/profile 仍可写，且宿主目录上 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 可能造成额外可写；配置 `sessionTempRoot` 后，只读模式下的会话临时目录也是宿主可写的持久例外。这些例外不随调用变化，因此固定报告 `partial`。

### 3.5 模型提示文本对齐

DSH 的 `sandbox-policy` 在 `workspace-write` 带 `additionalWritableRoots` 时，会在 `sandbox:policy` 文本中追加固定句 `On Windows, these additional grants apply to file tools only, not sandboxed processes.`。该句不按平台区分，macOS/Linux 上的 DSH 同样会渲染它。本插件在进程层实际授予额外根，因此 `MxcSandboxProvider` 在构造时以 `prepend: true` 注册 `system-prompt/assemble` waterfall 监听，调用 `alignSandboxPolicyPrompt()`（`src/prompt.js`）：

- 仅当 `sandbox:policy` 上下文文本包含该固定句时删除该句，并把上下文条目的 `name` 改为 `sandbox:policy:mxc`；
- 其他上下文、其他模式以及不含该句的 `workspace-write` 文本保持不变；
- 改名避免后续 `refreshContext()` 按注册名重新解析 `sandbox:policy` provider 并用上游原文覆盖改写结果；`refreshContext()` 对未注册的上下文名保留装配结果。

因此，本插件在 Windows 上加载后，模型不再收到这条与进程层实际授权矛盾的说明；macOS/Linux 的 DSH 原生文本仍包含该句，两者不是逐字相同的提示文本，但额外可写根的进程层语义与其他平台对齐。代价是改写场景下的运行时上下文归属名称变为 `sandbox:policy:mxc`；固定句依赖 DSH 当前文案，DSH 升级后需重验。`systemPrompt` 未挂载时监听器不会收到事件，不影响执行器路径。

## 4. 策略映射与 runner payload

本节是 DSH `SandboxPolicy` 到 MXC 文件系统/环境/UI/网络策略的规范来源。provider 负责把 DSH 策略映射为 runner payload；runner 不重新解析 DSH 策略，只校验并执行 payload（runner 是独立 Node 进程，不依赖 DSH 宿主 peer 解析）。实现分布在 `src/policy.js`（provider 映射）、`src/runner-policy.js`（payload）与 `src/runner-request.js`（runner 请求）。

### 4.1 模式与字段映射

| 输入 / 字段 | 映射与约束 |
| --- | --- |
| `read-only` | `readwritePaths: []`。`readonlyPaths` = 当前存在的盘符根（`A:\`–`Z:\` 中 stat 为目录的根，包括以盘符形式出现的映射网络驱动器）+ 未被覆盖的物理 workspace；runner 还会补充未被覆盖的 cwd。忽略 `additionalWritableRoots`。按设计接受缺失或卷根 workspace（只是不加入只读根）；非绝对路径或解析到 UNC 的 workspace 拒绝。只读语义是 **ambient 读**，不是最小权限读集合。 |
| `workspace-write` | `readwritePaths` = canonical workspace + `additionalWritableRoots`（来自 DSH `workspaceWritableRoots`）；`readonlyPaths` = 当前存在的盘符根。workspace 必须存在、为目录、非卷根、非 UNC，且不能解析到 UNC。 |
| `cwd` | runner 构建请求时，若 cwd 未被任何读/写根覆盖，则把物理 cwd 追加到 `readonlyPaths`（不会使其可写）；原始或解析后的 UNC/网络 cwd 拒绝；cwd 必须是现存物理目录。 |
| `additionalWritableRoots` | 仅在 `workspace-write` 进入 `readwritePaths`，并在沙箱子进程层生效；`read-only` 忽略。缺失、非目录、符号链接或 8.3 短路径由 DSH 的 `workspaceWritableRoots` 拒绝；UNC 由本插件拒绝；卷根由本插件以 `SandboxInvalidRootError` 拒绝。 |
| `danger-full-access` | 不经过本插件（见第 1 节不变量）；误传给 `confine()` 以 `TypeError` 拒绝。 |
| `sessionId` | DSH 调用方可提供的 opaque 标识。未配置 `sessionTempRoot` 时不影响执行；配置后作为按会话持久 temp 的键：provider 取 SHA-256 前 32 位十六进制拼出 `<root>\<hash>\tmp`，不把原始 session id 放入路径或容器环境。缺失时保持每轮容器 temp。 |
| `sessionTempRoot`（插件配置） | 默认空（关闭）。非空时必须是本地绝对目录路径、非卷根、非 UNC；目录不存在时由 provider 创建。每次 `confine()` 若策略带非空 `sessionId`，创建并校验 `<root>\<hash>\tmp`，要求物理路径一致且与会话 workspace 不重叠；成功后作为独立 `sessionTempDir` 进入 payload，runtime 将其加入 MXC `readwritePaths`（即使 DSH 模式为 `read-only`）。不自动清理。详见 D13。 |
| 超时 / 取消 | 不设置 MXC `process.timeout`（one-shot 配置中为 `0`，无截止时间）；由 DSH 消费者管理超时与取消，取消通过 DSH Job 终止（原因见 7.2）。 |
| 网络 | 固定 `network.egress.default: "allow"`、`ingress.default: "allow"`、`ingress.hostLoopback: "allow"`。DSH `SandboxMode` 不表达网络；该映射保持内置 Windows backend 不限网络的行为，不提供 egress 过滤。 |
| UI | 请求固定 `ui: { disable: false }`；转换为 `wxc-exec` one-shot 配置时显式写入 `ui: { disable: false, clipboard: "none", injection: false }`，其余 UI 字段保持 MXC 默认拒绝。这是依赖 Win32k 的 `node.exe` / `pwsh.exe` 能启动的前提（host 10 项 UI 能力要求见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 第 2 节）。 |
| 环境 | 完整转发 runner 环境，`inheritDefaultEnvironment: false`。`SystemRoot` 必须由调用方提供且非空/非纯空白；`LOCALAPPDATA` 缺失时依次使用 provider 每次 `confine()` 读取的 Host 值（payload 的 `hostLocalAppData`）与用户已知目录 `os.homedir()\AppData\Local`；调用方已提供时以调用方为准；显式空/纯空白值仍拒绝；`TEMP` / `TMP` 可能指向任意位置，明确不参与推导。未配置会话 temp 时，PSEC 把 `TEMP` / `TMP` / `LOCALAPPDATA` 重写为每轮容器 profile（`%LOCALAPPDATA%\Packages\sandbox.{GUID}\AC`），调用方传入的 `TEMP` / `TMP` 不生效。配置并启用 `sessionTempDir` 后，runner 设置 `DSH_MXC_SESSION_TEMP=<dir>`，容器内包装器只为实际目标及其后代把 `TEMP`/`TMP`/`TMPDIR` 指向该目录；包装器自身仍从每轮 profile 启动，`LOCALAPPDATA` 仍被 PSEC 重写为每轮容器 profile。 |
| `deniedPaths` | 没有插件级 deny 配置（Config 仅包含 `sessionTempRoot`）；one-shot 配置固定传入空数组 `deniedPaths: []`。只读模式的读取范围是 ambient 读。`enforcement` 固定报告 `partial`，具体例外见 3.4。 |

### 4.2 卷根、UNC、物理路径与 8.3/符号链接

- **卷根**：`workspace-write` 下 workspace 或额外根为卷根时 fail closed（`SandboxInvalidRootError`），不静默放行或截断。MXC 的 `readwritePaths` 不把卷根级联授予写权限，无法表达“可写整个卷”；`read-only` 的盘符根则依赖只读卷根级联读来提供 ambient 读。
- **UNC / 网络路径**：workspace、额外根或 cwd 为 UNC / 网络路径（普通 `\\server\share`、`//server/share`、扩展 `\\?\UNC\...`、大小写变体）时在启动前拒绝；解析到 UNC 的目录符号链接同样拒绝。不把 UNC 位置降级为只读根。
- **物理路径**：`readwritePaths` 必须是物理目录路径。runner 启动前重新检查路径存在、是目录、非卷根，并要求 `canonicalizeExistingDirectory(path)` 的结果与传入路径一致（拒绝 junction、8.3 短路径等不一致形式）。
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
  "hostLocalAppData": "C:\\Users\\u\\AppData\\Local",
  "sessionTempDir": "C:\\Users\\u\\AppData\\Local\\dsh-sandbox-mxc\\sessions\\0123456789abcdef0123456789abcdef\\tmp"
}
```

- **字段**：`version`、`mode`、`workspaceRoot`、`readwritePaths`、`readonlyPaths`，以及可选 `hostLocalAppData`、`sessionTempDir`。
- **大小与编码**：JSON 上限 16384 字节；编码后的 base64url 参数另设上限（21852 字符）。单个 payload 的编码可能占据 wrapper 32766 字符预算的主要部分，因此实际可用的调用方 argv 明显小于 32766（完整 wrapper 校验见 3.1）。
- **路径**：所有路径必须是绝对 Windows 路径、无 NUL、非设备命名空间、非 UNC；数组去重（大小写不敏感）；未知字段在规范化时丢弃。
- **模式不变量**：`read-only` 不得携带 `readwritePaths`；`workspace-write` 至少有一个写根且必须包含 `workspaceRoot`；写根不得为卷根。`sessionTempDir` 与 `readwritePaths` 相互独立：`read-only` 仍保持空的 `readwritePaths`，但可携带 `sessionTempDir`，由 runner 在构造 MXC 请求时额外加入实际 `filesystem.readwritePaths`。
- **`sessionTempDir`**：可选，配置 `sessionTempRoot` 且调用带 `sessionId` 时由 provider 附加；runner 再次要求它是存在的物理目录、绝对本地路径、非卷根、非 UNC，且与会话 workspace 不重叠（任一方向包含都拒绝）。它仅用于该次调用的 MXC 写授权与包装器环境标记，不改变 `workspaceRoot`、DSH 的 `additionalWritableRoots` 或只读模式的 DSH 写路径语义。
- **`hostLocalAppData`**：可选，必须是绝对本地非卷根路径；provider 每次 `confine()` 读取 Host `LOCALAPPDATA`，仅当它是存在的本地非卷根目录时附加（见 3.1）；runner 的取值顺序与兜底见 4.1“环境”一行（调用方显式值优先、`TEMP` / `TMP` 不作为来源、显式空/纯空白仍是启动前错误），Host hint 与用户目录兜底都不可用时按缺失拒绝（见 5.3）。该字段使 PTC `code run` 清理环境后仍能拿到真实 Host LocalAppData。
- **严格 CLI**：只接受 `node runner.js --policy <payload> -- <argv...>`；`--policy`、payload、`--` 的位置错误、argv 为空或含非字符串 token 都在启动前拒绝；分隔符 `--` 之后的调用方 argv 原样保留，包括本身看起来像 `--policy` 或 `--` 的 token。

## 5. Runner 执行流程

`runner.js` 是 DSH 子进程启动的目标进程（Windows 上通常由 DSH 的私有 Job runner 创建；控制模式下继承 fd 7）；它只依赖 Node 内置模块与仓库本地模块，不解析 DSH peer，也不依赖运行时 MXC SDK。随包执行器在实际启动时按 `process.arch` 选择。

### 5.1 流水线

1. **CLI**：`parseRunnerArguments` 严格解析 `--policy <payload> -- <argv...>`（见 4.3），失败即启动前错误。
2. **Payload**：`decodeRunnerPolicy` 解码并校验 schema v1、模式不变量与路径；失败即启动前错误。
3. **模式判定**：若 `DSH_SUBPROCESS_CONTROL=pipe`，标记控制模式，命令改为在 MXC 内启动 `control-bridge.js`（第 6 节）；否则为普通模式。普通模式下若 payload 带 `sessionTempDir`，命令改为 `[node, exec-bridge.js, "--", ...callerArgv]`，由包装器在容器内设置目标环境；未配置时仍直接启动调用方 argv。
4. **请求构造**：`buildWorkloadRequest` 重新校验 payload，序列化命令（普通模式无会话 temp 时为调用方 argv，有会话 temp 时为 `[node, exec-bridge.js, "--", ...callerArgv]`；控制模式为 `[node, control-bridge.js, "--", ...callerArgv]`），以 runner 当前目录为 cwd 并转换为物理目录，把未被覆盖的 cwd 加入 `readonlyPaths`，并对每个写根与会话 temp 目录执行启动时物理校验（存在、目录、非卷根、物理路径一致；会话 temp 还必须与 workspace 不重叠）。存在会话 temp 时把它加入 MXC 的 `readwritePaths`（即使 payload 模式为 `read-only`），并设置环境变量 `DSH_MXC_SESSION_TEMP` 供容器内包装器使用。请求显式指定 `containment: { type: "processcontainer" }`；完整固定字段见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 第 4 节。
5. **wxc-exec one-shot 配置**：`buildWxcConfig(request)` 把请求转换为随包 `wxc-exec` 使用的 one-shot 配置（`version: "1.0.0"`、固定 containment、容器生命周期、进程、文件系统、网络、UI 与 ProcessContainer 字段），并校验该请求仍属于支持的固定子集。
6. **请求级 probe**：`probeBaseContainerRequest(config)` 以同一份 one-shot 配置运行 `wxc-exec --probe --config-env`，逐项校验 T1/UI 事实（见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 第 2 节）。任何失败都在启动前。
7. **控制通道准备**：仅控制模式下，在 MXC 启动前打开继承的 fd 7（`new Socket({ fd: 7, readable: true, writable: true, allowHalfOpen: true })`）；失败即启动前错误。
8. **启动**：安装 `SIGINT` / `SIGTERM` / `SIGBREAK` 处理器；普通模式以 `stdio: "inherit"`、`captureStderr: true` 启动 `wxc-exec --config-env`（继承 stdin/stdout，stderr 管道化并由 runner 转发）；控制模式以 `stdio: "pipes"` 启动（三条流都管道化）。`spawnWxc` 在 Node 成功启动 `wxc-exec` 进程后解析；随后 `started` 置为 `true` 并取得 handle。
9. **等待**：普通模式一边转发并跟踪 stderr，一边 `await handle.wait()`；控制模式通过 `runBridgedWorkload` 解码帧并代理控制通道后取得结果。结果必须是对象且 `exitCode` 为整数，否则按生命周期错误处理。
10. **退出与释放**：检查是否为 `wxc-exec` dispatch failure（5.2）；否则把 `exitCode` 作为 runner 退出码。`finally` 中移除信号处理器、销毁遗留的控制 socket，并调用 `handle.dispose()`（它只在 wxc-exec 仍运行时终止该子进程；异常被吞掉，以保留已取得的工作负载退出码）。父 Node 不会自动采用 `wait()` 的退出码，runner 必须显式设置。

`wxc-exec` 自己创建 MXC Job 并启动工作负载；runner 不通过 SDK 在本进程内创建容器。因此 runner 的 `started` 只表示 Node 已启动 `wxc-exec`；`wxc-exec` 内部的请求拒绝或启动拒绝会表现为一次 dispatch failure，而不是同步抛错（见 5.2）。

### 5.2 启动前失败、dispatch failure 与已启动后错误

以下分类仅适用于 runner 内部；provider 在 DSH spawn 前抛出的策略、argv 或 wrapper 错误不会产生 runner 的 `mxc-runner:` stderr 行。

| 判定 | 条件 | 输出 / 退出码 |
| --- | --- | --- |
| 启动前失败 | CLI/payload 非法；请求构造、路径或环境校验失败；配置转换失败；请求 probe 不满足 T1；Node 无法启动 `wxc-exec`；控制模式下 marker 存在但继承的 fd 7 缺失/无效（在 MXC 启动前打开失败） | 工作负载不启动；stderr 单行 `mxc-runner: <detail>`；退出码 `127` |
| wxc-exec dispatch failure | `wxc-exec` 进程已启动，但其退出码为 `1` 或 `0xFFFFFFFF`，且最后一个非空 stderr 行是完整的 MXC 错误信封（第 5.2.1 节） | 工作负载未启动/启动被拒；原始 stderr 已转发；追加单行 `mxc-runner: <code>: <message>`；退出码 `127` |
| 已启动后生命周期错误 | `spawnWxc` 成功返回后，普通模式 `wait()` 或控制模式 bridge proxy 抛错、`wait()` 返回非对象或非整数 `exitCode`；`finally` 中的 `dispose()` 异常会被吞掉并保留已有退出码 | stderr 中性消息 `mxc: workload lifecycle error: <detail>`；退出码 `1`；不带 `mxc-runner:` 前缀 |
| 工作负载自身非零退出 | 包括工作负载自己退出 `127`、`0xC0000142`、`-1`、`0x100000007` 等，且不满足 dispatch failure 判定 | 按工作负载退出码转发；不添加 `mxc-runner:` 前缀；退出 `127` 不会单独被 DSH 误判为启动失败 |
| 控制模式真实目标启动失败 | MXC 工作负载（bridge）已启动，但 target 不存在、无法启动或被信号终止 | bridge 以 `mxc-control-bridge: ...` 诊断写入 stderr 并以 `1` 退出；runner 转发退出码 `1`，不带 `mxc-runner:` 前缀（见第 6 节） |
| 普通模式 exec bridge 目标启动失败 | 已配置会话 temp，MXC 工作负载（exec bridge）已启动，但 target 不存在或无法启动 | bridge 写入 `mxc-runner: exec bridge: ...` 并以 `127` 退出；runner 转发 `127` 与 stderr，DSH 按启动失败规则归类为 `SANDBOX_UNAVAILABLE`（与直接启动时 wxc-exec 报告缺失目标的结果一致） |

判定以 Node 是否成功 spawn `wxc-exec` 为界：请求 probe、配置校验、打开控制 socket 与 Node spawn 拒绝在启动前；`wait()` 的错误、非法结果和普通运行时错误归入已启动后错误。`wxc-exec` 在其进程内拒绝请求或启动工作负载失败时，由退出码与 stderr 信封识别为 dispatch failure，并归一化到启动失败契约。

#### 5.2.1 wxc-exec dispatch failure 的识别

- `src/wxc-failure.js` 只跟踪 stderr 的最后一个非空行（按 UTF-8 增量解码；单行最多保留 262144 个字符，超长最终行会使先前记录的信封失效）。
- 仅当 `wxc-exec` 退出码为 `1` 或 `0xFFFFFFFF`（Windows 下的无符号 32 位视图）时，才把最终行按 MXC 错误信封解析：JSON 对象只含一个 `error` 键，`error.code` 属于 MXC 的闭合错误码集合（`malformed_request`、`unsupported_containment`、`unsupported_phase`、`backend_unavailable`、`malformed_id`、`stale_id`、`not_provisioned`、`not_started`、`already_started`、`already_stopped`、`policy_validation`、`backend_error`），`error.message` 为字符串。
- 判定只依据退出码和最终 stderr 行；工作负载自身退出 `1`/`0xFFFFFFFF` 并打印相同信封时无法与 dispatch failure 区分。这是当前直连 CLI 协议的已知边界，见 [LIMITATIONS.md](LIMITATIONS.md)。
- 非上述退出码的退出即使带诊断信封也原样转发（例如 `0xC0000142` 可能附有 `STATUS_DLL_INIT_FAILED` 的诊断信封）；退出 `0` 也不按 dispatch failure 处理。
- wxc-exec 被信号终止时没有数值退出码；`spawnWxc` 为 `wait()` 返回 `1` 以保持整数退出码协议，并保留 `signal` 字段供调用方诊断；runner 当前只消费 `exitCode`。

错误详情经 `errorDetail` 处理：折叠为单行、优先保留错误 code 与 message、最长 512 字符，避免原生多行诊断破坏行协议。

### 5.3 环境与路径校验

runner 在启动前独立重做以下检查，不假设 provider 的结果在启动时仍然成立：

- **路径**：workspace、写根与 cwd 拒绝 UNC；写根必须存在、为目录、非卷根且物理路径一致；`sessionTempDir`（若存在）同样必须存在、为目录、非卷根且物理路径一致，并与 workspace 不重叠；原始 cwd 必须为绝对现存物理目录。
- **payload**：重新校验 schema、模式不变量与所有路径（见 4.3）。
- **环境（`buildChildEnvironment`）**：复制 runner 环境并丢弃 `undefined`；拒绝非字符串值、空 key 以及 key/value 中的 NUL；保留原键名（例如 `SystemRoot`）。`SystemRoot` 与 `LOCALAPPDATA` 按大小写不敏感检查存在和非空/非纯空白。`LOCALAPPDATA` 缺失时的取值顺序与兜底见 4.1“环境”一行；Host hint 与用户目录兜底都不可用时按缺失拒绝（`environment is missing required MXC variable LOCALAPPDATA`），存在但为空/纯空白（例如 `LOCALAPPDATA=""` 或 `"   "`）时报 `environment variable ... must not be empty`。

因此 PTC `code run` 的最小环境（只保留 `PATH` / `PATHEXT` / `SYSTEMROOT` / `WINDIR` / `TEMP` / `TMP`）在 provider 提供 Host hint 时可以启动真实工作负载；未配置会话 temp 时，容器内 PSEC 仍会把 `TEMP` / `TMP` / `LOCALAPPDATA` 重写为每轮容器 profile。配置会话 temp 后，包装器在 PSEC 创建首个进程之后重设 target 及其后代的 `TEMP` / `TMP` / `TMPDIR`；`LOCALAPPDATA` 继续是每轮容器 profile。

### 5.4 Windows 命令行序列化

MXC ProcessContainer 请求接收单个 Windows 命令行字符串而不是 argv 数组。`src/win32-command.js` 按 MS C runtime / `CommandLineToArgvW` 规则序列化：含空白或双引号的 token 加引号；嵌入双引号前的反斜杠加倍；结尾反斜杠在闭合引号前加倍；空参数写成 `""`。覆盖空格、制表符/换行、引号、尾随反斜杠、空参数与 Unicode；`argv[0]` 使用相同规则；不隐式包 `cmd.exe /c`。

总长度上限为 32766 个 UTF-16 码元（`CreateProcessW` 的 32767 个码元含终止 NUL，预留 1 个码元余量）。provider 校验完整 wrapper（3.1），runner 校验实际 one-shot 配置中的 `process.commandLine`；控制模式下序列化的是 bridge 包装后的命令，不包含 payload，通常短于外层 wrapper。

DSH 的 pwsh 执行器把脚本作为单个 `-Command` 参数；当前实现保留通用 `win32-command` 路径，不采用 `-EncodedCommand` 专用路径。原因和评估结论见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 第 3.7 节。

## 6. DSH 子进程控制通道（fd 7 / PTC `code run`）

### 6.1 根因与启用条件

DSH PTC runtime 除标准三流外，还在 Windows 上使用一个额外继承的 **fd 7** 作为控制通道：环境标记为 `DSH_SUBPROCESS_CONTROL=pipe`，`dsh-subprocess-local` 以 Node `"overlapped"` stdio 模式创建该管道。MXC ProcessContainer 的 `wxc-exec` 只向工作负载暴露 stdin/stdout/stderr，不把 fd 7 传入容器。若只把 marker 环境原样交给工作负载，PTC worker 在容器内执行 `new Socket({ fd: 7 })` 会得到 `ERR_INVALID_FD_TYPE: Unsupported fd type: UNKNOWN`，DSH 侧表现为 `code run failed (worker-exit)`。错误调用栈位于 `dsh-ptc-runtime-node/lib/process.js` 的 `openInheritedControlChannel()`。

控制模式仅在 `process.env.DSH_SUBPROCESS_CONTROL === "pipe"`（`isSubprocessControlRequested()`）时启用；没有 marker 的工作负载仍走普通模式，行为不变。marker 继续传给容器内 bridge，bridge 启动 target 时再次将其设为 `pipe`，让 target 知道新的 fd 7 已就绪。

### 6.2 结构与流映射

MXC ProcessContainer 只向工作负载暴露 stdin/stdout/stderr，因此控制模式在容器内运行 bridge，由 bridge 为真实 target 创建新的 fd 7，并通过 MXC 的 stdio pipes 中继：

```text
DSH ── fd 7（overlapped）──▶ runner.js / control-proxy.js
                                   │  MXC stdio pipes（wxc-exec 三条流均管道化）
                                   ▼
                        MXC 工作负载：control-bridge.js
                                   │  新 fd 7（overlapped）
                                   ▼
                              target（PTC worker）
```

- **runner**：在启动 `wxc-exec` 前打开继承的 fd 7；把调用方 argv 包装为 `[process.execPath, control-bridge.js 绝对路径, "--", ...callerArgv]`（由 `src/runner-request.js` 调用 `buildControlBridgeArgv()` 构造），以 MXC `stdio: "pipes"` 启动 wxc-exec。调用方 argv 在 `--` 后原样传递，引用与边界由同一 Windows 序列化器处理。
- **bridge**：在容器内以**新的** fd 7 启动真实 target（fd 7 使用 `"overlapped"`，与 DSH 一致）；bridge 保留 marker 环境，并把 target 退出码作为工作负载退出码返回。若运行环境带有 `DSH_MXC_SESSION_TEMP`，bridge 还会把 target 的 `TEMP`/`TMP`/`TMPDIR` 指向该会话临时目录。
- target 是 MXC 工作负载 bridge 的子进程，仍在 MXC Job 内。容器内的 MXC 工作负载是运行 bridge 的 Node 进程；该进程的 Node/libuv 全局 Job 显式包含 bridge 进程自身与其非 detached 的直接子进程 target，因此 target 同时归属 bridge 的 libuv 全局 Job 与 MXC Job。bridge 不显式创建 Job 或持久进程。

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
- **排空与关闭顺序**：target 退出后，bridge 返回退出码，wxc-exec 结束，runner 的 `wait()` 完成。proxy 先恢复被暂停的 stdout/stderr，等待两者结束（stderr 结束时 flush 解码器），然后关闭继承的控制 socket；关闭过程最多等待 2 秒（`finish` / `close` / `error`），超时后强制销毁。
- proxy 不等待 DSH 先关闭控制 socket：DSH 通过 runner 进程退出感知 worker-exit，等待会造成 worker-exit 死锁。
- runner 在 `finally` 中移除监听器、销毁任何遗留控制 socket，并释放 wxc-exec 子进程句柄；正常退出与控制模式清理都沿这一路径。

### 6.5 失败分类、清理与依赖

- **控制通道打开失败**：marker 存在但继承的 fd 7 缺失或无效时，按启动前失败处理（见 5.2），工作负载不启动。
- **真实目标启动失败**：归类见 5.2（bridge 以 `1` 退出、不带 `mxc-runner:` 前缀，避免被误判为 `SANDBOX_UNAVAILABLE`）；target 的正常退出码原样返回。
- **清理**：直接终止 runner 时，runner 的子进程管理会终止 wxc-exec，随后其 MXC Job 清理 bridge 与 target；控制模式下 Node 的 spawn 拒绝时，runner 的 `finally` 会销毁启动前已打开的继承控制 socket，仍按启动前失败分类。
- **overlapped 依赖**：DSH 必须以 `"overlapped"` 模式创建并继承 fd 7（已在 DSH `0.4.0-rc.1` 的 `dsh-subprocess-local` 源码中核对）。普通 `"pipe"` 句柄在 Windows Node 上可能延迟写回调/数据，并可能让 `end()` 阻塞；非 overlapped 的第三方调用方不在支持范围。DSH 升级后需重验。
- **插件目录可读**：bridge 脚本必须由容器内 Node 读取，因此插件安装目录必须位于 MXC 只读根下且容器内可读（ambient 本地盘符根通常已覆盖）；否则 bridge 无法启动。
- **target stdin**：控制模式不支持 target stdin；DSH PTC runtime 本身以 `stdin: "ignore"` 启动 worker，因此不影响 `code run`。需要 stdin 的其他控制通道调用方未验证。
- **额外开销**：相比普通模式，控制模式额外经过一层 Node 进程（bridge）与 MXC stdio pipes，并多一层目标父子关系，启动与转发均有额外开销。

控制通道的验证状态见 [TESTING.md](TESTING.md)；相关边界与未验证场景见 [LIMITATIONS.md](LIMITATIONS.md)。

### 6.6 会话级持久临时目录包装器

- **配置与目录**：`sessionTempRoot` 默认关闭。启用后，provider 按 `sessionId` 的 SHA-256 前 32 位十六进制创建 `<root>\<hash>\tmp`，作为独立的 `sessionTempDir` 附加到 runner payload；runner 再把它加入 MXC `filesystem.readwritePaths`。目录及其数据不会由插件清理。
- **普通模式**：runner 把命令包装为 `[node, src/exec-bridge.js, "--", ...callerArgv]`。`exec-bridge.js` 是 MXC 工作负载；它读取环境变量 `DSH_MXC_SESSION_TEMP`，复制环境并以 `TEMP`/`TMP`/`TMPDIR=<会话目录>` 启动真实 target，继承 stdin/stdout/stderr，并转发退出码（含高 32 位 Windows 状态码）。
- **控制模式**：仍使用 `control-bridge.js`；它在启动 target 前做同样的环境重写，控制通道与原有帧协议不变。
- **PSEC 边界**：PSEC 只重写每个容器首个进程（包装器）的 `TEMP`/`TMP`/`LOCALAPPDATA`；包装器启动的 target 及其后代继承显式环境而不会再次被改写。`LOCALAPPDATA` 不重定向，仍是每轮容器 profile。
- **失败契约**：普通模式包装器在 target 无法启动时写入 `mxc-runner: exec bridge: ...` 并以 `127` 退出，runner 将其作为可识别的启动失败转发；target 自身退出 `127` 时不带该前缀，仍是普通工作负载退出。控制模式 target 启动失败仍按 `mxc-control-bridge:` 诊断与退出码 `1` 处理（见 5.2）。
- **适用性**：仅带 `sessionId` 的 DSH 会话调用获得固定目录；`sessionTempRoot` 未配置或调用无 `sessionId` 时，保持每轮容器 temp。同一会话的并发调用共享同一目录；不同会话目录不同。

## 7. 生命周期、并发、超时与取消

### 7.1 进程与 Job 归属

本插件不设内部超时、不创建 detached 进程、不自行调用 `taskkill`；生命周期由 DSH Job、各 Node 进程的 libuv 全局 Job 与 wxc-exec 内的 MXC Job 共同约束。

| 层 | 创建者 / 所有者 | 目标 | 标志 | 终止 |
| --- | --- | --- | --- | --- |
| DSH Job | `dsh-subprocess-local` 的私有 runner | MXC runner 及其后代 | `KILL_ON_JOB_CLOSE \| BREAKAWAY_OK` | 超时/取消时向私有 runner 发 terminate，由私有 runner 调用 `TerminateJobObject`，同时终止 MXC runner 及其子树 |
| Node/libuv 全局 Job | 本插件中启动非 detached 子进程的 Node 进程各有：runner 进程，以及控制模式下容器内运行 bridge 的 Node 进程 | 各自的 Node 进程自身与非 detached 的直接子进程：runner → `wxc-exec.exe`；bridge → target（target 同时在 MXC Job 内） | `KILL_ON_JOB_CLOSE \| BREAKAWAY_OK \| SILENT_BREAKAWAY_OK \| DIE_ON_UNHANDLED_EXCEPTION` | 对应 Node 进程退出时关闭其 Job 句柄，终止其中仍运行的直接子进程（runner 终止时终止 `wxc-exec`；bridge 终止时终止 target） |
| MXC Job | `wxc-exec` 进程内的 ProcessContainer 执行器 | MXC 工作负载（控制模式为 bridge，target 为其子进程）及其后代 | `KILL_ON_JOB_CLOSE`；禁止 breakaway | `wxc-exec` 正常结束时释放 Job（关闭时终止残留后代）；`wxc-exec` 被终止时 Job 句柄关闭，内核终止工作负载 |

DSH 在 Windows 上不把目标直接放进宿主 Job；`dsh-subprocess-local` 私有 runner 创建匿名 Job，以 `CREATE_SUSPENDED` 创建目标、Assign 后 Resume，terminate 时调用 `TerminateJobObject` 并等待 Job 为空。DSH Job 允许 breakaway；MXC Job 禁止 breakaway，当前“不可逃逸”依赖 MXC 自己的 Job。在 Windows 上，每个以非 detached 方式启动子进程的 Node 进程各自维护一个 libuv 全局 Job：显式包含该 Node 进程自身及非 detached 的直接子进程。runner 的 Job 包含 runner 与 `wxc-exec.exe`；控制模式下运行 bridge 的 Node 进程也有自己的全局 Job，包含 bridge 与 target。由于设置 `SILENT_BREAKAWAY_OK`，`wxc-exec` 创建的后代不会自动进入 runner 的 Job，而由 `wxc-exec` 放入自己的 MXC Job；target 同时位于 bridge 的 libuv Job 与 MXC Job 中。若未来 Node、MXC 或 wxc-exec 改变这一层级，需要重新评估直接终止 runner 后的清理行为并补回归。

清理可靠性主要来自 Job，不依赖 runner 的 JS `exit` 钩子（强杀不会执行它们）；`handle.dispose()` 只是在本进程仍持有未结束的 `wxc-exec` 子进程时将其终止。MXC 的 Job 排空与释放语义见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 第 3.6 节。

### 7.2 超时、取消与 runner 信号

- **原因**：DSH `pwsh` 工具默认 `promoteOnTimeout: true`——前台工具超时后，长命令可能转为后台任务继续运行。如果插件擅自设置 MXC `process.timeout`，会静默杀掉这类长命令。因此 runner 生成的 one-shot 配置固定 `process.timeout: 0`（无截止时间）；超时、取消与终止由 DSH 消费者控制，取消通过 DSH Job 终止。
- **runner 信号**：runner 在信号可送达时监听 `SIGINT` / `SIGTERM` / `SIGBREAK`，收到后标记 interrupted 并调用 `handle.kill()` 终止 `wxc-exec`；若信号在 `spawnWxc` 完成前到达，`spawnWxc` 返回后会立即 kill。`finally` 中移除这些监听器。
- DSH 的正常终止路径直接终止 Job，不依赖这些 JS 信号处理器。自动化测试用 fake wxc-exec 的 `process.emit("SIGINT")` 模拟信号；真实 OS 控制台信号（Ctrl+C）与 DSH Job 超时/取消自动化的验证状态见 [TESTING.md](TESTING.md) 与 [LIMITATIONS.md](LIMITATIONS.md)。

### 7.3 并发与清理

- 每次调用创建独立的 `wxc-exec` 进程、MXC 容器与容器 profile；provider/runner 没有共享的容器名或守护进程状态。3 个并发工作负载会得到 3 个不同 profile，且写入互相隔离。provider 侧唯一共享状态是 3.3 所述的 host 校验成功缓存。
- 启用 `sessionTempRoot` 后，同一会话的多个并发/顺序调用共享同一个持久临时目录；该目录中的写入不按调用隔离，也不由容器清理。不同会话仍使用不同目录，容器 profile 本身仍每调用独立。
- 正常退出时，每轮 profile 被清理；直接终止 runner 时，当前 Node/libuv 与 wxc-exec/MXC Job 的组合会停止工作负载，自动化测试还断言容器 temp/profile 清理完成；控制模式下 target 也随 MXC Job 清理。
- 强杀会跳过 `wxc-exec`/MXC 的优雅 teardown（例如日志或捕获收尾）；清理保证的边界见 [LIMITATIONS.md](LIMITATIONS.md)。
- 自动化测试覆盖（三并发 profile 隔离、直接终止 runner 清理、控制模式直接终止清理）见 [TESTING.md](TESTING.md)。

## 8. 相关文档

- [README.md](../README.md)：项目定位、概览与快速入口。
- [INSTALLATION.md](INSTALLATION.md)：安装、卸载、隔离 profile 验证与升级回滚。
- [MXC-INTEGRATION.md](MXC-INTEGRATION.md)：执行器来源、T1 判定、MXC 行为事实、one-shot 配置与升级重验。
- [DECISIONS.md](DECISIONS.md)：设计决策及其理由。
- [LIMITATIONS.md](LIMITATIONS.md)：限制、与 DSH 的差异及验证缺口。
- [TESTING.md](TESTING.md)：测试套件、结果、覆盖率说明与手工验证范围。
- [DEVELOPMENT.md](DEVELOPMENT.md)：目录结构、模块职责、打包、实现清单与升级重验清单。
