# 测试与验证

当前版本为 `0.1.4`（`@microsoft/mxc-sdk@1.3.0`）。本文记录测试命令、自动化覆盖、结果基线、覆盖率、隔离 headless 端到端、超时/取消/清理实验，以及仍需手工核对的项目。第 3–6 节的结果与数字是特定环境下的验证记录（快照），不是环境无关的事实；换机器或换版本后需重跑。安全/语义限制与验证缺口见 [LIMITATIONS.md](LIMITATIONS.md)；实现与实测依据见 [ARCHITECTURE.md](ARCHITECTURE.md) 和 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。

## 1. 测试命令

```powershell
npm install
$env:DSH_INSTALL_DIR = '<DSH 安装目录>'
npm test
```

`npm test` 的实际脚本为 `node --test --test-concurrency=1 "test/*.test.mjs"`。测试使用 Node 内置的 `node:test` 与 `node:assert/strict`，不依赖第三方测试框架；`--test-concurrency=1` 让测试文件串行运行，避免并行 MXC 容器相互干扰。

覆盖率模式（`package.json` 没有单独的覆盖率脚本，在设置好 `DSH_INSTALL_DIR` 的同一 shell 中直接运行）：

```powershell
node --test --experimental-test-coverage --test-concurrency=1 "test/*.test.mjs"
```

runner 手动 CLI（调试用）：

```powershell
node runner.js --policy <base64url-json> -- <argv...>
```

`src/runner-cli.js` 严格解析该接口；无效 payload、缺少 `--` 分隔符或非法 argv 会以 `mxc-runner: ...` + 退出码 `127` 拒绝，且不启动工作负载。payload 形状见 [ARCHITECTURE.md](ARCHITECTURE.md) 与 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。

### DSH peer 解析规则

- 测试通过 `test/support/dsh-runtime.mjs` 解析 DSH 宿主提供的 peer 包：优先使用 `DSH_INSTALL_DIR` 指向的 `@deepseek-ai/dsh` 安装（读取其 `package.json` 核对包名）；未设置或无法解析时，回退到仓库 devDependencies 的 `@deepseek-ai/dsh-sandbox` 与 `@deepseek-ai/cordis`。回退时使用的 `@deepseek-ai/dsh-sandbox` 由仓库 lockfile 锁定为 `0.3.0-rc.4`（`package.json` 的声明范围为 `>=0.3.0-rc.1`）。
- 解析到的 peer 通过 Node ESM resolve hook 注入，使测试使用与宿主一致的 peer；如果 DSH 安装与仓库 devDependencies 都不可用，相关用例会以显式 skip 原因跳过。
- 真实 PTC worker 通过已安装 DSH 的 `@deepseek-ai/dsh-ptc-runtime-node/process` 导出解析（`test/support/ptc-worker-host.mjs`）；该解析方式同时支持 npm 的嵌套 `node_modules` 布局与 npx 把依赖提升到安装根 `node_modules` 的布局，单次运行只覆盖其中一种。解析到的 worker 包版本必须与 DSH 安装版本一致，否则用例以显式原因跳过。
- 已验证的 DSH 版本：`0.3.0-rc.3` 与 `0.3.0-rc.5` 于 2026-12-26 通过完整测试（MXC 沙箱外、独立 `DSH_HOME`）；2026-12-27 以当前 `scoped-repl` 夹具在 `0.3.0-rc.5`（npm 全局安装）与 `0.4.0-rc.1`（npx 安装布局）上各重跑完整测试，均为 138 pass / 0 fail / 0 skip。`0.3.0-rc.4` 作为无 `DSH_INSTALL_DIR` 时的回退 peer，覆盖 `provider`、`policy`、`provider-failure`；`0.3.0-rc.1` 与 `0.3.0-rc.2` 未运行。

### MXC 集成测试的跳过条件

真实 MXC 集成测试（`runner.test.mjs`、`runner-control.test.mjs`，以及 `provider.test.mjs` 中需要真实 MXC 的用例）在以下任一条件成立时跳过：

- 平台不是 `win32`；
- MXC SDK 无法加载，或 host 探测抛错；
- `getPlatformSupport()` 未报告 `isSupported === true`、`availableMethods` 不含 `processcontainer`、`isolationTier` 不是 `base-container`，或 10 项 `uiCapabilities` 未全部为 `true`；
- `getAvailableBackends()` 没有 `processcontainer` 条目，或任一 `processcontainer` 条目不是 `base-container` / 缺少 `ingressHostLoopbackAllow`。

host 检测位于 `test/support/wxc-host.mjs`。它不导入被测的 `src/base-container.js`，独立维护一份 10 项 UI 能力名称，避免校验逻辑出错时集成测试被误跳过。需要 DSH peer 的 `policy` / `provider` / `provider-failure` 用例在 peer 不可用或非 Windows 时同样显式跳过；`runner.test.mjs` 的 PowerShell 用例在找不到 `pwsh.exe` 时额外跳过。

`test/ptc-worker.test.mjs` 另在 DSH 安装无法解析（未设置 `DSH_INSTALL_DIR` 且无法解析 `@deepseek-ai/dsh`），或安装内无法定位 `dsh-ptc-runtime-node` 的 worker 入口（依次尝试 `./process` 导出、包 manifest 定位与嵌套 `lib/process.js` 布局）时显式跳过；解析到的 worker 包版本与 DSH 安装版本不一致时同样以显式原因跳过（解析会向祖先 `node_modules` 查找，可能命中其它 DSH 版本的 worker）。其中直连基线不需要 MXC。

注意：在 MXC 沙箱会话内运行不是跳过条件；真实 MXC 集成测试会尝试嵌套启动 MXC 并失败，见第 3 节。

## 2. 自动化测试覆盖

`npm test` 覆盖以下类别。真实 MXC 用例的跳过条件见第 1 节。

### 清单、行尾与语法

`test/manifest.test.mjs` 检查（本地文档链接解析并入现有的文档存在性测试）：

- manifest 声明（`license` 为 MIT 且与 `package-lock.json` 一致，未设置 `private`，`publishConfig.access` 为 `public`，`repository`/`homepage`/`bugs` 指向仓库）、bundle 平台、`engines`、peer/devDependencies 范围；
- `@microsoft/mxc-sdk` 精确锁定为 `1.3.0`，且 `package-lock.json` 与 manifest 一致；
- `cordis.patch.yml` 禁用内置 `sandbox` 行并插入 `sandbox-mxc`；
- 运行时、元数据、必需的文档（`README.md` 与 `docs/` 下各专题文档）与 `LICENSE`（MIT 正文）存在，`docs/`、`README.md`、`LICENSE` 列入打包清单，并检查 README 与 docs 的本地 Markdown 链接可解析；随包 x64 与 arm64 的 `wxc-exec.exe` 均存在，且各自 SHA-256 与精确锁定的 `@microsoft/mxc-sdk@1.3.0` 二进制一致；
- `locale/en.json`、`locale/zh.json` 元数据完整；
- `.gitattributes` 强制 LF；所有仓库文本文件使用 LF，所有 JavaScript 文件通过 `node --check`。

### 单元测试

- `errors` / `win32-command`：错误值归一化为单行、按确定性省略号限长；Windows 命令行序列化覆盖程序路径与参数含空格或引号、空参数、尾随反斜杠、引号前反斜杠、tab/CR/LF、Unicode 代理对、长度上限（按 UTF-16 code unit）、非法 argv/NUL、shell 元字符，且不隐式包 `cmd.exe`。
- `paths`：完全限定 Windows 路径、Win32 设备命名空间（保留扩展文件系统路径）、卷根识别、普通/扩展/混合大小写 UNC 与本地盘符区分、大小写不敏感比较和边界覆盖、去重（保留首个拼写）、现有目录 canonical 化（拒绝文件/缺失/相对路径，并解析 junction）、盘符枚举。
- `base-container`：host 支持的 T1 事实、所有 `processcontainer` 条目的 tier 与 loopback capability、10 项 UI 能力、warnings 不阻断、request probe 的每种拒绝（含 fallback、DACL 增强、缺失 API）、异常包装、单行错误，以及实际加载已安装 SDK 并核对所需 BaseContainer 导出。
- `wxc-exec`：x64/arm64 架构到随包 `wxc-exec.exe` 的路径映射与文件存在性；`ia32`、`arm` 等没有随包构建的架构被拒绝，且默认解析不会回退到 x64；探测与启动在解析架构后才触发，未知架构不会启动进程；同时覆盖配置环境编码、host/request probe 失败详情与当前架构的 host probe。
- `local-app-data`：Host `LOCALAPPDATA` 大小写不敏感读取、缺失/无效/非目录值忽略、用户目录兜底、`TEMP`/`TMP` 明确不作为 LocalAppData 来源。
- `runner-policy` / `runner-cli`：payload v1 schema 与 base64url 编解码、模式不变量、卷根写授权与 UNC 拒绝、JSON 大小上限（含编码后可解码但解码结果超限的输入）、未知字段忽略与重复项规范化（workspace 比较大小写不敏感）、可选 `hostLocalAppData` 校验；runner 参数严格解析、空调用方 token 保留、稀疏 argv 拒绝，以及包含 `--policy`/`--` 等 token 的调用方 argv 原样保留。
- `runner-request`：固定 containment/UI/网络、读写根映射、cwd 补齐（仅未被任何读写根覆盖时）、环境必需名称/空值/特殊字符、Host hint 与用户已知目录兜底且调用方优先、`TEMP`/`TMP` 不参与推导、UNC/设备 cwd、写根物理一致性校验、解析到 UNC 的目录符号链接 cwd 拒绝、控制 marker 下的 bridge 包装。

### provider 与 policy 映射

- `policy`：拒绝 `read-only` / `workspace-write` 之外的模式；`read-only` 的 ambient 只读根、忽略额外可写根、接受缺失或卷根 workspace 但不授予写；拒绝非绝对、UNC、解析到 UNC 的 workspace；`workspace-write` 映射 canonical workspace 与额外根；缺失/文件/相对/卷根/符号链接/junction 额外根由 DSH 校验拒绝。
- `provider`：注册为 `ctx.sandbox` 且 `await ctx.sandbox.describe() === undefined`；映射为 runner argv 与执行事实（`enforcement: partial`、denial 签名、runner failure 规则），并用 DSH 的 `classifyRunnerFailure` / `matchesSignature` 校验 127 与非零分类；每次 `confine()` 读取宿主 `LOCALAPPDATA`（环境变化与缺失值场景）；启动前拒绝不可强制执行策略、卷根写授权、缺失/相对/符号链接额外根、无效 argv 与已 abort 的调用；额外根在 `workspace-write` 授予、`read-only` 忽略；写入拒绝测试断言实际观察到 `EPERM`/`EACCES`；provider 包装的 argv 经 runner 真实执行，验证 `workspace-write` 写入成功与 `read-only` 写入被拒。

### 假 SDK 失败分类

- provider：host/backend/UI 预检失败报告为 `SANDBOX_UNAVAILABLE`，只缓存成功结果、失败后可重试并缓存后续成功；SDK 加载失败；并发冷启动合并为一次在途校验；共享失败后重试；在途校验期间单个调用方 abort 不取消共享校验；完整 wrapper 命令行长度在 host 校验前检查。
- runner：启动后的 `wait` 失败归为生命周期错误而非启动失败；正常 `wait` 后 `dispose` 抛错仍保留工作负载退出码；非法 `wait` 结果按生命周期错误（不静默退出 0）；fake `spawn` 拒绝、请求 probe 拒绝、probe UI 能力失败、SDK import 失败、不完整 SDK 均归入启动失败；空必填环境在 probe 前拒绝；PTC 最小环境在 provider 提供 Host `LOCALAPPDATA` hint 时可启动；模拟信号在 spawn 期间杀掉 fake 工作负载、kill 失败被吞掉且仍转发退出码；工作负载退出 127 不添加启动失败前缀；控制模式 fake spawn 拒绝时关闭继承的控制 socket。

### 控制通道：单元与真实 MXC 集成

- 单元测试：`subprocess-control`（marker 检测、bridge 脚本解析、默认 Node/bridge argv、非法输入拒绝）；`control-frames`（`MXC1` 魔数/类型/大端长度编码，跨 chunk 拆分与单 chunk 多帧，空 payload 与零长度帧，截断/非法帧 raw fallback，不支持类型与超长编码拒绝）；`control-proxy`（原始 stdout、帧化 stderr/控制与 DSH 输入转发后关闭控制 socket，缺少 bridge stdio 管道拒绝，wait 失败后释放控制 socket，双向背压与 drain，退出时强制 resume 防死锁，writer 错误停止工作负载，意外 pipe 失败，输出写入器抛错不逃逸）。
- 真实 MXC 集成（DSH 形状 overlapped fd 7）：target 先发控制帧、双向 ping/pong、96 KiB 双向大控制消息（sha256 校验）、128 KiB stdout 与 96 KiB stderr 无损转发、退出码 7/0 透传、PTC 最小环境 + Host `LOCALAPPDATA` hint、target 启动失败归为工作负载失败（不带 `mxc-runner:` 前缀）、缺少 fd 7 时在 MXC 启动前 fail closed、直接终止 runner 后 target 心跳停止且容器 temp/profile 清理。控制模式的 fake SDK 路径列在“假 SDK 失败分类”。

### 真实 DSH PTC worker（中间层）

`test/ptc-worker.test.mjs` 用本机 DSH 安装内的真实 PTC worker（通过 `@deepseek-ai/dsh-ptc-runtime-node/process` 导出解析）作为控制模式 target，宿主侧协议由 `test/support/ptc-worker-host.mjs` 实现（换行分隔 JSON 的 birpc、`ready` 协议版本 6、扁平 wire 值编解码）。它不启动 DSH 宿主进程，也不需要模型 key。

- 程序格式为 `scoped-repl`（DSH `0.4.0-rc.1` 移除其他执行模式、只接受该格式，DSH `0.3.0-rc.5` 也支持）；两版对格式的校验时机不同——`0.3.0-rc.5` 在首次 `run` 时按当时的格式创建 evaluator 并复用，之后载荷中的 `programFormat` 会被忽略，`0.4.0-rc.1` 则每次运行都校验；夹具全程只发送 `scoped-repl`，不受该差异影响。每个程序以最后一个非空顶层表达式语句作为完成值（对象字面量需加括号），不使用顶层 `return`；前面的语句必须显式以分号结尾，否则以 `(` 开头的末行会按 JavaScript 规则并入上一条语句，程序随之失去完成值。该夹具已在 `0.3.0-rc.5` 与 `0.4.0-rc.1` 上验证。
- 直连基线（不需要 MXC）：按 DSH 宿主给 `code run` worker 的启动环境（只保留 `PATH`/`PATHEXT`/`SystemRoot`/`WINDIR`/`TEMP`/`TMP`）与 argv 形状（heap flag、`--experimental-vm-modules`、worker 路径、消息上限）直接启动 worker，用于区分宿主夹具问题与插件问题。
- 真实 MXC 中间层（需要真实 MXC）：与直连相同的 worker 形状经 runner（每个程序各一次完整启动） → 容器内 bridge → runner 侧 proxy 运行，policy 为 `workspace-write` 加 Host `LOCALAPPDATA` hint。
- 生命周期：每个程序在独立的 worker 进程中运行，程序结束后关闭该进程——真实宿主对无 owner 的临时进程就是每运行一个进程、运行后终止（状态隔离来自进程生命周期，`retainsState` 只是评估结束后在途调用的处置标志，不是隔离开关）；identity 会话额外断言无程序日志与绑定调用。
- 两者共同断言：worker 宣告 `ready`；`run` 完成值（cwd、Node 版本）；程序日志以 `log` 事件到达；绑定调用 `invoke` 往返；宿主 → worker 与 worker → 宿主各 1 MiB 消息（sha256 校验）；程序内 `import('node:fs')` 读写工作目录并读取工作目录外的 ambient 文件；关闭控制通道后退出码 0，runner stdout 为空。
- 中间层额外断言：工作目录外的写入被容器拒绝且宿主侧看不到该文件（直连时写入成功）；runner stderr 不含 `mxc-runner:` / `mxc-control-bridge:` / `mxc-control-proxy:` 诊断；控制 socket 无错误。
- 不覆盖：DSH 宿主侧 PTC runtime 的启动链（真实 `ctx.sandbox.confine()` 与 `ctx.subprocess.spawn()`、DSH 私有 runner 的 Job 与 fd 7 句柄继承、DSH 侧超时/取消、打包版 embedded 启动）；这些仍属第 7 节的真实 `code run` 端到端。
- 真实 worker 在程序运行前把自身 `process.env` 替换为空对象，因此容器对 `TEMP`/`TMP`/`LOCALAPPDATA` 的重写无法从 worker 内观察；该重写由 `runner.test.mjs` 与 `runner-control.test.mjs` 的假 target 用例覆盖。

### runner 真实 MXC 集成

- 启动前失败（空 CLI、非法 payload、read-only 携带写根、卷根写授权、UNC workspace、空 `LOCALAPPDATA`）输出单行 `mxc-runner: ...` + 127，且工作负载不启动；缺失可执行文件也归为启动失败（退出 127，stderr 单行；实测文案见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) §2.5）。
- 退出码：7 与 127 透传，且工作负载退出 127 不带启动失败签名；`0xC0000142`、`-1`、`0x100000007` 与直接 Node 子进程的父进程观察值一致。
- `read-only`：ambient 读成功、容器 temp 可写、workspace 与外部写入被拒；`workspace-write`：workspace 与额外根可写、外部拒绝；特殊 workspace/cwd（空格、Unicode、shell 元字符、workspace 外 cwd）。
- argv 精确保真：引号、空串、尾随反斜杠、换行、Unicode 与确定性伪随机 fuzz 语料；环境字符串精确转发，仅 `TEMP`/`TMP`/`LOCALAPPDATA` 被重写为容器 temp/profile；PTC 最小环境（仅 `PATH`/`PATHEXT`/`SYSTEMROOT`/`WINDIR`/`TEMP`/`TMP`）配合 Host `LOCALAPPDATA` hint 可启动 Node 工作负载。
- loopback 网络（`egress`/`ingress`/`hostLoopback` allow）；三并发工作负载获得不同 profile 且写入隔离；正常退出与直接终止 runner 后断言容器 temp/profile 清理；`cmd.exe` 与 PowerShell（含引号多语句）运行。

## 3. 结果与基线

以下为验证记录快照，环境与日期随行标注；换机器或换版本后需重跑，数字会变。

| 命令 / 模式 | 环境 | 结果 | 耗时 |
| --- | --- | --- | --- |
| `npm test`（1.2.0 基线） | MXC SDK `1.2.0`，DSH `0.3.0-rc.3`，Windows 11 26H2 build `26300.10248`，Node `v26.15.0`，npm `12.2.3` | 136 pass / 0 fail / 0 skip | 约 65–75 秒 |
| `npm test`（1.3.0，2026-12-26） | MXC SDK `1.3.0`，DSH `0.3.0-rc.5`，MXC 沙箱外、独立 `DSH_HOME` | 136 pass / 0 fail / 0 skip | 约 55.9 秒 |
| 覆盖率模式（1.3.0，2026-12-26） | 同上 | 136 pass / 0 fail / 0 skip；98.96% 行 / 96.03% 分支 / 98.95% 函数（与 1.2.0 基线一致） | 约 53.4 秒 |
| `npm test`（MXC 沙箱会话内，2026-12-26） | MXC SDK `1.3.0`，DSH `0.3.0-rc.5`，启用本插件的 MXC 沙箱会话 | 110 pass / 20 fail / 6 skip；20 项失败均为嵌套 MXC 启动失败 | — |
| `npm test`（加入 PTC 中间层用例后，2026-12-26） | MXC SDK `1.3.0`，DSH `0.3.0-rc.5`，Node `v26.15.0`，MXC 沙箱外（宿主 shell，full access） | 138 pass / 0 fail / 0 skip | 约 83.1 秒 |
| `npm test`（DSH 0.4.0-rc.1 兼容回归，2026-12-27） | MXC SDK `1.3.0`，DSH `0.4.0-rc.1`（npx 安装布局），Node `v26.15.0`，Windows 11 26H2 build `26300.10253`，MXC 沙箱外 | 138 pass / 0 fail / 0 skip | 约 60.4 秒 |
| `npm test`（DSH 0.3.0-rc.5 回归，2026-12-27） | MXC SDK `1.3.0`，DSH `0.3.0-rc.5`（npm 全局安装），Node `v26.15.0`，Windows 11 26H2 build `26300.10253`，MXC 沙箱外 | 138 pass / 0 fail / 0 skip | 约 62.8 秒 |

完整 `npm test` 与覆盖率模式（MXC SDK `1.3.0` + DSH `0.3.0-rc.5`）于 2026-12-26 在 MXC 沙箱外、独立 `DSH_HOME` 中完成；MXC SDK `1.2.0` 基线同样通过完整 136 项。覆盖率明细见第 4 节。

`test/ptc-worker.test.mjs` 加入后的完整 `npm test` 于 2026-12-26 在 MXC 沙箱外通过 138 项（见上表）：直连基线与真实 MXC 中间层用例均通过；覆盖率模式未重跑。在 MXC 沙箱会话内单独运行该文件时，真实 MXC 中间层用例与下述嵌套 MXC 启动失败一致，直连基线仍通过。

2026-12-27 的兼容性回归在 MXC 沙箱外以 DSH `0.3.0-rc.5`（npm 全局安装）与 `0.4.0-rc.1`（npx 安装布局）各重跑完整 `npm test`，均 138 pass / 0 fail / 0 skip（见上表）；该轮未重跑覆盖率模式。

测试注意：在 MXC 沙箱会话内运行 `npm test` 时，真实 MXC 集成用例会尝试嵌套启动 MXC，并以 `CreateProcessSecurityEnvironment failed (HRESULT = 0x800706D9)` 失败。2026-12-26 的会话内结果为 110 pass / 20 fail / 6 skip；20 项失败与升级前一致，均为上述嵌套 MXC 启动失败，非 MXC 用例（含 manifest/T1/假 SDK/失败分类）通过。这不是产品回归；完整测试需在 MXC 沙箱外的宿主终端运行。

## 4. 覆盖率细节

覆盖率命令见第 1 节；2026-12-26（MXC SDK `1.3.0` + DSH `0.3.0-rc.5`，MXC 沙箱外、独立 `DSH_HOME`）覆盖率模式的结果：

- 测试结果同为 136 pass / 0 fail / 0 skip，约 53.4 秒；全文件覆盖率 98.96% 行 / 96.03% 分支 / 98.95% 函数，与 MXC SDK `1.2.0` 基线一致。
- 未覆盖行：`paths.js` 的 realpath 后 stat 竞争、`runner-policy.js` 的不可达 Buffer 解码 catch、`local-app-data.js` 的 `os.homedir()` 抛错分支、`runner.js` 控制通道启动失败时的 finally 清理分支，以及 `control-proxy.js` 的少量防御性 catch/超时分支。
- 分支缺口：`runner.js` 76.92%、`control-proxy.js` 86.25%、`errors.js` 94.12%、`local-app-data.js` 93.94%、`control-frames.js` 96.97%。
- `control-bridge.js` 在 MXC 容器内由工作负载执行，不计入宿主 V8 coverage 报告；其行为由真实 MXC 集成测试覆盖。
- `--experimental-test-coverage` 会向 Node 子进程注入 `NODE_V8_COVERAGE`。测试仅在覆盖率模式下忽略受限工作负载无法写宿主 coverage 目录所产生的 stderr 噪声，其余 stderr 仍逐字断言。

## 5. 隔离 DSH headless 端到端（离线 mock）

环境（一次性实验）：隔离 `DSH_HOME`、`headless` profile、`link:` 安装本 bundle；本地 mock Messages SSE 服务取代真实模型（注入 dummy `DEEPSEEK_API_KEY` 与 `DEEPSEEK_BASE_URL`）；未触碰日常 profile。该 mock 验证工具为一次性本地脚本，未纳入仓库。

下表为 PTC `LOCALAPPDATA` 修复前的隔离 headless 离线 mock 记录；修复后的状态见对应行与下方说明。

| 场景 | 结果 |
| --- | --- |
| `workspace-write` 基线（读 cwd、写 workspace 文件） | DSH exit 0；输出正常；文件创建；首次调用后整轮约 11 秒 |
| `read-only` 读 workspace + 写 workspace | 读取成功；写入失败；`tool_result` 含 `Access to the path ... is denied.`、`[sandbox: file access denied under read-only mode]`、`[exit code: 1]`；文件未创建 |
| `workspace-write` 写 workspace / 额外根 / 外部 | workspace 与额外根文件创建成功；外部写被拒，含 `[sandbox: file access denied under workspace-write mode]` 与 `[exit code: 1]`；外部文件未创建 |
| `read-only` + `--add-dir` 写额外根 | 仍被拒并分类为 read-only 拒绝；文件未创建（DSH/本插件按语义忽略额外根） |
| `--add-dir` 传 8.3 短路径 | `SandboxInvalidRootError`：要求物理路径；未启动工作负载（DSH 校验） |
| 缺少 `LOCALAPPDATA` 环境变量（修复前基线） | 修复前：`tool_result.status` 为 `error`，`SandboxUnavailableError`/`SANDBOX_UNAVAILABLE`，详情含 `Runner failure: mxc-runner: environment is missing required MXC variable LOCALAPPDATA`；工作负载未启动。修复后：provider 每次 `confine()` 读取 Host `LOCALAPPDATA` 并传递，runner 还支持用户目录兜底且不使用 `TEMP`/`TMP`；已由自动化单元、假 SDK 与真实 MXC PTC 最小环境测试覆盖，隔离 headless 未重跑 |
| 硬超时（`tool-pwsh` `promoteOnTimeout: false`，`timeoutMs=5000`，负载 20 秒） | `tool_result` 含 `[timed out after 5000ms]`、`[exit code: 1]`；结束标记未生成；无残留工作负载进程 |
| 默认 `promoteOnTimeout: true` 的 15 秒负载（探索性） | 工具超时后转为后台任务继续运行；DSH exit 0；验证不应由插件擅自设 MXC timeout 的理由 |

说明：

- “缺少 `LOCALAPPDATA`”一行中的修复后状态来自自动化测试（单元、假 SDK、真实 MXC PTC 最小环境），不是该轮隔离 headless 的结果；隔离 headless 未在修复后重跑。
- DSH 进程 exit code 只表示 turn 是否完成；拒绝/超时场景的工具结果仍可能让 DSH exit 0，判定应看 `--json` 的 `tool_result.result` 与 `final.reason`。headless JSON 不呈现 `describe()` / `enforcement`。
- 真实模型路径（`DEEPSEEK_API_KEY`）未实测：验证环境没有可用 key，且 headless 不使用 GUI 已保存凭据；`--profile headless` 缺少 key 时会在启动会话后报 `MISSING_CREDENTIAL`。离线 mock 路径已完整替代验证。

## 6. 超时/取消/清理实验

以下为真实 SDK + 真实 DSH private runner 的实测记录（MXC 1.2.0 调研轮次）；标注自动化的项目由 `npm test` 覆盖。两层 Job 的所有权与标志见 [ARCHITECTURE.md](ARCHITECTURE.md) 7.1（DSH 私有 runner Job 与 runner 进程内的 MXC Job），退出与清理由这两层 Job 保证。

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

进程树组成与无持久守护进程的观察见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) §3.6。DSH headless 硬超时（第 5 节）进一步验证了端到端：DSH 终止 Job 后工作负载未继续执行/写结束标记，未发现残留进程。

边界：

- DSH Job 允许 breakaway、当前“不可逃逸”依赖 MXC Job 的设计边界见 [ARCHITECTURE.md](ARCHITECTURE.md) 7.1；若未来 MXC 路径不再创建 Job，需要重新评估并补回归测试。
- DSH 的 `WindowsJobOwner` 在 grace 后的第二次 `SIGKILL` 对 Job owner 是 no-op；若 private runner 卡死，DSH 没有强制杀它的额外 Job 路径（仅 IPC 失败路径会强杀）。本轮 terminate 路径迅速，未观察到卡死。
- 强杀会跳过 MXC 的优雅 teardown，不构成崩溃清理的完整保证（见 [LIMITATIONS.md](LIMITATIONS.md) 第 3 节）。
- runner 信号自动化使用 fake SDK 的进程内模拟；真实控制台信号与 DSH Job 超时/取消的自动化状态见第 7 节。
- DSH 现有“创建→Assign”窗口若被外部强杀，可能遗留挂起 target；这是 DSH 既有局限，不是本插件引入。
- SDK spawn 边界假设与 PTY 不在范围内的说明见 [LIMITATIONS.md](LIMITATIONS.md)。

## 7. 手动核对与未自动化

以下项目目前为手动核对或不在 `npm test` 中：

- pwsh 行为：`pwsh 7` / Windows PowerShell 5.1 的 `-EncodedCommand` 与 `-OutputFormat Text`、CLIXML、错误/进度 stderr、长度上限；以及 MXC 只读下 `LanguageMode` 为 `FullLanguage`、命名管道服务器与管道 stdio 可用；实测见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) §3.7，与 DSH 提示的差异见 [LIMITATIONS.md](LIMITATIONS.md)。
- 真实 OS 控制台信号（如 Ctrl+C）：runner 的信号处理只用 fake SDK 的进程内信号模拟；真实控制台信号未自动化。DSH 正常终止依赖 Job，不依赖 JS 信号处理器。
- DSH Job 超时/取消的自动化端到端：不在 `npm test` 中；目前由手动/headless 实验与直接终止 runner 的自动清理覆盖。
- 真实 DSH PTC `code run` 端到端：尚未验收；自动化使用真实 MXC + 模拟 DSH 形状的 fd 7，不能替代真实 DSH PTC runtime 的端到端验收。
- 真实 DSH PTC `code run` 端到端：尚未验收；自动化使用真实 MXC + 模拟 DSH 形状的 fd 7，以及真实 PTC worker + 测试侧宿主协议的中间层用例（第 2 节），两者都不经过 DSH 宿主侧 PTC runtime，不能替代端到端验收。
- arm64 实机：没有 arm64 Windows 设备，未在 arm64 上运行真实 MXC 集成或完整测试；仅由单元测试验证架构到随包可执行文件的选择，实际 BaseContainer 行为仍需实机验证（见 [LIMITATIONS.md](LIMITATIONS.md) 第 3 节）。
- 隔离 headless 离线 mock 端到端：前述一次性本地脚本，未纳入仓库与 `npm test`（修复后未重跑，见第 5 节）。
- 其余验证缺口见 [LIMITATIONS.md](LIMITATIONS.md) 第 3 节。

## 相关文档

- [README](../README.md)：项目概览与入口
- [ARCHITECTURE.md](ARCHITECTURE.md)：架构、控制通道、生命周期与失败分类
- [MXC-INTEGRATION.md](MXC-INTEGRATION.md)：MXC 实测、T1 校验、请求构造与升级记录
- [DECISIONS.md](DECISIONS.md)：D1–D8 决策与已知差异
- [LIMITATIONS.md](LIMITATIONS.md)：安全/语义限制与验证缺口
- [DEVELOPMENT.md](DEVELOPMENT.md)：开发命令、打包与升级重验流程
