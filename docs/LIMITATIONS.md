# 限制与验证缺口

当前版本为 `0.1.3`（`@microsoft/mxc-sdk@1.3.0`）；live `web` profile 已安装 `0.1.3`（安装版本已核对），live PTC `code run` 端到端仍待复测。本文列出安全与语义限制、与 DSH 及内置 Windows backend 的已知差异，以及尚未覆盖的验证场景。测试命令、自动化覆盖、结果与覆盖率见 [TESTING.md](TESTING.md)；D1–D8 决策及取舍理由见 [DECISIONS.md](DECISIONS.md)；实现与请求细节见 [ARCHITECTURE.md](ARCHITECTURE.md) 和 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。

相关文档：[README](../README.md)、[ARCHITECTURE.md](ARCHITECTURE.md)、[MXC-INTEGRATION.md](MXC-INTEGRATION.md)、[DECISIONS.md](DECISIONS.md)、[TESTING.md](TESTING.md)、[DEVELOPMENT.md](DEVELOPMENT.md)。

## 1. 安全与语义限制

- **ambient 读不是读隔离**：只读模式仍可读取当前用户可读的本地卷内容（现有本地盘符根，以及未被覆盖的 workspace/cwd）；本插件不提供最小读集合或额外只读根配置。该语义与内置 Windows backend 一致，但比 MXC 推荐的最小授权更宽；这是经确认的取舍（[DECISIONS.md](DECISIONS.md) D1）。
- **`enforcement: partial` 是真实结论**：只读模式下容器 temp/profile 仍可写；宿主目录上的 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 也可能使本应只读的位置可写；本插件未使用 `deniedPaths`。因此不满足“宿主绝对零写”，不要把它当作完整写隔离（见 D3）。
- **无插件 Config Schema**：读取范围、额外只读根、网络、deny 列表、内部 timeout、是否遵守额外可写根均不可配置；`additionalWritableRoots` 的进程层支持固定开启。需要最小权限、网络拒绝、deny 列表或额外只读根时，需要重新设计配置与测试（见 D6）。
- **额外可写根与 DSH 提示文本不一致**：DSH `sandbox-policy` 的 Windows 提示仍称额外可写根只对文件工具生效、不作用于沙箱子进程；本插件实际上在进程层授予（已用 `--add-dir` 做端到端验证）。提示位于 DSH 上游，本插件无法修改。额外根必须是物理目录路径；DSH 会拒绝 8.3 短路径或符号链接形式的额外根，runner 也会拒绝物理路径不一致的写根。UNC 路径（workspace、写根、cwd，含扩展 UNC 与解析到 UNC 的目录符号链接）被 fail closed 拒绝；映射网络驱动器、Volume GUID、长路径与 8.3 路径的完整矩阵仍未验证（见第 3 节）。
- **pwsh 语义与 DSH 提示不一致**：MXC 只读实测 `LanguageMode` 为 `FullLanguage`（`[math]::Sqrt(4)` 成功），Node 命名管道服务器与 `spawnSync` 管道 stdio 均可用；DSH `pwsh` 工具描述称只读为 `ConstrainedLanguage`、两种受限模式都禁止命名管道/管道 stdio。不要依赖该提示作为 MXC 下的安全边界；文件与网络约束仍由 MXC 强制。
- **未采用 `pwsh -EncodedCommand` 专用路径**：该方案需要额外 `-OutputFormat Text` 才能避免 stderr CLIXML，Windows PowerShell 5.1 上仍会输出 CLIXML；UTF-16LE base64 约 2.67 倍膨胀会显著压低脚本长度上限，而且只覆盖 pwsh 7；其他 argv 仍需要通用序列化器。评估见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 的 PowerShell 小节。
- **每轮容器 temp 不跨调用保留**：`TEMP`/`TMP`/`LOCALAPPDATA` 指向每轮容器 profile，正常退出或直接终止 runner 后不保留；依赖固定 `%LOCALAPPDATA%` 或跨命令共享 temp 的工具需要单独验证。
- **网络固定 allow-all**：`egress.default: allow`、`ingress.default: allow`、`hostLoopback: allow`，没有 egress 过滤能力；容器内访问宿主 loopback 已验证，真实互联网访问未验证（见第 3 节）。
- **`describe()` 返回 `undefined`**：DSH 的 `SandboxRunner` 联合类型没有 MXC 身份；headless JSON 不呈现 `describe()`/`enforcement`；拒绝结果中的 `[sandbox: file access denied under <mode> mode]` 仍能正确生成。
- **错误文本**：单行、上限 512 字符（保留 code/message、折叠空白并截断），不输出结构化 details；MXC 启动错误可能包含路径与原生诊断。`cmd.exe` 在中文系统上的本地化/编码拒绝文本可能无法匹配英文 denial 签名（与内置 Windows backend 的方言限制类似）。
- **UI 能力与 warnings**：host 必须报告 10 项 `uiCapabilities` 全部为 `true`，否则 fail closed；`PlatformSupport.isolationWarnings`、`ProbeOutput.warnings` 与 `AvailableBackend.warnings` 仅作可选能力诊断（当前 MXC 仅用于 identity-less loopback proxy 查询失败），不作为 T1 事实、不阻断启动；未来 SDK 若用 warnings 表达 tier 降级，升级时需重新评估。
- **DSH 版本声明与验证范围**：`engines.dsh`/peer 声明 `>=0.3.0-rc.1`，但 `0.3.0-rc.1`/`0.3.0-rc.2` 未运行；完整测试在 `0.3.0-rc.3` 与当前 `0.3.0-rc.5` 上通过，`0.3.0-rc.4` 覆盖 `provider`/`policy`/`provider-failure` 的 peer 回退路径。版本矩阵与命令见 [TESTING.md](TESTING.md)，升级后重验清单见 [DEVELOPMENT.md](DEVELOPMENT.md)。
- **SDK spawn 边界假设**：本插件假设 `spawnWithExtendedOptions` 拒绝代表工作负载未启动/已清除。若 SDK 在原生进程已创建后才抛错（例如 `MxcProcess` 构造失败），runner 无法获得句柄，仍会按启动失败分类，已运行工作负载的清理只能依赖 SDK 的异步释放；该边界未在真实主机观察到。
- **控制通道的依赖与取舍**：DSH 必须以 `'overlapped'` 模式创建并继承 fd 7（验证于 `0.3.0-rc.3`；当前 `0.3.0-rc.5` 源码核对仍如此）；非 overlapped 的第三方调用方不在支持范围，可能出现控制写入延迟或 `end()` 阻塞。控制模式忽略 target stdin（DSH PTC runtime 本身以 `stdin: 'ignore'` 启动 worker）；bridge 额外经过一层 Node 进程与 MXC pipes，增加启动与转发开销。插件安装目录必须在 MXC 只读根下且容器内可读（bridge 脚本需由容器内 Node 读取；ambient 本地盘符根默认满足）。真实 live PTC `code run` 在 live `web` profile（已安装 `0.1.3`）上仍需端到端复测；自动化以真实 MXC + 模拟 DSH 形状 fd 7 覆盖控制通道，见 [TESTING.md](TESTING.md)。

## 2. 与 DSH / 内置 Windows backend 的已知差异

下表从限制与影响角度列出差异；决策理由与 D1–D8 见 [DECISIONS.md](DECISIONS.md)，本文件不复制决策表。

| 项目 | DSH 内置 Windows backend（`windows-acl`） | 本插件（MXC BaseContainer T1） |
| --- | --- | --- |
| 额外可写根 | 进程沙箱不授予 `additionalWritableRoots`；DSH 提示文本称这些授权只对文件工具生效 | `workspace-write` 下通过 `readwritePaths` 在进程层授予 workspace 与额外可写根；`read-only` 忽略额外根 |
| temp | 每会话私有 temp 目录并通过 ACL 授权 | 每轮容器 profile 重写 `TEMP`/`TMP`/`LOCALAPPDATA`，跨调用不保留；只读下容器 temp 仍可写 |
| `enforcement` | `windows-acl` 报告 `partial` | 固定报告 `partial`；具体缺口为容器 temp 与 `ALL_APPLICATION_PACKAGES` 隐式写 ACE |
| 额外只读根 / deny / 网络配置 | DSH 策略不提供这些配置；内置 Windows backend 不限制网络 | 无插件 Config Schema：读取范围、额外只读根、deny、网络、内部 timeout 均固定；网络固定 allow-all |

## 3. 验证缺口

- **真实模型 key**：DSH 端到端目前使用离线 mock Messages 服务；真实 `DEEPSEEK_API_KEY` 路径未实测。headless 不使用 GUI 已保存凭据，缺 key 会报 `MISSING_CREDENTIAL`；回归入口与 mock 说明见 [TESTING.md](TESTING.md) 第 5 节。
- **live PTC `code run` 端到端**：live `web` profile 已安装 `0.1.3`，但尚未运行真实 `code run`；自动化只以真实 MXC + 模拟 DSH 形状 fd 7 验证控制通道，不能替代真实 DSH PTC runtime 的端到端验收。
- **真实互联网**：仅验证了容器访问宿主 loopback；网络固定 allow-all 且无 egress 过滤，真实互联网访问未验证。
- **日常 Web/Desktop profile 的插件展示与升级流程**：live `web` profile 已安装 `0.1.3`，但其插件详情/UI 呈现、后续升级流程及日常使用体验尚未专项验收；隔离 headless 只提供有限的端到端验证。
- **路径与文件系统矩阵**：映射网络驱动器（若以盘符形式出现，会被当作本地盘符处理）、`\\?\Volume{GUID}`、`\\?` 扩展本地路径、长路径、8.3 短路径、非 `C:`/`D:` 盘符等未完整验证。UNC（普通/扩展/大小写、解析到 UNC 的目录符号链接）已 fail closed 并有自动化覆盖；额外根自身为 junction 时被 DSH 拒绝已覆盖；可写根内部创建符号链接/junction 指向外部的重解析点逃逸未做专项验证。
- **并发与压力**：测试覆盖三并发 profile 隔离；超过 3 个并发或高负载场景未系统验证。
- **崩溃与启动窗口强杀**：强杀会跳过 MXC 的优雅 teardown；受测路径无残留，但不构成崩溃清理的完整保证。DSH 创建→Assign 窗口与启动窗口强杀未覆盖（见 [TESTING.md](TESTING.md) 第 6 节的实验边界）。
- **真实 OS 控制台信号与 DSH Job 超时/取消自动化**：信号测试使用 fake SDK 的进程内模拟，真实 Ctrl+C 等未自动化；DSH Job 超时/取消路径不在 `npm test` 中，目前只有手动/headless 实验与直接终止 runner 的自动化。
- **SDK 在原生进程创建后抛错**：仅记录了第 1 节的契约假设，未在真实主机观察到该边界。
- **MXC / DSH 升级回归**：MXC SDK `1.3.0` 与 DSH `0.3.0-rc.5` 已基于 `1.2.0`/`rc.3` 基线完成升级验证，但后续 MXC 或 DSH 升级仍需重验主机探测、T1/UI 能力、卷根级联、容器 temp、Job 清理、控制通道合同与全套测试；`0.3.0-rc.1`/`0.3.0-rc.2` 未运行。重验清单见 [DEVELOPMENT.md](DEVELOPMENT.md)，升级记录见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。
- **隔离 headless 回归**：PTC `LOCALAPPDATA` 修复后未重跑隔离 headless；该路径由自动化覆盖，状态见 [TESTING.md](TESTING.md) 第 5 节。
- **PTY 与其他 backend**：`node-pty`/`wxc-exec` 的 ProcessContainer PTY 路径未使用、未验证；T2/T3（AppContainer BFS / DACL）以及 `wslc`、`isolation_session`、`hyperlight` 等其他 backend 不在支持范围。

## 相关文档

- [README](../README.md)：项目概览与入口
- [ARCHITECTURE.md](ARCHITECTURE.md)：架构、控制通道、生命周期与失败分类
- [MXC-INTEGRATION.md](MXC-INTEGRATION.md)：MXC 实测、T1 校验、请求构造与升级记录
- [DECISIONS.md](DECISIONS.md)：D1–D8 决策与已知差异
- [TESTING.md](TESTING.md)：测试命令、覆盖范围、结果与覆盖率
- [DEVELOPMENT.md](DEVELOPMENT.md)：开发命令、打包与升级重验流程
