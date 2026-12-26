# 开发与发布

> **状态：** 仓库版本 `0.1.3`，依赖 `@microsoft/mxc-sdk@1.3.0`。live `web` profile 已安装 `0.1.3`（`file:` 包，安装版本已核对）；live PTC `code run` 端到端仍待复测。本文件记录开发命令、打包流程、目录职责、版本状态、实现状态与升级重验清单；测试命令细节与结果见 [测试与验证](TESTING.md)，tarball 安装见 [安装与使用](INSTALLATION.md)。

相关文档：[README](../README.md)、[安装与使用](INSTALLATION.md)、[架构与运行流程](ARCHITECTURE.md)、[MXC 接入与实测记录](MXC-INTEGRATION.md)、[设计决策](DECISIONS.md)、[已知限制](LIMITATIONS.md)、[测试与验证](TESTING.md)。

## 开发环境

| 项 | 要求 |
| --- | --- |
| 平台 | Windows（`win32`）；bundle 仅在此平台生效；MXC ProcessContainer 要求受支持的 Windows 11 24H2+ build（26H2 ≥ `26300.9550`），以运行时探测为准 |
| Node.js | `^24.22.3 \|\| >=26.13.1`（`engines.node`）；本机验证 Node `v26.15.0` |
| DSH | `>=0.3.0-rc.1`（`engines.dsh`）；当前主机 `0.3.0-rc.5` |
| MXC | `@microsoft/mxc-sdk@1.3.0`（精确锁定；仅使用 BaseContainer T1；不需要可选 NVX runtime） |

完整环境要求与安装脚本提示（`koffi`/`node-pty`）见 [安装与使用](INSTALLATION.md)。

## 常用命令

```powershell
npm install
# 可选：让测试从已安装的 DSH 解析 peer；未设置时回退到仓库 devDependencies
$env:DSH_INSTALL_DIR = '<DSH 安装目录>'
npm test
npm run pack:dist
```

- `npm test` 以 `node --test --test-concurrency=1 "test/*.test.mjs"` 串行运行。DSH peer 解析规则、在 MXC 沙箱外运行完整 MXC 集成用例的要求、覆盖率命令与当前验证证据统一见 [测试与验证](TESTING.md)。
- `npm run pack:dist` 生成发布包，流程见下节。
- Runner 手动 CLI（调试用）：`node runner.js --policy <base64url-json> -- <argv...>`；无效输入会以 `mxc-runner: ...` + 退出码 127 拒绝且不启动工作负载。payload 形状见 [架构与运行流程](ARCHITECTURE.md)，相关测试见 [测试与验证](TESTING.md)。
- `.gitattributes` 强制 LF；文档存在性、本地链接与行尾由 `test/manifest.test.mjs` 检查，修改后可用 `git add --renormalize .` 与 `git ls-files --eol` 核对。

## 打包与发布流程

```powershell
npm run pack:dist
```

- 脚本实际执行 `npm pack --pack-destination dist --cache .npm-cache`。
- 产物写入 `dist/local-dsh-sandbox-mxc-<version>.tgz`，版本号取自 `package.json`。当前 `0.1.3` 的包为 `dist/local-dsh-sandbox-mxc-0.1.3.tgz`（已生成）。
- 打包使用仓库根目录下的 `.npm-cache/`，不依赖全局 npm cache；`dist/` 与 `.npm-cache/` 均被 `.gitignore` 忽略，不进版本库。
- 使用仓库内 cache 是为了与全局 cache 隔离。历史上受限终端写入全局 cache 曾出现 EPERM，因此脚本固定使用仓库内 cache；这不代表当前环境存在权限问题。
- 安装 tarball 的示例（PowerShell，仓库根目录）：

  ```powershell
  dsh plugin --profile <profile> add '.\dist\local-dsh-sandbox-mxc-0.1.3.tgz'
  ```

  安装会记录为 `file:` 依赖；更多安装、升级与卸载命令见 [安装与使用](INSTALLATION.md)。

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
| `src/t1.js` | `assertPlatformSupport`、`assertAvailableBackends`、`assertRequestProbe`（含全部 UI 能力）、SDK 加载、host/request 预检 |
| `src/paths.js` | Windows 完全限定路径、卷根、覆盖判断、去重、盘符枚举、现有目录 canonical 化 |
| `src/win32-command.js` | Windows 命令行精确序列化与长度/NUL/形状校验 |
| `src/contract.js` | 127/前缀、denial 签名、runner failure 规则、`partial` |
| `src/errors.js` | 单行限长错误详情 |
| `cordis.patch.yml` | 禁用内置 `sandbox` 行，插入 `sandbox-mxc` 行；其他消费者保持不变 |
| `locale/{en,zh}.json` | Plugin Manager 显示元数据 |
| `docs/` | 按主题拆分的文档，见下方列表 |
| `test/` | 清单/行尾、单元、provider、runner 集成测试与支持文件 |
| `icon.svg` | 插件图标 |
| `package.json` | 插件清单：版本、`engines`、`exports`/`files`、`scripts`（`test`、`pack:dist`）、`dsh.bundle` 声明与 MXC SDK 依赖 |

仓库现有八份文档：[README](../README.md)（仓库根），以及 `docs/` 下的 [安装与使用](INSTALLATION.md)、[架构与运行流程](ARCHITECTURE.md)、[MXC 接入与实测记录](MXC-INTEGRATION.md)、[设计决策](DECISIONS.md)、[已知限制](LIMITATIONS.md)、[测试与验证](TESTING.md)、[开发与发布](DEVELOPMENT.md)。

## 当前版本与发布状态

- 插件版本 `0.1.3`（`package.json`）；MXC SDK 精确锁定为 `1.3.0`（`package-lock.json` 与 `test/manifest.test.mjs` 断言一致）。
- 发布包 `dist/local-dsh-sandbox-mxc-0.1.3.tgz` 已生成；`dist/` 被 git 忽略。
- live `web` profile 已安装 `0.1.3`（`file:` 包，安装版本已核对）。
- live PTC `code run` 端到端仍待复测；该路径的验证记录见 [测试与验证](TESTING.md)。
- 当前验证证据见 [测试与验证](TESTING.md)，已知限制与缺口见 [已知限制](LIMITATIONS.md)。

## 版本历史

| 版本 | 变更 |
| --- | --- |
| `0.1.0` | 初始 provider/runner 基线（MXC BaseContainer T1）。 |
| `0.1.1` | 修复 PTC `code run` 的 `LOCALAPPDATA`：provider 每次 `confine()` 读取 Host 值并传递，runner 增加用户已知目录兜底（不使用 `TEMP`/`TMP`）。 |
| `0.1.2` | 桥接 DSH 子进程控制通道（fd 7）：仅 `DSH_SUBPROCESS_CONTROL=pipe` 时启用，容器内 bridge + runner 侧 proxy。 |
| `0.1.3` | 升级并精确锁定 `@microsoft/mxc-sdk@1.3.0`；新增 `pack:dist` 打包流程（仓库内 cache）并生成发布包。 |

## 实现状态与后续工作

已完成：

- [x] MXC BaseContainer（T1）provider/runner 基线（0.1.0）：共享 T1-only 校验、fail closed、host 校验成功缓存与并发冷启动 single-flight、runner 请求级 probe。
- [x] 调研 MXC 1.2.0 的 T1 边界与 UI/文件系统/ACL/temp/网络/拒绝分类，并核对 Node/OS 要求与可选 NVX runtime（不需要）；升级并精确锁定 MXC SDK `1.3.0`，同步 lockfile 与 manifest 断言，核对 typed V1/T1 字段、环境变量覆盖限制、PTY 与新增 dev-only services（无破坏性变化；见 [MXC 接入与实测记录](MXC-INTEGRATION.md)）。
- [x] DSH 策略与请求映射：ambient 读、workspace/额外可写根、UI、固定 allow-all 网络、路径/卷根校验；runner 的 argv 序列化、继承 stdio、退出码转发、信号处理与 dispose。
- [x] PTC `code run` 最小环境的 `LOCALAPPDATA` 修复（0.1.1）：provider 每次 `confine()` 读取 Host 值，runner 使用 Host hint 或用户目录兜底（忽略 `TEMP`/`TMP`）。
- [x] DSH 子进程控制通道 fd 7 桥接（0.1.2）：仅 marker 存在时启用，`MXC1` 帧、raw fallback、双向背压、target 启动失败分类、缺少 fd 7 的启动前 fail closed；真实 MXC 端到端、帧/代理测试与直接终止清理验证（细节见 [架构与运行流程](ARCHITECTURE.md)）。
- [x] 校准 `denialSignatures`、`runnerFailureRules` 与 `enforcement: partial`，区分启动前失败与工作负载退出/拒绝。
- [x] `describe()` 保持 `undefined`（受 DSH runner 联合类型限制）。
- [x] 自动化测试、假 SDK 失败分类、真实 MXC 集成、隔离 headless 端到端（离线 mock）、额外可写根、启动失败分类与超时/取消/清理验证；MXC SDK `1.3.0` + 当前 DSH 的完整测试与覆盖率验证已在 MXC 沙箱外完成，范围与当前证据见 [测试与验证](TESTING.md)。
- [x] 评估 `pwsh -EncodedCommand` 专用路径；确认 CLIXML、5.1 回退、长度与覆盖面代价后未采用，保留通用 Windows 命令行序列化（见 [MXC 接入与实测记录](MXC-INTEGRATION.md)）。
- [x] 0.1.3 版本升级、`pack:dist` 打包流程与发布包生成。
- [x] 将 `0.1.3` 安装到 live `web` profile（`file:` 包，安装版本已核对）。

仍待完成：

- [ ] live PTC `code run` 端到端复测（live `web` profile 已安装 `0.1.3`，但该路径尚未验收）。
- [ ] MXC 专属 Config Schema（读取范围、额外只读根、网络、deny 列表、内部 timeout 等）；当前为固定决策实现，见 [设计决策](DECISIONS.md) D6。
- [ ] 真实模型 key（`DEEPSEEK_API_KEY` 路径）、真实互联网、映射网络驱动器/`\\?\Volume{GUID}`/长路径、崩溃/启动窗口、可写根内重解析点逃逸、DSH Job 超时自动化的完整验证矩阵。
- [ ] DSH 上游提供 MXC runner 身份后再评估 `describe()` 的返回值。

其余验证缺口与限制见 [已知限制](LIMITATIONS.md)。

## 依赖升级与重验流程

升级 DSH 或 `@microsoft/mxc-sdk` 时逐项重验：

1. `getPlatformSupport`/`getAvailableBackends`/`probe` 字段与 T1 事实；`needsDaclAugmentation`、`baseContainerApiPresent`、`ingressHostLoopbackAllow`、全部 `processcontainer` 条目、10 项 `uiCapabilities` 与 warnings 语义。
2. `readonlyPaths` 卷根级联读、`readwritePaths` 卷根不级联、写根物理路径约束、UNC/设备路径/扩展路径识别。
3. UI 默认行为与 `disable: false`；`node`/`pwsh`/`.NET` 启动。
4. PSEC `TEMP`/`TMP`/`LOCALAPPDATA` 重定向、正常退出与直接终止后的清理、三并发 profile 隔离；PTC `code run` 最小环境与 provider 每次 `confine()` 的 Host `LOCALAPPDATA` hint。
5. `spawnWithExtendedOptions({stdio:'inherit'})`、退出码（含负值/大 32 位值）、wait 结果形状、dispose/Job 清理；`spawn` 拒绝语义。
6. DSH 控制通道合同：`DSH_SUBPROCESS_CONTROL`/fd 7 的创建模式（当前 `'overlapped'`）、marker 与 PTC worker 的启动环境、`openInheritedControlChannel` 的 fd 编号、`code run` 的 stdin ignore 假设；若 DSH 改变控制管道实现，需同步调整 bridge/proxy 并重跑真实 PTC 端到端。
7. DSH runner failure/denial 分类与 `describe()`/headless JSON 呈现。
8. 全部单元/假 SDK/集成测试与隔离 headless 端到端（含 `--add-dir`、Host hint/用户目录兜底与空值、TEMP/TMP 不参与推导、硬超时、并发与直接终止清理）；复核 wrapper 命令行完整长度校验与并发冷启动合并（single-flight）host 校验。
9. pwsh 语言模式、命名管道/管道 stdio 与 DSH `pwsh` 提示文本是否仍然不一致；若引入 `-EncodedCommand`，重验 CLIXML/`-OutputFormat Text`、5.1 回退与长度上限。

当前 `1.3.0` SDK 的升级评估与验证记录见 [MXC 接入与实测记录](MXC-INTEGRATION.md) 与 [测试与验证](TESTING.md)。

## 参考资料与开发入口

- DSH 安装版本文档（本机 `D:\DevelopmentTool\nodejs\node_modules\@deepseek-ai\dsh\docs`）：`docs/subsystems/sandbox.md`、`docs/user/develop/basic/publish.md`、`docs/config-catalog.md`、`docs/tool-catalog.md`。
- `@deepseek-ai/dsh-sandbox`：`SandboxProvider`、`ConfinedArgv`、`SandboxUnavailableError`、`SandboxInvalidRootError`。
- `@deepseek-ai/dsh-sandbox-local`：内置 Windows ACL backend（`windows-acl`）的替换目标。
- Microsoft MXC：<https://github.com/microsoft/mxc>、<https://learn.microsoft.com/windows/apps/develop/mxc/>、<https://www.npmjs.com/package/@microsoft/mxc-sdk>。
- MXC 专项调研来源（本地 MXC checkout 文档、SDK CHANGELOG、源码引用等）见 [MXC 接入与实测记录](MXC-INTEGRATION.md)，本文件不重复。
- 本仓库文档：见下方相关文档。

## 相关文档

- [README](../README.md)：项目概览与入口
- [安装与使用](INSTALLATION.md)：安装、验证、升级与卸载
- [架构与运行流程](ARCHITECTURE.md)：架构、控制通道与生命周期
- [MXC 接入与实测记录](MXC-INTEGRATION.md)：MXC 实测、调研与升级记录
- [设计决策](DECISIONS.md)：D1–D8 与已知差异
- [已知限制](LIMITATIONS.md)：完整限制与验证缺口
- [测试与验证](TESTING.md)：测试套件与验证记录
