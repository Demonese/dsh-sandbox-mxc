# 设计决策

本文记录当前实现采用的固定决策及其理由，以及相对 DSH 内置 Windows backend 的关键差异。实现流程见 [架构与运行流程](ARCHITECTURE.md)，MXC 执行器接口约束见 [MXC 执行器与接口](MXC-INTEGRATION.md)，完整限制见 [限制与验证缺口](LIMITATIONS.md)，测试证据见 [测试与验证](TESTING.md)。

## 决策记录

下表是当前实现的设计基线；D1–D8 是已确认的沙箱语义取舍，D9 是当前运行时执行器架构，D10 是模型提示文本对齐，D11 是在线重载时的 provider 挂载时序，D12 是插件详情页支持状态的可选 UI 依赖与探测字段过滤，D13 是可选的按会话持久临时目录。

| 编号 | 决策 | 实现 |
| --- | --- | --- |
| D1 | 读取范围采用 **ambient 读**：不提供额外只读根配置，也不做最小权限只读集合。 | `readonlyPaths` 包含当前存在的盘符根（如 `C:\`、`D:\`）以及未被覆盖的物理 workspace；runner 还会把未被任何读写根覆盖的 cwd 加入只读根。 |
| D2 | 网络采用固定 **allow-all**。DSH 的 `SandboxMode` 不表达网络，这保持内置 Windows backend 不限网络的行为。 | 固定 `network.egress.default = allow`、`ingress.default = allow`、`ingress.hostLoopback = allow`；不提供网络配置（见 D6）。 |
| D3 | 接受只读模式下容器 temp/profile 可写，以及宿主目录上 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 造成的例外，并如实报告 `enforcement: partial`。 | 不生成 deny 项（one-shot 配置固定 `deniedPaths: []`）；`enforcement` 固定为 `partial`。容器 temp/profile 即使 `readwritePaths: []` 仍可写；宿主上带该写 ACE 的目录也可能可写。 |
| D4 | 在进程层遵守 `additionalWritableRoots`：`workspace-write` 下与 workspace 一起进入可写范围，`read-only` 下按 DSH 语义忽略；只接受物理目录路径，卷根、缺失、非目录或符号链接由 DSH/本插件拒绝。 | `workspace-write` 的 `readwritePaths` 包含 canonical workspace 与额外可写根；`read-only` 的 `readwritePaths` 为空。workspace 或额外根为卷根时，`workspace-write` 下 fail closed（`SandboxInvalidRootError`），不静默放行或截断。 |
| D5 | 默认接受 PSEC 每轮容器 temp/profile 替代 DSH per-session 私有 temp：`TEMP`/`TMP`/`LOCALAPPDATA` 重定向到容器 profile，不尝试复刻内置 backend 语义；另提供显式启用的会话级持久 temp（D13），不改变默认行为。 | 默认不设宿主 temp 写授权，不设置 MXC `process.timeout`；完整转发环境变量，`SystemRoot`/`LOCALAPPDATA` 的必填与兜底规则见 [架构与运行流程](ARCHITECTURE.md) 4.1。每轮容器 profile 不跨调用保留；配置 `sessionTempRoot` 时按 D13 仅持久化会话 temp，`LOCALAPPDATA` 仍在每轮 profile 中。 |
| D6 | 仅提供 `sessionTempRoot` 一个插件配置项（导出 Schemastery `Config`，默认空字符串表示关闭）；读取范围、额外只读根、网络、deny 列表、内部 timeout 等仍不可配置，固定为 D1–D5。 | `src/plugin.js` 导出 `Config`，字段只有 `sessionTempRoot`；`apply(ctx, config)` 与 provider 构造时校验路径，空值禁用 D13。`additionalWritableRoots` 的进程层支持仍固定开启；其余 MXC 配置仍需重新设计（见 [限制与验证缺口](LIMITATIONS.md)）。 |
| D7 | `describe()` 不虚构内置 runner 身份，保持默认实现，返回解析为 `undefined` 的 Promise。 | DSH 的 `SandboxRunner` 目前是封闭联合类型，没有 MXC 身份；待 DSH 上游提供 MXC runner 身份后再评估。 |
| D8 | 不满足 BaseContainer（T1）条件一律 fail closed，不降级、不回退到未受限执行或其他 backend。 | provider 在返回 argv 前通过随包 `wxc-exec --probe` 校验 host 的 T1 与 10 项 UI 能力，失败时报告 `SandboxUnavailableError`，成功结果缓存于 provider；runner 每次对实际 one-shot 配置执行请求 probe。UI 固定 `ui: { disable: false }`（否则 `node.exe`/`pwsh.exe` 无法启动），其余 UI 字段保持默认拒绝；runner 启动前失败与 `wxc-exec` dispatch failure 归一化为 `mxc-runner:` + 退出码 127。probe 告警仅作可选能力诊断，升级执行器时需复核其语义。`danger-full-access` 不经过 provider，误传同样 fail closed。 |
| D9 | 运行时直接调用随包 `wxc-exec.exe`，不加载 `@microsoft/mxc-sdk` 或使用进程内 FFI；`x64` 与 `arm64` 随包提供，不支持的架构在启动前失败。 | `src/wxc-exec.js` 按 `process.arch` 选择 `bin/wxc-exec.exe` 或 `bin/arm64/wxc-exec.exe`；one-shot 配置通过 `MXC_CONFIG_BASE64` 与 `--config-env` 传递。SDK 仅作为精确锁定的开发依赖，用于提供经校验的执行器二进制；运行时 npm 依赖只有配置 schema 工具 `@deepseek-ai/schemastery`（D13）。 |
| D10 | 在模型上下文中对齐额外可写根的提示文本：仅当 DSH 的 `sandbox:policy` 文本含描述 Windows 额外可写根限制的固定句时移除该句，并把上下文条目改名为 `sandbox:policy:mxc`，使后续 `refreshContext` 不再用上游注册的 provider 原文覆盖；其他模式或无额外根时保持原文。 | `src/prompt.js` 实现固定句匹配与改写；`src/provider.js` 在构造时以 `prepend` 注册 `system-prompt/assemble` waterfall 监听。移除后 Windows 模型不再收到这条只适用于内置沙箱的限制说明；macOS/Linux 的 DSH 原生文本仍包含该句，额外可写根的进程层语义与其他平台对齐；固定句依赖 DSH 当前文案，DSH 升级后需重验；改写场景下的上下文归属名称为 `sandbox:policy:mxc`。 |
| D11 | 在线安装、升级、卸载及重装时，不在旧 `sandbox` 提供方释放前抢先注册服务：bundle 入口先检查 `sandbox` 的服务表，仍被占用就等待 `internal/service` 释放事件后再实例化 provider；冷启动或服务空闲时立即注册。 | `src/plugin.js` 的 `apply(ctx)` 是具名导出的 bundle 入口；`src/provider.js` 的 `MxcSandboxProvider` 仍继承 `SandboxProvider` 并在构造时注册 `ctx.sandbox`。这规避 DSH Loader 并发禁用旧行与启用新行所产生的 `service "sandbox" has been registered at <LocalSandboxProvider>`，不改变正常启动、卸载后的服务归属与 provider 行为。 |
| D12 | 插件详情页支持状态只展示与 ProcessContainer / BaseContainer 相关的 `wxc-exec --probe` 字段，且 Web UI 是可选依赖：headless 与 ACP 组合不挂载 `connection` 时，provider 仍独立工作，不请求浏览器能力。 | `src/support-status.js` 以白名单保留 `tier`、`needsDaclAugmentation`、`warnings`、`error`、`baseContainerApiPresent`、`nativeCaptureAvailable`、`baseContainerSupports*` 与 `uiCapabilities` 的 10 项，丢弃 `guardedCaptureAvailable`、`bfscfgPresent`、`bfsCompiledIn`、`isolationSessionAvailable`、`hyperlightAvailable`。`src/settings-route.js` 在 `ctx.inject(['connection'], ...)` 中注册 owner-only 的 `GET /api/sandbox-mxc/support-status` 精确 Fetch 路由（`no-store`）；无 `connection` 时跳过注册。`client.js` 通过 `dsh.client.platform: "web"` 与 `./client` 导出，使用 `plugins.bundle.config`（以包名为 key）只在插件详情页展示，不出现在 DSH 设置导航，只读取该过滤后的状态。 |
| D13 | 允许通过 `sessionTempRoot` 显式启用按 DSH 会话 ID 稳定并保留数据的临时目录：默认关闭；同一 `sessionId` 跨调用/重启使用同一目录，不同会话隔离，数据不自动清理。 | provider 将 `sessionId` 的 SHA-256 前 32 位十六进制拼成 `<root>\<hash>\tmp`，要求物理目录与会话 workspace 不重叠，并以独立 `sessionTempDir` 字段交给 runner；runner 将其加入 MXC `readwritePaths`（`read-only` 下也是宿主持久写授权），并设置 `DSH_MXC_SESSION_TEMP`。普通模式以容器内 `src/exec-bridge.js` 包装 target，控制模式由 `src/control-bridge.js` 启动 target；两者在 PSEC 后把 target 及后代的 `TEMP`/`TMP`/`TMPDIR` 指向该目录，`LOCALAPPDATA` 仍为每轮 profile。无 `sessionId` 或未配置时保持每轮容器 temp。目录创建/重定向失败为 `SANDBOX_PREPARATION_FAILED`，与 workspace 重叠为 `SANDBOX_INVALID_TEMP_ROOT`。新增运行时依赖 `@deepseek-ai/schemastery` 仅用于配置 schema。 |

## 与 DSH / 内置 Windows backend 的已知差异

- **额外可写根**：内置 Windows 进程沙箱忽略 `additionalWritableRoots`，DSH 上游提示文本也称这些授权只对文件工具生效；本插件在进程层实际授予，并通过 D10 移除模型上下文中描述该限制的固定句，使 Windows 上的提示不再与进程层实际授权矛盾（macOS/Linux 原生文本仍包含该句）。其他差异见 [限制与验证缺口](LIMITATIONS.md) 第 2 节。
- **temp**：内置 backend 使用 per-session 私有 temp；本插件默认使用 PSEC 每轮容器 profile，`TEMP`/`TMP`/`LOCALAPPDATA` 被重写且不跨调用保留。配置 `sessionTempRoot` 后，同一 DSH 会话共享一个持久 temp（即使 `read-only` 也会作为宿主写授权），但 `LOCALAPPDATA` 仍每轮重置；该功能默认关闭。
- **`enforcement: partial`**：与内置 Windows `windows-acl` 类似，但具体缺口来自容器 temp 与 `ALL_APPLICATION_PACKAGES`。
- **插件配置只有 `sessionTempRoot`**：按 D6/D13，没有额外只读根、deny、网络或内部 timeout 配置；完整差异对比表见 [限制与验证缺口](LIMITATIONS.md) 第 2 节。
- **执行器身份**：`describe()` 解析为 `undefined`，不声称 `windows-acl` 或其他内置 runner。

其他与 DSH 提示文本不一致的语义（例如 pwsh 语言模式）及完整限制清单见 [限制与验证缺口](LIMITATIONS.md)，本文件不重复。

## 当前实现边界与非目标

- 仅支持 Windows + MXC ProcessContainer + BaseContainer（T1）；不支持 T2/T3（AppContainer BFS / DACL），也不支持 ProcessContainer 之外的 backend（`wslc`、`isolation_session`、`hyperlight` 等）；不降级、不回退。
- 仅 Windows（`win32`）；bundle 声明 `dsh.bundle.platforms: ["win32"]`，不提供其他平台或其他 backend 的实现。
- 仅使用 `wxc-exec` 的 one-shot 执行路径；不使用 PTY、持久容器、生命周期操作、审计/learning 模式或可选 NVX runtime。
- 插件 Config 只有 `sessionTempRoot`，没有额外只读根、deny 列表、网络配置或内部 timeout（见 D6、D13）。

实现流程与模块边界见 [架构与运行流程](ARCHITECTURE.md)，MXC 执行器与接口事实见 [MXC 执行器与接口](MXC-INTEGRATION.md)，安全与验证缺口见 [限制与验证缺口](LIMITATIONS.md)，测试证据见 [测试与验证](TESTING.md)。本文件不重复这些内容。

## 相关文档

- [README](../README.md)：项目概览与入口
- [安装与使用](INSTALLATION.md)：安装、验证、升级与卸载
- [架构与运行流程](ARCHITECTURE.md)：架构、策略映射、控制通道与生命周期
- [MXC 执行器与接口](MXC-INTEGRATION.md)：执行器来源、T1 判定、行为约束与 one-shot 配置
- [限制与验证缺口](LIMITATIONS.md)：完整限制与验证缺口
- [测试与验证](TESTING.md)：测试套件与验证记录
- [开发与发布](DEVELOPMENT.md)：开发、打包与升级重验流程
