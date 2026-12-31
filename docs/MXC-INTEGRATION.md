# MXC 执行器与接口

本文记录与 Microsoft Execution Containers（MXC）执行器直接相关的事实：随包 `wxc-exec.exe` 的来源与架构映射、BaseContainer（T1）判定、MXC/CLI 行为约束、runner 生成的 one-shot 配置及升级重验步骤。DSH 策略到读写根的规范映射见 [ARCHITECTURE.md](ARCHITECTURE.md) 第 4 节；安装与主机要求见 [INSTALLATION.md](INSTALLATION.md)；安全限制与验证缺口见 [LIMITATIONS.md](LIMITATIONS.md)；测试分类与验证记录见 [TESTING.md](TESTING.md)；模块职责与发布流程见 [DEVELOPMENT.md](DEVELOPMENT.md)。本文不重复这些内容。

## 1. 执行器与版本

运行时只调用随包提供的 `wxc-exec.exe`；不加载 `@microsoft/mxc-sdk`，也不通过 SDK 的 FFI 在 runner 进程内创建容器。`@microsoft/mxc-sdk@1.3.0` 仅保留在 `devDependencies` 中，作为执行器的来源和发布测试中的二进制比对基准。

| 文件 | Node CPU 架构 | 来源 | 大小 | SHA-256 |
| --- | --- | --- | --- | --- |
| `bin/wxc-exec.exe` | `x64` | `@microsoft/mxc-sdk@1.3.0`（上游 `v1.3.0`，提交 `6ed7dd96`） | 13,368,168 字节 | `99d697f3a29b16432ed6e53b339302acb554cf7750526a9815416e4311bc1bb5` |
| `bin/arm64/wxc-exec.exe` | `arm64` | `@microsoft/mxc-sdk@1.3.0`（上游 `v1.3.0`，提交 `6ed7dd96`） | 7,797,048 字节 | `328cc9bc9513a4091b0c35c630f698dd021804693589179646d6fe8d5730c912` |

- 两个文件的原生 PE 机器类型分别为 `0x8664`（x64）与 `0xaa64`（arm64），上游 MIT 许可文本见 `bin/wxc-exec.LICENSE.md`。
- `@microsoft/mxc-sdk` 只作为开发依赖；`package.json` 的运行时依赖只有配置 schema 工具 `@deepseek-ai/schemastery`，不包含 MXC SDK。这两个执行器随 npm 包发布。`test/manifest.test.mjs` 固定校验上述 SHA-256，并在已安装开发依赖时与 `node_modules/@microsoft/mxc-sdk/bin/<arch>/wxc-exec.exe` 的 SHA-256 比对。
- `src/wxc-exec.js` 按 `process.arch` 选择路径：`x64` → `bin/wxc-exec.exe`，`arm64` → `bin/arm64/wxc-exec.exe`。其他架构（包括微软未提供构建的 32 位 x86 `ia32`）在 probe 或 spawn 前直接抛错，不回退到 x64。
- 执行器支持多类 backend 与生命周期操作，但本插件只使用其 one-shot `processcontainer` 执行路径。不使用 `services`、PTY、`isolation_session`、`wslc`、`hyperlight`、`--operation` 生命周期命令或审计/learning 模式，也不需要可选 NVX runtime。
- `wxc-exec` 的 one-shot 配置契约版本为 `1.0.0`（见第 4 节）。probe 使用 `--probe`；带请求的 probe 与正常执行使用 `--config-env`，从 `MXC_CONFIG_BASE64` 环境变量读取 base64 JSON，避免把配置放入进程命令行。

## 2. T1 判定与 fail-closed

### 2.1 探测入口

两层校验都调用随包执行器的 `--probe`，并共用 `assertRequestProbe()`（`src/base-container.js`）：

- **provider 的 host 检查**：`preflightBaseContainerHost()` 先要求 `process.platform === "win32"`，再同步运行 `wxc-exec.exe --probe`（无请求配置），校验输出后缓存成功结果。该调用设置 5 秒超时与 4 MiB 输出上限；超时、非零退出、无效 JSON 或字段不满足都视为探测失败。
- **runner 的请求检查**：`probeBaseContainerRequest(config)` 以构造出的完整 one-shot 配置运行 `wxc-exec.exe --probe --config-env`，校验同一组 T1/UI 字段。每次启动都执行，不缓存。
- `wxc-exec --probe` 的 `--help` 说明：不带配置时探测原生 ProcessContainer 支持并输出 JSON；带配置时若原生 ProcessContainer 无法执行该请求，则以退出码 `1` 退出。请求 probe 可能先输出带 `error` 字段的 JSON 再以 `1` 退出，`probeWxc()` 会把该对象交给上层校验并报告原生原因。
- `probeWxcAsync()` 复用同一组参数、5 秒超时、输出上限与解析逻辑，但通过异步子进程执行；支持状态路由使用该路径，避免页面打开/刷新阻塞 Host 事件循环。

当前判定只使用随包 CLI 的 `--probe` 输出，并固定请求 `processcontainer` one-shot 执行；CLI 的 `--help` 还列出其他 backend/生命周期选项，但这些选项不被请求，也不参与判定。

### 2.2 校验字段

`assertRequestProbe(result, source)` 对 host 检查与请求检查执行相同规则：

| 检查项 | 放行条件 |
| --- | --- |
| `result.error` | 不存在（`undefined`、`null` 或空串） |
| `result.tier` | 严格等于 `base-container` |
| `result.needsDaclAugmentation` | 严格等于 `false`；`true` 或未确认都拒绝 |
| `result.probes` | 对象存在 |
| `probes.baseContainerApiPresent` | 严格等于 `true` |
| `probes.baseContainerSupportsIngressHostLoopbackAllow` | 严格等于 `true`（固定请求使用 `ingress.hostLoopback: "allow"`） |
| `probes.uiCapabilities` | 10 项 UI 能力全部严格等于 `true` |
| `result.warnings` | 仅作可选能力诊断，不参与放行判断 |

10 项 UI 能力为：`canBlockClipboardRead`、`canBlockClipboardWrite`、`canBlockInputInjection`、`canBlockInputMethodChanges`、`canBlockExternalUiObjects`、`canBlockGlobalUiNamespace`、`canBlockDesktopSwitching`、`canBlockLogoffOrShutdown`、`canBlockSystemParameterChanges`、`canBlockDisplaySettingsChanges`。

`probe` 输出的其他字段（例如 `nativeCaptureAvailable`、`guardedCaptureAvailable`、`bfscfgPresent`、`hyperlightAvailable`、`isolationSessionAvailable`、`baseContainerSupportsDenyPaths`）不属于当前批准策略的放行条件；当前请求不使用捕获、deny 列表或其他 backend。

请求 probe 的输出与 host probe 都来自同一个 `wxc-exec` 执行器；如果在 host probe 通过后主机状态或执行器权限发生变化，runner 的请求级 probe 仍会在启动前拒绝。

### 2.3 Provider 缓存与 runner 复验

- provider 仅在**成功**后把进程级 `hostVerified` 置为 `true`；失败不缓存，下一次 `confine()` 重新探测。成功后同一进程不再执行 host probe。
- provider 的 host 探测是同步调用，因此没有并发在途探测或共享 Promise；abort signal 只在 `confine()` 入口检查，同步探测无法被中断。
- runner 不依赖 provider 的成功缓存，只对本次实际 one-shot 配置执行请求 probe，确保本次启动仍满足 T1/UI 条件。
- 两层失败的表现不同：provider 探测失败包装为 `SandboxUnavailableError`（`SANDBOX_UNAVAILABLE`），不返回 argv；runner 的请求 probe 失败写入单行 `mxc-runner: ...` 并以 `127` 退出，工作负载不启动。

## 3. MXC / wxc-exec 行为约束

以下行为在 2026-12-28 的验证环境中核对（Windows 11 26H2 build `26300.10253`、x64，执行器来自 `@microsoft/mxc-sdk@1.3.0`；见 [TESTING.md](TESTING.md)）；换主机或升级执行器后需按第 5 节重验。

### 3.1 UI

- 如果关闭 Win32k 相关 UI 能力（例如请求默认或 `ui.disable: true`），依赖 Win32k 的 `node.exe`、`pwsh.exe` 等会以 `0xC0000142`（`STATUS_DLL_INIT_FAILED`）退出。
- 当前请求通过 `ui.disable: false` 允许这些程序初始化；请求对象中其余 UI 字段不设置。`buildWxcConfig()` 会显式生成 `ui: { disable: false, clipboard: "none", injection: false }`；其余限制依赖 MXC 的默认拒绝策略。
- 这要求 host 的 10 项 `uiCapabilities` 全部可强制（见 2.2）。关闭 `ui.disable` 不等于放开剪贴板、输入注入或其他 UI 限制；当前批准策略仍要求这些能力保持默认拒绝。
- 请求不启用 UI 捕获/审计；`warnings` 中的 UI 能力诊断不改变放行结果。

### 3.2 文件系统

- `readonlyPaths` 中的本地盘符根（如 `C:\`、`D:\`）会级联授予后代读取；`readwritePaths` 中的卷根**不**级联授予写入。
- 除带 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 的宿主目录外，只读模式下写 workspace 或其他未授权位置失败；`workspace-write` 下 workspace 与额外可写根可写，外部写失败。容器自己的 temp/profile 在只读模式下仍可写；配置 `sessionTempRoot` 后，该会话的持久 temp 目录也会作为 `readwritePaths` 的宿主写授权加入（包括 `read-only` 模式）。
- UNC/网络路径在 workspace、写根或 cwd 层面被直接拒绝（fail closed）：普通 `\\server\share`、`//server/share`、扩展 `\\?\UNC\...`，大小写不敏感；解析到 UNC 的目录符号链接同样拒绝。
- 额外写根必须是现存物理目录，路径规范化结果必须与授予的拼写一致；junction/符号链接或 8.3 短路径形式由 DSH 或本插件拒绝。可写根内部再创建指向外部的链接后的写入行为未做专项逃逸验证（见 [LIMITATIONS.md](LIMITATIONS.md)）。
- 宿主目录上的 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 可绕过显式只读策略：给目录授予该 ACE 后，即使 `readwritePaths: []` 也可写。MXC 的 `deniedPaths` 可以覆盖它，但当前插件固定不配置 deny 列表（one-shot 配置中为 `[]`）；因此 `enforcement: partial` 是真实结论。
- 当前最多只验证了 `C:`/`D:` 等盘符根与常见路径形态；映射网络驱动器在盘符形式下会被当作本地盘符枚举，Volume GUID、扩展本地长路径、长路径与 8.3 形式仍属验证缺口。

### 3.3 环境与临时目录

- 未配置 `sessionTempRoot` 时，每次 MXC 运行由 PSEC 把 `TEMP`、`TMP`、`LOCALAPPDATA` 重定向到每轮容器 profile：`%LOCALAPPDATA%\Packages\sandbox.{GUID}\AC`，temp 在其 `\AC\Temp`。调用方传入的 `TEMP`/`TMP` 不生效；容器 temp/profile 即使 `readwritePaths: []` 仍可写。正常退出后该 profile 目录被清理；自动化还验证直接终止 runner 后的清理与并发 profile 隔离。每轮 profile 不跨调用保留。
- 配置 `sessionTempRoot` 且调用带 `sessionId` 时，provider 按 `sessionId` 的 SHA-256 前 32 位十六进制创建 `<root>\<hash>\tmp`，runner 把该目录作为 `sessionTempDir` 加入 `filesystem.readwritePaths`，并设置 `process.env` 中的 `DSH_MXC_SESSION_TEMP`。容器内普通模式 `exec-bridge.js` 或控制模式 `control-bridge.js` 读取该变量，在 PSEC 创建首进程之后把 target 及其后代的 `TEMP`/`TMP`/`TMPDIR` 指向会话目录。`TMPDIR` 本身不会被 PSEC 重写；包装器仍显式设置三个变量以统一工具行为。
- 配置会话 temp 时，`LOCALAPPDATA` 仍由 PSEC 重写为每轮 `Packages\sandbox.{GUID}\AC`；用户 profile/应用缓存不跨调用保留。会话 temp 目录不随容器退出清理，也不随 DSH 会话删除清理。没有 `sessionId` 的调用继续使用临时容器 temp。
- 环境通过 one-shot 配置的 `process.env` 字符串数组传入；请求层 `inheritDefaultEnvironment` 固定为 `false`，one-shot 省略 `process.inheritDefaultEnv`（wxc-exec 默认 `false`）；runner 构造该数组时丢弃 `undefined`、拒绝非字符串/NUL/空键，并按原键名检测必需变量（`SYSTEMROOT`、`LOCALAPPDATA`，大小写不敏感）。
- `LOCALAPPDATA` 缺失时，provider 在每次 `confine()` 读取 Host 值并通过 runner payload 的 `hostLocalAppData` 传入；runner 在仍缺失时回退到 `os.homedir()\AppData\Local`（已知的 Windows profile 目录）。显式空/纯空白值拒绝，`TEMP`/`TMP` 不作为来源。
- DSH PTC `code run` 的 worker 以最小环境启动（`PATH`/`PATHEXT`/`SYSTEMROOT`/`WINDIR`/`TEMP`/`TMP`）；Host hint 机制使该最小环境可以启动真实 MXC 工作负载，同时 PSEC 仍会重写工作负载内的 `LOCALAPPDATA`/`TEMP`/`TMP`。
- `SystemRoot` 缺失/为空分支只能在单元测试或假执行器场景中构造，因为 Node 自身会先因缺少该变量失败。

### 3.4 网络

- MXC 默认拒绝网络；仅允许 egress 时宿主 loopback 仍可能超时。请求同时允许 `egress`、`ingress` 与 `hostLoopback` 后，容器内访问宿主 loopback 可用。
- DSH 的 `SandboxMode` 不表达网络；当前固定映射为 allow-all：`egress.default: "allow"`、`ingress.default: "allow"`、`hostLoopback: "allow"`。runner 测试验证了容器内访问宿主 loopback HTTP 服务器成功。
- 真实互联网访问未在当前测试集验证；allow-all 映射意味着没有 egress 过滤能力。

### 3.5 进程、stdio 与退出码

- 每次运行启动一个 `wxc-exec --config-env` 进程；wxc-exec 根据 one-shot 配置创建 MXC 工作负载并等待其退出。普通模式无会话 temp 时工作负载是调用方进程，runner 继承 stdin/stdout 并把 wxc-exec 的 stderr 管道化后逐字转发；配置会话 temp 后工作负载是容器内 `exec-bridge.js`，它继承三条标准流并启动真实 target；控制模式使用三条 stdio pipe 与 `control-bridge.js`。
- wxc-exec 的退出码作为工作负载退出码传回 runner。`spawnWxc().wait()` 返回 `{ exitCode, signal }`；若 wxc-exec 被信号终止（无数字退出码），`exitCode` 取 `1`，`signal` 保留信号名。
- 负的 Windows 状态码和大 32 位值会原样转发；Windows 父进程最终观察到无符号 32 位形式（例如 `0xC0000142` 观察为 `3221225794`，`-1`/`0xFFFFFFFF` 需要结合 dispatch failure 判定处理）。
- `wxc-exec` 自身拒绝请求或无法启动工作负载时，用退出码 `1`（请求拒绝）或 `0xFFFFFFFF`（主机/运行时错误）并输出 MXC 错误信封。runner 按 [ARCHITECTURE.md](ARCHITECTURE.md) 5.2.1 识别并归一化为 `mxc-runner: <code>: <message>` + `127`；普通工作负载退出码不因此改写。
- 未配置会话 temp 的普通模式下，工作负载执行文件缺失时由 wxc-exec 以 dispatch failure 报告 `backend_error`，原始诊断包含 `CreateProcessW` 等原生文案，随后 runner 追加 `mxc-runner:` 行并按 `127` 退出。配置会话 temp 后，缺失的是 exec bridge 的 target：bridge 写入 `mxc-runner: exec bridge: ...` 并按 `127` 退出，runner 原样转发该退出码与 stderr；target 自身退出 `127` 时没有该前缀，仍按工作负载退出处理。
- 父 Node 不会自动采用 `wait()` 的退出码；runner 显式设置 `process.exitCode`，并在 `finally` 中释放 `wxc-exec` 子进程句柄。

### 3.6 生命周期与 Job

- MXC 执行器在 Windows 上创建自己的 Job Object，以 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 管理根进程及后代；根进程以 `CREATE_SUSPENDED` 创建，加入 Job 后才恢复，超时/终止路径调用 `TerminateJobObject`。当前 one-shot 配置将 `process.timeout` 固定为 `0`（不设 MXC 内部截止时间），超时与取消由 DSH Job 处理。
- 该 Job 由 `wxc-exec` 进程持有，而不是 runner 进程。正常的 `wxc-exec` 退出会释放其 Job 句柄与容器资源；`wxc-exec` 被终止时，Job 句柄关闭，内核终止仍在 Job 中的工作负载。
- runner 使用 Node 的非 detached 子进程启动 `wxc-exec`。在 Windows 上，Node/libuv 的全局 kill-on-close Job 直接包含 `wxc-exec`（其创建的后代不自动加入该 Job，而由 MXC Job 管理），因此直接终止 runner 会终止 `wxc-exec`，进而关闭 MXC Job。该级联是当前直接终止清理测试通过的基础之一；升级 Node 时需要重验。
- MXC 的 `wait` 返回只表示根进程句柄已 signaled，不确认所有后代已排空；排空窗口超时时执行器可能在 stderr 警告 `sandbox job did not fully drain within the teardown window (continuing)`。硬杀会跳过优雅 teardown，清理边界见 [LIMITATIONS.md](LIMITATIONS.md)。
- 控制模式下，MXC 工作负载是运行 `control-bridge.js` 的 Node 进程；target 及其后代仍在同一个 MXC Job 内。bridge 的 Node/libuv 全局 Job 还显式包含 bridge 进程与它直接启动的 target（target 同时位于该 libuv Job 与 MXC Job 中）；bridge 不显式创建 Job。直接终止 runner 时，测试验证 target 心跳停止且容器 temp/profile 被清理。

### 3.7 命令线与 PowerShell

- MXC 的请求使用单个 Windows 命令行字符串。runner 用 `src/win32-command.js` 按 MS C runtime / `CommandLineToArgvW` 规则序列化准确 argv，不隐式包 `cmd.exe`；provider 另行校验包含 runner 与 payload 的完整 wrapper 是否超过 32766 个 UTF-16 码元。
- DSH `pwsh` 工具把脚本作为一个 `-Command` 参数传递。当前没有为它改用 `-EncodedCommand <base64(UTF-16LE)>`：该路径需要额外处理 pwsh 7 的 `-OutputFormat Text`/CLIXML 差异，Windows PowerShell 5.1 仍可能输出 CLIXML；UTF-16LE base64 约 2.67 倍膨胀会压低脚本长度上限，而且只覆盖 pwsh 7 的精确 argv 形状，其他 argv 与 runner 引导仍需通用序列化器。
- `-Command` 在 MXC 只读模式下仍保持 PowerShell 的 `FullLanguage`/命名管道/管道 stdio 语义，与 DSH 提示文本的差异见 [LIMITATIONS.md](LIMITATIONS.md)。

### 3.8 控制通道的 MXC 侧事实

- DSH PTC runtime 在 Windows 上通过继承的 fd 7 和 `DSH_SUBPROCESS_CONTROL=pipe` 标记使用控制通道。MXC ProcessContainer 只向工作负载暴露 stdin/stdout/stderr，不把 fd 7 传入容器；在容器内直接 `new Socket({ fd: 7 })` 不可用。
- 因此 marker 存在时，runner 以 `stdio: "pipes"` 启动工作负载 `control-bridge.js`；bridge 在其内部为真实 target 创建新的 `"overlapped"` fd 7，并通过 MXC stdio 管道中继。配置了会话 temp 时，control bridge 还会把 target 的 `TEMP`/`TMP`/`TMPDIR` 指向 `DSH_MXC_SESSION_TEMP`。普通模式不使用控制 bridge；未配置会话 temp 时直接启动调用方 argv，配置后使用 `exec-bridge.js` 包装。
- 帧格式、背压、raw fallback、关闭顺序与失败分类见 [ARCHITECTURE.md](ARCHITECTURE.md) 第 6 节。

## 4. one-shot 配置

runner（`src/runner-request.js` + `src/wxc-config.js`）为每次调用生成如下形状的配置。`buildWxcConfig()` 将其转换为 `wxc-exec --config-env` 使用的 JSON；`containerId` 每次随机生成 32 个十六进制字符，不复用容器。

```json
{
  "version": "1.0.0",
  "containerId": "<32 个十六进制字符>",
  "containment": "processcontainer",
  "lifecycle": { "destroyOnExit": true, "preservePolicy": false },
  "process": {
    "commandLine": "\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -NoLogo -Command \"Get-Date\"",
    "timeout": 0,
    "cwd": "C:\\work",
    "env": ["SystemRoot=C:\\Windows", "LOCALAPPDATA=C:\\Users\\u\\AppData\\Local", "..."]
  },
  "filesystem": {
    "readwritePaths": ["C:\\work", "D:\\extra"],
    "readonlyPaths": ["C:\\", "D:\\"],
    "deniedPaths": []
  },
  "network": {
    "egress": { "default": "allow" },
    "ingress": { "default": "allow", "hostLoopback": "allow" }
  },
  "ui": { "disable": false, "clipboard": "none", "injection": false },
  "processContainer": { "leastPrivilege": false, "capabilities": [] }
}
```

- `containment` 固定为字符串 `"processcontainer"`；`buildWxcConfig()` 只接受 `request.containment.type === "processcontainer"` 且没有 `containment.config` 的请求。
- `process.stderr`/stdout 不是配置字段：普通模式由 Node stdio 继承与 stderr 管道承载，控制模式由 stdio pipes 承载。
- `process.env` 是 `KEY=VALUE` 字符串数组；不是环境对象。请求层 `inheritDefaultEnvironment` 固定为 `false`；one-shot 配置不发送 `process.inheritDefaultEnv`，依赖 wxc-exec 的默认值 `false`。
- `process.timeout` 由 `request.timeoutMs ?? 0` 转换；DSH 请求不设置 `timeoutMs`，因此当前运行固定为 `0`。配置构造器接受非负整数 `timeoutMs`，但 runner 不发送该字段。
- `network` 仅保留请求中的 `egress`/`ingress`；当前固定映射 allow-all，并由 host/request probe 校验 `baseContainerSupportsIngressHostLoopbackAllow`。
- `ui` 来自请求的 `ui.disable` 与 `ui.clipboard`（缺省 `"none"`）、`ui.allowInputInjection`（缺省 `false`，输出为 `injection`）。当前请求只设 `disable: false`。
- `filesystem.readwritePaths`/`readonlyPaths` 经过请求层校验；`deniedPaths` 固定为空数组。存在会话 temp 时，runner 把 `sessionTempDir` 追加到 `filesystem.readwritePaths`（即使 DSH 策略为 `read-only`）；`process.env` 同时包含 `DSH_MXC_SESSION_TEMP=<会话目录>`，`process.commandLine` 为 `exec-bridge.js`（普通模式）或 `control-bridge.js`（控制模式）包装后的命令。`processContainer.leastPrivilege` 为 `false`，`capabilities` 为空数组。
- `wxc-exec` 调用使用 `--config-env`，配置经 `MXC_CONFIG_BASE64` 传入；runner 不把配置或执行命令放在 `wxc-exec` 的 argv 中，也不使用 `--` 覆盖 `process.commandLine`。
- 请求 probe 使用同一份 JSON、同一环境变量与 `--probe --config-env`；因此 probe 校验的就是随后实际执行的配置。

## 5. 升级与重验

升级 `@microsoft/mxc-sdk` 或替换随包执行器时，按以下顺序处理：

1. 将 `package.json`/`package-lock.json` 的 `@microsoft/mxc-sdk` 精确锁定到目标版本，并确认它仍在 `devDependencies` 中；`package.json` 的 `dependencies` 应只保留 `@deepseek-ai/schemastery`。
2. 从同一版本的 SDK 包复制 `bin/x64/wxc-exec.exe` 与 `bin/arm64/wxc-exec.exe` 到 `bin/` 与 `bin/arm64/`；用 PE 头核对 x64 `0x8664`、arm64 `0xaa64`，更新 `test/manifest.test.mjs` 中两份 SHA-256 常量，并同步更新本文件第 1 节表格中的大小与 SHA-256（manifest 测试不会检查文档表）。
3. 查看新执行器的 `--help` 与 `--probe` 输出，确认 one-shot 契约版本、`--config-env`、`--probe` 退出码、T1 字段、UI 能力字段和错误信封格式仍与 `src/wxc-config.js`、`src/base-container.js`、`src/wxc-failure.js` 一致。若 one-shot schema 变化，同步更新 `buildWxcConfig()` 及测试；不要依赖 SDK 运行时适配。同时对照上游 `os-version-support.md` 的 Windows build 门槛，变化时更新 [INSTALLATION.md](INSTALLATION.md) 的环境要求表。
4. 在 MXC 沙箱外重跑完整测试，重点复核：host/请求 T1 判定、10 项 UI 能力、`readonlyPaths` 卷根级联读与 `readwritePaths` 不级联、UNC/设备路径拒绝、PSEC 对 `TEMP`/`TMP`/`LOCALAPPDATA` 的重写与清理、配置 `sessionTempRoot` 时普通/控制模式包装器对 `TEMP`/`TMP`/`TMPDIR` 的重设与数据保留、loopback 网络、退出码与 dispatch failure 信封、正常退出和直接终止后的 Job/profile 清理、控制通道模式，以及 MXC 只读下的 pwsh 语义与 DSH 提示差异（见 [DEVELOPMENT.md](DEVELOPMENT.md) 的 DSH 升级重验清单）。
5. 在可用的 arm64 Windows 设备上重复 host probe、完整测试、控制通道与清理验证；当前没有 arm64 实机验证记录。
6. 若同时升级 DSH 或 Node，额外检查 `dsh-subprocess-local` 的 fd 7 创建模式、PTC worker 协议版本与夹具、`describe()`/runner failure 分类。升级后重新运行覆盖率或记录新的验证快照，不沿用旧环境数字。

## 6. 调研来源

- MXC 官方：<https://github.com/microsoft/mxc>、<https://learn.microsoft.com/windows/apps/develop/mxc/>、快速入门 <https://learn.microsoft.com/windows/apps/develop/mxc/quickstart>
- Node SDK：<https://www.npmjs.com/package/@microsoft/mxc-sdk>
- MXC 上游仓库（只读调研，当前对照 `v1.3.0`/`6ed7dd96`）：`docs/backends/process-container/filesystem.md`、`os-version-support.md`、`networking.md`、`UIPolicy_Schema.md`、`process-termination.md`，以及 `docs/schema.md`、`docs/api-reference/node/v1/api.md`、`docs/containment-policy/1.0.0/policy.md`、`sdk/node/CHANGELOG.md`。
- DSH 随包文档（`<DSH 安装目录>/docs` 下的 `subsystems/sandbox.md`、`user/develop/basic/publish.md`、`config-catalog.md`、`tool-catalog.md`）与运行时源码（`dsh-subprocess-local`、`dsh-ptc-runtime-node`、`dsh-sandbox`）。
- 本仓库：[README.md](../README.md)、[ARCHITECTURE.md](ARCHITECTURE.md)；其他主题文档见 [DEVELOPMENT.md](DEVELOPMENT.md) 末尾。
