# 测试与验证

本文记录测试命令、跳过条件、自动化覆盖、验证快照与尚未自动化的项目。测试运行结果和环境是特定时间点的验证快照，换机器或换版本后需重跑；安全/语义限制与验证缺口见 [LIMITATIONS.md](LIMITATIONS.md)，实现与执行器事实见 [ARCHITECTURE.md](ARCHITECTURE.md) 与 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。

## 1. 测试命令

```powershell
npm install
$env:DSH_INSTALL_DIR = '<DSH 安装目录>'
npm test
```

其中 `<DSH 安装目录>` 指 `DSH_INSTALL_DIR` 应指向的 `@deepseek-ai/dsh` 包目录（其下包含 `package.json` 与 `docs/`）。

`npm test` 的实际脚本为 `node --test --test-concurrency=1 "test/*.test.mjs"`。测试使用 Node 内置的 `node:test` 与 `node:assert/strict`，不依赖第三方测试框架；`--test-concurrency=1` 让测试文件串行运行，避免并行 MXC 容器相互干扰。

真实 MXC 集成测试会嵌套启动 MXC，**必须在 MXC 沙箱外的宿主终端运行完整测试**。在启用本插件的 MXC 会话内运行不会自动跳过这些用例，嵌套启动会失败；这不是产品回归，不能把会话内结果当作完整基线。

覆盖率模式（`package.json` 没有单独的覆盖率脚本，在设置好 `DSH_INSTALL_DIR` 的同一 shell 中直接运行）：

```powershell
node --test --experimental-test-coverage --test-concurrency=1 "test/*.test.mjs"
```

runner 手动 CLI（调试用）：

```powershell
node runner.js --policy <base64url-json> -- <argv...>
```

`src/runner-cli.js` 严格解析该接口；无效 payload、缺少 `--` 分隔符或非法 argv 会以 `mxc-runner: ...` + 退出码 `127` 拒绝，且不启动工作负载。payload 形状见 [ARCHITECTURE.md](ARCHITECTURE.md) 与 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。

### 1.1 DSH peer 解析

- 测试通过 `test/support/dsh-runtime.mjs` 解析 DSH 宿主提供的 peer 包：优先使用 `DSH_INSTALL_DIR` 指向的 `@deepseek-ai/dsh` 包目录（读取其 `package.json` 核对包名）；`DSH_INSTALL_DIR` 未设置或无效时，尝试解析已安装的 `@deepseek-ai/dsh`，仍不可用时回退到由仓库开发依赖解析到的 `@deepseek-ai/dsh-sandbox` 与 `@deepseek-ai/cordis`。回退时使用的 `@deepseek-ai/dsh-sandbox` 由仓库 lockfile 锁定为 `0.3.0-rc.4`（`package.json` 的声明范围为 `>=0.3.0-rc.1`）。
- 解析到的 peer 通过 Node ESM resolve hook 注入，使测试使用与宿主一致的 peer。找不到可用 DSH 安装且仓库依赖也无法解析时，`findDshRuntimeRoot()` 返回 `undefined`，相关用例以显式 skip 原因跳过；若找到了有效 DSH 安装但其 peer 包不完整，`registerDshPeers()` 会抛错，而不是回退到仓库依赖。
- `prompt` 的集成用例还需要 DSH 安装内的 `@deepseek-ai/dsh-system-prompt`、`@deepseek-ai/dsh-session-projection` 与 `@deepseek-ai/dsh-session-data-persisted` 包；解析不到时以显式原因跳过。
- 真实 PTC worker 通过已安装 DSH 的 `@deepseek-ai/dsh-ptc-runtime-node/process` 导出解析（`test/support/ptc-worker-host.mjs`）；该解析方式同时支持 npm 的嵌套 `node_modules` 布局与 npx 把依赖提升到安装根 `node_modules` 的布局，单次运行只覆盖其中一种。解析到的 worker 包版本必须与 DSH 安装版本一致，否则用例以显式原因跳过。

### 1.2 MXC 集成测试的跳过条件

需要真实 MXC 的集成用例主要位于 `runner.test.mjs`、`runner-control.test.mjs`、`ptc-worker.test.mjs` 以及 `provider.test.mjs`；这些用例在 `checkWxcHost()` 报告不可用时跳过（同一文件中的 Windows-only 启动前用例仍按各自条件运行）。该检测位于 `test/support/wxc-host.mjs`，使用与插件相同的架构解析器选择当前架构的随包 `wxc-exec.exe`，运行 `--probe` 并独立校验：

- 平台是 `win32`，且 `process.arch` 有随包可执行文件；
- `wxc-exec --probe` 成功启动、退出码为 0 且输出可解析的 JSON；
- `error` 为空，`tier === "base-container"`，`needsDaclAugmentation === false`；
- `probes.baseContainerApiPresent === true`，`probes.baseContainerSupportsIngressHostLoopbackAllow === true`；
- `probes.uiCapabilities` 中的 10 项 UI 能力全部为 `true`。

检测器不导入被测的 `src/base-container.js`，并独立维护一份 10 项 UI 能力名称，避免校验逻辑出错时集成测试被误跳过。需要 DSH peer 的 `policy` / `provider` / `provider-failure` 用例在 peer 不可用或需要 Windows 文件系统语义时显式跳过；`runner.test.mjs` 的 PowerShell 用例在找不到 `pwsh.exe` 时额外跳过。

此外，`wxc-exec.test.mjs` 中直接运行随包执行器 host probe 的用例会在架构无可用构建或 `checkWxcHost()` 不可用时单独跳过；部分路径/策略/请求用例在无法创建 junction 或 UNC 符号链接时会调用 `t.skip()` 说明环境原因（例如 `paths.test.mjs`、`policy.test.mjs`、`runner-request.test.mjs`）。

`test/ptc-worker.test.mjs` 另在未找到有效 DSH 安装（`DSH_INSTALL_DIR` 未设置或无效，且无法解析 `@deepseek-ai/dsh`），或安装内无法定位 `dsh-ptc-runtime-node` 的 worker 入口（依次尝试 `./process` 导出、包 manifest 定位与常见嵌套布局）时显式跳过；解析到的 worker 包版本与 DSH 安装版本不一致时同样以显式原因跳过。

注意：在 MXC 沙箱会话内运行不是跳过条件；真实 MXC 集成测试会尝试嵌套启动 MXC 并失败，见第 3 节。

### 1.3 GitHub Actions 手动多版本测试

仓库提供仅由 `workflow_dispatch` 手动触发的 `DSH compatibility tests` 工作流（[.github/workflows/dsh-compatibility.yml](../.github/workflows/dsh-compatibility.yml)）。它在同一台 GitHub 托管 `windows-11-arm` runner 上，以 Node.js `26.15.1` 按顺序运行 7 个 DSH 版本：`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3`、`0.3.0-rc.4`、`0.3.0-rc.5`、`0.4.0-rc.1`、`0.4.0-rc.2`（单个 job，不使用矩阵）。

运行前先执行一次 `npm ci --ignore-scripts`，再用 `test/support/wxc-host.mjs` 的 `checkWxcHost()` 验证 runner 确实支持 BaseContainer；不可用时任务失败，而不是让真实 MXC 用例跳过。随后对每个版本依次执行：把 `@deepseek-ai/dsh@<version>` 以 `--ignore-scripts` 安装到 `RUNNER_TEMP` 下该版本独立的目录并核对包版本；把 `DSH_INSTALL_DIR` 指向该安装并执行 `npm test`；结束后删除该版本的安装目录。单个版本的安装或测试失败只记录该版本失败，继续运行后续版本。

全部版本结束后，汇总步骤把每个版本的通过/失败、耗时和失败详情写入 job summary；任一版本失败或没有记录结果时，汇总步骤退出非零，整个 job 失败。

顺序测试和汇总门禁分别由 [run-dsh-compatibility-tests.ps1](../scripts/run-dsh-compatibility-tests.ps1) 与 [publish-dsh-compatibility-summary.ps1](../scripts/publish-dsh-compatibility-summary.ps1) 实现，工作流步骤只负责调用这两个脚本。

工作流选择 `windows-11-arm`，因为 GitHub 托管的 x64 Windows runner 使用 Windows Server 镜像，不在 MXC ProcessContainer 文档列出的 Windows 11 24H2+ 主机范围内；因此该工作流覆盖 Windows 11 ARM64，不覆盖 x64。工作流只有手动触发，不监听 `push` 或 `pull_request`。

## 2. 自动化测试覆盖

`npm test` 覆盖以下类别。真实 MXC 用例的跳过条件见第 1 节。

### 2.1 清单、文档与仓库卫生

`test/manifest.test.mjs` 检查：

- manifest 声明（`license` 为 MIT 且与 `package-lock.json` 一致，未设置 `private`，`publishConfig.access` 为 `public`，`repository`/`homepage`/`bugs` 指向仓库）、bundle 平台、`engines`、peer/devDependencies 范围、导出与打包清单；`package.json` 的 `files` 精确等于发布白名单，仓库专用的 `scripts/`、`.github/` 等目录不会进入 npm 包；
- 运行时依赖只有配置 schema 工具 `@deepseek-ai/schemastery`（`~3.20.1`）；`@microsoft/mxc-sdk` 只在 `devDependencies` 中精确锁定为 `1.3.0`，且 `package-lock.json` 与 manifest 一致；
- `cordis.patch.yml` 禁用内置 `sandbox` 行并插入 `sandbox-mxc`；
- 运行时、元数据、必需文档（`README.md` 与 `docs/` 下各专题文档）、`bin/wxc-exec.LICENSE.md` 与 `LICENSE` 存在，`docs/`、`bin`、`README.md`、`LICENSE` 列入打包清单；README 与 docs 的本地 Markdown 链接可解析；
- 随包 x64 与 arm64 的 `wxc-exec.exe` 均存在，SHA-256 分别匹配固定的 x64/arm64 哈希；在已安装开发依赖时还与 `@microsoft/mxc-sdk@1.3.0` 对应架构二进制比对；
- `locale/en.json`、`locale/zh.json` 元数据完整，`icon.svg` 符合图标约束；
- `.gitattributes` 强制 LF 并保持 `*.exe` 为二进制；仓库中未忽略目录内的文本文件使用 LF，所有 JavaScript 文件通过 `node --check`（清单扫描跳过 `.gitignore` 列出的构建、缓存与依赖目录）。

### 2.2 单元测试

- `errors` / `win32-command`：错误值归一化为单行、按确定性省略号限长；Windows 命令行序列化覆盖程序路径与参数含空格或引号、空参数、尾随反斜杠、引号前反斜杠、tab/CR/LF、Unicode 代理对、长度上限（按 UTF-16 code unit）、非法 argv/NUL、shell 元字符，且不隐式包 `cmd.exe`。
- `paths`：完全限定 Windows 路径、Win32 设备命名空间（保留扩展文件系统路径）、卷根识别、普通/扩展/混合大小写 UNC 与本地盘符区分、大小写不敏感比较和边界覆盖、去重（保留首个拼写）、现有目录 canonical 化（拒绝文件/缺失/相对路径，并解析 junction）、盘符枚举。
- `base-container`：请求 probe 的 T1 放行与每种拒绝（fallback、DACL 增强、缺失 API、缺失 loopback/UI 能力）；host 预检的 Windows-only、注入 probe、CLI 失败包装；请求 probe 接收精确配置；所有 guard 错误为单行。这里使用注入 probe，不启动真实 MXC。
- `support-status`：`wxc-exec --probe` 白名单过滤会丢弃旧 AppContainer/BFS、IsolationSession、Hyperlight 字段；必需 T1/UI 事实缺失时判为 unsupported；原始 `error` 与同步/异步抛出的 probe 失败转为 error 状态；路由等待异步状态读取后再响应并返回 `no-store` JSON。这里使用注入状态读取函数，不启动真实 MXC。
- `client`：客户端 bundle 以包名注册 `window.__ModuleLoader__` 工厂，导出 `slots`/`locale` 注入并在插件详情页注册 `plugins.bundle.config`（以包名为 key）；初始加载状态可渲染，刷新期间保留旧数据并显示检查中状态，刷新请求失败或探测返回 `error` 时把错误显示在旧数据上方且重试可用；标题层级、`aria-labelledby`、错误卡片 `role="alert"`、`unsupported` 的 Windows 版本与补丁日期提示以及长文本换行样式也有断言；导入与注册不要求 Host/Web 服务参与；样式表声明的类选择器均以 `dsh-sandbox-mxc-` 为前缀。
- `wxc-exec`：x64/arm64 架构到随包 `wxc-exec.exe` 的路径映射与文件存在性；`ia32`、`arm`、`riscv64` 等没有随包构建的架构被拒绝，且默认解析不会回退到 x64；探测与启动在解析架构后才触发，未知架构不会启动进程；配置环境编码、同步/异步 host probe（异步路径不阻塞事件循环）、stdio/captureStderr 参数拒绝与请求 probe 失败详情。
- `wxc-config`：请求到 one-shot 1.0.0 配置的固定字段转换；每次调用生成新的 `containerId`；显式 timeout 值保留；拒绝不属于固定 ProcessContainer 子集的请求。
- `wxc-failure`：stderr 最后非空行的增量跟踪与跨 chunk/空行处理；超长最终行不分类且不会复用先前信封；MXC 错误信封的严格解析；仅 CLI 错误退出码参与 dispatch failure 分类；控制模式 tap 与普通模式 relay 保持字节不变。
- `local-app-data`：Host `LOCALAPPDATA` 大小写不敏感读取、缺失/无效值忽略、用户目录兜底、`TEMP`/`TMP` 明确不作为 LocalAppData 来源；非目录值由实现中的 `statSync(...).isDirectory()` 检查忽略，现有测试未单独覆盖“路径存在但是文件”的输入。
- `session-temp`：`sessionTempRoot` 空缺/空白禁用，绝对本地路径校验与 UNC/卷根拒绝；会话 key 的确定性、哈希长度与非法 session id 拒绝；按会话创建稳定的 `<root>\<hash>\tmp`、保留文件和会话间隔离；预创建 junction 重定向时拒绝；非目录 root 与 workspace 双向重叠拒绝；`withSessionTempEnvironment` 复制环境、大小写不敏感替换 `TEMP`/`TMP`/`TMPDIR` 并保留其他变量；`setEnvironmentVariable` 的 Windows 名称去重。
- `runner-policy` / `runner-cli`：payload v1 schema 与 base64url 编解码、模式不变量、卷根写授权与 UNC 拒绝、JSON/编码大小上限、未知字段忽略与重复项规范化（workspace 比较大小写不敏感）、可选 `hostLocalAppData` 与 `sessionTempDir` 校验；runner 参数严格解析、空调用方 token 保留、稀疏 argv 拒绝，以及包含 `--policy`/`--` 等 token 的调用方 argv 原样保留。
- `runner-request`：固定 containment/UI/网络、读写根映射、cwd 补齐（仅未被任何读写根覆盖时）、环境必需名称/空值/特殊字符、Host hint 与用户已知目录兜底且调用方优先、`TEMP`/`TMP` 不参与推导、UNC/设备 cwd、写根物理一致性校验、解析到 UNC 的目录符号链接 cwd 拒绝、控制 marker 下的 bridge 包装；配置 `sessionTempDir` 时把目录加入 `filesystem.readwritePaths`（含 `read-only`）、设置 `DSH_MXC_SESSION_TEMP`、普通模式包装为 `exec-bridge.js`、控制模式仍用 `control-bridge.js`，以及缺失/重解析点/与 workspace 重叠的拒绝。
- `subprocess-control` / `control-frames`：marker 检测、bridge 脚本解析、默认 Node/bridge argv 与非法输入拒绝；`MXC1` 魔数/类型/大端长度编码，跨 chunk 拆分与单 chunk 多帧，空 payload 与零长度帧，截断/非法帧 raw fallback，不支持类型与超长编码拒绝。
- `control-proxy`：原始 stdout、帧化 stderr/控制与 DSH 输入转发后关闭控制 socket，缺少 bridge stdio 管道拒绝，wait 失败后释放控制 socket，双向背压与 drain，退出时强制 resume 防死锁，writer 错误停止工作负载，意外 pipe 失败，输出写入器抛错不逃逸。

### 2.3 Provider、策略与假执行器

- `policy`：拒绝 `read-only` / `workspace-write` 之外的模式；`read-only` 的 ambient 只读根、忽略额外可写根、接受缺失或卷根 workspace 但不授予写；拒绝非绝对、UNC、解析到 UNC 的 workspace；`workspace-write` 映射 canonical workspace 与额外根；缺失/文件/相对/卷根/符号链接额外根由 DSH 或本插件拒绝。
- `provider`：注册为 `ctx.sandbox` 且 `await ctx.sandbox.describe() === undefined`；映射为 runner argv 与执行事实（`enforcement: partial`、denial 签名、runner failure 规则），并用 DSH 的 `classifyRunnerFailure` / `matchesSignature` 校验 127 与非零分类；每次 `confine()` 读取宿主 `LOCALAPPDATA`（环境变化与缺失值场景）；配置 `sessionTempRoot` 时验证会话目录按 `sessionId` 稳定生成、不同会话不同、无 `sessionId` 不附加、DSH `readwritePaths` 在 `read-only` 下仍为空，并与 workspace 重叠时以 `SandboxPreparationError`（`SANDBOX_INVALID_TEMP_ROOT`）拒绝；启动前拒绝不可强制执行策略、卷根写授权、缺失或符号链接额外根（相对额外根由 `policy` 用例覆盖）、无效 argv 与已 abort 的调用；额外根在 `workspace-write` 授予、`read-only` 忽略；写入拒绝测试断言实际观察到 `EPERM`/`EACCES`；provider 包装的 argv 经 runner 真实执行，验证 `workspace-write` 写入成功与 `read-only` 写入被拒。
- `provider-failure`：通过 `fake-wxc-hook.mjs` 重定向 `src/wxc-exec.js`，验证 host/UI 预检失败报告为 `SANDBOX_UNAVAILABLE`；失败不缓存、成功缓存，失败后可重试并缓存后续成功；完整 wrapper 命令行长度在 host 校验前拒绝。
- `plugin`：验证入口具名导出 `apply(ctx)` 且没有默认导出；导出 `Config` 并填充 `sessionTempRoot` 默认空字符串、拒绝非字符串值；在插件加载阶段拒绝相对路径 `sessionTempRoot`；`apply(ctx)` 在 `sandbox` 服务空闲时立即挂载 `MxcSandboxProvider`；当旧 provider 仍在卸载、其绑定尚未从服务表移除（严格 `ctx.get('sandbox')` 已返回 `undefined`）时，插件保持激活并等待 `internal/service`，旧绑定释放后才注册 `ctx.sandbox`，插件 fiber 卸载后服务表恢复为空；`connection` 服务存在时注册支持状态路由、卸载时撤销，不存在时跳过注册。
- `prompt`：纯函数仅在 `sandbox:policy` 文本含 DSH 描述 Windows 额外可写根限制的固定句时删除该句并改名为 `sandbox:policy:mxc`，其他上下文和文本保持不变；通过真实 DSH `SystemPrompt` 服务验证装配结果、`refreshContext()` 保留改写结果，以及插件卸载后恢复上游原文；并确认 DSH `sandbox-policy` 包仍包含该固定句，防止文案漂移后改写静默失效。
- `runner-failure-classification`：通过同一 fake hook 验证启动后的 `wait` 失败/非法结果归为生命周期错误而非启动失败；正常 `wait` 后 `dispose` 抛错仍保留工作负载退出码；fake `spawn` 拒绝、请求 probe 拒绝、probe UI 能力失败仍归入启动失败；空必填环境在 probe 前拒绝；PTC 最小环境在 provider 提供 Host hint 时可启动；模拟信号在 spawn 期间杀掉 fake 工作负载、kill 失败被吞掉且仍转发退出码；工作负载退出 127 不添加启动失败前缀；退出码 `1`/`0xFFFFFFFF` 的完整信封归一化为启动失败，而非信封/错误退出码/零退出不误分类；控制模式 fake dispatch failure 也归一化；控制模式 fake spawn 拒绝时关闭继承的控制 socket。

### 2.4 真实 MXC 集成测试

以下文件同时包含只依赖 Windows 的启动前用例（如启动前拒绝与缺少 fd 7 时的 fail-closed）和需要真实 MXC 的用例；需要 MXC 的用例按第 1.2 节跳过。

- `runner.test.mjs`：启动前失败（空 CLI、非法 payload、read-only 携带写根、卷根写授权、UNC workspace、空 `LOCALAPPDATA`）输出单行 `mxc-runner: ...` + 127 且工作负载不启动；缺失工作负载可执行文件被 wxc-exec 报为 dispatch failure（127，含 `backend_error` 与 `CreateProcessW` 诊断）；退出码 7/127 透传且工作负载退出 127 不带启动失败签名；`0xC0000142`、`-1`、`0x100000007` 与直接 Node 子进程的父进程观察值一致；`read-only` 允许 ambient 读与容器 temp 写并拒绝 workspace/外部写；`workspace-write` 允许 workspace/额外根写并拒绝外部写；特殊 workspace/cwd（空格、Unicode、shell 元字符、workspace 外 cwd）、精确 argv（引号、空串、尾随反斜杠、换行、Unicode 与确定性伪随机 fuzz）；环境字符串精确转发与容器 temp/profile 重写；PTC 最小环境 + Host `LOCALAPPDATA` hint；配置 `sessionTempDir` 的普通模式包装器把 `TEMP`/`TMP`/`TMPDIR` 指向持久目录，写入与后代文件在退出后及第二次调用后保留，`LOCALAPPDATA` 仍为容器 profile；包装器透传 stdin、普通/原生退出码，并在缺失 target 时给出 `mxc-runner: exec bridge:` + 127；loopback 网络；三并发不同 profile 与写入隔离；正常退出与直接终止 runner 后清理；`cmd.exe` 与 PowerShell（含引号多语句）运行。
- `runner-control.test.mjs`：DSH 形状 overlapped fd 7 下，target 先发控制帧、双向 ping/pong、96 KiB 双向大控制消息（sha256 校验）、128 KiB stdout 与 96 KiB stderr 无损转发、退出码 7/0 透传、PTC 最小环境 + Host hint、配置 `sessionTempDir` 的控制模式 target 环境与数据保留、target 启动失败归类为工作负载失败（`mxc-control-bridge:`，不带 `mxc-runner:`）、缺少 fd 7 时在 MXC 启动前 fail closed、直接终止 runner 后 target 心跳停止且容器 temp/profile 清理。

### 2.5 真实 DSH PTC worker（中间层）

`test/ptc-worker.test.mjs` 用从测试环境解析到的 DSH 安装内的真实 PTC worker（通过 `@deepseek-ai/dsh-ptc-runtime-node/process` 导出解析）作为控制模式 target，宿主侧协议由 `test/support/ptc-worker-host.mjs` 实现（换行分隔 JSON 的 birpc、`ready` 协议版本 6、扁平 wire 值编解码）。它不启动 DSH 宿主进程，也不需要模型 key。

- 程序格式为 `scoped-repl`；每个程序以最后一个非空顶层表达式语句作为完成值（对象字面量需加括号），前面的语句显式以分号结尾。每个程序在独立的 worker 进程中运行，程序结束后关闭该进程——真实宿主对无 owner 的临时进程就是每运行一个进程、运行后终止。
- 直连基线（不需要 MXC）：按 DSH 宿主给 `code run` worker 的启动环境（只保留 `PATH`/`PATHEXT`/`SystemRoot`/`WINDIR`/`TEMP`/`TMP`，并带 `DSH_SUBPROCESS_CONTROL=pipe`）与 argv 形状（heap flag、`--experimental-vm-modules`、worker 路径、消息上限）直接启动 worker，用于区分宿主夹具问题与插件问题。
- 真实 MXC 中间层（需要真实 MXC）：与直连相同的 worker 形状经 runner → 容器内 bridge → runner 侧 proxy 运行，policy 为 `workspace-write` 加 Host `LOCALAPPDATA` hint。
- 两者共同断言：worker 宣告 `ready`；`run` 完成值（cwd、Node 版本）；程序日志以 `log` 事件到达；绑定调用 `invoke` 往返；宿主 → worker 与 worker → 宿主各 1 MiB 消息（sha256 校验）；程序内 `import("node:fs")` 读写工作目录并读取工作目录外的 ambient 文件；关闭控制通道后退出码 0，被测进程 stdout 为空。
- 中间层额外断言：工作目录外的写入被容器拒绝且宿主侧看不到该文件（直连时写入成功）；runner stderr 不含 `mxc-runner:` / `mxc-control-bridge:` / `mxc-control-proxy:` 诊断；控制 socket 无错误。
- 不覆盖：DSH 宿主侧 PTC runtime 的启动链（真实 `ctx.sandbox.confine()` 与 `ctx.subprocess.spawn()`、DSH 私有 runner 的 Job 与 fd 7 句柄继承、DSH 侧超时/取消、打包版 embedded 启动）；这些仍属真实 `code run` 端到端验收。
- 真实 worker 在程序运行前把自身 `process.env` 替换为空对象，因此容器对 `TEMP`/`TMP`/`LOCALAPPDATA` 的重写无法从 worker 内观察；该重写由 `runner.test.mjs` 与 `runner-control.test.mjs` 的 fake target 用例覆盖。

## 3. 结果与验证快照

以下为 2026-12-28 两组、2026-12-29 一组与 2026-12-30 七组完整测试的环境快照；换机器或换版本后需重跑，数字会变。

| 命令 / 模式 | 环境 | 结果 | 耗时 |
| --- | --- | --- | --- |
| `npm test`（2026-12-28） | MXC 执行器来自 `@microsoft/mxc-sdk@1.3.0` 的随包 x64 二进制；DSH `0.4.0-rc.1`（npx 安装布局）；Node `v26.15.0`；npm `12.2.3`；Windows 11 26H2 build `26300.10253`（x64）；MXC 沙箱外 | 156 pass / 0 fail / 0 skip | 约 32 秒 |
| `npm test`（2026-12-28） | MXC 执行器来自 `@microsoft/mxc-sdk@1.3.0` 的随包 x64 二进制；DSH `0.3.0-rc.5`（npm 安装布局）；Node `v26.15.0`；npm `12.2.3`；Windows 11 26H2 build `26300.10253`（x64）；MXC 沙箱外 | 156 pass / 0 fail / 0 skip | 约 32 秒 |
| `npm test`（2026-12-29） | MXC 执行器来自 `@microsoft/mxc-sdk@1.3.0` 的随包 x64 二进制；DSH `0.4.0-rc.1`（npm 安装布局）；Node `v26.15.1`；npm `12.2.3`；Windows 11 26H2 build `26300.10251`（x64）；MXC 沙箱外 | 158 pass / 0 fail / 0 skip | 约 17 秒 |

完整测试在 MXC 沙箱外运行。

在启用本插件的 MXC 沙箱会话内运行完整测试时，真实 MXC 集成用例会尝试嵌套启动 MXC 并以原生错误失败，因此不能作为完整基线；单元测试和 fake 执行器用例不依赖嵌套 MXC。

### 3.1 覆盖率

2026-12-28 的两组 156 项与 2026-12-29 的一组 158 项测试快照均尚未包含覆盖率运行，因此不给出覆盖率百分比基线；覆盖率命令见第 1 节。`--experimental-test-coverage` 会向 Node 子进程注入 `NODE_V8_COVERAGE`；测试仅在覆盖率模式下忽略受限工作负载无法写宿主 coverage 目录所产生的 stderr 噪声，其余 stderr 仍逐字断言。`control-bridge.js` 在 MXC 容器内由工作负载执行，不计入宿主 V8 coverage 报告；其行为由真实 MXC 集成测试覆盖。

### 3.2 在线重载修复验证（2026-12-29）

在隔离 `DSH_HOME` 的 `web` profile 下用 `dsh web` 与临时打包的插件 tarball 验证：运行中首次安装、`removeBundle` 卸载、再次安装均返回 `application: "applied"`，无警告；`listPlugins` 中各阶段分别显示 `include:sandbox` 或 `include:sandbox-mxc` 唯一 `active`；同一 profile 冷启动后 `include:sandbox-mxc` 为 `active`、内置 `include:sandbox` 禁用。本次变更运行的新增/受影响用例为 `plugin`（2 项）、`prompt` 与 `manifest`（12 项）及 `provider` / `provider-failure` 中不依赖嵌套 MXC 的用例（4 项）。2026-12-29 的独立复验在隔离 `DSH_HOME` 下重复运行中首次安装、卸载与重装，均返回 `application: "applied"`，并以注入 `sandbox` 服务的 `pwsh-sandbox` / `fs-sandbox` 行在各阶段保持 `active` 证明 `ctx.sandbox` 真实挂载，全程无服务重复注册错误；同日在 MXC 沙箱外重跑完整 `npm test`（158 pass / 0 fail / 0 skip，约 17 秒），结果已记入第 3 节。

### 3.3 `apply(ctx)` 入口多版本验证（2026-12-30）

将插件入口改为具名 `apply(ctx)` 导出后，在 MXC 沙箱外分别以 7 个 DSH 版本运行完整 `npm test`。环境：MXC 执行器来自 `@microsoft/mxc-sdk@1.3.0` 的随包 x64 二进制；Node `v26.15.0`；npm `12.2.3`；Windows 11 26H2 build `26300.10253`（x64）；MXC 沙箱外。`plugin` 用例通过模块命名空间（`{ apply, MxcSandboxProvider }`）调用 `ctx.plugin()`，覆盖具名 `apply` 导出形态。

| DSH 版本 | 结果 | 耗时 |
| --- | --- | --- |
| `0.3.0-rc.1` | 159 pass / 0 fail / 0 skip | 约 33 秒 |
| `0.3.0-rc.2` | 159 pass / 0 fail / 0 skip | 约 33 秒 |
| `0.3.0-rc.3` | 159 pass / 0 fail / 0 skip | 约 31 秒 |
| `0.3.0-rc.4` | 159 pass / 0 fail / 0 skip | 约 28 秒 |
| `0.3.0-rc.5` | 159 pass / 0 fail / 0 skip | 约 30 秒 |
| `0.4.0-rc.1` | 159 pass / 0 fail / 0 skip | 约 29 秒 |
| `0.4.0-rc.2` | 159 pass / 0 fail / 0 skip | 约 30 秒 |

### 3.4 会话级持久临时目录验证（2026-12-31）

在 MXC 沙箱外运行完整测试。共同环境：MXC 执行器来自 `@microsoft/mxc-sdk@1.3.0` 的随包 x64 二进制；Windows 11 企业版 build `26300`（x64）；Node `v26.15.1`；npm `12.2.3`。使用 `DSH_INSTALL_DIR` 指向独立安装在 `.cache/dsh-versions/` 的宿主版本时，两组均为 **189 pass / 0 fail / 0 skip**：

| DSH 安装 | 结果 | 耗时 |
| --- | --- | --- |
| `0.3.0-rc.1` | 189 pass / 0 fail / 0 skip | 约 23 秒 |
| `0.4.0-rc.2` | 189 pass / 0 fail / 0 skip | 约 20 秒 |

不设置独立 DSH 安装、由仓库开发依赖回退到 `@deepseek-ai/dsh-sandbox@0.3.0-rc.4` 时，结果为 **185 pass / 0 fail / 4 skip**、约 19 秒；4 项 skip 来自原有的安装内 DSH system-prompt/PTC worker 用例，不是新增功能排除项。

新增的会话级 temp 用例全部执行并通过：`session-temp`（6 项，含 junction 重定向拒绝）、`provider`（3 项，含配置驱动的真实容器端到端）、`runner.test.mjs`（3 项，普通模式保留/退出码与启动失败/stdin）与 `runner-control.test.mjs`（1 项，控制模式保留）；同时复核了包装器下的 `0xC0000142`、`-1`、`0x100000007` 原生风格退出码与直接 Node 子进程一致。以上为单次本地 x64 运行，覆盖 DSH 声明范围的两个端点版本；中间版本仍以 `workflow_dispatch` 的手动多版本工作流验证为准。

## 4. 手动核对与未自动化

以下项目目前不在 `npm test` 中，缺口细节见 [LIMITATIONS.md](LIMITATIONS.md) 第 3 节；其中标为手工核对的观察不属于 2026-12-28 的自动化测试快照。

- **arm64 实机**：没有 arm64 Windows 设备，未在 arm64 上运行真实 MXC 集成或完整测试；仅由单元测试验证架构到随包可执行文件的选择，实际 BaseContainer 行为仍需实机验证。
- **真实 DSH 集成**：真实 DSH PTC `code run` 端到端、DSH 私有 runner 的 Job 超时/取消、真实 OS 控制台信号（如 Ctrl+C）均未自动化。自动化只覆盖直接终止 runner、控制模式直接终止 runner、fake 执行器的进程内信号模拟，以及第 2.5 节的 PTC worker 中间层。
- **隔离 headless**：用离线 mock 或真实模型 key 的隔离 headless profile 端到端不在当前测试集内，当前实现未重新验证该场景。
- **pwsh 行为**：MXC 只读下 `LanguageMode` 为 `FullLanguage`、命名管道服务器与管道 stdio 可用等观察结果为手动核对（MXC `1.3.0`，不计入 2026-12-28 快照）；`pwsh 7` / Windows PowerShell 5.1 的 `-EncodedCommand`/`-OutputFormat Text` 评估结论见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 第 3.7 节，与 DSH 提示的差异见 [LIMITATIONS.md](LIMITATIONS.md)。
- **JDK 可写性探测**：MXC `1.3.0`、JDK 25 下的 `Files.isWritable`/`AccessCheck` 与真实写入差异、JDK zipfs 影响为手工核对，不计入 2026-12-28 快照，也未纳入当前测试集；观察见 [LIMITATIONS.md](LIMITATIONS.md) 第 1 节。
- **路径与文件系统矩阵**：映射网络驱动器、`\\?\Volume{GUID}`、扩展本地路径、长路径、8.3 短路径、非 `C:`/`D:` 盘符与可写根内重解析点逃逸未完整验证。
- **真实互联网与日常 profile**：真实互联网访问、日常 Web/Desktop profile 的插件展示与升级流程未专项验收。
- **崩溃与强杀边界**：MXC 启动窗口强杀、DSH 创建→Assign 窗口强杀与强杀后的完整清理保证未覆盖；受测的直接终止路径见第 2.4/2.5 节与 [LIMITATIONS.md](LIMITATIONS.md)。

## 相关文档

- [README](../README.md)：项目概览与入口
- [ARCHITECTURE.md](ARCHITECTURE.md)：架构、控制通道、生命周期与失败分类
- [MXC-INTEGRATION.md](MXC-INTEGRATION.md)：MXC 执行器、T1 校验、行为约束与 one-shot 配置
- [DECISIONS.md](DECISIONS.md)：D1–D13 决策与已知差异
- [LIMITATIONS.md](LIMITATIONS.md)：安全/语义限制与验证缺口
- [DEVELOPMENT.md](DEVELOPMENT.md)：开发命令、打包与升级重验流程
