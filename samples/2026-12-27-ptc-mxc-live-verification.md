# PTC 模式 MXC 沙箱实机验证记录（2026-12-27）

> 快照：本文是一次性实机验证的留档，数字与观测值绑定当时环境（DSH `0.4.0-rc.1`、Node `v26.15.0`、PowerShell 7、插件 `0.1.3` / `@microsoft/mxc-sdk@1.3.0`、Windows 11）。换机器、换版本或换 profile 后需重跑；结论性限制以 [LIMITATIONS.md](../docs/LIMITATIONS.md) 为准，自动化覆盖见 [TESTING.md](../docs/TESTING.md)。
>
> 脱敏：本文不含本机绝对路径与用户名；本机路径一律以 `<workspace>`（会话工作区）、`<profile>`（live profile）、`<npx 缓存>`、`<node>`、`<DSH 宿主>`、`%USERPROFILE%` 等占位表示；容器身份 GUID 以 `<guid-A>` / `<guid-B>` / `<guid-C>` 占位。
>
> 位置：本文位于仓库根的 `samples/`，与随包发布的项目文档分开存放；`samples/` 不在 `package.json` 的 `files` 中，因此不进入发布包。
>
> 前一轮：DSH `0.3.0-rc.5` 的实机记录见 [2026-12-26-ptc-mxc-live-verification.md](2026-12-26-ptc-mxc-live-verification.md)。

## 1. 目标与范围

- 目标：在真实 DSH PTC 会话中验证本插件在 MXC 沙箱内的实际行为；本轮运行环境为 DSH `0.4.0-rc.1`（npx 安装布局，profile `web`）。
- 覆盖：沙箱生效性与边界、子进程继承、PTC 控制通道与大消息、契约常量与环境重写、安装一致性；并用一次经批准的 `danger-full-access` 执行完成沙盒外对照（进程祖先链、越界写、宿主进程枚举、嵌套 MXC 正对照、权限升级语义）。
- 不覆盖：冷启动 `dsh code run`（未执行，见第 6 节）；打包版 embedded 启动（本轮为 node-script 形状）；`additionalWritableRoots` 的插件侧授权路径（本会话策略未授予额外可写根，见 3.1 A2 与第 4 节）。
- 执行方式：在当前会话内用 `run_code` 逐条执行；沙盒内用例在 `workspace-write` 下运行。需要沙盒外取证的项通过一次 `run_code` 的 `sandbox_permissions: danger-full-access`（审批通过）在临时无沙盒 worker 中执行，会话策略本身不变。辅助断言经 `tools.pwsh`、`tools.write`、`tools.job_list`、`tools.job_kill` 绑定发起。
- 与自动化中间层用例（[ptc-worker.test.mjs](../test/ptc-worker.test.mjs)）互补：本文不是自动化夹具，而是当前会话的真实宿主链。

## 2. 环境与被测对象

| 项 | 值 |
| --- | --- |
| 插件 | `0.1.3`，`@microsoft/mxc-sdk@1.3.0`（精确锁定） |
| 实际生效代码 | profile 以 `file:` 依赖指向 `<workspace>/dist/local-dsh-sandbox-mxc-0.1.3.tgz`；`<profile>/node_modules/@local/dsh-sandbox-mxc` 的 30 个文件（22 个代码/资源 + 8 个文档）与仓库逐字节一致 |
| DSH / Node / PowerShell | `0.4.0-rc.1`（npx，profile `web`）/ `v26.15.0` / PowerShell 7 |
| 权限模式 | `workspace-write`（审批 ask）；本会话 `additionalWritableRoots` 为空；E 组为一次获批的 `danger-full-access` |
| PTC worker 命令行 | `<node> --max-old-space-size=512 --experimental-vm-modules <npx 缓存>/node_modules/@deepseek-ai/dsh-ptc-runtime-node/lib/process.js 134217728` |
| worker `process.argv` | `[<node>, <npx 缓存>/node_modules/@deepseek-ai/dsh-ptc-runtime-node/lib/process.js, 134217728]`（Node 选项不进 argv） |
| worker 包版本 | `0.4.0-rc.1`（与 DSH 安装版本相同） |
| 安装布局 | npx：DSH 包与 `dsh-ptc-runtime-node` 提升到同一 `<npx 缓存>/node_modules/@deepseek-ai/` 下；本轮未使用 npm 全局的 `0.3.0-rc.5` |
| 会话形态 | 持久 PTC 环境：worker 进程跨 `run_code` 调用保持不变，顶层绑定跨调用可读；用例不是模拟 fd 7 |

## 3. 用例与结果

### 3.1 A 组：沙箱生效性

| 编号 | 用例 | 方法 | 结果 |
| --- | --- | --- | --- |
| A1 | 进程祖先链 | 在 E 组无沙盒执行中用 WMI 回溯保留的受限 PTC worker 与临时无沙盒 worker | 受限 worker：`<DSH 宿主> → dsh-subprocess-local/lib/runner.js → <profile>/node_modules/@local/dsh-sandbox-mxc/runner.js --policy <workspace-write payload> → src/control-bridge.js → dsh-ptc-runtime-node/lib/process.js`；临时无沙盒 worker：`<DSH 宿主> → dsh-subprocess-local/lib/runner.js → process.js`，无插件 runner 与 control-bridge。详见 E1。 |
| A2 | 直接 `node:fs` 写边界（worker 与子进程） | worker 自身 14 个目标、子进程 8 个目标 | 沙盒内 worker 仅 workspace 与容器 temp 可写；工作区父目录、系统盘与非系统盘卷根、`%USERPROFILE%` 根、宿主 Temp、`%USERPROFILE%\.m2`、`.gradle`、`.android`、npm cache、npm 前缀与 `node_modules` 均 `EPERM`；`%USERPROFILE%\.npm` 不存在（`ENOENT`）。子进程 8 个目标的结果与 worker 一致。本会话未授予额外可写根；候选额外根在沙盒内也全部 `EPERM`；沙盒外对照见 E2。 |
| A3 | 读边界 | 读工作区外文件 | 允许：DSH 安装源码与 manifest、全局安装的 `0.3.0-rc.5` 的 `package.json`、`%WINDIR%\win.ini`、profile 的 `package.json`、宿主 Temp 目录列举。 |
| A4 | stdio 管道 | worker 内 `child_process` 的 pipe / ignore / inherit；pwsh 内管道、`2>&1`、Node/cmd 子进程管道 | 全部可用；inherit 的子进程 stdout/stderr 作为程序文本出现；子进程退出码（含 `7`）与 pwsh 失败命令退出码（`3`）正确传回。 |
| A5 | 进程枚举 | 沙盒内 `Get-CimInstance Win32_Process`、`Get-Process -Id`、`wmic`、`.NET GetProcesses()`；沙盒外 WMI 见 E4 | 沙盒内：CIM 报无法访问 CIM 资源，`wmic` 不存在，`Get-Process -Id $PID` 返回 pwsh 自身，`.NET` 仅见 `Idle`/`pwsh`/`conhost`；宿主进程不可见。 |

### 3.2 B 组：子进程与嵌套

| 编号 | 用例 | 方法 | 结果 |
| --- | --- | --- | --- |
| B1 | 子进程启动 | `spawnSync` 的 pipe / ignore / inherit | 均成功；pipe 输出可回收；退出码正确（含 `7`）。 |
| B2 | 沙箱继承 | 子进程写 A2 目标中的 8 个 | 与 worker 一致：workspace、容器 temp 成功；工作区父目录、卷根、`%USERPROFILE%` 根、宿主 Temp、`.m2` 均 `EPERM`。 |
| B3 | 嵌套 MXC | 沙盒内用已安装插件的 runner CLI 再启动一次容器；沙盒外同命令正对照见 E3 | 沙盒内：退出码 `127`，stderr 为 `mxc-runner: backend_error: failed to create the process security environment: CreateProcessSecurityEnvironment failed (HRESULT = 0x800706D9)`，目标文件未创建。 |
| B4 | 进程树终止 | pwsh 后台 job → node parent → node child → node grandchild，三级心跳文件；`job_kill` 后 +1.5s 与 +3s 复查 | kill 前三级心跳均推进；kill 后停止；job 状态 `killed`；无探针残留。 |

### 3.3 C 组：PTC 通道

| 编号 | 用例 | 方法 | 结果 |
| --- | --- | --- | --- |
| C1 | 控制通道 | `fstat` fd 0–10；核对 worker 环境块 | fd 0 为字符设备（mode `20666`），fd 1/2/7 为管道型（mode `10000`），fd 3–6 与 8–10 为 `EBADF`；worker 的 JS `process.env` 为空，OS 环境块不含 `LOCALAPPDATA` 与 `DSH_SUBPROCESS_CONTROL`。 |
| C2 | 大消息 | program→host 写 1 MiB、8 MiB；再用 8 MiB 更新，校验返回的 `before`/`after` 与落盘 sha256 | 1 MiB 创建 35ms；8 MiB 创建 167ms；8 MiB 更新 274ms。落盘与返回的 `before`/`after` 各 8,388,608 字节的 sha256 全部一致。 |
| C3 | 日志、异常与诊断 | 子进程写继承的 stdout/stderr；扫描成功/失败 pwsh 的 `mxc-*` 前缀；`tools.job_list()` 调用形态 | 子进程输出作为程序文本出现；stdout 与 stderr 均无 `mxc-runner:`、`mxc-control-bridge:`、`mxc-control-proxy:` 诊断；`job_list()` 无参抛 `ToolCallError: binding arguments must be lossless JSON`，`job_list({})` 正常返回。 |
| C4 | 超时与取消 | `tools.pwsh` 带 `timeoutMs` 到期；`job_kill` | 600ms 超时后约 610ms 返回 `kind: promoted` 与 jobId；`job_kill` 后状态 `killed`。 |
| C5 | 空闲异步错误 | 程序结束后由定时器抛错，观察下次求值；附加定时器写标记文件探针 | 下次求值未出现 `[background async error]`；但定时器确实执行（标记文件在 +413ms 写出）。原因见第 4 节。 |

### 3.4 D 组：契约与环境

| 编号 | 用例 | 方法 | 结果 |
| --- | --- | --- | --- |
| D1 | 契约常量 | 读 DSH 安装源码与测试夹具比对 | `PROGRAM_PROTOCOL_VERSION = 6` 与夹具 `PTC_PROTOCOL_VERSION = 6` 一致；`maxMessageBytes` 默认 `134217728` 与夹具 `PTC_DEFAULT_MAX_MESSAGE_BYTES` 及实测 `argv[2]` 一致；worker 包版本 `0.4.0-rc.1` 与 DSH 安装版本一致；`execArgv` 含 `--max-old-space-size=512`（配置默认 512）与 `--experimental-vm-modules`；`STARTUP_ENVIRONMENT_NAMES`（`PATH`、`PATHEXT`、`SYSTEMROOT`、`WINDIR`、`TEMP`、`TMP`）与 worker OS 环境块大小写不敏感一致（另有 `=D:`）。 |
| D2 | 环境重写 | worker OS 环境块与 pwsh 侧 `Get-ChildItem Env:` 对比 | worker：OS 环境块为白名单 6 项 + `=D:`；TEMP/TMP 为 `%USERPROFILE%\AppData\Local\Packages\sandbox.{<guid-A>}\AC\Temp`；`LOCALAPPDATA`、`DSH_SUBPROCESS_CONTROL` 已删除。pwsh：87 项环境变量，TEMP/TMP/LOCALAPPDATA 重写为自身容器身份（TEMP 与 LOCALAPPDATA 同 GUID）；worker 为 `<guid-A>`、两次 pwsh 为 `<guid-B>` 与 `<guid-C>`，三者互不相同。 |
| D3 | 冷启动 / embedded | — | 未执行 / 未覆盖（见第 6 节）。 |

### 3.5 S 组：安装一致性

| 编号 | 用例 | 方法 | 结果 |
| --- | --- | --- | --- |
| S1 | 生效代码与仓库一致性 | 比较 `<profile>/node_modules/@local/dsh-sandbox-mxc` 与 `<workspace>` | 安装包 30 个文件（22 个代码/资源 + 8 个文档）与仓库逐字节一致，无缺失。 |

### 3.6 E 组：沙盒外对照（单次获批的 `danger-full-access`）

本组通过一次 `run_code` 的 `sandbox_permissions: danger-full-access`（审批通过）执行。在 DSH `0.4.0-rc.1` 下，该次执行使用无 state owner 的临时无沙盒 worker：原保留的受限 worker 未被替换，并在该次执行结束后继续复用。它同时是 A1 的取证来源。

| 编号 | 用例 | 方法 | 结果 |
| --- | --- | --- | --- |
| E1 | 升级语义与 worker 生命周期 | 观察运行中的 PTC worker、祖先链与保留环境 | 临时无沙盒 worker 的祖先链无插件 runner 与 control-bridge（见 A1）；执行期间原受限 worker 仍在运行；执行结束后下一轮未升级的 `run_code` 回到原 worker（进程与顶层绑定都保留），普通 shell 重新处于 MXC（容器身份变化、越界写 `EPERM`）。 |
| E2 | 无沙盒写边界 | 用与 A2 相同的目标直接写（无沙盒临时 worker） | workspace、工作区父目录、非系统盘卷根、`%USERPROFILE%` 根、宿主 Temp、`.m2`、`.gradle`、`.android`、npm cache、npm 前缀与 `node_modules` 均成功并立即删除；系统盘（`C:`）卷根仍 `EPERM`（无沙盒时同样如此，属宿主 ACL，不是沙盒拒绝）；`.npm` 仍 `ENOENT`。 |
| E3 | 嵌套 MXC 正对照 | 用插件 runner CLI 在无沙盒进程中启动 workspace-write 容器，目标写 workspace 内 marker | 退出码 `0`，748ms，stdout `NESTED-OK`，marker 内容 `NESTED`；与 B3 的沙盒内 fail-closed 结果对照。 |
| E4 | 宿主进程枚举 | 无沙盒执行中的 WMI | `Win32_Process` 可见 342 个进程与 `explorer.exe`；与 A5 的容器内视图对照。 |
| E5 | 升级内嵌套调用的沙盒归属 | 在不额外声明升权的 `tools.pwsh` 中检查 TEMP 与越界写 | 嵌套 shell 继承该次程序的升级：TEMP/LOCALAPPDATA 为宿主路径，越界写入成功；普通未升级执行中的 shell 不受影响（E1）。 |
| E6 | 升级程序的 worker 环境 | 读取无沙盒 worker 的 OS 环境块 | 仍只有启动白名单 6 项 + `=D:`，JS `process.env` 为空；TEMP/TMP 为宿主 Temp（`%USERPROFILE%\AppData\Local\Temp`），不是容器路径。说明容器 TEMP 改写来自 confinement。 |

## 4. 运行时事实与纠正的判断

| 观察 / 初始判断 | 结论 |
| --- | --- |
| C5：空闲异步错误未在下次求值出现，疑似定时器回调未执行（2026-12-26 记录未定位） | 定时器**确实执行**（+413ms 写出标记文件）。错误由 `scoped-repl` evaluator 的 Node `domain` 捕获后进入 `reportError`；求值结束后 `active.active` 为 false，被 `process.ts` 的 `reportError` 回调丢弃，因此不会进入 `pendingAsyncErrors` 记录路径（`dsh-ptc-runtime-node/src/evaluator/scoped-repl-evaluator.ts` 与 `src/process.ts`）。这是 DSH 运行时行为，不是插件问题。 |
| 系统盘卷根的 `EPERM` 是沙盒拒绝 | 无沙盒对照下仍 `EPERM`，属宿主 ACL；其余 A2 目标在无沙盒时可写，证明沙盒内对应的拒绝来自 confinement。 |
| 一次 `run_code` 升级只影响程序进程本身 | 本轮 DSH `0.4.0-rc.1` 实测：升级覆盖该次程序及其嵌套工具调用（未单独声明升权的 `tools.pwsh` 也跑到沙盒外）；但仅限该次执行，原受限 worker、保留状态与后续未升级调用不受影响。 |
| 本轮应复现 2026-12-26 的 5 个额外可写根 | 本会话 `additionalWritableRoots` 为空，5 个候选根在沙盒内全部 `EPERM`；无沙盒时可写（系统盘卷根除外）。要复验授权路径需要带额外可写根的会话。 |
| 沙盒内进程枚举完全不可用 | 本轮 `Get-Process -Id $PID` 能返回 pwsh 自身，`.NET GetProcesses()` 可见容器本地 `Idle`/`pwsh`/`conhost`；CIM 仍失败、`wmic` 缺失、宿主进程仍不可见。与 2026-12-26 记录有差异。 |
| pwsh 环境变量数量沿用 2026-12-26 的 64 项 | 本轮为 87 项（版本/会话环境差异）；TEMP/TMP/LOCALAPPDATA 的容器重写与每进程独立 GUID 的行为不变。 |
| 每次 `run_code` 输出末尾的 sandbox 提示 | 仍附带 `File sandbox enforcement is partial on this host.`；越界探测结果一致。 |

## 5. 产物与清理

- 本次验证未修改仓库源码；本文是唯一新增文件。
- 工作区内的探针目录与临时文件已删除；E 组在沙盒外创建的临时探针文件（各目标目录）也已立即删除。
- 无运行中的后台 job；未留下探针文件。
- 未修改 live profile、全局安装或运行中实例的配置；唯一一次全权限执行使用临时 worker，结束后回到原受限 worker 与 `workspace-write` 策略。

## 6. 未完成与后续

- 冷启动 `dsh code run` 端到端：未执行。会新开 DSH 进程并可能影响正在运行的会话，需要显式授权后再做；本文的宿主侧证据来自运行中的会话。
- 打包版 embedded 启动：未覆盖（本轮为 node-script 形状）。
- `additionalWritableRoots`：本会话未授予额外可写根，未复验插件的进程层授权；无沙盒对照证明候选目录在 OS 上可写（系统盘卷根除外），后续应在带额外可写根的会话中复验。
- 空闲异步错误（C5）：已定位为 DSH 运行时的 domain/reportError 行为；若 DSH 后续版本改变该行为需重验。
- 自动化测试与覆盖率记录不在本文范围，见 [TESTING.md](../docs/TESTING.md)。
