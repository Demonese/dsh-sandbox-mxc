# MXC 接入与实现记录（MXC 1.2.0 实测 / 1.3.0 升级）

> **状态：已实现并验证；仓库版本 0.1.3 将 MXC SDK 升级到 `1.3.0`；0.1.2 在 0.1.1 的 PTC `code run` `LOCALAPPDATA` 修复之上，增加 DSH 子进程控制通道（fd 7）桥接；live `web` profile 仍为 0.1.2（由仓库 `dist/local-dsh-sandbox-mxc-0.1.2.tgz` 快照安装），0.1.3 发布包已生成、待手动安装，真实 `code run` 端到端仍待复测。** 本仓库的 provider 与 runner 已通过 136 项自动化测试（单元、假 SDK 失败分类、真实 MXC 集成、DSH 形状控制通道、PTC 最小环境、三并发与直接终止清理）、此前隔离 DSH headless profile 端到端验证（离线 mock Messages 服务）以及超时/取消/清理实验；上述 136 项在 MXC SDK `1.2.0` 基线与 `1.3.0` 升级后（MXC 沙箱外、独立 `DSH_HOME`，DSH `0.3.0-rc.5`，约 55.9 秒）均全绿，覆盖率模式 1.3.0 重跑 98.96% 行 / 96.03% 分支 / 98.95% 函数（与 1.2.0 基线一致）；MXC 沙箱会话内受限结果为 110 pass / 20 fail / 6 skip，失败均为嵌套 MXC 启动失败。本文记录设计决策、MXC 1.2.0 实测事实、1.3.0 升级评估、实际映射、验证证据与未覆盖项。实现结构见 [架构与实现](ARCHITECTURE.md)，使用说明见 [README](../README.md)。

验证对象：`@microsoft/mxc-sdk@1.2.0`、本地 MXC checkout `D:\Project\sandbox\mxc`（tag `v1.2.0`，commit `d666552e`）、DSH `0.3.0-rc.3`、Windows 11 26H2 build `26300.10248`、Node `v26.15.0`。当前主机已安装 DSH `0.3.0-rc.5`；已核对其 `dsh-subprocess-local` 仍以 `'overlapped'` 创建 fd 7；MXC 1.3.0 + DSH 0.3.0-rc.5 完整 `npm test` 已在 MXC 沙箱外、独立 `DSH_HOME` 中通过（136 pass / 0 fail / 0 skip，约 55.9 秒）；覆盖率模式重跑同样 136 pass / 0 fail / 0 skip（约 53.4 秒，98.96% 行 / 96.03% 分支 / 98.95% 函数，与 1.2.0 基线一致）。除非特别说明，本文“实测”均指在本机真实运行 MXC/DSH 的结果；本轮 DSH 端到端使用离线 mock 模型，未使用真实模型 key。

升级记录：当前依赖 `@microsoft/mxc-sdk@1.3.0`，对照本地 checkout `D:\Project\sandbox\mxc`（tag `v1.3.0`，commit `6ed7dd96`）；typed V1 API、T1 探测字段与 V1 wire 无破坏性变化，本插件调用点无需改动；变更影响与验证状态见 8.4；完整 136 项（含覆盖率模式）已在 MXC 沙箱外、独立 `DSH_HOME` 中通过；0.1.3 发布包已生成（`dist/local-dsh-sandbox-mxc-0.1.3.tgz`），待手动安装。

## 1. 范围与结论摘要

1. **只支持 ProcessContainer + BaseContainer（T1）**：provider 与 runner 都强制校验；不支持 T2/T3（AppContainer BFS / DACL）或其他 backend；不降级、不回退、不执行未受限原始 argv。
2. **已实现完整链路**：DSH `SandboxPolicy` → provider 策略映射 → runner argv → runner 重新校验/构建 `ContainerRequest` → 请求级 `probe()` → `spawnWithExtendedOptions({ stdio: 'inherit' })` → 退出码转发。若 DSH 请求子进程控制通道（`DSH_SUBPROCESS_CONTROL=pipe`，PTC `code run`），则改为 `stdio: 'pipes'` + 容器内 `control-bridge.js` + runner 侧 proxy 桥接继承的 fd 7（见 4.8）。启动前失败使用 `mxc-runner: ` + 127；已启动后的失败不使用该前缀。
3. **已确认决策**：ambient 读、固定 allow-all 网络、接受只读 temp/`ALL_APPLICATION_PACKAGES` 例外并报告 `enforcement: partial`、进程层遵守 `additionalWritableRoots`、接受 PSEC 每轮容器 temp。详见第 2 节。
4. **实际验证**：`npm test` 与 `--experimental-test-coverage` 模式全绿（MXC SDK `1.2.0` 基线与 `1.3.0` 升级后均 136 pass / 0 fail / 0 skip；1.3.0 在 MXC 沙箱外、独立 `DSH_HOME` 中 `npm test` 约 55.9 秒、覆盖率模式约 53.4 秒，覆盖率 98.96% 行 / 96.03% 分支 / 98.95% 函数，与 1.2.0 基线一致）；自动化覆盖 provider 每次 `confine()` 读取 Host `LOCALAPPDATA`、runner 的 Host/已知目录兜底（忽略 TEMP/TMP）、PTC 最小环境（仅保留 PATH/PATHEXT/SYSTEMROOT/WINDIR/TEMP/TMP）启动真实 MXC 工作负载、假 SDK 分类与单元边界；真实 MXC 中 DSH 形状 overlapped fd 7 控制通道的双向控制/大消息/大输出/PTC 最小环境/失败分类/直接终止清理；此前隔离 DSH headless 中验证了 workspace-write/read-only、额外根、写拒绝分类、（修复前基线）缺失环境变量的 `SANDBOX_UNAVAILABLE` 分类、硬超时杀工作负载树；DSH Job 与 MXC Job 双层清理、强杀、逃逸尝试与 MXC 内部 timeout 均已实测。自动化还覆盖并发冷启动合并（single-flight）host 校验、三并发 profile 隔离、直接终止 runner 后的清理、特殊退出码/cwd/env/argv、UNC fail closed 与 UI 能力校验。
5. **仍未实现/未覆盖**：MXC 专属 Config Schema、额外只读根/deny 列表/网络配置、`describe()` 自定义 runner 身份、真实模型 key、真实互联网、映射网络驱动器/`\\?\Volume{GUID}`/长路径、崩溃/启动窗口强杀、真实 OS 控制台信号与 DSH Job 超时自动化；live `web` profile 已安装 0.1.2，但真实 PTC `code run` 端到端仍待复测。见第 8、9 节。

## 2. 决策记录

以下决策已由用户确认并写入实现：

| 编号 | 决策 | 实现 |
| --- | --- | --- |
| D1 | 读取范围采用 **ambient 读**，不做最小权限只读集合 | `readonlyPaths` = 现有本地盘符根 + 未覆盖的 workspace；runner 补齐未覆盖 cwd。 |
| D2 | 网络采用 **allow all** | 固定 `network.egress.default = allow`、`ingress.default = allow`、`ingress.hostLoopback = allow`。 |
| D3 | 接受只读模式下 temp/`ALL_APPLICATION_PACKAGES` 造成的例外 | 不生成 `deniedPaths`；`enforcement` 固定报告 `partial`。 |
| D4 | 在进程层遵守 `additionalWritableRoots` | `workspace-write` 写入 `readwritePaths`；`read-only` 忽略；卷根/非法路径 fail closed。 |
| D5 | 接受 PSEC 每轮容器 temp/profile 替代 DSH 私有 temp | 不设宿主 temp 写授权；完整转发环境；`SYSTEMROOT` 必须由调用方提供，`LOCALAPPDATA` 缺失时用每次 `confine()` 读取的 Host 值或用户已知目录兜底（不使用 TEMP/TMP）；不设置 `timeoutMs`。 |
| D6 | 首版不提供插件 Config Schema | 读取范围、网络、额外只读根、deny 列表、内部 timeout 均不可配置；固定为 D1–D5。 |
| D7 | `describe()` 不虚构内置 runner 身份 | 返回 `undefined`；DSH 上游增加 MXC 身份后再评估。 |
| D8 | 不满足 T1 一律 fail closed | provider 做 host/backend 校验并缓存成功结果；runner 每次对实际请求做 T1 `probe()`；启动失败走 127 + 前缀。 |

与 DSH/内置 Windows backend 的已知差异：

- **额外可写根**：内置 Windows 进程沙箱忽略 `additionalWritableRoots`，DSH 提示文本也如此描述；本插件在进程层实际授予（DSH `--add-dir` 端到端已验证）。提示文本在上游，无法由本插件修改。
- **temp**：内置 backend 使用 per-session 私有 temp；本插件使用 PSEC 每轮容器 profile，`TEMP`/`TMP`/`LOCALAPPDATA` 被重写且不跨调用保留。
- **`enforcement: partial`**：与内置 Windows `windows-acl` 类似，但具体缺口来自容器 temp 与 `ALL_APPLICATION_PACKAGES`。
- **无额外只读根 / deny 配置 / 网络配置**：内置 provider 可能有平台 temp/per-session 语义；本插件首版按 D6 固定。

## 3. T1 判定与 fail-closed 实现

### 3.1 MXC 1.2.0 的本机事实

- `getPlatformSupport()`：`isSupported: true`、`availableMethods` 含 `processcontainer` / `isolation_session` / `hyperlight` / `wslc`、`isolationTier: 'base-container'`。
- `getPlatformSupport().uiCapabilities`：10 项 UI 限制能力（clipboard 读写、输入注入、IME、外部 UI 对象、全局 UI 命名空间、桌面切换、注销/关机、系统参数、显示设置）全部为 `true`；`isolationWarnings` 缺失（probe 无 warning）。
- `getAvailableBackends()`：本机只有 `processcontainer` 报告 `tier: 'base-container'`；其 capabilities 含 `ingressHostLoopbackAllow` 等，warnings 为空。
- `probe(request)`：对显式 `containment: { type: 'processcontainer' }` 的请求返回 `tier: 'base-container'`、`needsDaclAugmentation: false`、`baseContainerApiPresent: true`、`baseContainerSupportsIngressHostLoopbackAllow: true`、`uiCapabilities` 全部为 true、`warnings: []`。
- SDK 1.2.0 没有 AppContainer/BFS 或 host-DACL fallback 路径；但本插件仍显式校验 tier 与 `needsDaclAugmentation`，防止未来版本或主机差异造成静默降级。
- 必须显式传 `containment: { type: 'processcontainer' }`；不要使用抽象 `process` 或 `wslc`/`isolation_session`/`hyperlight`/`microvm`/`windows_sandbox`。

### 3.2 两层校验

**Provider（`src/provider.js` + `src/t1.js`）**：首次调用时动态加载 SDK，校验平台支持与 backend 发现：

- `process.platform === 'win32'`；
- `getPlatformSupport()`：`isSupported === true`、`availableMethods` 含 `processcontainer`、`isolationTier === 'base-container'`、10 项 `uiCapabilities` 全部为 `true`；
- `getAvailableBackends()`：至少一个 `backend === 'processcontainer'`，且**每个** `processcontainer` 条目的 `tier === 'base-container'`、`capabilities` 含 `ingressHostLoopbackAllow`（重复/混合的坏条目也会拒绝）；
- `PlatformSupport.isolationWarnings` 仅作可选能力诊断，不阻断；T1 事实与 10 项 UI 能力已显式校验。当前 MXC 的 probe warning 只来自 identity-less loopback proxy 查询失败，该可选能力不在批准策略内；若未来 SDK 用 warnings 表达 tier 降级，需升级时复核；
- 任何异常/缺失都抛 `SandboxUnavailableError`（`SANDBOX_UNAVAILABLE`），不返回 argv。

**Runner（`runner.js`）**：每次启动前对实际 `ContainerRequest` 调用 `probe()`，校验：

- `error` 缺失；`tier === 'base-container'`；`needsDaclAugmentation === false`；
- `probes.baseContainerApiPresent === true`；
- `probes.baseContainerSupportsIngressHostLoopbackAllow === true`（因为固定请求使用 `ingress.hostLoopback: 'allow'`）。
- `probes.uiCapabilities` 存在且 10 项全部为 `true`（固定 `ui: { disable: false }` 依赖其余字段默认拒绝）。

失败在启动前转为 `mxc-runner: ` + 127。Runner 请求固定为 `processcontainer`，因此不存在“抽象 backend 被解析成其他 backend”的路径。

**为什么 runner 不再重复 host 发现**：MXC 的 `getPlatformSupport()`/`getAvailableBackends()` 在本机每次约 2–4 秒；若 provider 与 runner 都执行，每条命令会额外增加约 8 秒。实际实现中 provider 缓存成功 host 校验（仅成功，进程级），并合并并发冷启动（single-flight）：3 个并发冷调用实测约 7.6 秒，修复前约 19.1 秒；单个调用方 abort 不会取消共享校验，各调用方仍在共享结果后检查自己的 signal。runner 只做毫秒级请求 probe；请求 probe 直接反映本次工作负载将获得的 tier/DACL/API/loopback/UI 事实，主机变化时仍会 fail closed。失败不被缓存，后续仍会重试并拒绝。

### 3.3 启动失败与工作负载失败的区分

- **启动前**：CLI/payload 非法、策略/路径/环境校验失败、probe 不满足 T1、SDK 加载失败、MXC spawn 拒绝（例如 `CreateProcessW` 找不到可执行文件）→ `mxc-runner: <单行详情>`、退出 127。
- **启动前（新增拒绝条件）**：UNC workspace/写根/cwd、空或纯空白的 `SystemRoot`/`LOCALAPPDATA`、以及调用方 argv 合法但完整 wrapper 命令行超过 32766 字符的情况，都在启动前被拒绝。wrapper 长度在 provider 的 host 校验之前检查，避免付出 MXC probe 代价后只在 DSH spawn 报 `ENAMETOOLONG`。
- **控制通道启动边界**：`DSH_SUBPROCESS_CONTROL=pipe` 但继承了无效/缺失的 fd 7 时，runner 在 MXC 启动前打开 fd 7 失败（`mxc-runner: ...` + 127，工作负载不启动）。控制模式工作负载（bridge）已启动后，真实目标（PTC worker）启动失败由 bridge 输出 `mxc-control-bridge: target start failed: ...` 并以退出码 1 结束，runner 不带 `mxc-runner:` 前缀，不按 `SANDBOX_UNAVAILABLE` 分类。
- **启动后**：`wait`/`kill`/`dispose` 等生命周期错误，或 `wait()` 返回非对象/非整数 `exitCode` → `mxc: workload lifecycle error: <detail>`、退出 1，不带启动失败前缀；不再把无效 wait 结果静默当成退出 0。
- 工作负载正常退出码（包括工作负载自己退出 127、负值/Windows 状态码）原样转发；DSH 只在非零退出且 stderr 含前缀时认定 runner failure。实测工作负载退出 127、退出 7 均未被误判。
- `errorDetail()` 将错误折叠为单行、优先保留 `code`、上限 512 字符，避免原生多行诊断破坏行协议。MXC 的启动错误可能包含路径等诊断；DSH 会将其归入 `SANDBOX_UNAVAILABLE` 详情。
- 启动失败后不启动工作负载；`probe` 与请求构造均在 spawn 之前；MXC 在 spawn 返回失败时不产生可运行工作负载（本机缺失可执行文件测试返回 127 且无 stdout/工作负载输出）。

## 4. MXC 1.2.0 实测事实（调研与实现依据）

### 4.1 UI

- MXC `ui` 默认全拒绝（Win32k 禁用）会导致 `node.exe`、`pwsh.exe`、.NET 程序以 `0xC0000142`（`STATUS_DLL_INIT_FAILED`）退出。
- 本机实测：`ui: { disable: false }` 下 `node.exe`、`cmd.exe`、`pwsh.exe`、.NET 均可启动；clipboard/input injection 保持默认拒绝。
- 因此请求固定 `ui: { disable: false }`；这是 DSH shell 可工作的硬性前提，也是用户确认的安全取舍。
- `ui: { disable: false }` 下其余字段依赖 MXC 的 default-deny（clipboard `none`、injection/ime `false`、isolation `container`、desktopSystemControl `false`、systemSettings `none`）；本机 host 将对应的 10 项 `uiCapabilities` 全部报告为可强制。provider 与 runner 均要求这 10 项为 true，host 无法保证默认拒绝 UI 姿态时 fail closed。
- probe warning 在本机为空；当前 MXC 源码中的 probe warning 仅来自 identity-less loopback proxy 查询失败，属于本策略未使用的可选能力。告警作为操作诊断保留，不替代显式 T1/UI 校验。

### 4.2 文件系统

- `readonlyPaths` 的本地卷根（如 `C:\`、`D:\`）会级联授予后代读取；`readwritePaths` 的卷根**不**级联授予写入。
- 只读模式下写 workspace/其他未授权位置失败；`workspace-write` 下 workspace 与额外根可写，外部写失败。
- workspace、写根或 cwd 为 UNC/网络路径（普通 `\\server\share`、`//server/share`、扩展 `\\?\UNC\...`，大小写不敏感）时本插件直接拒绝（fail closed）；解析到 UNC 的目录符号链接同样拒绝。原先对 `\\localhost\C$` 子目录的“尽量加入只读根”行为已移除，因为 MXC/CMD 的报错不匹配 denial 签名且不能可靠保证语义。
- 额外根自身是 junction/符号链接时由 DSH 拒绝；可写根内部再创建指向外部的链接后的写入行为未做专项逃逸验证（见 8.2）。
- `ALL_APPLICATION_PACKAGES` 的隐式写 ACE 可绕过显式只读策略（给目录授予该 ACE 后，即使 `readwritePaths: []` 也可写）；`deniedPaths` 可覆盖它，但本版本不使用 `deniedPaths`。因此 `enforcement: partial` 是诚实结论。
- 本机 `cmd.exe` 的本地化拒绝文本可能不匹配英文 denial 签名；Node/PowerShell 的英文 `Access to the path ... is denied` 可匹配。这与内置 Windows backend 的方言限制类似。
- DSH 传入的 `--add-dir`/额外根必须是物理目录路径；8.3 短路径或符号链接在 DSH 层被拒绝（本机 `--add-dir` 短路径返回 `SandboxInvalidRootError`），本插件也会校验写根的物理路径一致性。

### 4.3 环境与临时目录

- 每次 MXC 运行由 PSEC 把 `TEMP`、`TMP`、`LOCALAPPDATA` 重定向到每轮容器 profile：
  `%LOCALAPPDATA%\Packages\sandbox.{GUID}\AC`，temp 在其 `\AC\Temp`。
- 调用方传入的 `TEMP`/`TMP` 不生效；容器 temp/profile 即使 `readwritePaths: []` 仍可写。
- 正常退出后该 profile 目录被清理（自动化断言退出后 `TEMP`/`LOCALAPPDATA` 路径均不存在）。直接终止 runner 后也断言工作负载心跳停止且 profile/temp 被清理；三并发工作负载获得 3 个不同 profile。
- 环境需包含 `SYSTEMROOT`；`LOCALAPPDATA` 由本插件在调用方缺失时补齐：provider 在**每次 `confine()`** 读取 DSH Host 的 `process.env.LOCALAPPDATA`（若为存在的绝对本地非卷根目录），编码为 runner payload 的可选 `hostLocalAppData` 字段；runner 若发现调用方环境没有 `LOCALAPPDATA`，依次使用该 Host 值与 `os.homedir()\AppData\Local`。`TEMP`/`TMP` 可能指向任意位置，明确不作为 LocalAppData 来源。本机 `process.env` 键名为 `SystemRoot`、`LOCALAPPDATA`，MXC 大小写不敏感接受；runner 大小写不敏感校验并原样转发。
- 背景：DSH PTC `code run` 的 worker 只保留 `PATH`/`PATHEXT`/`SYSTEMROOT`/`WINDIR`/`TEMP`/`TMP`，其余环境变量被清空（`dsh-ptc-runtime-node` 的 `STARTUP_ENVIRONMENT_NAMES`）。此前本插件把 `LOCALAPPDATA` 当作必须由调用方提供，导致 `code run` 在 PTC worker 启动前即以 `Node process exited (127, signal null): mxc-runner: environment is missing required MXC variable LOCALAPPDATA` 失败；注意该文案来自本插件 runner，并非 MXC 原生错误。MXC 的 `environment` 字段本身支持追加/覆盖，但追加发生在 runner 构建请求阶段，无法恢复已被 DSH 在更上游裁掉的值；因此需要 provider 侧读取 Host 真值并跨进程传递。`inheritDefaultEnvironment` 仍保持 `false`。
- 必填变量存在但为空/纯空白（例如 `LOCALAPPDATA=''` 或 `'   '`）时 runner 明确以 `environment variable <NAME> must not be empty` 拒绝（127）；`LOCALAPPDATA` 缺失且 Host hint 与已知目录兜底都不可用时仍报 `environment is missing required MXC variable LOCALAPPDATA`。`SystemRoot` 缺失/为空分支只能单测/假 SDK 覆盖：Node v26 会重注入 `SYSTEMROOT`，空/缺失时 node.exe 自身先以 134 崩溃，无法从外部构造真实 runner 场景。
- 实测边界：PTC 最小环境（只带 `PATH`/`PATHEXT`/`SystemRoot`/`WINDIR`/`TEMP`/`TMP`）在 provider 提供 Host `LOCALAPPDATA` 时已启动真实 MXC 的 Node 工作负载，且 PSEC 仍将工作负载内的 `LOCALAPPDATA`/`TEMP`/`TMP` 重写为每轮容器 profile；provider 单测验证连续两次 `confine()` 会读取变化后的 Host 值。控制模式下该最小环境也已由真实 MXC 集成测试验证（`runner-control.test.mjs`）。live `web` profile 已安装 0.1.2（含控制通道桥接；PTC runtime 已激活），但真实 live `code run` 仍待复测。
- 不把宿主 temp 或 `getTemporaryFilesPolicy()` 返回目录加入 `readwritePaths`；不尝试让 `TEMP` 指回 DSH 私有 temp。

### 4.4 网络

- MXC 默认拒绝网络；仅允许 egress 时宿主 loopback 仍超时；同时允许 `egress`、`ingress`、`hostLoopback` 后 loopback 可通。
- DSH `SandboxMode` 不表达网络；内置 Windows backend 不限制网络。按 D2 固定 allow-all；runner 测试已验证容器内 `fetch("http://127.0.0.1:<port>/")` 访问宿主测试服务器成功。
- 真实互联网访问未实测；allow-all 映射意味着没有 egress 过滤能力。

### 4.5 进程、stdio 与退出

- `spawnWithExtendedOptions(request, { stdio: 'inherit' })` 走进程内原生 FFI（`mxc_spawn_extended_json`），不是外部 `wxc-exec.exe`；继承 stdout/stderr，`wait()` 返回 `{ exitCode, timedOut }`。
- 控制模式例外：`DSH_SUBPROCESS_CONTROL=pipe` 时使用 `stdio: 'pipes'` 和 `control-bridge.js`，因为 MXC 的 `inherit` 不转发 DSH 的 fd 7；详见 4.8。
- 父 Node 默认不会因 `wait()` 的退出码退出；runner 显式设置 `process.exitCode`，并在 `finally` 中 `dispose()`。
- 负的 Windows 状态码可由 MXC `wait()` 返回；runner 直接写入 `process.exitCode`。Windows 父进程最终观察到无符号 32 位值（例如工作负载 `process.exit(-1073741502)` 经 runner 后父进程看到 `3221225794`/`0xC0000142`）。
- 自动化测试已将工作负载退出 `0xC0000142`、`-1`、`0x100000007` 与直接 Node 子进程的父进程观察值逐一对照；`wait()` 返回非对象或非整数 `exitCode` 时按生命周期错误退出 1，而不是静默退出 0。
- 不传 `timeoutMs`；DSH `pwsh` 工具默认会在超时后把长命令转入后台继续运行，插件内部超时会与此冲突。硬超时/取消由 DSH Job 终止；MXC 自身 timeout 在独立实验中能杀整棵进程树。

### 4.6 生命周期

- DSH Windows 上不直接把目标放进宿主 Job，而是通过 `dsh-subprocess-local` 私有 runner 创建匿名 Job（`KILL_ON_JOB_CLOSE | BREAKAWAY_OK`），以 `CREATE_SUSPENDED` 创建目标、Assign 后 Resume；terminate 时私有 runner 调 `TerminateJobObject`，并等待 Job 为空。
- MXC 在 runner 进程内启动工作负载后加入自己的 `UiJobObject`（仅 `KILL_ON_JOB_CLOSE`，无 `BREAKAWAY_OK`）；清理时 `TerminateJobObject`。
- 实测（真实 SDK + 真实 DSH private runner）：

| 场景 | 操作 | 结果 |
| --- | --- | --- |
| DSH 超时/取消 | 向 DSH private runner 发 `{type:'terminate'}` | 工作负载心跳停止；MXC runner 与工作负载均退出；DSH runner 退出 0 |
| 直接杀 MXC runner | `TerminateProcess(mxcRunner)`，DSH Job 保持打开 | 工作负载被清理（MXC Job kill-on-close 生效）；DSH runner 正常退出 |
| 强杀 DSH private runner | `TerminateProcess(dshRunner)` | MXC runner 与工作负载均退出（DSH Job kill-on-close） |
| 自建 DSH-like Job | `TerminateJobObject` / `TerminateProcess(runner)` / `CloseHandle(job)` | 工作负载与 runner 均被清理；Job 内包含 runner/workload/conhost |
| 逃逸尝试 | 工作负载内 `CreateProcessW(CREATE_BREAKAWAY_FROM_JOB)` | 失败，Win32 error 5（ACCESS_DENIED）；无子进程 |
| MXC 自身 timeout | `timeoutMs: 1200`，工作负载 12 秒 | 约 1.3 秒返回 `timedOut: true`，工作负载被清理 |
| 正常退出 | 1.5 秒工作负载 | 正常完成；Job active=0；容器 profile 被清理 |
| 直接杀 MXC runner（自动化） | `child.kill()` 终止 runner | 工作负载心跳停止；容器 temp/profile 清理；断言 runner 非正常退出 |

未观察到 `wxc-*`/`mxc-*` 持久守护进程；MXC 进程树只有 runner、工作负载与其 `conhost.exe`。

风险/边界：

- DSH Job 允许 breakaway；不可逃逸当前依赖 MXC 自己的 Job。若未来 MXC 路径不再创建 Job，需要重新评估。
- DSH `WindowsJobOwner` 在 grace 后的第二次 `SIGKILL` 对 Job owner 是 no-op；私有 runner 卡死时 DSH 没有额外的强杀路径（仅 IPC 失败路径强杀）。本轮 terminate 路径迅速，未观察到问题。
- 强杀会跳过 MXC 的优雅 teardown（审计/捕获/代理/防火墙清理等）；受测路径计数为 0 且无残留，但不构成崩溃清理保证。
- runner 的信号自动化测试用 fake SDK 的 `process.emit('SIGINT')` 模拟，不代表真实 OS 控制台信号；真实 Ctrl+C 与 DSH Job 超时/取消路径目前为手动/headless 实验。
- DSH 现有“创建→Assign”窗口若被外部强杀，可能遗留挂起 target；非本插件引入。
- SDK 契约假设：`spawnWithExtendedOptions` 拒绝代表工作负载未启动/已清除。若 SDK 在原生进程已创建后（如 `MxcProcess` 构造失败）抛错，runner 无句柄可用，仍归类为启动失败；SDK 会异步释放 driver。该边界未在真实主机观察到。
- PTY 路径（`node-pty`/`wxc-exec`）未使用；本实现固定继承 stdio。

### 4.7 PowerShell 行为与 `-EncodedCommand` 评估

DSH 的 pwsh 执行器固定用 `[executable, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ENCODING_PREAMBLE + command]` 启动，命令文本是单个 argv 元素。理论上可把最后一个参数改为 `-EncodedCommand <base64(UTF-16LE(script))>`，从而消除 PowerShell 脚本在 MXC 命令行里的引号转义。已评估但**未采用**，依据如下（本机 pwsh 7.6.11、Windows PowerShell 5.1.26100.10248）：

| 检查 | 结果 |
| --- | --- |
| 输出/退出码/stdin | pwsh 7 的 `-EncodedCommand`（附加 `-OutputFormat Text`）与 `-Command` 在简单输出、`exit 7`、`throw`、`Write-Error`、语法错误、中文/emoji、stdin `$input`/`[Console]::In` 上观测一致（对象输出中的动态值除外） |
| 错误/进度 stderr | pwsh 7 单用 `-EncodedCommand` 且 stderr 被管道捕获时，`throw`/`Write-Error`/`Write-Progress` 输出 `#< CLIXML ...>` 与 ANSI 转义，而非 `-Command` 的纯文本；附加 `-OutputFormat Text` 后测试用例恢复一致 |
| Windows PowerShell 5.1 | 即使附加 `-OutputFormat Text`，`-EncodedCommand` 的 stderr 仍为 CLIXML；DSH 的 executable 解析在 pwsh 7 不可用时回退到 `powershell.exe` |
| MXC 只读实测 | 附加 `-OutputFormat Text` 的 encoded `Set-Content` 写 workspace 被拒；stderr 为纯文本 `Set-Content: Access to the path ... is denied.`，文件未创建，可被 denial 签名匹配 |
| 长度 | `-EncodedCommand` 要求 UTF-16LE 的标准 base64，约为脚本字符数的 2.67 倍；12,000 字符脚本约 32,000 字符 base64，再加可执行路径、固定参数与 preamble 即可能超过 32,766 上限；当前通用路径的脚本容量约为其 2–3 倍 |
| 覆盖面 | 只适用于 pwsh 7 的该精确 argv 形状；其他 DSH 工具/任意 argv、runner 引导和 `powershell.exe` 回退仍需通用 `win32-command`；需要探测 argv、增加双路径与回退，并与 DSH argv 形状耦合 |

结论：该方案能简化 pwsh 脚本这一项的转义，但无法删除通用序列化器，且引入 CLIXML、5.1 回退、长度回退和双路径测试成本；目前未发现通用序列化器在真实 MXC/DSH 下的保真问题，因此保留现有方案。若未来实现，应放在 runner 侧命令构建处（保持 `ConfinedArgv` 的 caller argv 形状），严格限制为 pwsh 7 精确匹配 + `-OutputFormat Text` + 超限时回退，并补齐 DSH 端到端回归。

**PowerShell 语义与 DSH 提示的差异（手动实测，尚未自动化）**：MXC 只读下 `$ExecutionContext.SessionState.LanguageMode` 为 `FullLanguage`、`[math]::Sqrt(4)` 成功；Node 创建命名管道服务器成功；容器内 `spawnSync` 管道 stdio 捕获成功。DSH `pwsh` 工具描述仍称只读为 `ConstrainedLanguage`、两种受限模式都禁止命名管道/管道 stdio。这些是 ProcessContainer 与 ACL 受限令牌的语义差异，`-EncodedCommand` 不改变它们；文件与网络策略仍由 MXC 强制。

### 4.8 DSH 子进程控制通道（PTC `code run`）

**现象与根因**：0.1.1 安装后，PTC `code run` 的 `LOCALAPPDATA` 错误消失，但执行代码报 `code run failed (worker-exit)`；worker stderr 为 `TypeError [ERR_INVALID_FD_TYPE]: Unsupported fd type: UNKNOWN`，调用栈位于 `dsh-ptc-runtime-node/lib/process.js` 的 `openInheritedControlChannel()`。DSH 的 PTC runtime 以额外继承的 fd 7 建立控制通道（env `DSH_SUBPROCESS_CONTROL=pipe`；`dsh-subprocess-local` 使用 Node `'overlapped'` stdio 模式）；本插件 runner 把 env 原样交给 MXC 工作负载，但 MXC `stdio: 'inherit'` 只传递 stdin/stdout/stderr，fd 7 在容器内不存在。此前把 marker 传给普通工作负载，使 PTC worker 误以为控制管道可用。

**实现（0.1.2，仅 marker 存在时启用）**：

- runner（`runner.js` + `src/subprocess-control.js` + `src/control-proxy.js`）打开继承的 fd 7，将调用方 argv 包成 `node src/control-bridge.js -- <caller argv...>`（`src/runner-request.js`），以 `stdio: 'pipes'` 启动 MXC 工作负载。普通工作负载仍使用 `stdio: 'inherit'`，不改变行为。
- bridge（`src/control-bridge.js`）在 MXC 容器内用一个**新的** fd 7 启动真实目标（PTC worker），target fd 7 使用 `'overlapped'`。桥接映射：bridge stdin = DSH→target 控制原始字节；bridge stdout = target stdout 原始字节；bridge stderr = `MXC1` 帧（类型 1=target→DSH control，类型 2=target stderr）以及 bridge 诊断。target 的 stdin 为 ignore；target 退出码作为 bridge/工作负载退出码返回，target 启动失败/被信号终止返回 1。
- proxy 解码帧并用 `src/control-frames.js`（`MXC1` 魔数 + 类型 + 大端长度 + payload，单帧上限 16 MiB）区分控制与 stderr；bridge 崩溃产生的非帧 stderr 进入 raw 透传模式。双向背压通过 `drain`/`pause`/`resume` 传递；target 退出后先排空输出与解码器再关闭 control socket（不等待 DSH 先关闭，避免 worker-exit 死锁）。
- 失败分类：marker 存在但 fd 7 无效/缺失 → 启动前 `mxc-runner: ...` + 127，工作负载不启动；bridge 已启动后 target 启动失败 → 工作负载退出 1，不带 `mxc-runner:` 前缀。
- 清理：target 是 MXC 工作负载 bridge 的子进程，仍在 MXC Job 内；直接终止 runner 时 bridge 与 target 被 Job 清理，MXC 清理容器 temp/profile。自动化验证 target 心跳停止且 temp/profile/临时文件消失。

**验证事实（本机）**：

- 真实 MXC 中通过 Node `'overlapped'` fd 7 模拟 DSH 启动 runner：target 先发控制帧、双向 ping/pong、96 KiB 双向控制消息（sha256 校验）、128 KiB stdout 与 96 KiB stderr 原样转发、退出码 7/0、PTC 最小环境 + Host `LOCALAPPDATA` hint、target 启动失败分类、缺少 fd 7 时启动前 fail-closed、直接 kill runner 后 target 心跳停止与容器清理，全部通过。
- 手动探测确认真实 MXC `stdio: 'inherit'` 不传 fd 7（容器内 `fd 7` 关闭/无效），`stdio: 'pipes'` 可用；MXC 容器内 Node 子进程创建 fd 7 可行。使用普通 `'pipe'`（非 overlapped）的 mock 会出现写延迟与 `.end()` 阻塞，因此自动化 mock 使用与 DSH 一致的 `'overlapped'`。
- `control-frames`、`subprocess-control` 与 `control-proxy` 单元测试覆盖帧拆分/合并/截断/raw fallback、非法输入、缺失 stdio、双向背压/强制 resume、writer/control 错误与 wait 失败。

**依赖与限制**：DSH 必须以 overlapped 模式创建并继承 fd 7（验证于 `0.3.0-rc.3`；当前 `0.3.0-rc.5` 源码核对仍使用 `'overlapped'`）；插件安装目录需在容器内可读（ambient 只读根通常覆盖）；控制模式不支持 target stdin（PTC runtime 本身为 ignore）；额外增加一层 Node 进程与 MXC pipes。自动化尚未在 live `web` profile 上运行真实 PTC `code run`；live profile 已安装 0.1.2，但该路径仍待复测。

## 5. 实际映射与请求

### 5.1 DSH 模式映射

```text
read-only:
  readwritePaths = []
  readonlyPaths  = 现有本地盘符根 + 未覆盖的物理 workspace
  additionalWritableRoots 被忽略

workspace-write:
  readwritePaths = [canonical workspace, ...canonical additionalWritableRoots]
  readonlyPaths  = 现有本地盘符根
```

- runner 构建请求时，如果 cwd 未被任何读写根覆盖，则加入 `readonlyPaths`；cwd 必须存在且为物理目录。
- workspace、写根或 cwd 为 UNC/网络路径（含扩展 UNC、大小写变体、解析到 UNC 的目录符号链接）→ 启动前拒绝，不启动；`workspace-write` 下 workspace 或额外根为卷根 → `SandboxInvalidRootError`；额外根缺失/非目录/符号链接由 DSH `workspaceWritableRoots` 拒绝。
- `read-only` 下 workspace 若非完全限定路径 → `SandboxInvalidRootError`；按设计接受缺失或卷根 workspace（不加入只读根），但解析到 UNC 时拒绝；cwd 补齐仍会生效（正常 DSH 调用 cwd 存在）。
- `readwritePaths` 必须是物理路径；runner 重新检查存在性、目录类型与非卷根。
- ambient 本地盘符根由 `A:\`–`Z:\` 中实际存在且为目录的根组成；本机为 `C:\`、`D:\`。未映射的网络位置不被枚举为盘符根。

### 5.2 公共固定字段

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

- 省略 `deniedPaths`、`timeoutMs`、`containerName`、learning/capture 选项、PTY 相关选项；不传旧版 fallback/experimental 参数。
- `clearPolicyOnExit` 使用 MXC 默认（正常退出清理每轮 profile）。
- `command` 由 `src/win32-command.js` 按 MS C runtime/`CommandLineToArgvW` 规则构造；不隐式包 `cmd.exe /c`。总命令行长度上限 32766 字符；provider 同时校验调用方 argv 与**完整 wrapper 命令行**（node + runner.js + `--policy <base64url>` + caller argv），因此实际 caller 预算小于 32766；超限在 host 校验/启动前拒绝，不会等到 DSH spawn 报 `ENAMETOOLONG`。payload 最大 JSON 16384 字节，单是 base64url 编码就可能约 21.9k 字符，这是可用 caller 预算的主要开销来源；可选的 `hostLocalAppData` 字段会占用少量额外预算（wrapper 长度测试已按包含该字段的实际 payload 构造）。
- 环境过滤 `undefined`、拒绝非字符串/空 key/NUL；完整转发键名（如 `SystemRoot`）。`LOCALAPPDATA` 由 PSEC 覆盖为容器 profile；`SystemRoot` 要求存在且非空/非纯空白；`LOCALAPPDATA` 缺失时使用 payload 的 `hostLocalAppData` 或用户已知目录兜底（不使用 TEMP/TMP），显式空/纯空白仍拒绝。

### 5.3 请求示例（runner 实际生成）

```json
{
  "containment": { "type": "processcontainer" },
  "command": "\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -NoLogo -Command \"Write-Output \\\"hi\\\"\"",
  "workingDirectory": "C:\\work",
  "environment": { "SystemRoot": "C:\\Windows", "LOCALAPPDATA": "C:\\Users\\u\\AppData\\Local", "...": "..." },
  "inheritDefaultEnvironment": false,
  "ui": { "disable": false },
  "network": { "egress": { "default": "allow" }, "ingress": { "default": "allow", "hostLoopback": "allow" } },
  "filesystem": { "readwritePaths": ["C:\\work", "D:\\extra"], "readonlyPaths": ["C:\\", "D:\\", "C:\\work\\tmp-cwd"] }
}
```

`readonlyPaths` 中已覆盖 cwd 时不会重复追加；`readwritePaths` 已覆盖 cwd 时不加入只读。

## 6. 实现结构与细节

| 文件 | 职责 |
| --- | --- |
| `index.js` | 导出 `MxcSandboxProvider` 默认/命名导出 |
| `src/provider.js` | `confine()`：映射、argv/完整 wrapper 校验、single-flight host T1 校验与成功缓存、返回 runner argv/执行事实 |
| `src/policy.js` | DSH `SandboxPolicy` → runner payload；ambient 盘符根、workspace/额外根、卷根拒绝 |
| `src/runner-policy.js` | payload v1 schema、base64url 编解码、大小上限、模式不变量 |
| `src/local-app-data.js` | 每次 `confine()` 读取 Host `LOCALAPPDATA`，并实现 runner 侧用户已知目录兜底（明确忽略 TEMP/TMP） |
| `src/runner-cli.js` | 严格解析 `--policy <payload> -- <argv...>` |
| `src/runner-request.js` | runner 侧 `ContainerRequest`：cwd、写路径物理校验、环境、UI/网络、命令序列化 |
| `src/subprocess-control.js` | DSH 控制 marker 检测、fd 7 Socket 打开、bridge argv 构造 |
| `src/control-frames.js` | bridge 帧编解码（`MXC1`/类型/长度）与 raw fallback |
| `src/control-bridge.js` | MXC 容器内 bridge：启动目标、fd 7/stdio 转发与背压 |
| `src/control-proxy.js` | runner 侧 MXC pipes ↔ 继承 fd 7 代理、解码、排空与关闭 |
| `src/t1.js` | `assertPlatformSupport`、`assertAvailableBackends`、`assertRequestProbe`（含全部 UI 能力）、SDK 加载、host/request 预检 |
| `src/paths.js` | Windows 完全限定路径、卷根、覆盖判断、去重、盘符枚举、现有目录 canonical 化 |
| `src/win32-command.js` | Windows 命令行精确序列化与长度/NUL/形状校验 |
| `src/contract.js` | 127/前缀、denial 签名、runner failure 规则、`partial` |
| `src/errors.js` | 单行限长错误详情 |
| `runner.js` | CLI → payload → request → probe → 信号处理 → 继承 stdio / 控制模式 pipes spawn → wait 或 bridge proxy → exitCode → dispose |

关键细节：

- **payload 上限**：JSON ≤ 16384 字节；编码长度设上限；未知字段丢弃，路径去重；`read-only` 禁止写根，`workspace-write` 至少一个写根且包含 workspaceRoot，写根不得为卷根；可选 `hostLocalAppData` 必须是绝对本地非卷根路径。provider 每次 `confine()` 读取 Host `LOCALAPPDATA`，仅当该值存在且为现有目录时附加；调用方环境已含 `LOCALAPPDATA` 时 runner 不使用该 hint。
- **路径策略**：`isAbsoluteWindowsPath` 要求完全限定卷根（拒绝 `\foo`、`C:foo`）；`isDeviceNamespacePath` 拒绝 `\\.\`、`\\?\GLOBALROOT\`、`\\?\PIPE\`、`\\?\C:` 等设备命名空间，但保留 `\\?\C:\...` 本地扩展路径与 `Volume{GUID}`；`isUncWindowsPath` 统一识别普通/扩展 UNC（大小写不敏感，含 `//server/share`）并与本地盘符区分；`isWindowsVolumeRoot` 识别盘符根与扩展 UNC 根；`canonicalizeExistingDirectory` 解析物理目录并拒绝文件/缺失。
- **provider 校验先于 MXC**：argv 形状/长度、策略、卷根、UNC 与非法额外根在 host 发现之前拒绝；完整 wrapper 超限也在 host 校验前拒绝；host 发现失败包装为 `SANDBOX_UNAVAILABLE`；abort 通过 `signal.throwIfAborted()` 优先传播。
- **host 校验缓存**：进程级模块变量，仅缓存成功；失败不缓存；并发冷启动共享在途 Promise（single-flight），每个调用方保留自己的 abort 检查；见 3.2。
- **runner 启动前失败分类**：`errorDetail` 生成单行；stderr 恰好一行；工作负载绝不启动。
- **信号处理**：`SIGINT`/`SIGTERM`/`SIGBREAK` → `handle.kill()`；`finally` 移除监听器并 `dispose()`。DSH 正常终止直接杀 Job，不依赖这些处理器。自动化信号测试为 fake SDK 的进程内模拟；真实控制台信号未自动化。
- **不自行清理进程树**：不使用 `detached`、`taskkill` 或 breakaway 子进程；依赖 DSH Job + MXC Job。不存在持久容器/daemon 状态。
- **控制通道**：仅 `DSH_SUBPROCESS_CONTROL=pipe` 时启用；MXC workload 为 bridge，target（PTC worker）为其子进程；`MXC1` 帧、raw fallback、双向背压与排空关闭见 4.8。marker 缺失时路径与 0.1.1 完全一致。
- **性能**：host 发现约 2–4 秒/次，仅在 provider 首次调用发生；并发冷启动共享一次在途校验（3 并发冷调用实测约 7.6 秒，修复前约 19.1 秒）；请求 probe 约数毫秒；MXC 容器启动约 0.2–0.5 秒（本机）。真实 DSH headless 首个受限命令在优化前约 16.7 秒，优化后整轮（含 DSH 启动与 mock）约 10.6–11.1 秒。

## 7. 验证证据

### 7.1 自动化测试

`npm test`（`node --test --test-concurrency=1 "test/*.test.mjs"`；串行运行 MXC 测试）覆盖：

- 清单 / 版本 / 平台 / LF / 语法 / locale / 文档存在性；
- `errors` 与 `win32-command`（错误单行限长、空格、引号、空参数、尾随反斜杠、嵌引号、tab/换行、Unicode 代理对、长度上限、非法 argv、shell 元字符、fuzz 语料）；
- `paths`（完全限定路径、设备命名空间、卷根、普通/扩展/混合大小写 UNC、大小写/边界覆盖、去重、现有目录 canonical 化与 junction、盘符枚举）；
- `t1`（host 支持与 backend tier/capability、所有 processcontainer 条目、10 项 UI 能力、warnings 不阻断、request probe 的每种拒绝、异常包装、单行错误）；
- `local-app-data`（Host `LOCALAPPDATA` 大小写不敏感读取、无效/缺失/非目录值忽略、用户目录兜底、明确忽略 TEMP/TMP）；
- `runner-policy` / `runner-cli`（schema、模式不变量、卷根、UNC、大小写上限、可选 `hostLocalAppData` 校验、严格 CLI、稀疏 argv）；
- `runner-request`（固定 UI/网络/containment、读写根映射、cwd 补齐、环境要求/空值/特殊字符、Host hint 与已知目录兜底及调用方优先、TEMP/TMP 不参与推导、UNC/设备 cwd、写路径物理校验、解析到 UNC 的 symlink cwd）；
- `provider`（注册、`describe()` undefined、payload 映射、每次 `confine()` 读取 Host `LOCALAPPDATA`、额外根、卷根/缺失/相对/符号链接/UNC/解析到 UNC 的 symlink/无效 argv/abort 拒绝、deny 实际 EPERM/EACCES、DSH runner failure 分类、provider→runner roundtrip）；
- 假 SDK 失败分类：provider 的 host/backend/UI/import 失败、成功缓存与失败重试、并发合并、在途 abort、完整 wrapper 超限；runner 的 wait/dispose/spawn/probe/UI capability/import/不完整 SDK/空必填环境/PTC 最小环境（Host hint）/UNC payload、模拟信号与非法 wait 结果；
- 控制通道：`subprocess-control`、`control-frames`、`control-proxy` 单元测试；假 SDK 下控制模式 spawn 拒绝时清理继承控制 socket；真实 MXC 集成测试（DSH 形状 overlapped fd 7 的双向控制/大消息/大输出/PTC 最小环境/目标启动失败/缺少 fd 7/直接终止清理）；
- `runner` 真实 MXC 集成（启动前失败无工作负载、退出码 7/127/0xC0000142/-1/0x100000007、缺失可执行文件启动失败、read-only 写拒绝/读允许/容器 temp、workspace-write 工作区与额外根/外部拒绝、特殊 workspace/cwd、argv/env 精确往返、PTC 最小环境配合 Host hint 启动、loopback 网络、三并发 profile 隔离、直接终止清理、cmd、PowerShell）。

MXC SDK `1.2.0` 基线结果：**136 项测试全部通过（136 pass / 0 fail / 0 skip，正常约 65–75 秒）**。MXC 集成测试在非 BaseContainer 主机上跳过；host 检测位于 `test/support/mxc-host.mjs`，独立于被测 `t1.js`，避免因校验 bug 误跳过，并要求所有 processcontainer 条目、loopback 与全部 UI 能力。

在 MXC 沙箱会话内（如 live `web` profile）运行 `npm test` 时，真实 MXC 集成用例会因嵌套 MXC 启动失败（`CreateProcessSecurityEnvironment failed (HRESULT = 0x800706D9)`）；完整 136 项需在 MXC 沙箱外宿主终端运行。

测试的 DSH peer 解析优先使用 `DSH_INSTALL_DIR` 指向的安装（历史验证为本机 `0.3.0-rc.3`，当前为 `0.3.0-rc.5`），未设置时回退到仓库 devDependencies（`dsh-sandbox@0.3.0-rc.4`），避免 provider/policy 测试静默跳过；provider/policy/provider-failure 两种 peer 组合均通过；当前 rc.5 已在 MXC 沙箱外、独立 `DSH_HOME` 中通过完整 136 项。`rc.1`/`rc.2` 未运行。

覆盖率（MXC SDK `1.3.0` 升级后重跑，与 1.2.0 基线一致；`node --test --experimental-test-coverage --test-concurrency=1 "test/*.test.mjs"`）：全文件 **98.96% 行 / 96.03% 分支 / 98.95% 函数**；未覆盖行包括 `paths.js` 的 realpath 后 stat 竞争、`runner-policy.js` 的不可达 Buffer 解码 catch、`local-app-data.js` 的 `os.homedir()` 抛错分支、`runner.js` 控制通道启动失败时的 finally 清理分支与 `control-proxy.js` 的少量防御性 catch/超时分支；分支缺口主要在 `runner.js`（76.92%）、`control-proxy.js`（86.25%）、`errors.js`（94.12%）、`local-app-data.js`（93.94%）与 `control-frames.js`（96.97%）。覆盖率模式会向 Node 子进程注入 `NODE_V8_COVERAGE`；测试仅在此时忽略受限工作负载无法写宿主 coverage 目录产生的 stderr 噪声，其余 stderr 仍逐字断言。容器内 `control-bridge.js` 由 MXC 工作负载执行，不计入宿主 V8 coverage 报告；其行为由真实 MXC 集成测试覆盖。

另有 pwsh 7 / Windows PowerShell 5.1 与 MXC 只读模式的手动核对（包括 `-EncodedCommand` 与语言模式/命名管道），见 4.7；这些尚未纳入自动化测试。

### 7.2 隔离 DSH headless 端到端（离线 mock）

环境：隔离 `DSH_HOME`、`headless` profile、`link:` 安装本 bundle；本地 mock Messages SSE 服务取代真实模型（注入 dummy `DEEPSEEK_API_KEY` 与 `DEEPSEEK_BASE_URL`）；未触碰 live profile。

| 场景 | 结果 |
| --- | --- |
| `workspace-write` 基线（读 cwd、写 workspace 文件） | DSH exit 0；输出正常；文件创建；首次调用后整轮约 11 秒 |
| `read-only` 读 workspace + 写 workspace | 读取成功；写入失败；`tool_result` 含 `Access to the path ... is denied.`、`[sandbox: file access denied under read-only mode]`、`[exit code: 1]`；文件未创建 |
| `workspace-write` 写 workspace/额外根/外部 | workspace 与额外根文件创建成功；外部写被拒，含 `[sandbox: file access denied under workspace-write mode]` 与 `[exit code: 1]`；外部文件未创建 |
| `read-only` + `--add-dir` 写额外根 | 仍被拒并分类为 read-only 拒绝；文件未创建（DSH/本插件按语义忽略额外根） |
| `--add-dir` 传 8.3 短路径 | `SandboxInvalidRootError`：要求物理路径；未启动工作负载（DSH 校验） |
| 缺少 `LOCALAPPDATA` 环境变量（修复前基线） | 修复前：`tool_result.status = "error"`，`SandboxUnavailableError`/`SANDBOX_UNAVAILABLE`，详情含 `Runner failure: mxc-runner: environment is missing required MXC variable LOCALAPPDATA`；工作负载未启动。修复后：provider 每次 `confine()` 读取 Host `LOCALAPPDATA` 并传递，runner 还支持用户目录兜底且不使用 TEMP/TMP；已由自动化单元、假 SDK 与真实 MXC PTC 最小环境测试覆盖，隔离 headless 未重跑 |
| 硬超时（`tool-pwsh` `promoteOnTimeout: false`，`timeoutMs=5000`，负载 20 秒） | `tool_result` 含 `[timed out after 5000ms]`、`[exit code: 1]`；结束标记未生成；无残留工作负载进程 |
| 默认 `promoteOnTimeout: true` 的 15 秒负载（探索性） | 工具超时后转为后台任务继续运行；DSH exit 0；验证了不应由插件擅自设 MXC timeout 的理由 |

说明：DSH 进程 exit code 只表示 turn 是否完成；拒绝/超时场景工具仍可能让 DSH exit 0，判定应看 `--json` 的 `tool_result.result` 与 `final.reason`。headless JSON 不呈现 `describe()`/`enforcement`。

真实模型路径（`DEEPSEEK_API_KEY`）未实测：本会话环境没有可用 key，headless 不使用 GUI 已保存凭据。`--profile headless` 缺少 key 时会在启动会话后报 `MISSING_CREDENTIAL`；离线 mock 路径已完整替代验证。

### 7.3 超时/取消/清理实验

除 4.6 的 Job 实验外，DSH headless 硬超时（7.2）验证了端到端：DSH 终止 Job 后工作负载未继续执行/写结束标记，未发现残留进程。边界与未覆盖见第 8 节。

## 8. 已知限制与未覆盖项

### 8.1 安全/语义限制

- **ambient 读**：只读模式可读取当前用户可读的本地卷内容；不是读隔离，也未做额外只读根配置。
- **`enforcement: partial`**：只读下容器 temp/profile 可写；`ALL_APPLICATION_PACKAGES` 隐式写 ACE 可能使宿主目录可写；未使用 `deniedPaths`。不满足“宿主绝对零写”。
- **无 Config Schema**：网络、读取范围、deny、额外只读根、内部 timeout、额外根开关均固定；后续若需要最小权限/网络拒绝/deny 列表，需要重新设计配置与测试。
- **额外根**：进程层授予与 DSH 提示文本不一致（DSH 需上游修正提示）；DSH 要求物理路径，短路径/符号链接被拒绝；UNC/网络路径已 fail closed 并自动化覆盖，映射网络驱动器、`\\?\Volume{GUID}` 与长路径未完整验证。
- **pwsh 语义与 DSH 提示不一致**：MXC 只读实测为 `FullLanguage`、命名管道与管道 stdio 可用，而 DSH `pwsh` 工具描述称只读为 `ConstrainedLanguage`、两种受限模式都禁止命名管道/管道 stdio。不要依赖该提示作为 MXC 下的安全边界。
- **未采用 `pwsh -EncodedCommand` 专用路径**：可简化 pwsh 脚本参数转义，但需 `-OutputFormat Text` 避免 CLIXML、Windows PowerShell 5.1 仍输出 CLIXML、base64 膨胀约 2.67 倍且只覆盖 pwsh 7；通用 `win32-command` 仍需保留。评估细节见 4.7。
- **temp**：每轮容器 profile 不跨调用保留；依赖固定 `%LOCALAPPDATA%` 或跨命令 temp 的工具需要验证。
- **网络**：固定 allow-all；仅 loopback 验证；无 egress 过滤；真实互联网未测。
- **`describe()` undefined**：DSH runner 身份缺失；UI/headless 不展示 `enforcement` 或 MXC 名称。
- **错误文本**：单行限长 512 字符，MXC 启动错误可能含路径/原生诊断；不结构化透传 details。`cmd.exe` 本地化拒绝文本可能无法被英文签名匹配。
- **UI 能力与 warnings**：host 必须报告 10 项 UI 能力全为 true；probe/isolation/backend warnings 当前只涉及可选 proxy 能力，故不阻断启动；若 SDK 升级后用 warnings 表达 tier 降级，需要重新评估为拒绝。真实 OS 控制台信号未自动化（fake 信号模拟）；DSH Job 超时/取消自动化未纳入 `npm test`。
- **DSH 版本范围**：声明 `>=0.3.0-rc.1`；136 项完整验证在 rc.3 CLI 环境通过，`provider/policy/provider-failure` 在 rc.3 CLI peer 与 rc.4 devDependency peer 下均通过；当前主机 rc.5 已在 MXC 沙箱外、独立 `DSH_HOME` 中通过完整 136 项，`rc.1`/`rc.2` 未运行。
- **SDK spawn 边界假设**：见 4.6；若 SDK 在原生进程创建后才抛错，runner 仍按启动失败分类，无法清理可能已运行的工作负载。
- **控制通道依赖与取舍**：依赖 DSH 以 overlapped 模式提供 fd 7（rc.3 已核对，当前 rc.5 源码仍如此）；非 overlapped 调用方不在支持范围。控制模式 target stdin 被忽略（PTC runtime 本身为 ignore），且额外经过 bridge 进程与 MXC pipes。插件安装目录需在容器内可读；若安装在 MXC 只读根之外的非常规位置，bridge 无法启动（当前配置 ambient 本地盘符根覆盖）。真实 live PTC `code run` 在 0.1.2 上尚未复测（live profile 已安装 0.1.2）。

### 8.2 验证缺口

- 真实模型 key 的 DSH 端到端、修复后的 live `code run` 端到端（live profile 已安装 0.1.2，但该路径仍待复测）、日常 Web/Desktop profile 的安装/展示/升级。
- 真实互联网、超过 3 个并发或高负载压力、崩溃/启动窗口强杀；直接终止 runner 后的 profile 清理已自动化，但跳过 MXC 优雅 teardown 的完整崩溃清理不构成保证。
- 映射网络驱动器、长路径、`\\?\Volume{GUID}`、非 `C:`/`D:` 盘符、8.3 路径的完整矩阵；UNC（含扩展、大小写、解析到 UNC 的目录符号链接）已 fail closed 并有自动化覆盖。
- 可写根内部创建符号链接/junction 指向外部后的写入行为（重解析点逃逸）未做专项验证；已覆盖的是额外根自身为 junction 时被拒绝。
- pwsh 语言模式、命名管道/管道 stdio 与 `-EncodedCommand` 行为目前为手动核对；若未来尝试对齐 DSH 提示或采用专用路径，需要先补自动化测试与 DSH 端到端回归。
- 真实 OS 控制台信号（Ctrl+C）与 DSH Job 超时/取消的自动化端到端；当前分别由 fake 信号模拟与手动/headless 实验覆盖。
- MXC SDK / DSH 升级回归：MXC 1.2.0 + DSH rc.3 为已验证基线；当前 MXC 1.3.0 + DSH rc.5 已在 MXC 沙箱外、独立 `DSH_HOME` 中通过完整 136 项，`rc.1`/`rc.2` 未验证。
- 覆盖率剩余：未覆盖行包括 `paths.js` 的 realpath 后 stat 竞争、`runner-policy.js` 的不可达 Buffer 解码 catch、`local-app-data.js` 的 `os.homedir()` 抛错分支、`runner.js` 控制通道启动失败时的 finally 清理分支与 `control-proxy.js` 的少量防御性 catch/超时分支；分支缺口主要在 `runner.js`（76.92%）、`control-proxy.js`（86.25%）、`errors.js`、`local-app-data.js` 与 `control-frames.js`。容器内 `control-bridge.js` 不计入宿主 coverage，由真实 MXC 集成测试覆盖。
- PTY 与其他 backend（不在支持范围）。

### 8.3 升级/重验清单

升级 DSH 或 `@microsoft/mxc-sdk` 时至少重验：

1. `getPlatformSupport`/`getAvailableBackends`/`probe` 字段与 T1 事实；`needsDaclAugmentation`、`baseContainerApiPresent`、`ingressHostLoopbackAllow`、全部 `processcontainer` 条目、10 项 `uiCapabilities` 与 warnings 语义。
2. `readonlyPaths` 卷根级联读、`readwritePaths` 卷根不级联、写根物理路径约束、UNC/设备路径/扩展路径识别。
3. UI 默认行为与 `disable: false`；`node`/`pwsh`/`.NET` 启动。
4. PSEC `TEMP`/`TMP`/`LOCALAPPDATA` 重定向、正常退出与直接终止后的清理、三并发 profile 隔离；PTC `code run` 最小环境与 provider 每次 `confine()` 的 Host `LOCALAPPDATA` hint。
5. `spawnWithExtendedOptions({stdio:'inherit'})`、退出码（含负值/大 32 位值）、wait 结果形状、dispose/Job 清理；`spawn` 拒绝语义。
6. DSH 控制通道合同：`DSH_SUBPROCESS_CONTROL`/fd 7 的创建模式（当前 `'overlapped'`）、marker 与 PTC worker 的启动环境、`openInheritedControlChannel` 的 fd 编号、`code run` 的 stdin ignore 假设；若 DSH 改变控制管道实现，需同步调整 bridge/proxy 并重跑真实 PTC 端到端。
7. DSH runner failure/denial 分类与 `describe()`/headless JSON 呈现。
8. 全部单元/假 SDK/集成测试与隔离 headless 端到端（含 `--add-dir`、Host hint/用户目录兜底与空值、TEMP/TMP 不参与推导、硬超时、并发与直接终止清理）；复核 wrapper 命令行完整长度校验与并发冷启动合并（single-flight）host 校验。
9. pwsh 语言模式、命名管道/管道 stdio 与 DSH `pwsh` 提示文本是否仍然不一致；若引入 `-EncodedCommand`，重验 CLIXML/`-OutputFormat Text`、5.1 回退与长度上限。

### 8.4 1.2.0 → 1.3.0 升级记录

升级对象：`@microsoft/mxc-sdk@1.3.0`，对照本地 MXC checkout `D:\Project\sandbox\mxc`（tag `v1.3.0`，commit `6ed7dd96`）。本插件调用点无需改动。

- **typed V1 兼容**：`getPlatformSupport`/`getAvailableBackends`/`probe`/`spawnWithExtendedOptions` 与 `MxcProcess` 的 typed V1 接口、V1 wire、T1 探测字段（tier、DACL、BaseContainer API、loopback、10 项 UI 能力）和 ProcessContainer 的 `stdio: 'inherit' | 'pipes'` 支持均无破坏性变化；1.2.0 下的 136 项测试基线保持不变。
- **环境变量覆盖限制（安全）**：`MXC_FFI_DIR` 必须为完全限定路径，相对路径/根相对/卷相对路径会直接导致原生库加载失败；`MXC_BIN_DIR` 仅完全限定路径生效，否则被忽略。仓库与插件未引用这两个变量；外部测试/CI 若设置需改为绝对路径或移除。
- **ProcessContainer PTY**：请求传输从命令行 `--config-base64` 改为环境变量 `MXC_CONFIG_BASE64`（`wxc-exec --config-env`），并要求与 SDK 同版本的 `wxc-exec`。插件仅使用进程内 FFI 的非 PTY 路径，不受影响。
- **新增 dev-only services 策略**：`processContainer.services.enumerateVisible` 仅在 `1.1.0-alpha` 开发契约 / V1.Dev 中提供，任何存在该段的请求都要求 PSEC 1.3；typed V1 不暴露该字段。本插件不发送该段，维持 1.2.0 的 PSEC 兼容范围。
- **终止语义文档**：新增 `docs/backends/process-container/process-termination.md` 记录现有行为（不是 1.3.0 新引入）：`wait()` 返回退出码不等于 Job 全部子进程已排空；Job 句柄在 `dispose()`/释放时关闭；未排空时宿主 stderr 可能输出 `sandbox job did not fully drain within the teardown window (continuing)` 警告。runner 继续在 `finally` 中 `dispose()`、不设 MXC timeout，由 DSH Job 终止；现有生命周期与失败分类设计不变。
- **依赖与验证**：Node engine 仍为 `>=24.0.0`；MXC SDK 对 `koffi`/`node-pty` 的声明范围不变，本插件 lock 版本未变（`koffi` 3.5.1、`node-pty` 1.1.0）；可选 `@microsoft/mxc-sdk-nvx-runtime-win32-x64` peer 同步为 `1.3.0`。本插件 lockfile 与 `test/manifest.test.mjs` 断言已更新为 `1.3.0`。2026-12-26 在 MXC 沙箱外、独立 `DSH_HOME`（DSH `0.3.0-rc.5`）中运行完整 `npm test`：136 pass / 0 fail / 0 skip，约 55.9 秒；MXC 沙箱会话内为 110 pass / 20 fail / 6 skip，失败仅为无法嵌套启动 MXC（`0x800706D9`）。2026-12-26 同环境重跑覆盖率模式：136 pass / 0 fail / 0 skip，约 53.4 秒；全文件覆盖率 98.96% 行 / 96.03% 分支 / 98.95% 函数，与 1.2.0 基线一致。
- **未采用的变更**：不启用 `services`、不使用 PTY、不设置 `timeoutMs`，也不改变 T1-only、ambient 读、固定 allow-all 网络与 UI 策略。

## 9. 参考与调研来源

- MXC 官方：<https://github.com/microsoft/mxc>、<https://learn.microsoft.com/windows/apps/develop/mxc/>
- Node SDK：<https://www.npmjs.com/package/@microsoft/mxc-sdk>
- 本地 MXC checkout（只读调研）：`D:\Project\sandbox\mxc`（`v1.2.0` 为实测基线，`v1.3.0` 为升级评估）
  - `docs/backends/process-container/filesystem.md`、`os-version-support.md`、`networking.md`、`UIPolicy_Schema.md`
  - `docs/backends/process-container/common-filesystem-baseline.json`、`docs/troubleshooting.md`、`docs/learning-mode.md`
  - `docs/containment-policy/1.0.0/policy.md`、`docs/development/plans/backend-support-probe-api.md`
  - `tests/regression_tests/test_cases/Invoke-Issue1109-BaseContainerVolumeRoot.ps1`
  - 1.3.0 升级评估：`sdk/node/CHANGELOG.md`、`sdk/node/README.md`、`sdk/node/src/v1/platform.ts`、`sdk/node/src/native-library.ts`、`docs/api-reference/node/v1/api.md`、`docs/backends/process-container/process-termination.md`、`docs/schema.md`
- DSH 安装版本文档（`D:\DevelopmentTool\nodejs\node_modules\@deepseek-ai\dsh\docs`）：`subsystems/sandbox.md`、`user/develop/basic/publish.md`、`config-catalog.md`、`tool-catalog.md`
- DSH 运行时源码（调研引用）：`dsh-subprocess-local` / `dsh-win32-process`（Job 管理）、`dsh-pwsh-local` / `dsh-tool-pwsh`（超时与后台转交）、`dsh-sandbox`（seam/分类）
- 本仓库：[README](../README.md)、[架构与实现](ARCHITECTURE.md)
