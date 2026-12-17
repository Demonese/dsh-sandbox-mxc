# MXC 接入调研与模式映射（MXC 1.2.0 / BaseContainer T1）

> **状态：调研与设计，尚未实现。** 本仓库已安装并锁定 `@microsoft/mxc-sdk@1.2.0`，但 `MxcSandboxProvider.confine()` 仍固定抛出 `SANDBOX_UNAVAILABLE`，`runner.js` 仍以 127 退出，不会启动任何工作负载。本文记录调研结论、实测证据和待确认的映射决策，供实现阶段使用。

调研对象：`@microsoft/mxc-sdk@1.2.0`、本地 MXC checkout `D:\Project\sandbox\mxc`（tag `v1.2.0`，commit `d666552e`）、DSH `0.3.0-rc.3`。除非特别说明，所有“实测”均指在本机直接调用 MXC SDK v1（显式 `containment: { type: 'processcontainer' }`）的运行结果，不是 DSH 端到端结果。

## 1. 结论摘要

1. **SDK 已安装并精确锁定**：`package.json` 的 `dependencies` 为 `"@microsoft/mxc-sdk": "1.2.0"`，本地 `node_modules` 和 `package-lock.json` 均已更新。可选 peer `@microsoft/mxc-sdk-nvx-runtime-win32-x64` 未安装，ProcessContainer/BaseContainer 不需要它。
2. **当前 MXC 的 ProcessContainer 只有 BaseContainer（T1）路径**：SDK 1.2.0 的 `probe()` 和 `getAvailableBackends()` 在本机只报告 `base-container`；`fallback.allowDaclMutation` 被接受但被忽略；没有 AppContainer/BFS 或 host-DACL fallback。本插件必须显式选择 `processcontainer`，并在 provider 和 runner 两处校验 `base-container`，其余一律 fail closed，不能降级。
3. **UI 必须显式放开**：默认 `ui` 全拒绝（`disable: true`）会阻止 Win32k，导致 `node.exe`、`pwsh.exe` 以 `0xC0000142`（`STATUS_DLL_INIT_FAILED`）退出。`ui: { disable: false }` 下三者均可运行；clipboard/input injection 保持默认拒绝。这是 DSH Shell 能工作的硬性前提，不是可选项。
4. **文件系统实测结论**：
   - `readonlyPaths: ['C:\\']` 会授予其后代的**读**权限（`D:\` 同理）；`readwritePaths: ['C:\\']` 不会授予其后代的写权限。因此“只读卷根”可用于近似 DSH 的 ambient read，而“可写卷根”不能替代工作区写授权。
   - `readonlyPaths: ['C:\\', 'D:\\']` + `readwritePaths: [workspace]` 可实现“读 ambient、只写 workspace”；`deniedPaths` 可以覆盖只读根和可写子目录。
   - Windows 的 `ALL_APPLICATION_PACKAGES` ACL 是独立于显式策略的访问来源。实测给目录授予 `ALL_APPLICATION_PACKAGES` 修改权限后，即使 `readwritePaths: []` 也能写入；`deniedPaths` 可以阻止它。MXC 文档明确说明这一行为。
5. **环境与临时目录由 PSEC 接管**：在本机 1.2.0 的每次运行中，`TEMP`、`TMP` 和 `LOCALAPPDATA` 都被替换为每轮独立的容器 profile 路径（`%LOCALAPPDATA%\Packages\sandbox.{GUID}\AC`，临时目录为其下 `\AC\Temp`）。调用方传入的 `TEMP`/`TMP` 不会生效；即使 `readwritePaths: []`，容器 temp/profile 仍可写。DSH 的 `TEMP`/`TMP` 重写思路在 T1 下无法照搬，需要接受 MXC 的容器 temp 语义。
6. **网络默认拒绝**：默认与仅 `egress` 允许时，容器访问宿主 loopback 均超时；同时允许 `egress`、`ingress`、`hostLoopback` 后 loopback 可通。DSH 的 `SandboxMode` 不包含网络，内置 Windows ACL 也不限制网络；是否保持 DSH 兼容（允许网络）还是采用 MXC 默认拒绝，是待确认的产品决策。
7. **建议将 `enforcement` 报告为 `partial`**：MXC 不能保证“只读模式下宿主上任何位置都不可写”——容器 temp/profile 始终可写，`ALL_APPLICATION_PACKAGES` 的可写 ACL 可绕过显式策略（除非用 `deniedPaths` 覆盖）。DSH 内置 `windows-acl` 在 Windows 上也报告 `partial`，因此这延续了现有契约，但调用方不能把它当作绝对边界。
8. **当前不是可用后端**：本次只完成安装与调研，没有实现 T1 校验器、策略映射或 runner。

**推荐映射基线（待确认）**如下；详细理由和备选见第 6、8 节。

| DSH 模式 | `readwritePaths` | `readonlyPaths` | 容器 temp | 其他 |
| --- | --- | --- | --- | --- |
| `read-only` | 空 | ambient 读根（现有本地盘符根 + 配置追加的只读根） | PSEC 的每轮容器 temp/profile（无法通过 T1 配置关闭） | `ui.disable: false`；网络按产品决策；`enforcement: partial` |
| `workspace-write` | `workspaceRoot` + `additionalWritableRoots` | 同上 | 同上 | 同上 |

## 2. 版本、依赖与验证环境

| 项 | 值 |
| --- | --- |
| 本机 OS | Windows 11 26H2，build `26300.10248`（注册表 `ProductName` 显示 Windows 10 Home China；以 build 为准） |
| MXC ProcessContainer 最低 build（26H2） | `26300.9550`（见 MXC `os-version-support.md`；运行期探测才是权威） |
| Node.js / npm | `v26.15.0` / `12.2.3` |
| DSH | `0.3.0-rc.3`，安装路径 `D:\DevelopmentTool\nodejs\node_modules\@deepseek-ai\dsh` |
| @microsoft/mxc-sdk | `1.2.0`（精确锁定） |
| 本地 MXC checkout | tag `v1.2.0`，commit `d666552e8d88074f337ac522973341221f5f15cb` |
| DSH 测试解析 | 通过 `DSH_INSTALL_DIR` 使用宿主提供的 `@deepseek-ai/dsh-sandbox`；npm 安装的 `devDependencies` 解析到 `0.3.0-rc.4`，不影响该测试路径 |

安装记录：

- 执行 `npm install @microsoft/mxc-sdk@1.2.0 --save`，随后将范围收紧为精确版本 `1.2.0`；`package-lock.json` 一并纳入版本控制，锁定传递依赖（`koffi@3.5.1`、`node-pty@1.1.0`、`semver@7.8.6` 等）。
- 安装时 npm 12 阻止了 `koffi` 与 `node-pty` 的安装脚本。本轮的 ProcessContainer 探测、`run`、`spawnWithExtendedOptions`（继承 stdio）在阻止脚本的状态下全部成功；runner 计划使用继承 stdio，不依赖 PTY，因此暂不批准安装脚本。若未来要使用 PTY 路径，需要重新评估。
- `@microsoft/mxc-sdk-nvx-runtime-win32-x64` 是 NVX/MicroVM 的可选 peer；本任务范围为 ProcessContainer，保持未安装。`npm ls` 中它显示为 `UNMET OPTIONAL DEPENDENCY`，不是错误。
- MXC SDK 自身要求 Node `>=24.0.0`，本插件 `engines.node`（`^24.22.3 || >=26.13.1`）满足；DSH 版本满足 `engines.dsh`。

### 2.1 相关 MXC 文档（本地 checkout）

- `D:\Project\sandbox\mxc\docs\schema.md`（文件系统、重叠规则、卷根、环境、UI、containment）
- `D:\Project\sandbox\mxc\docs\backends\process-container\filesystem.md`（`ALL_APPLICATION_PACKAGES` 隐式授权）
- `D:\Project\sandbox\mxc\docs\backends\process-container\os-version-support.md`
- `D:\Project\sandbox\mxc\docs\backends\process-container\networking.md`
- `D:\Project\sandbox\mxc\docs\backends\process-container\UIPolicy_Schema.md`
- `D:\Project\sandbox\mxc\docs\troubleshooting.md`（PowerShell 启动）
- `D:\Project\sandbox\mxc\tests\regression_tests\test_cases\Invoke-Issue1109-BaseContainerVolumeRoot.ps1`（卷根只读授权的回归控制）
- 已安装 SDK 类型：`node_modules\@microsoft\mxc-sdk\dist\v1\*.d.ts`（`types.d.ts`、`probe.d.ts`、`platform.d.ts`、`errors.d.ts`、`operation-options.d.ts`）

> 注意：SDK 1.2.0 的 `ProcessContainerConfig` 类型注释仍写着“根据宿主 OS 和 `--experimental` 选择 legacy AppContainer 或 BaseContainer”，这与 v1.2.0 的 schema、probe 和运行期行为冲突，是过期注释。实现必须以运行期探测与当前文档为准，不能依赖该注释，也不能依赖抽象 `process`/`--experimental`。

## 3. 硬性边界：T1-only 与强制校验

### 3.1 术语与当前事实

历史文档把 ProcessContainer 的隔离层级称为 T1/T2/T3，通常对应：

| 称呼 | 历史实现 | 当前 1.2.0 状态 |
| --- | --- | --- |
| T1 / base-container | 原生 PSEC / BaseContainer | 唯一可用路径 |
| T2 / appcontainer-bfs | AppContainer + BFS 文件系统代理 | 当前无可用/降级路径 |
| T3 / appcontainer-dacl | AppContainer + 宿主 DACL 修改 | 当前无可用/降级路径 |

因此“T2/T3 DACL”这一说法中，T3 才是 DACL，T2 是 BFS；无论采用哪种叫法，**两者都不在支持范围内**。SDK 类型 `IsolationTier` 仍保留 `appcontainer-bfs` / `appcontainer-dacl` 历史值，但当前 `getAvailableBackends()` 只报告 `base-container`，`probe()` 也只返回 `base-container`。MXC 当前文档说明：ProcessContainer 通过原生 PSEC 执行；宿主无法满足的请求在创建容器前被拒绝，不存在 AppContainer fallback；`fallback.allowDaclMutation` 被接受但被忽略。

MXC 文档依据（本地 v1.2.0）：

- `docs/schema.md`：`"processcontainer"` 使用 native PSEC（BaseContainer），不支持 AppContainer fallback；`fallback.allowDaclMutation` 被接受但忽略。
- `docs/learning-mode.md`：原生捕获不可用时直接拒绝，无 AppContainer filesystem brokering 或 host-DACL mutation fallback。
- `docs/containment-policy/1.0.0/policy.md` 与 `docs/development/plans/backend-support-probe-api.md`：fallback 字段忽略；ProcessContainer 没有 fallback ladder。

### 3.2 必须执行的双层校验

**Provider（`confine` 之前）** 至少检查：

```js
// 伪代码：任何失败都必须抛出 SandboxUnavailableError 或等价 fail-closed 错误
if (process.platform !== 'win32') fail('MXC backend is Windows-only')

const support = getPlatformSupport()
if (!support.isSupported) fail(support.reason || 'MXC not supported')
if (!support.availableMethods.includes('processcontainer')) fail('processcontainer not available')
if (support.isolationTier !== 'base-container') fail('not BaseContainer T1')

const pc = getAvailableBackends().find(b => b.backend === 'processcontainer')
if (pc === undefined || pc.tier !== 'base-container') fail('processcontainer backend is not base-container')
```

**Runner（启动工作负载之前）** 必须在 provider 检查之外再检查一次；`probe` 是同步的，且请求相关的 PSEC 能力校验应在此时进行：

```js
const p = probe(request) // 需要 try/catch；probe 可能抛出
if (p.error) fail(...)
if (p.tier !== 'base-container') fail(...)
if (p.needsDaclAugmentation !== false) fail(...)
if (p.probes.baseContainerApiPresent !== true) fail(...)

// 使用可选能力时还要检查：
// deniedPaths  -> p.probes.baseContainerSupportsDenyPaths === true
// enumeratePaths -> p.probes.baseContainerSupportsEnumeratePaths === true
// hostLoopback allow -> p.probes.baseContainerSupportsIngressHostLoopbackAllow === true
```

校验要求：

- 请求必须显式使用 `containment: { type: 'processcontainer' }`；**不要**使用抽象 `{ type: 'process' }`，也不要使用 `wslc`、`isolation_session`、`hyperlight`、`microvm`、`windows_sandbox`。
- `getAvailableBackends()` 中出现其他 backend 不构成支持证据；只认 `processcontainer` 且 `tier === 'base-container'`。
- `tier` 缺失、`unknown`、`appcontainer-bfs`、`appcontainer-dacl`、`needsDaclAugmentation: true`、probe 报错、缺少所需 PSEC 能力——全部拒绝；不降级到其他 backend、不降级到未受限执行，也不回退到 DSH 内置 `windows-acl`（内置行已由 patch 禁用）。
- Provider 失败时抛出 `SandboxUnavailableError`（`SANDBOX_UNAVAILABLE`）；runner 启动前失败时向 stderr 写单行 `mxc-runner: ...` 并以 127 退出。两者都不得启动工作负载。
- `probe` 只是 host 能力探测；launch 还会验证环境、网络策略和 PSEC 版本。Runner 必须把 launch 阶段的拒绝当作 runner failure（工作负载未运行）处理，并把 launch 的成功返回视为工作负载已启动。
- 精确锁定 SDK 1.2.0，并将升级视为需要重跑本文件实测矩阵和 DSH 端到端测试的变更。

### 3.3 本机探测结果

`getPlatformSupport()`：

```text
isSupported: true
availableMethods: [processcontainer, isolation_session, hyperlight, wslc]
isolationTier: base-container
uiCapabilities: 全部为 true（10 项）
```

`getAvailableBackends()` 中目标项：

```text
backend: processcontainer
tier: base-container
capabilities: [captureDenials, filesystemDeniedPaths, filesystemEnumeratePaths,
               ingressHostLoopbackAllow, identitylessLoopbackProxy]
```

`probe()`（未传请求与显式请求结果一致）：

```text
tier: base-container
needsDaclAugmentation: false
probes.baseContainerApiPresent: true
probes.baseContainerSupportsDenyPaths: true
probes.baseContainerSupportsEnumeratePaths: true
probes.baseContainerSupportsIngressHostLoopbackAllow: true
probes.baseContainerSupportsIdentitylessLoopbackProxy: true
probes.guardedCaptureAvailable: false
probes.bfscfgPresent: false
probes.bfsCompiledIn: false
```

本机满足 OS build 门槛（26300.10248 ≥ 26300.9550），但实现仍应以运行时探测为准。

## 4. DSH 现有语义基线

依据 DSH 0.3.0-rc.3 的 `docs/subsystems/sandbox.md` 与 `@deepseek-ai/dsh-sandbox` / `@deepseek-ai/dsh-sandbox-local` / `@deepseek-ai/dsh-pwsh-sandbox`：

- `SandboxMode` **只治理文件效果**；网络和进程可见性不在其词汇表内。
- `read-only`：要求拒绝写；POSIX runner 会额外授予 `/dev/null`；Windows ACL runner 不授予可写根、**不创建私有 temp**，并声明 `partial`（ambient ACL 缺口等）。
- `workspace-write`：允许工作在 `workspaceRoot`、额外可写根（“where supported”）和后端承诺的 temp；**Windows 子进程忽略 `additionalWritableRoots`**，但 harness 文件工具会独立遵守它们。
- `SandboxPolicy` 还携带 `additionalWritableRoots` 与不透明的 `sessionId`；stock windows-acl 用 per-session/workspace 身份创建私有 temp。MXC T1 每次调用创建容器，没有等价的 DSH session temp。
- 消费者先检查 `runnerFailureRules`（fatal 行 + 可选退出码门），再检查 `denialSignatures`。runner failure 表示“命令没有运行”；denial 表示“命令运行了，但被后端阻止”。stock Windows ACL 的 denial 方言是：`access is denied`、`access to the path`、`permission denied`、`operation not permitted`。
- `enforcement: partial` 的定义是“后端或旧内核 ABI 无法治理全部承诺的文件效果；需要绝对边界的调用方不能把它当作 full”。
- `describe()` 的 `SandboxRunner` 是封闭联合 `bwrap | landlock | seatbelt | windows-acl`，没有 MXC 身份；当前保持返回 `undefined`，不虚构内置 runner。

DSH 的 Windows 实现因此**不是读限制沙箱**：它依赖用户/系统 ACL 对读取和写入的 ambient 行为，并发报告 `partial`。这决定了“只读”映射若不希望破坏现有命令兼容性，需要保留 ambient 读取，而不是默认把读收窄到 workspace。

## 5. 实测结果（MXC 1.2.0，本机）

测试方式：Node 直接调用 MXC SDK v1，使用显式 `processcontainer`、`ui: { disable: false }`（除非明确测试 UI）、`timeoutMs: 20000`；测试目录位于临时目录。以下结论均为行为观测，不是 MXC 的长期保证。

### 5.1 UI（Win32k）是硬性前提

| UI 配置 | `cmd.exe` | `node.exe` | `pwsh.exe` |
| --- | --- | --- | --- |
| 省略 `ui`（默认全拒绝） | 退出 0 | `-1073741502`（`0xC0000142`） | `-1073741502`（`0xC0000142`） |
| `ui: { disable: false }` | 退出 0 | 退出 0 | 退出 0 |

MXC 源码的 `launch_diagnostics` 对 `STATUS_DLL_INIT_FAILED` 也有明确诊断，建议开启 UI 访问（`ui.disable: false`）。Node SDK 的 `run`/继承 stdio 路径在本机未把该诊断文本附加到 stderr；主机侧不能依赖诊断自动出现，必须通过策略避免。

建议：始终设置 `ui: { disable: false }`，不要设置 `clipboard` 或 `allowInputInjection`（保持默认拒绝）。`processContainer.ui` 的其他隔离/系统设置按 SDK 默认，不额外放宽。

### 5.2 文件系统

测试位置：`ws`（工作区）、`outside`（工作区外）、`private-tmp`（显式私有目录）、`C:\Windows\win.ini`、`D:\DevelopmentTool\...\package.json`；通过 Node 捕获 `fs` 结果。

| 策略 | 读 `ws` | 写 `ws` | 读 `outside` | 写 `outside` | 备注 |
| --- | --- | --- | --- | --- | --- |
| 无 `filesystem` | 拒绝 | 拒绝 | 拒绝 | 拒绝 | 仅对测试位置成立；`ALL_APPLICATION_PACKAGES` 读取路径仍可访问 |
| `readonlyPaths: [ws]` | 允许 | 拒绝 | 拒绝 | 拒绝 | 只读子目录 |
| `readwritePaths: [ws]` | 允许 | 允许 | 拒绝 | 拒绝 | 工作区可写 |
| `readonlyPaths: ['C:\\', 'D:\\']` | 允许 | 拒绝 | 允许 | 拒绝 | 卷根只读授予后代读取；C:\、D:\ 上测试文件可读 |
| `readwritePaths: ['C:\\']` | 拒绝 | 拒绝 | 拒绝 | 拒绝 | 卷根 `readwritePaths` 不级联读或写到后代 |
| `readonlyPaths: ['C:\\', 'D:\\']` + `readwritePaths: [ws]` | 允许 | 允许 | 允许 | 拒绝 | 推荐的“ambient 读 + workspace 写”组合 |
| `readonlyPaths: ['C:\\','D:\\']` + `deniedPaths: [outside]` | — | — | 拒绝 | — | `deniedPaths` 优先于卷根只读授权 |
| `readwritePaths: [ws, outside]` + `deniedPaths: [outside]` | — | 允许（ws） | — | 拒绝（outside） | `deniedPaths` 覆盖显式可写授权；同级其他路径不受影响 |
| `readonlyPaths: ['C:\\']`，显式 `deniedPaths: [outside]` | — | — | 拒绝 | — | `outside` 被拒绝时 `ws` 仍可读 |

要点：

- **`readwritePaths` 卷根不级联**：文档明确说明 `"readwritePaths": ["C:\\"]` 不授予 `C:\data` 下的写权限；实测也确认卷根 `readwritePaths` 不授予后代读或写。MXC Issue #1109 回归测试把卷根加入 `readonlyPaths` 后 `dir && type` 成功，证明只读卷根是有效的读取/遍历控制。
- **只读卷根级联读**：schema 的“路径授权及根目录”段落只明确把 `readwritePaths` 的卷根作为例外；在本机 1.2.0 上，`readonlyPaths: ['C:\\']` 可以读其后代。文档与本机行为之间的这个差别需要在实现和升级测试中固定；不要把该行为泛化到未来 SDK 版本。
- **`deniedPaths` 优先于只读根和显式可写子目录**；重叠规则见 schema：同一目录同时出现在 `readwritePaths` 和 `deniedPaths` 时拒绝；被拒绝父目录下显式授权的子目录仍可访问。
- **`ALL_APPLICATION_PACKAGES` 可提供独立访问**：给测试目录授予 `ALL_APPLICATION_PACKAGES:(OI)(CI)(M)` 后，以下情况写入都成功：无 `filesystem`、仅 `readonlyPaths: ['C:\\','D:\\']`、`readwritePaths: ['C:\\']`；对该目录加入 `deniedPaths` 后写入被拒绝。只读授权下读取也成功（`RX`）。这是 MXC 文档描述的隐式组权限，不是 bug；`deniedPaths` 是唯一覆盖它的显式手段。
- 在本机抽查的常见目录（`C:\Windows\Temp`、`C:\Windows\Tasks`、`C:\ProgramData`、`C:\Users\Public` 等）未发现 `ALL_APPLICATION_PACKAGES` 的可写 ACE，只发现 RX；但 MXC 文档说明 `common-filesystem-baseline.json` 只是 2026-10-27 的观测样本，**不是 Windows 默认保证**。因此不能假设只读模式绝对不可写。
- 不要在实现中把基线样本里的例外复制进 `deniedPaths`；MXC 文档明确说那些是观测例外，不是显式拒绝策略。
- 向上遍历：工具从 cwd 向卷根查找标记文件时，遇到未授权父目录会得到 `ACCESS_DENIED`；ambient 读根覆盖本地盘时该问题基本消失，严格读模式需要额外的祖先/枚举授权。
- 文档警告不要以“全盘读”作为通用启动 workaround。本设计的 ambient 读是为保持 DSH 现有“不限制读”的契约而做的**兼容性选择**，不是 MXC 推荐的通用最小权限配置；这是需要用户接受的权衡（见第 6、8 节）。

### 5.3 环境、temp 与 LOCALAPPDATA

用 Node 探针比较父进程环境与容器内环境；在所有测试中（省略 `environment`、完整传入、`inheritDefaultEnvironment` 为 true/false、显式设置 `TEMP`/`TMP`）：

- `TEMP`、`TMP`、`LOCALAPPDATA` 均被替换为**每轮不同**的容器 profile 路径：
  - `LOCALAPPDATA` → `C:\Users\<user>\AppData\Local\Packages\sandbox.{GUID}\AC`
  - `TEMP`/`TMP` → `...\AC\Temp`
- 调用方提供的 `TEMP`/`TMP` 覆盖值未生效；调用方提供的其他变量（例如 `DSH_MXC_PROBE`）在完整环境/overlay 中保留。省略 `environment` 时使用后端默认环境，不包含调用方的自定义变量。
- 按 MXC 文档，`SYSTEMROOT`、`LOCALAPPDATA` 是 Windows ProcessContainer 显式环境块的必需变量；缺失会在启动前被拒绝。因此 runner 必须转发完整 DSH 环境（正常 DSH 进程包含它们），并应在启动前校验；如需兜底，可用 `inheritDefaultEnvironment: true`，但要注意它会叠加后端默认变量。
- 在 `readwritePaths: []`（只读模式）下，向容器 `TEMP` 和容器 `LOCALAPPDATA` 写入**成功**；向宿主 `private-tmp`（未授权）写入失败。显式授权 `private-tmp` 后，宿主 temp 写入成功。也就是说：容器 temp/profile 是 MXC 自带的每轮可写 sink，和显式宿主授权相互独立。
- 显式 `workingDirectory` 被精确采用（探针打印的 cwd 与传入一致）。按 MXC 文档，省略时 Windows ProcessContainer 会按“第一个存在的 readwritePaths → 第一个存在的 readonlyPaths → 系统盘根”选择，不会继承 runner cwd；因此必须显式设置。
- 每轮容器 profile 在正常退出后被清理：本轮后没有出现新的 `sandbox.{GUID}` 目录残留（已有旧目录不是本轮产生的）。不要据此假设崩溃/强杀时也一定清理。
- 影响：DSH stock windows-acl 的“每 session 私有 temp + 重写 TMP/TEMP”在 MXC T1 下无法等价实现；MXC 的 temp 是**每轮**容器 temp。依赖 `%LOCALAPPDATA%` 的缓存/配置在容器内会看到容器 profile 路径，而不是宿主路径；依赖跨调用保留 temp 的工具需要单独验证。DSH 的 `sessionId` 在 MXC T1 下没有等价物。

### 5.4 网络

在宿主启动 loopback HTTP 服务，容器内 Node 访问 `http://127.0.0.1:<port>/`：

| 网络策略 | 结果 |
| --- | --- |
| 省略 `network`（默认 deny） | 请求超时（`ETIMEDOUT`） |
| `egress.default: allow`；`ingress.default: deny`；`hostLoopback: deny` | 超时 |
| `egress: allow`；`ingress: allow`；`hostLoopback: allow` | 成功 |
| `egress: deny`；`ingress: allow`；`hostLoopback: allow` | 成功（证明 `hostLoopback`/`ingress` 对 loopback 的独立作用） |

- 未测试真实互联网访问；只验证了 loopback。
- MXC 文档：默认 egress/ingress/hostLoopback 均拒绝；`egress allow` 需要 `internetClient`，`ingress allow` 需要 `privateNetworkClientServer`（双向私有网络能力），`hostLoopback allow` 需要宿主能力支持。本机支持 `baseContainerSupportsIngressHostLoopbackAllow`。
- DSH stock Windows ACL 不限制网络；DSH 文档也把网络排除在 `SandboxMode` 词汇表之外。因此默认拒绝网络会改变现有命令行为（如 `git`/`npm`/本地服务访问），默认允许则扩大 MXC 默认暴露面。待确认（见第 8 节）。

### 5.5 拒绝文本、退出码与 stdio

- 未捕获的 Node 读拒绝：退出 1，stderr 为 `Error: EPERM: operation not permitted, open '...'`；匹配 DSH denial 方言 `operation not permitted`。
- `pwsh` 读拒绝：退出 1，stderr 包含 `Access to the path '...' is denied.`（带 ANSI 颜色）；匹配 `access to the path`。
- `cmd` 读拒绝：退出 1，stderr 在本机中文环境中为本地化/非 UTF-8 文本（中文系统的“拒绝访问”输出，工具捕获时编码不匹配）；不匹配 stock 的英文 denial 签名。DSH stock windows-acl 也有同样的本地化/编码限制，MXC 不会自动改善。
- 继承 stdio：`spawnWithExtendedOptions(request, { stdio: 'inherit' })` 成功透传 stdout/stderr；一个退出 7 的 Node 工作负载，`wait()` 返回 `{ exitCode: 7, timedOut: false }`，而父 Node 进程默认仍以 0 退出。因此 runner 必须显式设置 `process.exitCode = wait.exitCode`。
- 负的 Windows 状态码可由 Node 保留：`process.exit(-1073741502)` 在父进程观察到 `-1073741502`。runner 应直接转发 MXC `wait()` 的 exit code，不要擅自取绝对值或截断。
- MXC SDK 的错误类型为 `MxcError`，`code` 包括 `policy_validation`、`unsupported_containment`、`backend_unavailable`、`malformed_request` 等；启动前失败应被 runner 捕获并带 `mxc-runner:` 前缀。
- 本轮未验证：MXC 在 DSH 子进程环境、PTY、取消/超时、并发、崩溃清理、Windows 开机/登录场景下的行为；未验证真实 DSH profile 中 MXC provider 的端到端行为（provider 尚未实现）。

## 6. DSH → MXC 映射设计

### 6.1 公共请求字段

以下字段与读取模式无关：

- `containment: { type: 'processcontainer' }`：显式 T1 目标；不要用抽象 `process`。
- `command`：DSH 传入的 argv 按 Windows 命令行引用规则序列化为单个字符串。MXC ProcessContainer 不会隐式包 `cmd.exe /c`；调用方必须自己确保 exec/参数引用正确（详见第 7 节）。
- `workingDirectory`：runner 的实际 cwd（显式传入；不要依赖 MXC 默认选择）。若 cwd 不在已授予的路径内，应纳入只读根或失败；不要让它落到未授权路径。
- `environment`：转发 runner 的完整 DSH 环境（复制 `process.env`），`inheritDefaultEnvironment` 默认不开启；启动前检查 `SYSTEMROOT`、`LOCALAPPDATA`。PSEC 仍会覆盖 `TEMP`/`TMP`/`LOCALAPPDATA`。
- `ui: { disable: false }`：必须；其他 UI 字段不设置（保持 clipboard/input injection 拒绝；`processContainer.ui` 采用默认隔离设置）。
- `filesystem`：见 6.2–6.5；`deniedPaths` 默认空，只来自显式插件配置。
- `network`：见 6.7；待确认。
- `timeoutMs`：默认省略，让 DSH 消费者控制外部超时；若实现提供内部 timeout，必须区分“已启动但超时”与“未启动的 runner failure”（不能让超时被误报为命令未运行）。
- `filesystem.clearPolicyOnExit` 使用默认 `true`；不设置 `containerName`、不启用 learning mode / `captureDenials`；不传任何旧版 fallback 或 `--experimental` 参数。

### 6.2 读取范围（关键决策）

MXC 的路径授权是显式 allowlist，未列出的读取默认受限；DSH 的 stock Windows backend 读取是 ambient 的。两种合理策略：

**方案 A（推荐，DSH 兼容优先）：ambient 读根**

- 在 `readonlyPaths` 中放入当前存在的本地卷根（如 `C:\`、`D:\`；由 runner/provider 枚举，或由配置提供），再加上配置的额外只读根（UNC、可移动介质、未映射盘位等）。
- `read-only` 不授予任何 `readwritePaths`；`workspace-write` 只额外把 `workspaceRoot` 和 `additionalWritableRoots` 放入 `readwritePaths`。
- 效果：读取行为接近 DSH 现有 Windows backend（用户能读的文件在卷内可读，工具链/向上遍历可用），写入仍由 MXC 显式策略（以及 `ALL_APPLICATION_PACKAGES`/容器 temp 的已知例外）治理。
- 代价：容器可以读取宿主上用户可读的全部文件（与 stock 相同），并依赖只读卷根级联读这一 1.2.0 行为；MXC 文档建议尽量缩小授权。需要与用户明确接受。

**方案 B（MXC 最小权限优先）：显式只读集合**

- `readonlyPaths` 只放 workspace、cwd、必要工具目录、用户配置目录、显式追加的只读根等；不授予整个卷根。
- 效果：读取范围显著缩小，安全收益更大；但与 DSH stock 行为不同，可能破坏读取仓库外配置/工具链、向上遍历、PowerShell 根枚举等；需要大量工作负载验证。`getAvailableToolsPolicy(process.env)` 可作为候选工具目录来源，但其结果依赖当前环境，且不应把其中可写项带进 `read-only`；`containerType: 'processcontainer'` 会排除具有 `ALL_APPLICATION_PACKAGES` 访问的目录（例如部分系统目录）——这些目录在 BaseContainer 中仍可经隐式 ACL 读取，但显式路径列表不再包含它们。使用该选项时，可读性依赖 ambient ACL，不能把它当作对其他目录的显式授权。
- 大范围读不是“启动 workaround”的推荐做法；方案 A 的价值只在保持 DSH 读取语义。如果目标是 MXC 原生最小授权，应选 B 并接受兼容性回归。

未决：默认采用 A 还是 B。本文其余映射按 **A** 展开，B 作为严格模式备选。

### 6.3 `read-only` 映射

```js
// 推荐基线（方案 A；待确认）
{
  containment: { type: 'processcontainer' },
  command,                                   // DSH argv 的 Windows 命令行形式
  workingDirectory: cwd,
  environment: { ...process.env },           // 启动前校验 SYSTEMROOT/LOCALAPPDATA
  ui: { disable: false },
  network: networkPolicy,                    // 待确认
  filesystem: {
    readwritePaths: [],
    readonlyPaths: [...ambientVolumeRoots, ...extraReadonlyRoots, ...cwdIfNeeded],
    deniedPaths: [...configuredDenyPaths],
  },
}
```

- 不授予任何宿主可写根；不创建/授予 DSH 私有宿主 temp。
- PSEC 的每轮容器 temp/profile 仍可写（见 5.3）；这是 T1 下无法关闭的后端 sink。
- `ALL_APPLICATION_PACKAGES` 的可写 ACL 仍可能绕过显式限制；`enforcement: partial`。若要降低风险，可用显式 `deniedPaths` 覆盖敏感位置，但无法覆盖随机容器 profile/所有潜在 ACL。
- 如果用户要求“宿主上绝对零写”，T1-only 约束下不可实现；见第 8 节。

### 6.4 `workspace-write` 映射

```js
// 推荐基线（方案 A；待确认）
{
  // 公共字段同 6.3
  filesystem: {
    readwritePaths: [workspaceRoot, ...additionalWritableRoots],
    readonlyPaths: [...ambientVolumeRoots, ...extraReadonlyRoots, ...cwdIfNeeded],
    deniedPaths: [...configuredDenyPaths],
  },
}
```

- `additionalWritableRoots`：MXC 支持，建议**在进程层也遵守**（DSH 文档允许“where supported”，harness 文件工具本来就会遵守）。这比 stock Windows ACL 更宽松（stock 忽略子进程额外根），但对齐 DSH 策略意图。若要严格保持 stock 行为，可加配置开关忽略它们；待确认。
- 不把宿主 `%TEMP%` 或 `getTemporaryFilesPolicy()` 返回的目录加入 `readwritePaths`：T1 的临时写入已由 PSEC 容器 temp 提供，授权宿主 temp 会扩大可写面，且无法改变容器内 `TEMP` 的实际指向。
- 不要为 DSH 另建一个“私有 temp”然后期待 `TEMP`/`TMP` 指向它：PSEC 会覆盖这两个变量。若未来需要跨调用/可预测路径的 temp，需要 DSH 层面的新契约或改用其他 backend。
- 工作区若等于卷根：`readwritePaths: ['C:\\']` 不会级联写到后代，无法表达“可写整个卷”。首版应检测并 fail closed（或扩展为显式子目录授权，但这会漏掉卷根直接文件）；不要静默放行或误以为已限制。额外的可写根若为卷根同理。
- 验证 `additionalWritableRoots` 的绝对路径、存在性、目录类型、符号链接/重解析点（DSH 的 enforcing host 要求拒绝缺失、非目录和 symlinked 条目；MXC 路径探测可能跳过缺失路径，不能静默接受）。
- cwd 不在 workspace 内时，保持 cwd 可读但不额外可写；如果 cwd 在 UNC/未覆盖卷上，需加入只读根或失败。

### 6.5 `deniedPaths` 与能力

- DSH 的 `SandboxPolicy` 没有 deny 列表；默认不设置 `deniedPaths`。如未来提供插件配置，应先确认宿主支持（`baseContainerSupportsDenyPaths` / `filesystemDeniedPaths`），并遵循重叠规则。
- `deniedPaths` 可以覆盖只读卷根、显式可写子目录和 `ALL_APPLICATION_PACKAGES` 的隐式访问，适合保护明确敏感目录；但不能凭它实现全局“只读模式下禁止一切写”，因为无法预先枚举所有 ACL 可写位置和每轮随机容器 profile。
- 不要把 `common-filesystem-baseline.json` 的 exception 列表当作 deny 列表复制；MXC 文档明确警告它们是观测值，不是策略。
- 其他 MXC helpers 提醒：`getTemporaryFilesPolicy()` 返回宿主 temp 读写，不适合 DSH；`getUserProfilePolicy()` 只覆盖 `%LOCALAPPDATA%\Programs` 下若干程序目录；`getAvailableToolsPolicy(process.env)` 返回的 PSReadLine 可写目录不应在只读模式采用。`processcontainer` 过滤项会排除 `ALL_APPLICATION_PACKAGES` 可访问目录，使结果依赖隐式 ACL。这些 helper 可作为方案 B 的输入，但需要逐项审查，不能直接当作完整 BaseContainer 策略。

### 6.6 路径与边界情况

- 所有传给 MXC 的路径必须完全限定（如 `C:\work\repo`、`\\server\share\dir`）；相对路径会被拒绝（不相对 `process.cwd()` 解析）。Provider/runner 应规范化并验证路径。
- 使用实际存在的路径（ambient 读根只列出存在的卷根）；避免把不存在的路径留给 MXC “跳过”语义，导致授权与预期不一致。
- 本地卷根枚举：当前环境无 MXC 的“所有卷根”helper；首版可实现为枚举存在的盘符根，并支持配置追加 UNC/特殊只读根。映射网络盘和未映射 UNC 的访问需要显式配置；未覆盖时读取会失败（与 stock 不同）。
- 符号链接/junction/8.3 短路径/长路径/UNC/大小写：本轮只验证了常规长路径即可用；这些边界需在实现测试中覆盖。不要假设 MXC 解析路径的语义与 DSH windows-acl 完全一致。
- 向上遍历：ambient 读根可避免大多数“向上找不到父目录”的失败；严格读模式应授权足够的祖先目录或 `enumeratePaths`。
- `processContainer.filesystem.enumeratePaths`：ambient 读根下通常不需要；严格读模式可用它授予遍历/枚举但不读内容，需检查 `baseContainerSupportsEnumeratePaths`。不要默认添加全盘枚举。

### 6.7 UI 与网络建议

- **UI（必须）**：`ui: { disable: false }`，不开启 clipboard/injection。不要为了“最小权限”默认 `disable: true`，那会让 Node/PowerShell 无法启动。
- **网络（待确认）**：
  - 选择一：保持 DSH 兼容（推荐用于初始集成）——`egress.default: allow`、`ingress.default: allow`、`hostLoopback: allow`；与 stock Windows ACL（不限网络）一致，避免 git/npm/本地服务失败。需要在 host probe 中检查相关能力；真实互联网访问尚未实测。
  - 选择二：采用 MXC 默认拒绝——更安全，但会改变 DSH 命令行为，且 `npm`/`git`/loopback 工具会失败；可作为显式配置选项。
  - 选择三：折中（egress allow、ingress/hostLoopback deny）——互联网可用，私有网络/loopback 不可用；兼容性风险介于两者之间。
- 无论哪种网络选项，DSH 的 `SandboxMode` 仍只表达文件效果；不要把它描述成 DSH 已经承诺网络隔离。

### 6.8 `enforcement`、拒绝识别与 runner 失败

- `enforcement`: **`partial`**。原因：容器 temp/profile 在只读模式仍可写；`ALL_APPLICATION_PACKAGES` 可写 ACL 可绕过显式策略；这些不是可通过 `readwritePaths` 消除的边界。DSH 内置 Windows ACL 也声明 `partial`。
- `denialSignatures`: 复用 stock Windows ACL 方言：`['access is denied', 'access to the path', 'permission denied', 'operation not permitted']`。MXC 的拒绝由 Windows/工具本身产生，Node/PowerShell 观测与上述匹配；`cmd` 的本地化/编码输出可能不匹配（与 stock 同样受限）。不要声称 MXC 有自己的拒绝文本前缀。
- `runnerFailureRules`: `[{ allowedExitCodes: [127], fatalSignatures: ['mxc-runner: '] }]`。Runner 只在**工作负载启动前**写 `mxc-runner: ...` 单行并以 127 退出；工作负载启动后的非零退出、拒绝、超时和清理警告不得带该前缀，以免被误判为“命令没运行”。
- MXC warnings 不应使用 `mxc-runner:` 前缀输出；建议忽略或使用中性前缀。MXC 的 launch validation/网络/环境错误在启动前捕获 -> runner failure；工作负载退出（包括 `-1073741502`）属于已启动结果，按非零退出转发。
- `MxcError.details` 可能包含路径等后端信息；写 stderr 前过滤/截断，避免日志泄露或超长。
- `describe()` 继续返回 `undefined`；这是 DSH `SandboxRunner` 封闭联合的类型限制，不是 MXC 探测失败。若需要 UI 显示 MXC 身份，需上游 DSH seam 支持。

### 6.9 请求示例（概念性）

`read-only`（ambient 读）示例：

```js
const readOnlyRequest = {
  containment: { type: 'processcontainer' },
  command, // 由 DSH argv 按 Windows 规则构造
  workingDirectory: cwd,
  environment: { ...process.env },
  ui: { disable: false },
  network: {
    egress: { default: 'allow' },
    ingress: { default: 'allow', hostLoopback: 'allow' },
  },
  filesystem: {
    readwritePaths: [],
    readonlyPaths: ['C:\\', 'D:\\'],
    deniedPaths: [],
  },
  // timeoutMs 默认省略；由 DSH 消费者控制
}
```

`workspace-write` 仅改变 `filesystem`：

```js
filesystem: {
  readwritePaths: ['C:\\work\\repo', 'D:\\cache\\extra'],
  readonlyPaths: ['C:\\', 'D:\\'],
  deniedPaths: [],
}
```

以上示例假定方案 A 与网络兼容选项；路径和网络策略的实际值必须来自已确认的设计和主机探测，不能直接硬编码给所有用户。

## 7. Provider / Runner 接入设计

### 7.1 Provider（宿主进程）

1. 检查 `signal`、模式（只接受 `read-only` / `workspace-write`；`danger-full-access` 由消费者绕过，若意外传入则 fail closed）和路径策略。
2. 执行第 3 节的 host/tier 预检；任何失败抛出 `SandboxUnavailableError`，不返回 argv。
3. 将完整的 DSH 策略（模式、workspace、additional roots、插件配置）编码为 runner 参数（建议单参数 base64url JSON：`node runner.js --policy <payload> -- <caller argv...>`）；校验载荷大小；不要用 shell 拼接。
4. 返回 `ConfinedArgv`：
   - `argv`: `[process.execPath, runner.js, '--policy', payload, '--', ...argv]`（精确 argv，不是 shell 字符串；使用 DSH 运行时的 Node）；
   - `enforcement: 'partial'`；
   - `denialSignatures`: 见 6.8；
   - `runnerFailureRules`: 见 6.8。
5. Provider 可做请求无关/策略相关能力预检，但不能替代 runner 的请求级 `probe` 和启动前校验。Provider 不应创建宿主 temp 或修改 ACL（MXC T1 无此需要）。

### 7.2 Runner（子进程）

1. 动态导入 `@microsoft/mxc-sdk/v1`（在 try/catch 内，导入失败也按 runner failure 处理，退出 127）。
2. 解析并校验策略载荷与 `--` 后的调用方 argv；保留调用方 argv 的原样语义；拒绝空 argv 或无法表示的参数。
3. 重新执行 host/tier 检查；构建 `ContainerRequest`（含 cwd、环境、UI、网络、文件系统、T1 containment）。
4. 调用 `probe(request)` 做请求级校验；有 `error`、tier 不是 base-container、`needsDaclAugmentation` 非 false、缺少所需能力——一律在启动前失败。
5. 使用 `spawnWithExtendedOptions(request, { stdio: 'inherit' })`；在 promise 解析后工作负载已启动。解析前的任何异常 -> `mxc-runner:` 单行 + 退出 127。不要在启动前打印其他带该前缀的行。启动 promise 拒绝时是否仍可能残留容器/子进程尚未在本机验证，实现时必须测试失败路径的清理。
6. 处理终止/取消（见 7.3），`await proc.wait()`，转发 `exitCode`；设置 `process.exitCode`；`finally` 调用 `proc.dispose()`。
7. 不实现任何 fallback：不切 backend、不取消 confinement、不执行原始 argv。

### 7.3 Windows 命令行、stdio、终止与超时

- **命令行**：`ContainerRequest.command` 是字符串；runner 必须把精确 argv 序列化为 Windows 命令行，遵循 Microsoft 的 `CommandLineToArgvW` 引用/反斜杠规则（空格、引号、尾随反斜杠、空参数、Unicode）。不要简单 `argv.join(' ')`，也不要默认包一层 `cmd.exe /c`（ProcessContainer 不会自动包；IsolationSession 文档中的 `cmd /c` 说明不适用于本后端）。测试应覆盖引号、反斜杠、空参数及原先 DSH 的 `pwsh`/`cmd` argv 形式。
- **stdio**：继承 runner 的 stdin/stdout/stderr；这与 DSH 消费者捕获/透传输出的方式匹配，且不依赖 PTY。继承模式下输出直接到达 runner 的 stdio，不需要通过 `MxcProcess` 的 stream 再转发。
- **超时**：DSH seam 不向 provider 传递执行超时；消费者会在外部终止 runner。首版应省略 MXC `timeoutMs`，避免双重超时；若加入内部 timeout，要确保 `wait().timedOut` 作为“已启动后超时”而非 runner failure 处理，并明确退出状态。
- **终止/取消**：consumers 可能通过杀 runner 来取消；runner 应捕获可用的终止信号并对 `MxcProcess` 调用 `kill()`/等待，确保容器工作负载和子进程树被清理。Windows 上 Node 信号语义有限，且若父进程直接终止 runner，JS 清理可能来不及；这是实现前必须验证的可靠性项（测试强杀、并发和残留容器/进程）。若不能证明清理可靠，不能把该后端用于长期运行的 agent 会话。
- **退出码**：直接转发 `wait().exitCode`（含负 Windows 状态码）；不要改写为 127。`mxc-runner: ` + 127 仅用于启动前失败。
- **警告/诊断**：MXC 自身可能产生 warnings；不要把它们写成匹配 fatal signature 的行。MXC 源码对 `0xC0000142` 有 UI 诊断，但本机 Node SDK 调用中未观察到自动附加到 stderr；不要依赖它。
- **并发/生命周期**：每次创建独立容器/每轮 profile；`sessionId` 没有等价物；清理、崩溃残留和并发容器名冲突待验证。

### 7.4 候选配置（未实现）

后续实现至少需要决定以下 Config 项；当前 provider 尚未声明 Config：

- 读取范围：`ambient`（方案 A，推荐）或显式根集合（方案 B）；
- 额外只读根：用于 UNC/未覆盖卷；
- 网络：`ambient`（推荐兼容）或 `deny`（MXC 默认）/显式规则；
- 是否在进程层遵守 `additionalWritableRoots`（建议是）；
- 可选 `deniedPaths`（默认空）；
- 内部 timeout（默认不设）。

## 8. 待确认决策

| 编号 | 决策 | 建议 | 影响/备选 |
| --- | --- | --- | --- |
| D1 | 读取范围：ambient 卷根 vs MXC 最小权限 | 方案 A（ambient，DSH 兼容） | A 保持工具兼容但暴露用户可读文件；B 更安全但可能破坏读配置/工具链/向上遍历。MXC 文档不建议把全盘读作通用做法，我们只为匹配 DSH 读语义。 |
| D2 | 网络：DSH 兼容 allow-all vs MXC 默认 deny | 建议 allow-all，可配置 deny | allow-all 对齐 stock Windows ACL 与 DSH 的“网络不在词汇表”；deny 更安全但 git/npm/loopback 会失败。 |
| D3 | 是否接受只读模式的容器 temp 写入和 ACL 例外 | 接受，并报告 `partial` | T1 无法关闭每轮容器 temp/profile；无法覆盖所有 `ALL_APPLICATION_PACKAGES` 写 ACE。若要求宿主绝对零写，T1-only 当前无法满足，需要调整需求或等 MXC 提供更强能力。 |
| D4 | `additionalWritableRoots` | 在 MXC 进程层也遵守 | 比 stock Windows 子进程更符合 DSH 策略；若要 stock 行为可改为忽略。 |
| D5 | temp 语义 | 接受 PSEC 每轮容器 temp | 无法复刻 stock per-session temp/`TEMP` 重写；依赖跨调用 temp 或直接用 `%LOCALAPPDATA%` 的工具需验证。 |
| D6 | 严格读模式/deny 列表 | 首版不做全局严格模式，保留显式 `deniedPaths` 扩展点 | 可作为后续 Config；不要把基线例外照搬成 deny。 |
| D7 | `describe()` | 保持 `undefined` | 需 DSH 上游扩展 `SandboxRunner` 才能报告 MXC 身份；不影响 confinement 本身。 |
| D8 | 工作区/额外根为卷根 | fail closed；不要静默降级 | 需要 `readwritePaths` 卷根不级联的限制；首版可检测并明确报错。 |

已确定、不作为待决项：仅支持 Windows + BaseContainer T1；不支持 T2/T3/DACL；不支持 ProcessContainer 之外的 backend；失败必须 fail closed；UI 必须允许 Win32k；`enforcement` 在存在上述例外时只能如实报告 `partial`。

## 9. 实现与验证清单

已完成（本轮）：

- [x] 安装并精确锁定 `@microsoft/mxc-sdk@1.2.0`，记录 lockfile/可选 NVX runtime 状态。
- [x] 核对本地 MXC v1.2.0 的类型、schema、probe、OS 支持、UI、网络与文件系统文档。
- [x] 主机探测：`getPlatformSupport` / `getAvailableBackends` / `probe` 均确认 `base-container` 且无 DACL 需求。
- [x] 直接 MXC 实测：UI 开关、只读/可写卷根、deniedPaths、ALL_APPLICATION_PACKAGES ACL、环境/temp/LOCALAPPDATA、loopback 网络、继承 stdio、拒绝文本/退出码。
- [x] 本文档与 README/ARCHITECTURE 更新；provider/runner 仍保持 fail closed。

待实现与验证：

- [ ] 实现 T1-only 校验模块（provider/runner 共享）与单测：覆盖 unsupported platform、缺少 `processcontainer`、tier 非 base-container、probe error、`needsDaclAugmentation`、缺少 deny/enumerate/hostLoopback 能力。
- [ ] 实现 Windows argv → 命令行序列化与测试（空格、引号、反斜杠、空参数、Unicode、长参数）。
- [ ] 实现策略规范化与映射：ambient read 根、workspace、额外根、deniedPaths、卷根拒绝、cwd 覆盖、路径校验。
- [ ] 实现 provider：runner 参数编码、`enforcement`/`denialSignatures`/`runnerFailureRules`、错误分类；确认不回退。
- [ ] 实现 runner：动态导入、T1 双检、请求 probe、继承 stdio、信号/终止、退出码、清理、warning 隔离。
- [ ] DSH 临时 profile 端到端测试：`read-only` 写拒绝/读允许、`workspace-write` 在 workspace 内外写、额外根、temp/%LOCALAPPDATA% 行为、PowerShell/Node/cmd、拒绝分类、runner failure 分类。
- [ ] 可靠性测试：启动失败后的清理、超时、取消/强杀、runner 被杀后的进程树/容器清理、并发调用、崩溃残留。
- [ ] 安全回归：`ALL_APPLICATION_PACKAGES` 可写路径、容器 temp、卷根行为、`deniedPaths` 覆盖、符号链接/junction/UNC/长路径。
- [ ] 真实 DSH UI 显示与 `describe()`/enforcement 的呈现验证；日常 profile 暂不启用，继续使用临时 profile。
- [ ] MXC SDK 升级时重跑主机探测与全部矩阵，确认只读卷根级联、容器 temp、UI 等行为未变。

## 10. 参考

DSH（本机安装 0.3.0-rc.3）：

- `D:\DevelopmentTool\nodejs\node_modules\@deepseek-ai\dsh\docs\subsystems\sandbox.md`
- `D:\DevelopmentTool\nodejs\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-sandbox\src\index.ts`
- `D:\DevelopmentTool\nodejs\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-sandbox-local\lib\index.js`
- `D:\DevelopmentTool\nodejs\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-pwsh-sandbox\src\index.ts`、`helpers.ts`
- `D:\DevelopmentTool\nodejs\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-sandbox-windows-acl\lib\runner.js`

MXC（本地 checkout v1.2.0 / commit `d666552e`）：

- `D:\Project\sandbox\mxc\docs\schema.md`
- `D:\Project\sandbox\mxc\docs\backends\process-container\filesystem.md`
- `D:\Project\sandbox\mxc\docs\backends\process-container\os-version-support.md`
- `D:\Project\sandbox\mxc\docs\backends\process-container\networking.md`
- `D:\Project\sandbox\mxc\docs\backends\process-container\UIPolicy_Schema.md`
- `D:\Project\sandbox\mxc\docs\backends\process-container\common-filesystem-baseline.json`
- `D:\Project\sandbox\mxc\docs\troubleshooting.md`
- `D:\Project\sandbox\mxc\docs\learning-mode.md`
- `D:\Project\sandbox\mxc\docs\containment-policy\1.0.0\policy.md`
- `D:\Project\sandbox\mxc\docs\development\plans\backend-support-probe-api.md`
- `D:\Project\sandbox\mxc\tests\regression_tests\test_cases\Invoke-Issue1109-BaseContainerVolumeRoot.ps1`

官方链接：

- MXC: <https://github.com/microsoft/mxc>、<https://learn.microsoft.com/windows/apps/develop/mxc/>
- Node SDK: <https://www.npmjs.com/package/@microsoft/mxc-sdk>
