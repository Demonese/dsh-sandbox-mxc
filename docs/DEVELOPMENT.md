# 开发与发布

本文记录开发命令、打包发布、目录职责、文档约定、当前实现状态与升级重验流程；测试命令细节与验证快照见 [测试与验证](TESTING.md)，安装与使用见 [安装与使用](INSTALLATION.md)，MXC 执行器接口见 [MXC 执行器与接口](MXC-INTEGRATION.md)。

## 开发环境

平台、Node.js、DSH 与 Windows build 要求见 [安装与使用](INSTALLATION.md) 的“环境要求”；bundle 仅在 Windows（`win32`）生效，主机能力以运行时 host probe 为准。

仓库的 `npm install` 会安装开发依赖，其中包括精确锁定的 `@microsoft/mxc-sdk@1.3.0`。它只用于提供和比对随包 `wxc-exec.exe` 二进制；插件运行时不加载该 SDK，运行时 npm 依赖只有配置 schema 工具 `@deepseek-ai/schemastery`。

该 SDK 的开发依赖还会带入 `koffi` 与 `node-pty`，其安装脚本可能被包管理器阻止；确认依赖来源可信后可在安装时使用 `--ignore-scripts`。插件运行时与测试均不依赖这两个包的构建产物。

## 常用命令

```powershell
npm install
# 可选：让测试从已安装的 DSH 解析 peer；未设置时回退到仓库 devDependencies
$env:DSH_INSTALL_DIR = '<DSH 安装目录>'
npm test
npm run pack:dist
```

其中 `<DSH 安装目录>` 指 `DSH_INSTALL_DIR` 指向的 `@deepseek-ai/dsh` 包目录（同 [测试与验证](TESTING.md) 第 1 节）。

- `npm test` 以 `node --test --test-concurrency=1 "test/*.test.mjs"` 串行运行。DSH peer 解析规则、完整测试必须在 MXC 沙箱外运行的要求、覆盖率命令与验证记录统一见 [测试与验证](TESTING.md)。
- `npm run pack:dist` 生成发布包，流程见下节。
- Runner 手动 CLI（调试用）：`node runner.js --policy <base64url-json> -- <argv...>`；无效输入的行为见 [测试与验证](TESTING.md) 第 1 节，payload 形状见 [架构与运行流程](ARCHITECTURE.md)。
- `.gitattributes` 强制 LF；文档存在性、本地链接与行尾由 `test/manifest.test.mjs` 检查，修改后可用 `git add --renormalize .` 与 `git ls-files --eol` 核对。

## 打包与发布流程

```powershell
npm run pack:dist
```

- 脚本实际执行 `npm pack --pack-destination dist --cache .npm-cache`。
- 产物写入 `dist/chuikingshek-dsh-sandbox-mxc-<version>.tgz`，版本号取自 `package.json`。
- 打包清单（`package.json` 的 `files`）包含运行时、`docs/`、`README.md`、`LICENSE` 与 `bin/`；`bin/` 中的 x64/arm64 `wxc-exec.exe` 及上游许可文本随包发布，`test/` 与 `samples/` 不随包发布。
- 打包使用仓库根目录下的 `.npm-cache/`，不依赖全局 npm cache；`dist/` 与 `.npm-cache/` 均被 `.gitignore` 忽略，不进版本库。
- 使用仓库内 cache 是为了与全局 cache 隔离：受限终端写入全局 cache 可能失败，因此脚本固定使用仓库内 cache。
- 可用 `npm pack --dry-run --cache .npm-cache` 检查发布包文件清单与两份二进制的大小。
- 安装 tarball 的命令与 `file:` 依赖说明见 [安装与使用](INSTALLATION.md) 的“从发布包安装”与“升级与回滚”。
- tarball 仍用于 GitHub Releases 等固定快照分发；npm 发布走下面的暂存流程。

### 发布到 npm

npm 发布使用暂存发布（staged publishing）：先上传暂存版本，再由维护者在 npmjs.com 管理面板完成 2FA 批准（或执行需要 2FA 的 `npm stage approve`）。

```powershell
npm test
npm stage publish --access public
npm stage list
npm stage view <stage-id>
# 在 npmjs.com 管理面板完成 2FA 批准，或：
npm stage approve <stage-id>
```

- 完整 `npm test` 需要在 MXC 沙箱外执行，见 [测试与验证](TESTING.md)。
- `npm stage publish` 打包当前目录并上传暂存版本，不需要 2FA；暂存版本在批准前不可安装。它和 `npm publish` 一样遵守 `package.json` 的 `files` 清单，并在 `private` 为 `true` 时拒绝。
- `npm stage publish` 与 `npm publish` 共享 semver 版本索引，同一版本不能重复暂存；暂存时指定的 tag 之后不可修改，需要改 tag 时先用 `npm stage reject <stage-id>`（需要 2FA）再重新暂存。
- `npm stage approve`、`npm stage reject` 需要 2FA；`npm stage list`、`npm stage view`、`npm stage download` 不需要。
- 批准后可按 [安装与使用](INSTALLATION.md) 的“从 npm 安装”安装并验证。

## 目录结构与模块职责

下表列出主要路径与职责。

| 路径 | 职责 |
| --- | --- |
| `index.js` | 插件入口：具名导出 `apply(ctx, config)`、`Config` 与 `MxcSandboxProvider` |
| `src/plugin.js` | bundle 入口实现：导出 Schemastery `Config`（`sessionTempRoot`）、校验配置、等待旧 provider 释放后挂载 |
| `client.js` | Web 插件详情页的浏览器 bundle：使用 `plugins.bundle.config`（以包名为 key）展示支持状态，读取 Host 过滤后的数据，使用基线 React 与 `ctx.locale` |
| `runner.js` | MXC runner 入口：CLI → payload → request → one-shot 配置 → probe → 信号处理 → 直接启动 `wxc-exec`（普通/控制模式）→ wait 或 bridge proxy → dispatch failure 判定 → exitCode → 释放 |
| `src/provider.js` | `confine()`：策略映射、会话临时目录准备与 workspace 重叠检查、argv/完整 wrapper 校验、同步 host T1 探测与成功缓存、返回 runner argv/执行事实 |
| `src/policy.js` | DSH `SandboxPolicy` → runner payload；ambient 盘符根、workspace/额外根、卷根与 UNC 拒绝 |
| `src/prompt.js` | 模型上下文 `sandbox:policy` 文本处理：移除 DSH 描述 Windows 额外可写根限制的固定句，并在改写时改名为 `sandbox:policy:mxc`，使 `refreshContext` 保留改写结果 |
| `src/runner-policy.js` | payload v1 schema、base64url 编解码、大小上限、模式不变量 |
| `src/runner-cli.js` | 严格解析 `--policy <payload> -- <argv...>` |
| `src/runner-request.js` | runner 侧 MXC 请求构建：cwd、写路径/会话 temp 物理校验、环境与 `DSH_MXC_SESSION_TEMP`、UI/网络、命令序列化、普通 exec bridge 或控制 bridge 包装 |
| `src/base-container.js` | 通过随包 `wxc-exec --probe` 执行 host/请求 T1 校验；`assertRequestProbe`、`preflightBaseContainerHost`、`probeBaseContainerRequest` |
| `src/support-status.js` | 过滤 `wxc-exec --probe` 白名单字段并计算插件详情页支持状态 |
| `src/settings-route.js` | 在可选 `connection` 服务存在时注册 `GET /api/sandbox-mxc/support-status` owner-only 路由；headless/ACP 不注册 |
| `src/wxc-config.js` | runner 请求转换为 `wxc-exec --config-env` 的 one-shot 1.0.0 配置 |
| `src/wxc-exec.js` | 按 `process.arch` 选择随包 x64/arm64 `wxc-exec.exe`；同步/异步 probe、stdio 启动、环境构造与失败诊断 |
| `src/wxc-failure.js` | 跟踪/转发 stderr，解析末行 MXC 错误信封并识别 wxc-exec dispatch failure，提供控制模式 stderr tap |
| `src/subprocess-control.js` | DSH 控制 marker 检测、fd 7 继承 Socket 打开、bridge argv 构造 |
| `src/control-frames.js` | bridge 帧编解码（`MXC1`/类型/长度）与 raw fallback |
| `src/control-bridge.js` | MXC 容器内 bridge：启动目标、fd 7/stdio 转发与背压；存在会话 temp 时重设目标 `TEMP`/`TMP`/`TMPDIR` |
| `src/session-temp.js` | 会话临时目录根校验、session id 哈希、`<root>\<hash>\tmp` 创建/物理校验、workspace 重叠拒绝与环境重写工具 |
| `src/exec-launcher.js` | 普通模式会话 temp 包装器的路径与 argv 构造 |
| `src/exec-bridge.js` | MXC 容器内普通模式包装器：读取 `DSH_MXC_SESSION_TEMP`、启动目标、透传 stdio/退出码与启动失败契约 |
| `src/control-proxy.js` | runner 侧 MXC pipes ↔ 继承 fd 7 代理、解码、排空与关闭 |
| `src/local-app-data.js` | 每次 `confine()` 读取 Host `LOCALAPPDATA`，并实现 runner 侧用户已知目录兜底（明确忽略 `TEMP`/`TMP`） |
| `src/paths.js` | Windows 完全限定路径、卷根、覆盖判断、去重、盘符枚举、现有目录 canonical 化 |
| `src/win32-command.js` | Windows 命令行精确序列化与长度/NUL/形状校验 |
| `src/contract.js` | 127/前缀、denial 签名、runner failure 规则、`partial` |
| `src/errors.js` | 单行限长错误详情 |
| `cordis.patch.yml` | 禁用内置 `sandbox` 行，插入 `sandbox-mxc` 行；其他消费者保持不变 |
| `locale/{en,zh}.json` | Plugin Manager 显示元数据；详情页文案由 `client.js` 注册到 `ctx.locale` |
| `docs/` | 按主题拆分的文档，见下方列表 |
| `test/` | 清单/行尾、单元、客户端 bundle、provider、fake 执行器、runner 集成与支持文件 |
| `scripts/` | GitHub Actions 辅助脚本：顺序安装并测试各 DSH 版本、汇总结果并设置最终状态；由工作流调用，不随 npm 包发布 |
| `icon.svg` | 插件图标 |
| `bin/` | 随包执行器：`bin/wxc-exec.exe`（x64）与 `bin/arm64/wxc-exec.exe`（arm64）；上游 MIT 许可见 `bin/wxc-exec.LICENSE.md` |
| `samples/` | 本地验证记录样例，不随包发布 |
| `package.json` | 插件清单：版本、`license`、`engines`、`exports`/`files`、`publishConfig`、`repository`/`homepage`/`bugs`、`scripts`（`test`、`pack:dist`）、`dsh.bundle` / `dsh.client` 声明、运行时依赖（仅 `@deepseek-ai/schemastery`）与开发依赖 |
| `LICENSE` | MIT 许可文本 |

项目文档共八份：根目录的 [README](../README.md)，以及 `docs/` 下的 [安装与使用](INSTALLATION.md)、[架构与运行流程](ARCHITECTURE.md)、[MXC 执行器与接口](MXC-INTEGRATION.md)、[设计决策](DECISIONS.md)、[限制与验证缺口](LIMITATIONS.md)、[测试与验证](TESTING.md)、[开发与发布](DEVELOPMENT.md)。仓库另有 `samples/` 下两篇本地验证记录与 `bin/wxc-exec.LICENSE.md` 上游许可文本，不计入这八份。

## 文档约定

- **不写本机状态**：插件安装状态、当前主机与工具版本、构建产物是否存在、本机绝对路径、本机包管理器行为等属于开发环境状态，换一台机器即失效，不写进文档；命令示例用占位符（如 `<仓库路径>`、`<DSH 安装目录>`、`<version>`）。验证快照中的环境版本属于必要的复现条件，按约定标注。
- **验证结果只以快照形式记录**：测试结果、覆盖率、实验表、已验证的版本范围、性能数字等必须带环境与日期，并注明换机器或换版本后需重跑；不使用“当前”“本机”口吻描述环境状态。
- **要求、事实与缺口分开写**：版本要求范围、MXC/DSH 行为事实、设计与流程与环境无关，按正常维护；验证缺口按项目级描述，不挂在具体 profile 或机器上。
- **改动文档时先分类**：每条陈述先判断属于“要求/事实”（保留）、“验证快照”（带环境与日期）还是“本机状态”（删除）。`test/manifest.test.mjs` 只检查文档存在性、本地链接与行尾，不检查这些约定。

## 当前版本与发布状态

- 插件版本以 `package.json` 为准；发布包名由版本号生成，`dist/` 被 git 忽略，不随仓库分发。
- `@microsoft/mxc-sdk` 仅在 `devDependencies` 中精确锁定为 `1.3.0`；运行时不加载 SDK。运行时 npm 依赖只有配置 schema 工具 `@deepseek-ai/schemastery`（`~3.20.1`）。
- `peerDependencies` 保留 `@deepseek-ai/dsh-sandbox`，由 DSH 宿主提供；`bin/` 包含 x64 与 arm64 两份执行器及上游许可文本。
- 验证快照、覆盖率说明与手工验证范围见 [测试与验证](TESTING.md)；其余限制见 [限制与验证缺口](LIMITATIONS.md)。

## 实现状态与后续工作

已实现并纳入当前代码：

- 直接调用随包 `wxc-exec.exe` 的 one-shot 执行路径（无运行时 SDK/FFI；运行时 npm 依赖只有 `@deepseek-ai/schemastery`）。
- x64/arm64 架构选择与不支持架构的启动前失败；两份二进制的固定哈希校验。
- provider/runner 两层 T1 与 10 项 UI 能力校验；provider 同步 host probe 成功缓存；runner 对实际 one-shot 配置复验。
- DSH `read-only` / `workspace-write` 策略映射、ambient 读、额外可写根、卷根/UNC/物理路径约束。
- 模型上下文中的额外可写根提示处理：移除 DSH 描述 Windows 额外可写根限制的固定句，避免提示与进程层实际授权矛盾（见 D10）。
- `LOCALAPPDATA` Host hint 与已知目录兜底、最小环境启动、PSEC temp/profile 处理。
- 可选的 `sessionTempRoot` 配置：按 `sessionId` 创建持久临时目录，普通/控制模式包装器重设 target 及其后代的 `TEMP`/`TMP`/`TMPDIR`，并保留 `LOCALAPPDATA` 每轮容器 profile 的语义。
- DSH fd 7 控制通道的容器内 bridge 与 runner 侧 proxy，以及真实 PTC worker 的中间层自动化。
- wxc-exec dispatch failure 的退出码/最终 stderr 信封识别与归一化，以及 stderr 超长最终行的回归覆盖。
- 插件发布包、文档与完整测试（验证快照见 [测试与验证](TESTING.md)）。

仍待完成或需实机验证：

- [ ] 在真实 arm64 Windows 设备上运行 host probe、完整测试、控制通道与清理验证。
- [ ] 真实 DSH PTC `code run` 端到端、DSH 私有 runner 的 Job 超时/取消，以及真实 OS 控制台信号的验收。
- [ ] 在当前实现上重跑隔离 headless 端到端（离线 mock）与覆盖率，并记录新的验证快照。
- [ ] 补齐 [限制与验证缺口](LIMITATIONS.md) 第 3 节所列验证矩阵（真实互联网、路径/重解析点、崩溃/启动窗口、日常 Web/Desktop profile）。
- [ ] 评估其余 MXC 配置项（读取范围、额外只读根、网络、deny 列表、内部 timeout 等）；当前 `Config` 只有 `sessionTempRoot`，其余为固定决策实现，见 [设计决策](DECISIONS.md) D6。
- [ ] DSH 上游提供 MXC runner 身份后，再评估 `describe()` 的返回值。

## 依赖升级与重验流程

升级 `@microsoft/mxc-sdk` 或替换随包执行器时：

1. 精确更新 `package.json`/`package-lock.json` 中的 SDK 开发依赖；不要把 SDK 加入运行时依赖。按 [MXC 执行器与接口](MXC-INTEGRATION.md) 第 5 节替换 `bin/` 下的两份 `wxc-exec.exe`，更新 `test/manifest.test.mjs` 的 SHA-256，并核对 PE 机器类型。
2. 核对 `wxc-exec --help`/`--probe` 的 one-shot 契约版本、`--config-env`、probe 退出码、T1/UI 字段、错误信封格式与 `src/wxc-config.js`、`src/base-container.js`、`src/wxc-failure.js` 一致；若契约变化，同步修改实现与测试。
3. 在 MXC 沙箱外运行完整测试，并重验 wxc-exec 启动的 Job/清理、dispatch failure 判定、控制通道与真实 MXC 集成用例。

升级 DSH 时逐项重验：

1. `SandboxProvider`/`ConfinedArgv` 接口、`SandboxPolicy.sessionId`、`SandboxInvalidRootError`、`SandboxPreparationError`、`classifyRunnerFailure`/`matchesSignature` 与 `describe()`/headless JSON 行为；`Config` 的 Schemastery 校验与 `apply(ctx, config)` 传参。
2. `dsh-subprocess-local` 的 fd 7 创建模式（当前为 `"overlapped"`）、`DSH_SUBPROCESS_CONTROL=pipe` marker、PTC worker 启动环境与 argv、`openInheritedControlChannel` 的 fd 编号；若 DSH 改变控制管道实现，调整 bridge/proxy 并重跑 PTC 端到端。
3. `test/ptc-worker.test.mjs` 的 worker 解析、版本匹配与协议夹具；真实 worker 宣告 `ready` 协议版本 6，wire 形状或消息格式变化应导致夹具失败。
4. DSH runner failure/denial 分类、`SandboxUnavailableError` 消息格式、`--add-dir`/权限模式行为，以及 `sandbox:policy` 提示文本中描述 Windows 额外可写根限制的固定句是否仍与 `src/prompt.js` 匹配。
5. DSH 安装内的 peer 版本与 `test/support/dsh-runtime.mjs` 回退解析；如 lockfile 的 dev peer 版本变化，更新相关测试断言。
6. MXC 只读下 pwsh 的 `LanguageMode`、命名管道/管道 stdio 与 DSH `pwsh` 提示文本的差异（事实见 [LIMITATIONS.md](LIMITATIONS.md) 第 1 节，评估见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 第 3.7 节）；若引入 `-EncodedCommand`，重验 CLIXML/`-OutputFormat Text`、Windows PowerShell 5.1 回退与长度上限。
7. DSH 的 `sandbox-policy` 是否继续为会话调用携带 `sessionId`，以及 `cordis.patch.yml` 中 `sandbox-mxc` 行的 `config.sessionTempRoot` 能在热重载后按新配置创建/选择目录；这决定会话级持久 temp 是否仍按预期工作。

升级 Node（尤其是 Windows libuv 子进程管理）时，重验直接终止 runner 后的 `wxc-exec`/MXC Job 清理、stdio 继承、普通 `exec-bridge.js` 与 `control-bridge.js` 的环境/退出码透传、overlapped fd 7 行为与同步子进程限制；升级 Windows 时重验 host probe、UI 能力、卷根级联、PSEC temp/profile 与 Job 清理。

## 参考资料与开发入口

- DSH 随包文档（`<DSH 安装目录>/docs`）：`subsystems/sandbox.md`、`user/develop/basic/publish.md`、`config-catalog.md`、`tool-catalog.md`。
- `@deepseek-ai/dsh-sandbox`：`SandboxProvider`、`ConfinedArgv`、`SandboxUnavailableError`、`SandboxInvalidRootError`。
- `@deepseek-ai/dsh-sandbox-local`：内置 Windows ACL backend（`windows-acl`）的替换目标。
- Microsoft MXC：<https://github.com/microsoft/mxc>、<https://learn.microsoft.com/windows/apps/develop/mxc/>、<https://www.npmjs.com/package/@microsoft/mxc-sdk>。
- MXC 专项调研来源（上游仓库文档、SDK CHANGELOG、源码引用等）见 [MXC 执行器与接口](MXC-INTEGRATION.md)，本文件不重复。
- 本仓库文档：见下方相关文档。

## 相关文档

- [README](../README.md)：项目概览与入口
- [安装与使用](INSTALLATION.md)：安装、验证、升级与卸载
- [架构与运行流程](ARCHITECTURE.md)：架构、控制通道与生命周期
- [MXC 执行器与接口](MXC-INTEGRATION.md)：执行器来源、T1 判定、行为约束与 one-shot 配置
- [设计决策](DECISIONS.md)：D1–D13 与已知差异
- [限制与验证缺口](LIMITATIONS.md)：完整限制与验证缺口
- [测试与验证](TESTING.md)：测试套件与验证记录
