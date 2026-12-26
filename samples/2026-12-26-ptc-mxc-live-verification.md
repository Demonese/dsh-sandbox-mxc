# PTC 模式 MXC 沙箱实机验证记录（2026-12-26）

> 快照：本文是一次性实机验证的留档，数字与观测值绑定当时环境（DSH `0.3.0-rc.5`、Node `v26.15.0`、PowerShell `7.6.11`、插件 `0.1.3` / `@microsoft/mxc-sdk@1.3.0`、Windows 11）。换机器、换版本或换 profile 后需重跑；结论性限制以 [LIMITATIONS.md](../docs/LIMITATIONS.md) 为准，自动化覆盖见 [TESTING.md](../docs/TESTING.md)。
>
> 脱敏：本文不含本机绝对路径与用户名，本机路径一律以 `<workspace>`、`<DSH 安装>`、`<profile>`、`<node>`、`%USERPROFILE%` 等占位表示；容器身份 GUID 以 `<guid-A>` / `<guid-B>` 占位。
>
> 位置：本文位于仓库根的 `samples/`，与随包发布的项目文档分开存放；`samples/` 不在 `package.json` 的 `files` 中，因此不进入发布包。

## 1. 目标与范围

- 目标：在真实 DSH PTC 会话中验证本插件在 MXC 沙箱内的实际行为（不是模拟 fd 7，也不是测试侧宿主协议）。
- 覆盖：沙箱生效性与边界、子进程继承、PTC 控制通道与大消息、契约常量与宿主启动链。
- 不覆盖：冷启动 `dsh code run`（未执行，见第 6 节）；打包版 embedded 启动（本次会话为 node-script 形状）。
- 执行方式：在 PTC 会话内用 `run_code` 逐条执行；沙箱内用例在 `workspace-write` 下运行；需要沙箱外取证的项（进程祖先链、嵌套 MXC 对照、`SystemDrive` A/B）临时以 `danger-full-access` 交叉取证。
- 与自动化中间层用例（[ptc-worker.test.mjs](../test/ptc-worker.test.mjs)）互补：本文覆盖真实宿主链与沙箱内行为。

## 2. 环境与被测对象

| 项 | 值 |
| --- | --- |
| 插件 | `0.1.3`，`@microsoft/mxc-sdk@1.3.0`（精确锁定） |
| 实际生效代码 | profile 以 `file:` 依赖指向 `dist/local-dsh-sandbox-mxc-0.1.3.tgz`；与仓库源码哈希比对：`src/policy.js`、`src/runner-request.js`、`src/control-bridge.js`、`src/local-app-data.js` 一致，`src/provider.js`、`src/subprocess-control.js`、`runner.js` 不同但 diff 仅注释，行为等价 |
| DSH / Node / PowerShell | `0.3.0-rc.5` / `v26.15.0` / `7.6.11` |
| 权限模式 | `workspace-write`；`additionalWritableRoots` 为 `%USERPROFILE%\.m2`、`%USERPROFILE%\.gradle`、`%USERPROFILE%\.android`、npm cache 根、npm devdir 根 |
| PTC worker 命令行 | `<node> --max-old-space-size=512 --experimental-vm-modules <DSH 安装>/node_modules/@deepseek-ai/dsh-ptc-runtime-node/lib/process.js 134217728` |
| worker `process.argv` | `[<node>, lib/process.js, 134217728]`（Node 选项不进 argv） |

## 3. 用例与结果

### 3.1 A 组：沙箱生效性

| 编号 | 用例 | 方法 | 结果 |
| --- | --- | --- | --- |
| A1 | 进程祖先链 | 沙箱外用 WMI 逐级回溯（沙箱内不可枚举，见 A5） | `<DSH 宿主> → dsh-subprocess-local/lib/runner.js → <profile>/node_modules/@local/dsh-sandbox-mxc/runner.js --policy <base64url> → src/control-bridge.js -- <target argv> → PTC worker`；`danger-full-access` 下链条中没有 `runner.js` 与 `control-bridge.js`（`confine()` 被跳过） |
| A2 | 直接 `node:fs` 写边界 | worker 自身 12 个目标、子进程 7 个目标 | 工作区内成功；仓库父目录、卷根、用户 temp、`%USERPROFILE%` 根均 `EPERM`；5 个额外可写根全部成功；额外可写根的非授权父目录 `EPERM`；`%USERPROFILE%\.npm` 为 `ENOENT`（目录不存在，非权限信号）。结论：授权按路径精确生效 |
| A3 | 读边界 | 读工作区外文件 | 允许（DSH 安装源码、仓库外 `package.json` 等） |
| A4 | stdio 管道 | worker 内 `child_process` 管道；pwsh 内管道、`2>&1`、Node 子进程管道 | 全部可用；工具文档中受限模式管道捕获 EPERM 的说明在本配置下未复现 |
| A5 | 进程枚举 | `Get-CimInstance Win32_Process`、`Get-Process -Id`、`wmic` | 全部不可用：CIM 报无法从客户端中访问 CIM 资源，`Get-Process` 无结果，`wmic` 不存在 |

### 3.2 B 组：子进程继承

| 编号 | 用例 | 方法 | 结果 |
| --- | --- | --- | --- |
| B1 | 子进程启动 | `spawnSync`（pipe / ignore / inherit） | 均成功，退出码与输出可回收 |
| B2 | 沙箱继承 | 子进程写 A2 的同一组目标 | 与 worker 自身一致：越界 `EPERM`，额外可写根可写 |
| B3 | 嵌套 MXC | 用已安装插件的 runner CLI 在沙箱内再启动一次容器 | 失败且 fail closed：退出码 `127`，stderr 为 `mxc-runner: backend_error: failed to create the process security environment: CreateProcessSecurityEnvironment failed (HRESULT = 0x800706D9)`，目标文件未创建；沙箱外同一调用成功（stdout `NESTED-OK`）。符合 runner 失败契约 |
| B4 | 进程树终止 | pwsh 后台 job → 子进程 → 孙进程，两级心跳文件；`job_kill` 后在 +3s 与 +8s 复查 | kill 前两级心跳均推进；kill 后约 1 秒内全部停止，+3s 与 +8s 无更新，job 未写出结束标记。结论：整棵进程树终止，无孤儿 |

### 3.3 C 组：PTC 通道

| 编号 | 用例 | 方法 | 结果 |
| --- | --- | --- | --- |
| C1 | 控制通道 | `fstat` fd 0–10；核对 DSH 运行时源码 | fd 0 为字符设备，fd 1/2 与 fd 7 为管道型（mode `10000`），fd 3–6 与 8–10 为 `EBADF`；`DSH_SUBPROCESS_CONTROL=pipe` 由 `openInheritedControlChannel` 读取后删除；桥在容器内为真正目标新建 fd 7 |
| C2 | 大消息 | program→host：`tools.write` 1 MiB 与 8 MiB 后校验落盘 sha256；host→program：`tools.write` 更新回传的 `before` 与 `after` 校验 sha256 | 1 MiB（47 ms）与 8 MiB（311 ms）写入与落盘 sha 一致；8 MiB 更新回传 `before` 与 `after` 各 8,388,608 字节且双向 sha 一致（505 ms）。工具层上限（非 RPC 限制）：`read` 每次约 199 行 / 约 50 KiB、`limit` 上限 2000、单行截断到 2034 字符；`pwsh` stdout 截断到 64000 字符并附 `spillPath` |
| C3 | 日志与异常 | 子进程写继承的 stdout 与 stderr；扫描失败与成功 pwsh 运行的 `mxc-*` 前缀；`tools.job_list()` 调用形态 | 子进程输出作为程序文本出现（运行时 `captureStreamWrites`），控制通道不受影响；stdout 与 stderr 中无 `mxc-runner:`、`mxc-control-bridge:`、`mxc-control-proxy:` 诊断；`job_list()` 必须传 `{}`，无参会抛 `ToolCallError: binding arguments must be lossless JSON` |
| C4 | 超时与取消 | `pwsh` 带 `timeoutMs` 到期；`job_kill` | 到期返回 `kind: promoted` 与 jobId，可 `job_kill` 取消 |
| C5 | 空闲异步错误 | 程序结束后 80 ms 抛出异步错误，观察下次求值 | 未观察到 `[background async error]` 行；worker 存活、RPC 正常。运行时接线存在（挂 `unhandledRejection` 与 `uncaughtException`，下次求值把 `pendingAsyncErrors` 推入 logs），推测定时器回调未执行或已结束求值非 reusable 被丢弃，未进一步定位 |

### 3.4 D 组：契约与宿主链

| 编号 | 用例 | 方法 | 结果 |
| --- | --- | --- | --- |
| D1 | 合同常量 | 读 DSH 安装源码与测试夹具比对 | `PROGRAM_PROTOCOL_VERSION = 6` 与夹具 `PTC_PROTOCOL_VERSION = 6` 一致；`maxMessageBytes` 默认 `134217728` 与夹具 `PTC_DEFAULT_MAX_MESSAGE_BYTES` 与实测 `argv[2]` 三者一致；`STARTUP_ENVIRONMENT_NAMES`（`PATH`、`PATHEXT`、`SYSTEMROOT`、`WINDIR`、`TEMP`、`TMP`）与 worker 真实环境块完全一致 |
| D2 | 环境重写 | `process.report.getReport().environmentVariables`（读 C++ 环境存储，不受 JS 侧替换影响）对比 pwsh 侧 `Get-ChildItem Env:` | worker 真实环境块为 `=D:`（每盘 cwd）、`Path`、`PATHEXT`、`SystemRoot`、`TEMP`、`TMP`、`windir`，其中 `TEMP` 与 `TMP` 为容器路径 `%USERPROFILE%\AppData\Local\Packages\sandbox.{<guid-A>}\AC\Temp`；`LOCALAPPDATA` 与 `DSH_SUBPROCESS_CONTROL` 已被运行时删除。pwsh 侧为完整宿主 env（64 键），`TEMP`、`TMP`、`LOCALAPPDATA` 被重写为另一容器身份 `sandbox.{<guid-B>}`，即每个受限进程有独立容器身份。容器为容器内子进程注入基线 env `PATH`、`SYSTEMROOT`、`TEMP`、`WINDIR` |
| D3 | 冷启动 `dsh code run` | 未执行 | 见第 6 节 |

### 3.5 观测到的运行时事实

- 程序内 `process.env` 被 `clearProgramEnvironment` 整体替换为空对象（先 `Reflect.deleteProperty` 删除非白名单键，再 `state.env = Object.create(null)`），因此 `Object.keys(process.env).length` 为 0，`os.tmpdir()` 退化为 `undefined\temp`；插件对 `TEMP`、`TMP`、`LOCALAPPDATA` 的重写在 worker 内不可观察，但对容器创建与子进程可见。
- `NODE_OPTIONS` 与 `DSH_PTC_RUNTIME_NODE` 只在 embedded（打包）启动下由宿主注入；本次为 node-script 形状，它们的缺席不是问题。
- 会话提示中额外授权仅对文件工具生效的说法与实测不符：插件在进程层授予 `additionalWritableRoots`（见 [policy.js](../src/policy.js) 的 `readwritePaths`），与 [LIMITATIONS.md](../docs/LIMITATIONS.md) 第 2 节差异表一致。
- 每次 `run_code` 输出末尾附带 `File sandbox enforcement is partial on this host.`；越界探测结果一致且严格，未发现漏网路径。
- PowerShell 在环境缺 `SystemDrive` 时会在当前工作目录创建字面量 `%SystemDrive%\ProgramData\Microsoft\Windows\Caches`；A/B 验证显示 runner 有无 `SystemDrive` 均不产生，仅 pwsh 产生，因此与插件和 MXC 无关。本会话 pwsh 工具 env 含 `SystemDrive`，正常路径不产生。

## 4. 过程中纠正的判断

| 初始判断 | 纠正 |
| --- | --- |
| worker 是 embedded 打包启动（argv 无堆参数） | `process.argv` 不含 Node 选项；命令行含 `--max-old-space-size=512` 与 `--experimental-vm-modules`，是 node-script 形状，与夹具 `buildPtcWorkerArgv()` 一致 |
| worker 环境缺 `LOCALAPPDATA` 与 `NODE_OPTIONS` 是插件丢的 | 由 DSH 运行时 `clearProgramEnvironment` 删除（真实删除 OS 环境块）；`NODE_OPTIONS` 仅 embedded 模式注入 |
| 沙箱漏放了 5 个额外目录 | 插件按设计在进程层透传 `additionalWritableRoots`；非授权父目录仍被拒 |
| MXC 或 PSEC 需要 `SystemDrive`，缺失时污染工作区 | A/B 证明是 PowerShell 自身行为，与插件和 MXC 无关 |
| 沙箱内管道捕获不可用 | worker 内与 pwsh 内均可用 |

## 5. 产物与清理

- 验证过程未修改仓库源码；本文档是唯一新增文件。
- 工作区内探针目录、临时大文件（1 MiB、8 MiB、多行约 1 MiB）与 `%SystemDrive%` 目录已删除。
- 5 个额外可写根下的 7 个探针文件已删除。
- 全部后台 job 状态为 `killed`；验证结束时 `git status --short` 无输出。

## 6. 未完成与后续

- 冷启动 `dsh code run` 端到端：未执行。`dsh` 的 bin 为 `lib/bin.js`，`code run` 的实现不在 DSH 包自身（相关命中均在 `node_modules`），且冷启动会新开 DSH 进程、可能影响正在运行的会话，需要显式授权后再做。本记录的宿主侧启动链证据来自运行中的会话（A1），不替代冷启动验收。
- 打包版 embedded 启动：本次会话为 node-script 形状，未覆盖。
- 空闲异步错误（C5）：未定位到确切原因。
- 若后续修改 `src/`，需重新 `npm run pack:dist` 并重装到 profile 才会生效；当前 tgz 与源码仅注释差异。
