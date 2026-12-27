# 开发与发布

> **状态：** 仓库版本 `0.1.4`，依赖 `@microsoft/mxc-sdk@1.3.0`；版本与发布流程见下文“当前版本与发布状态”。本文件记录开发命令、打包流程、目录职责、版本状态、实现状态与升级重验清单；测试命令细节与结果见 [测试与验证](TESTING.md)，tarball 安装见 [安装与使用](INSTALLATION.md)。

## 开发环境

平台、Node.js、DSH 与 MXC SDK 的版本要求见 [安装与使用](INSTALLATION.md) 的“环境要求”；`koffi`/`node-pty` 安装脚本提示见同文“从发布包安装”。bundle 仅在 Windows（`win32`）生效，主机 build 要求以运行时探测为准。

## 常用命令

```powershell
npm install
# 可选：让测试从已安装的 DSH 解析 peer；未设置时回退到仓库 devDependencies
$env:DSH_INSTALL_DIR = '<DSH 安装目录>'
npm test
npm run pack:dist
```

- `npm test` 以 `node --test --test-concurrency=1 "test/*.test.mjs"` 串行运行。DSH peer 解析规则、在 MXC 沙箱外运行完整 MXC 集成用例的要求、覆盖率命令与验证记录统一见 [测试与验证](TESTING.md)。
- `npm run pack:dist` 生成发布包，流程见下节。
- Runner 手动 CLI（调试用）：`node runner.js --policy <base64url-json> -- <argv...>`；无效输入的行为见 [测试与验证](TESTING.md) 第 1 节，payload 形状见 [架构与运行流程](ARCHITECTURE.md)。
- `.gitattributes` 强制 LF；文档存在性、本地链接与行尾由 `test/manifest.test.mjs` 检查，修改后可用 `git add --renormalize .` 与 `git ls-files --eol` 核对。

## 打包与发布流程

```powershell
npm run pack:dist
```

- 脚本实际执行 `npm pack --pack-destination dist --cache .npm-cache`。
- 产物写入 `dist/chuikingshek-dsh-sandbox-mxc-<version>.tgz`，版本号取自 `package.json`；`0.1.4` 对应 `dist/chuikingshek-dsh-sandbox-mxc-0.1.4.tgz`。
- 打包清单（`package.json` 的 `files`）包含运行时、`docs/`、`README.md` 与 `LICENSE`；`package.json` 声明 `"license": "MIT"`。
- 打包使用仓库根目录下的 `.npm-cache/`，不依赖全局 npm cache；`dist/` 与 `.npm-cache/` 均被 `.gitignore` 忽略，不进版本库。
- 使用仓库内 cache 是为了与全局 cache 隔离：受限终端写入全局 cache 可能失败（曾出现 EPERM），因此脚本固定使用仓库内 cache。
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
| `index.js` | 插件入口：导出 `MxcSandboxProvider`（默认/命名导出） |
| `runner.js` | MXC runner 入口：CLI → payload → request → probe → 信号处理 → 继承 stdio / 控制模式 pipes spawn → wait 或 bridge proxy → exitCode → dispose |
| `src/provider.js` | `confine()`：策略映射、argv/完整 wrapper 校验、single-flight host T1 校验与成功缓存、返回 runner argv/执行事实 |
| `src/policy.js` | DSH `SandboxPolicy` → runner payload；ambient 盘符根、workspace/额外根、卷根拒绝 |
| `src/runner-policy.js` | payload v1 schema、base64url 编解码、大小上限、模式不变量 |
| `src/runner-cli.js` | 严格解析 `--policy <payload> -- <argv...>` |
| `src/runner-request.js` | runner 侧 MXC `ContainerRequest` 构建：cwd、写路径物理校验、环境、UI/网络、命令序列化 |
| `src/subprocess-control.js` | DSH 控制 marker 检测、fd 7 继承 Socket 打开、bridge argv 构造 |
| `src/control-frames.js` | bridge 帧编解码（`MXC1`/类型/长度）与 raw fallback |
| `src/control-bridge.js` | MXC 容器内 bridge：启动目标、fd 7/stdio 转发与背压 |
| `src/control-proxy.js` | runner 侧 MXC pipes ↔ 继承 fd 7 代理、解码、排空与关闭 |
| `src/local-app-data.js` | 每次 `confine()` 读取 Host `LOCALAPPDATA`，并实现 runner 侧用户已知目录兜底（明确忽略 `TEMP`/`TMP`） |
| `src/base-container.js` | `assertPlatformSupport`、`assertAvailableBackends`、`assertRequestProbe`（含全部 UI 能力）、SDK 加载、host/request 预检 |
| `src/wxc-config.js` | runner 的 MXC 请求转换为 `wxc-exec --config-env` 的单次配置 |
| `src/wxc-exec.js` | 按 `process.arch` 选择随包 x64/arm64 `wxc-exec.exe`；同步 probe、stdio 启动、环境构造与失败诊断 |
| `src/wxc-failure.js` | 捕获并转发 stderr，识别末行错误信封并归一化 wxc-exec dispatch failure |
| `src/paths.js` | Windows 完全限定路径、卷根、覆盖判断、去重、盘符枚举、现有目录 canonical 化 |
| `src/win32-command.js` | Windows 命令行精确序列化与长度/NUL/形状校验 |
| `src/contract.js` | 127/前缀、denial 签名、runner failure 规则、`partial` |
| `src/errors.js` | 单行限长错误详情 |
| `cordis.patch.yml` | 禁用内置 `sandbox` 行，插入 `sandbox-mxc` 行；其他消费者保持不变 |
| `locale/{en,zh}.json` | Plugin Manager 显示元数据 |
| `docs/` | 按主题拆分的文档，见下方列表 |
| `test/` | 清单/行尾、单元、provider、runner 集成测试与支持文件 |
| `icon.svg` | 插件图标 |
| `bin/` | 随包执行器：`bin/wxc-exec.exe`（x64）与 `bin/arm64/wxc-exec.exe`（arm64）；上游 MIT 许可见 `bin/wxc-exec.LICENSE.md` |
| `package.json` | 插件清单：版本、`license`、`engines`、`exports`/`files`、`publishConfig`、`repository`/`homepage`/`bugs`、`scripts`（`test`、`pack:dist`）、`dsh.bundle` 声明与 MXC SDK 依赖 |
| `LICENSE` | MIT 许可文本 |

仓库现有八份文档：[README](../README.md)（仓库根），以及 `docs/` 下的 [安装与使用](INSTALLATION.md)、[架构与运行流程](ARCHITECTURE.md)、[MXC 接入与实测记录](MXC-INTEGRATION.md)、[设计决策](DECISIONS.md)、[已知限制](LIMITATIONS.md)、[测试与验证](TESTING.md)、[开发与发布](DEVELOPMENT.md)。

## 文档约定

- **不写本机状态**：插件安装状态、当前主机与工具版本、构建产物是否存在、本机绝对路径、本机包管理器行为等属于开发环境状态，换一台机器即失效，不写进文档；命令示例用占位符（如 `<仓库路径>`、`<DSH 安装目录>`）。
- **验证结果只以快照形式记录**：测试结果、覆盖率、实验表、已验证的版本范围、性能数字等必须带环境与日期，并注明换机器或换版本后需重跑；不使用“当前”“本机”口吻。
- **要求、事实与缺口分开写**：版本要求范围、MXC/DSH 行为事实、设计与流程与环境无关，按正常维护；验证缺口按项目级描述，不挂在具体 profile 或机器上。
- **改动文档时先分类**：每条陈述先判断属于“要求/事实”（保留）、“验证快照”（带环境与日期）还是“本机状态”（删除）。`test/manifest.test.mjs` 只检查文档存在性、本地链接与行尾，不检查这些约定。

## 当前版本与发布状态

- 插件版本 `0.1.4`（`package.json`）；MXC SDK 精确锁定为 `1.3.0`（`package-lock.json` 与 `test/manifest.test.mjs` 断言一致）。
- 发布包为 `dist/chuikingshek-dsh-sandbox-mxc-0.1.4.tgz`，由 `npm run pack:dist` 生成；`dist/` 被 git 忽略，不随仓库分发。
- 验证记录见 [测试与验证](TESTING.md)，已知限制与缺口见 [已知限制](LIMITATIONS.md)。

## 版本历史

| 版本 | 变更 |
| --- | --- |
| `0.1.0` | 初始 provider/runner 基线（MXC BaseContainer T1）。 |
| `0.1.1` | 修复 PTC `code run` 的 `LOCALAPPDATA`：provider 每次 `confine()` 读取 Host 值并传递，runner 增加用户已知目录兜底（不使用 `TEMP`/`TMP`）。 |
| `0.1.2` | 桥接 DSH 子进程控制通道（fd 7）：仅 `DSH_SUBPROCESS_CONTROL=pipe` 时启用，容器内 bridge + runner 侧 proxy。 |
| `0.1.3` | 升级并精确锁定 `@microsoft/mxc-sdk@1.3.0`；新增 `pack:dist` 打包流程（仓库内 cache）并生成发布包。 |

## 实现状态与后续工作

已完成：

- [x] 0.1.0–0.1.3 各版本里程碑见上方“版本历史”；实现细节见 [架构与运行流程](ARCHITECTURE.md)。
- [x] DSH `0.4.0-rc.1` 兼容更新（2026-12-27）：PTC worker 测试夹具改为 `scoped-repl`，并通过 `@deepseek-ai/dsh-ptc-runtime-node/process` 导出解析 worker（兼容 npx 提升安装布局，并校验 worker 包版本与 DSH 安装版本一致）；完整测试在 `0.3.0-rc.5` 与 `0.4.0-rc.1` 上各 138 pass / 0 fail / 0 skip。
- [x] MXC 1.2.0 调研与 1.3.0 升级核对（T1 边界、UI/文件系统/ACL/temp/网络、Node/OS 要求与可选 NVX runtime、typed V1、环境变量覆盖限制与 dev-only services；无破坏性变化，见 [MXC 接入与实测记录](MXC-INTEGRATION.md)）。
- [x] 校准 `denialSignatures`、`runnerFailureRules` 与 `enforcement: partial`，区分启动前失败与工作负载退出/拒绝。
- [x] `describe()` 保持解析为 `undefined`（见 [设计决策](DECISIONS.md) D7）。
- [x] 评估 `pwsh -EncodedCommand` 后未采用，保留通用 Windows 命令行序列化（见 [MXC 接入与实测记录](MXC-INTEGRATION.md) §3.7）。
- [x] 全部验证范围与证据（单元、假 SDK、真实 MXC 集成、隔离 headless 离线 mock、完整测试与覆盖率）见 [测试与验证](TESTING.md)。

仍待完成：

- [ ] 真实 DSH PTC `code run` 端到端验收（尚未验收，见 [测试与验证](TESTING.md) 第 7 节；真实 PTC worker 的中间层自动化见第 2 节）。
- [ ] MXC 专属 Config Schema（读取范围、额外只读根、网络、deny 列表、内部 timeout 等）；当前为固定决策实现，见 [设计决策](DECISIONS.md) D6。
- [ ] 补齐 [已知限制](LIMITATIONS.md) 第 3 节所列验证缺口的完整矩阵（真实模型 key、真实互联网、路径矩阵、崩溃/启动窗口、重解析点逃逸、DSH Job 超时自动化）。
- [ ] DSH 上游提供 MXC runner 身份后再评估 `describe()` 的返回值。

其余验证缺口与限制见 [已知限制](LIMITATIONS.md)。

## 依赖升级与重验流程

升级 DSH 或 `@microsoft/mxc-sdk` 时逐项重验：

1. `getPlatformSupport`/`getAvailableBackends`/`probe` 的 T1 判定字段（tier、`needsDaclAugmentation`、`baseContainerApiPresent`、`ingressHostLoopbackAllow`、全部 `processcontainer` 条目、10 项 `uiCapabilities`）与 warnings 语义；完整规则见 [MXC 接入与实测记录](MXC-INTEGRATION.md) §2.2/§2.3，warnings 的三类字段见 [已知限制](LIMITATIONS.md) 第 1 节。
2. `readonlyPaths` 卷根级联读、`readwritePaths` 卷根不级联、写根物理路径约束、UNC/设备路径/扩展路径识别。
3. UI 默认行为与 `disable: false`；`node`/`pwsh`/`.NET` 启动。
4. PSEC `TEMP`/`TMP`/`LOCALAPPDATA` 重定向、正常退出与直接终止后的清理、三并发 profile 隔离；PTC `code run` 最小环境与 provider 每次 `confine()` 的 Host `LOCALAPPDATA` hint。
5. `spawnWithExtendedOptions({stdio:'inherit'})`、退出码（含负值/大 32 位值）、wait 结果形状、dispose/Job 清理；`spawn` 拒绝语义。
6. DSH 控制通道合同：`DSH_SUBPROCESS_CONTROL`/fd 7 的创建模式（当前 `'overlapped'`）、marker 与 PTC worker 的启动环境、`openInheritedControlChannel` 的 fd 编号、`code run` 的 stdin ignore 假设；若 DSH 改变控制管道实现，需同步调整 bridge/proxy 并重跑真实 PTC 端到端。`test/ptc-worker.test.mjs` 断言 `ready` 协议版本 6，并在 wire 形状或消息格式变化时失败，可作为合同变化的早期信号。
7. DSH runner failure/denial 分类与 `describe()`/headless JSON 呈现。
8. 全部单元/假 SDK/集成测试与隔离 headless 端到端（含 `--add-dir`、Host hint/用户目录兜底与空值、TEMP/TMP 不参与推导、硬超时、并发与直接终止清理）；复核 wrapper 命令行完整长度校验与并发冷启动合并（single-flight）host 校验。
9. pwsh 语言模式、命名管道/管道 stdio 与 DSH `pwsh` 提示文本是否仍然不一致；若引入 `-EncodedCommand`，重验 CLIXML/`-OutputFormat Text`、5.1 回退与长度上限。

当前 `1.3.0` SDK 的升级评估与验证记录见 [MXC 接入与实测记录](MXC-INTEGRATION.md) 与 [测试与验证](TESTING.md)。

## 参考资料与开发入口

- DSH 随包文档（`<DSH 安装目录>/node_modules/@deepseek-ai/dsh/docs`）：`docs/subsystems/sandbox.md`、`docs/user/develop/basic/publish.md`、`docs/config-catalog.md`、`docs/tool-catalog.md`。
- `@deepseek-ai/dsh-sandbox`：`SandboxProvider`、`ConfinedArgv`、`SandboxUnavailableError`、`SandboxInvalidRootError`。
- `@deepseek-ai/dsh-sandbox-local`：内置 Windows ACL backend（`windows-acl`）的替换目标。
- Microsoft MXC：<https://github.com/microsoft/mxc>、<https://learn.microsoft.com/windows/apps/develop/mxc/>、<https://www.npmjs.com/package/@microsoft/mxc-sdk>。
- MXC 专项调研来源（上游仓库文档、SDK CHANGELOG、源码引用等）见 [MXC 接入与实测记录](MXC-INTEGRATION.md)，本文件不重复。
- 本仓库文档：见下方相关文档。

## 相关文档

- [README](../README.md)：项目概览与入口
- [安装与使用](INSTALLATION.md)：安装、验证、升级与卸载
- [架构与运行流程](ARCHITECTURE.md)：架构、控制通道与生命周期
- [MXC 接入与实测记录](MXC-INTEGRATION.md)：MXC 实测、调研与升级记录
- [设计决策](DECISIONS.md)：D1–D8 与已知差异
- [已知限制](LIMITATIONS.md)：完整限制与验证缺口
- [测试与验证](TESTING.md)：测试套件与验证记录
