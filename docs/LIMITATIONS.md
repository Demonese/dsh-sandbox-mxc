# 限制与验证缺口

当前版本为 `0.1.4`（`@microsoft/mxc-sdk@1.3.0`）。本文列出安全与语义限制、与 DSH 及内置 Windows backend 的已知差异，以及尚未覆盖的验证场景。测试命令、自动化覆盖、结果与覆盖率见 [TESTING.md](TESTING.md)；D1–D8 决策及取舍理由见 [DECISIONS.md](DECISIONS.md)；实现与请求细节见 [ARCHITECTURE.md](ARCHITECTURE.md) 和 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。

## 1. 安全与语义限制

- **ambient 读不是读隔离**：只读模式仍可读取当前用户可读的本地卷内容（现有本地盘符根，以及未被覆盖的 workspace/cwd）；本插件不提供最小读集合或额外只读根配置。该语义与内置 Windows backend 一致，但比 MXC 推荐的最小授权更宽；这是经确认的取舍（[DECISIONS.md](DECISIONS.md) D1）。
- **`enforcement: partial` 是真实结论**：只读模式下容器 temp/profile 仍可写；宿主目录上的 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 也可能使本应只读的位置可写；本插件未使用 `deniedPaths`。因此不满足“宿主绝对零写”，不要把它当作完整写隔离（见 D3）。
- **无插件 Config Schema**：读取范围、额外只读根、网络、deny 列表、内部 timeout、是否遵守额外可写根均不可配置；`additionalWritableRoots` 的进程层支持固定开启。需要最小权限、网络拒绝、deny 列表或额外只读根时，需要重新设计配置与测试（见 D6）。
- **额外可写根的路径约束**：额外根必须是物理目录路径；DSH 会拒绝 8.3 短路径或符号链接形式的额外根，runner 也会拒绝物理路径不一致的写根。UNC 路径（workspace、写根、cwd，含扩展 UNC 与解析到 UNC 的目录符号链接）被 fail closed 拒绝；映射网络驱动器、Volume GUID、长路径与 8.3 路径的完整矩阵仍未验证（见第 3 节）。与 DSH 提示文本不一致的影响见第 2 节。
- **pwsh 语义与 DSH 提示不一致**：MXC 只读实测 `LanguageMode` 为 `FullLanguage`（`[math]::Sqrt(4)` 成功），Node 命名管道服务器与 `spawnSync` 管道 stdio 均可用；DSH `pwsh` 工具描述称只读为 `ConstrainedLanguage`、两种受限模式都禁止命名管道/管道 stdio。不要依赖该提示作为 MXC 下的安全边界；文件与网络约束仍由 MXC 强制。
- **未采用 `pwsh -EncodedCommand` 专用路径**：该方案需要额外 `-OutputFormat Text` 才能避免 stderr CLIXML，Windows PowerShell 5.1 上仍会输出 CLIXML；UTF-16LE base64 约 2.67 倍膨胀会显著压低脚本长度上限，而且只覆盖 pwsh 7；其他 argv 仍需要通用序列化器。评估见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) 的 PowerShell 小节。
- **每轮容器 temp 不跨调用保留**：依赖固定 `%LOCALAPPDATA%` 或跨命令共享 temp 的工具需要单独验证（重定向语义见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) §3.3，差异对比见第 2 节）。
- **网络固定 allow-all**：`egress.default: allow`、`ingress.default: allow`、`hostLoopback: allow`，没有 egress 过滤能力；容器内访问宿主 loopback 已验证，真实互联网访问未验证（见第 3 节）。
- **`describe()` 解析为 `undefined`**：DSH 的 `SandboxRunner` 联合类型没有 MXC 身份；headless JSON 不呈现 `describe()`/`enforcement`；拒绝结果中的 `[sandbox: file access denied under <mode> mode]` 仍能正确生成。
- **错误文本**：单行、上限 512 字符（保留 code/message、折叠空白并截断），不输出结构化 details；MXC 启动错误可能包含路径与原生诊断。`cmd.exe` 在中文系统上的本地化/编码拒绝文本可能无法匹配英文 denial 签名（与内置 Windows backend 的方言限制类似）。
- **CPU 架构限制**：仅支持 x64 与 arm64；随包分别提供 `bin/wxc-exec.exe`（x64）与 `bin/arm64/wxc-exec.exe`（arm64），并按 `process.arch` 选择。微软未提供 32 位 x86 的 `wxc-exec.exe` 构建；其他架构会在 host 探测或启动前报错，不回退到 x64。
- **warnings 不参与 T1 判定**：`PlatformSupport.isolationWarnings`、`ProbeOutput.warnings` 与 `AvailableBackend.warnings` 仅作可选能力诊断，不作为 T1 事实、不阻断启动；未来 SDK 若用 warnings 表达 tier 降级，升级时需重新评估（当前 warning 来源见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md) §2.2）。
- **DSH 版本声明与验证范围**：`engines.dsh`/peer 声明 `>=0.3.0-rc.1`，但 `0.3.0-rc.1`/`0.3.0-rc.2` 未运行；完整测试在 `0.3.0-rc.3`、`0.3.0-rc.5` 与 `0.4.0-rc.1` 上通过（`0.3.0-rc.3`/`0.3.0-rc.5` 于 2026-12-26 验证；2026-12-27 以当前夹具在 `0.3.0-rc.5` 与 `0.4.0-rc.1` 上重跑），`0.3.0-rc.4` 覆盖 `provider`/`policy`/`provider-failure` 的 peer 回退路径。版本矩阵与命令见 [TESTING.md](TESTING.md)，升级后重验清单见 [DEVELOPMENT.md](DEVELOPMENT.md)。范围不随 `0.4.0-rc.1` 调整：DSH 的插件兼容检查在 `engines.dsh` 存在时只读该字段、不检查 peerDependencies，且检查时把预发布版本纳入范围匹配（`includePrerelease: true`），`0.4.0-rc.1` 因此满足；peer 范围仅在该字段缺失时参与判定，profile 的 pnpm 为 `autoInstallPeers: false` 且未设 `strict-peer-dependencies`，至多产生 [INSTALLATION.md](INSTALLATION.md) 已说明可忽略的 pnpm peer 警告。
- **SDK spawn 边界假设**：本插件假设 `spawnWithExtendedOptions` 拒绝代表工作负载未启动/已清除。若 SDK 在原生进程已创建后才抛错（例如 `MxcProcess` 构造失败），runner 无法获得句柄，仍会按启动失败分类，已运行工作负载的清理只能依赖 SDK 的异步释放；该边界未在真实主机观察到。
- **控制通道的依赖与取舍**：依赖 DSH 以 `'overlapped'` 模式创建并继承 fd 7、插件安装目录在 MXC 只读根下且容器内可读、忽略 target stdin 与 bridge 的额外转发开销（完整说明见 [ARCHITECTURE.md](ARCHITECTURE.md) 6.5）；非 overlapped 的第三方调用方与需要 stdin 的调用方不在支持范围。真实 DSH PTC `code run` 端到端的验收状态见第 3 节；自动化以真实 MXC + 模拟 DSH 形状 fd 7 覆盖控制通道，并以真实 PTC worker 的中间层用例覆盖 worker 与中继，见 [TESTING.md](TESTING.md)。
- **可写性探测在 T1 下报只读（JDK 与 MXC 的兼容性差异，已实测）**：T1 的 `readwritePaths` 授权只在容器层生效，插件按契约不写任何 NTFS ACE（`needsDaclAugmentation === false`）；工作负载运行在 AppContainer 令牌下，而 Windows 访问检查要求 DACL 中另有授予容器身份（package SID 或 capability SID）的 ACE 才放行。因此 workspace、额外可写根及其下新建的对象上，`Files.isWritable` 与 Win32 `AccessCheck` 一律判为不可写（`AccessCheck` 对读与执行同样拒绝，但 `Files.isReadable` 仍为真），真实写入却正常。实测（MXC `1.3.0`、JDK 25）：workspace、`.gradle`、`.m2` 上 `isWritable=false` 且 `Files.write` 成功；容器自己的 `AC`/`AC\Temp`（带 package SID 的完全控制 ACE 与 Low 标签）为 `true`；JDK zipfs 因此把 jar 判为只读，Loom 合并 Minecraft jar 时抛 `ReadOnlyFileSystemException`。Node 的 `fs.accessSync(W_OK)` 不受影响（实测为真），其他工具的探测行为未系统验证。
- **上述可写性探测差异不修**：package SID 每轮容器都不同，capability SID 虽跨启动稳定（实测 5 次启动完全一致）但由 MXC 容器共享；让授权对 DACL 可见需要宿主侧写入 ACE，会削弱这些根的按调用策略（含 `read-only`），容器自身也改不了 DACL（`WRITE_DAC` 被拒、`SetNamedSecurityInfo` 静默丢弃）。判定为 JDK 与 MXC 的兼容性问题，不在插件修复范围；需要 JDK/Gradle 类工作负载时在沙箱外运行，或改用内置 `windows-acl`（它把授权写入 DACL，但忽略 `additionalWritableRoots`，见第 2 节）。

## 2. 与 DSH / 内置 Windows backend 的已知差异

下表从限制与影响角度列出差异；决策理由与 D1–D8 见 [DECISIONS.md](DECISIONS.md)，本文件不复制决策表。

| 项目 | DSH 内置 Windows backend（`windows-acl`） | 本插件（MXC BaseContainer T1） |
| --- | --- | --- |
| 额外可写根 | 进程沙箱不授予 `additionalWritableRoots`；DSH 提示文本称这些授权只对文件工具生效（提示位于 DSH 上游，本插件无法修改） | `workspace-write` 下通过 `readwritePaths` 在进程层授予 workspace 与额外可写根（`--add-dir` 端到端已验证）；`read-only` 忽略额外根 |
| temp | 每会话私有 temp 目录并通过 ACL 授权 | 每轮容器 profile 重写 `TEMP`/`TMP`/`LOCALAPPDATA`，跨调用不保留；只读下容器 temp 仍可写 |
| `enforcement` | `windows-acl` 报告 `partial` | 固定报告 `partial`；具体缺口为容器 temp 与 `ALL_APPLICATION_PACKAGES` 隐式写 ACE |
| 额外只读根 / deny / 网络配置 | DSH 策略不提供这些配置；内置 Windows backend 不限制网络 | 无插件 Config Schema：读取范围、额外只读根、deny、网络、内部 timeout 均固定；网络固定 allow-all |
| 可写性探测（`AccessCheck`、`Files.isWritable`） | workspace 通过写 SID 的 ACE 与 Low 标签把授权落到 DACL 与标签层（该后端下的探测结果未实测） | 授权只在容器层：DACL 无容器身份 ACE，探测判为不可写而真实写入成功；已知影响 JDK zipfs（见第 1 节） |

## 3. 验证缺口

- **真实模型 key**：DSH 端到端目前使用离线 mock Messages 服务；真实 `DEEPSEEK_API_KEY` 路径未实测。headless 不使用 GUI 已保存凭据，缺 key 会报 `MISSING_CREDENTIAL`；回归入口与 mock 说明见 [TESTING.md](TESTING.md) 第 5 节。
- **真实 DSH PTC `code run` 端到端**：尚未在真实 DSH PTC runtime 上验收；自动化以真实 MXC + 模拟 DSH 形状 fd 7 验证控制通道，并以真实 PTC worker + 测试侧宿主协议覆盖 worker 与中继（见 [TESTING.md](TESTING.md) 第 2 节），但不经过 DSH 宿主侧 PTC runtime：真实 `confine()`/`subprocess.spawn()` 启动链、DSH 私有 runner 的 Job 与 fd 7 句柄继承、DSH 侧超时/取消、打包版 embedded 启动仍未覆盖，不能替代端到端验收。
- **真实互联网**：仅验证了容器访问宿主 loopback；网络固定 allow-all 且无 egress 过滤，真实互联网访问未验证。
- **日常 Web/Desktop profile 的插件展示与升级流程**：插件详情/UI 呈现、后续升级流程及日常使用体验尚未专项验收；隔离 headless 只提供有限的端到端验证。
- **路径与文件系统矩阵**：映射网络驱动器（若以盘符形式出现，会被当作本地盘符处理）、`\\?\Volume{GUID}`、`\\?` 扩展本地路径、长路径、8.3 短路径、非 `C:`/`D:` 盘符等未完整验证。UNC（普通/扩展/大小写、解析到 UNC 的目录符号链接）已 fail closed 并有自动化覆盖；额外根自身为 junction 时被 DSH 拒绝已覆盖；可写根内部创建符号链接/junction 指向外部的重解析点逃逸未做专项验证。
- **并发与压力**：测试覆盖三并发 profile 隔离；超过 3 个并发或高负载场景未系统验证。
- **崩溃与启动窗口强杀**：强杀会跳过 MXC 的优雅 teardown；受测路径无残留，但不构成崩溃清理的完整保证。DSH 创建→Assign 窗口与启动窗口强杀未覆盖（见 [TESTING.md](TESTING.md) 第 6 节的实验边界）。
- **真实 OS 控制台信号与 DSH Job 超时/取消自动化**：信号测试使用 fake SDK 的进程内模拟，真实 Ctrl+C 等未自动化；DSH Job 超时/取消路径不在 `npm test` 中，目前只有手动/headless 实验与直接终止 runner 的自动化。
- **SDK 在原生进程创建后抛错**：仅记录了第 1 节的契约假设，未在真实主机观察到该边界。
- **MXC / DSH 升级回归**：MXC SDK `1.3.0` 与 DSH `0.3.0-rc.5` 已基于 `1.2.0`/`rc.3` 基线完成升级验证；DSH `0.4.0-rc.1` 于 2026-12-27 通过完整兼容性回归（PTC worker 夹具改用 `scoped-repl`，并按 `./process` 导出解析 worker 以覆盖 npx 安装布局）。后续 MXC 或 DSH 升级仍需重验主机探测、T1/UI 能力、卷根级联、容器 temp、Job 清理、控制通道合同与全套测试；`0.3.0-rc.1`/`0.3.0-rc.2` 未运行。重验清单见 [DEVELOPMENT.md](DEVELOPMENT.md)，升级记录见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。
- **隔离 headless 回归**：PTC `LOCALAPPDATA` 修复后未重跑隔离 headless；该路径由自动化覆盖，状态见 [TESTING.md](TESTING.md) 第 5 节。
- **PTY 与其他 backend**：`node-pty`/`wxc-exec` 的 ProcessContainer PTY 路径未使用、未验证；T2/T3（AppContainer BFS / DACL）以及 `wslc`、`isolation_session`、`hyperlight` 等其他 backend 不在支持范围。
- **arm64 实机验证**：当前没有 arm64 Windows 设备，未在 arm64 上运行真实 MXC 集成、完整测试或 DSH PTC 端到端；仅由单元测试覆盖架构到随包可执行文件的映射、打包哈希与不支持架构的启动前拒绝。arm64 上的 BaseContainer 行为、性能与兼容性仍需实机验证。

## 相关文档

- [README](../README.md)：项目概览与入口
- [ARCHITECTURE.md](ARCHITECTURE.md)：架构、控制通道、生命周期与失败分类
- [MXC-INTEGRATION.md](MXC-INTEGRATION.md)：MXC 实测、T1 校验、请求构造与升级记录
- [DECISIONS.md](DECISIONS.md)：D1–D8 决策与已知差异
- [TESTING.md](TESTING.md)：测试命令、覆盖范围、结果与覆盖率
- [DEVELOPMENT.md](DEVELOPMENT.md)：开发命令、打包与升级重验流程
