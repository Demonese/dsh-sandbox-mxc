# 架构与实现计划

> **状态：** 已完成 `@microsoft/mxc-sdk@1.2.0` 安装与 MXC 接入调研/设计；**provider 与 runner 尚未实现**，当前仍 fail closed。调研证据、完整映射与待确认决策见 [MXC 接入调研与模式映射](MXC-INTEGRATION.md)。

## 1. 目标与边界

用自定义 `ctx.sandbox` 提供方替换 DSH 在 Windows 上的内置 `windows-acl` 实现。范围只覆盖 sandbox seam；`sandbox-policy`、`pwsh-sandbox`、`fs-sandbox` 等消费者保持原样。

- 包：`@local/dsh-sandbox-mxc`
- bundle：`cordis.patch.yml`，仅 `win32`
- 目标运行时：DSH `>=0.3.0-rc.1`，Node `^24.22.3 || >=26.13.1`
- 目标后端：Microsoft Execution Containers（MXC），`@microsoft/mxc-sdk@1.2.0`（已安装并精确锁定）
- 硬性范围：仅 BaseContainer（T1）；不支持 T2/T3（AppContainer BFS / DACL）；不支持 ProcessContainer 之外的 backend；不降级、不回退

## 2. 组合与替换

DSH base 中的相关行：

| id | 包 | 作用 |
| --- | --- | --- |
| `sandbox` | `@deepseek-ai/dsh-sandbox-local` | 提供 `ctx.sandbox`，在 Windows 上选择 `windows-acl` |
| `sandbox-policy` | `@deepseek-ai/dsh-sandbox-policy` | 解析每次调用的模式和 workspace 根 |
| `pwsh-sandbox` | `@deepseek-ai/dsh-pwsh-sandbox` | Windows 上消费 `ctx.sandbox` 的 shell 执行器 |
| `fs-sandbox` | `@deepseek-ai/dsh-fs-sandbox` | 按策略约束文件工具 |

本 bundle 的 patch：

```yaml
- id: sandbox
  disabled: true
- insert:
    - id: sandbox-mxc
      name: '@local/dsh-sandbox-mxc'
```

结果：Windows 上内置 `sandbox-local` 不加载，`windows-acl` 不会被选择；`sandbox-mxc` 加载后由本插件提供 `ctx.sandbox`。非 Windows 由 `dsh.bundle.platforms: ["win32"]` 在组合前跳过整个 bundle，内置提供方继续工作。

注意事项：

- 不要同时启用内置 `sandbox` 行，否则两个提供方会竞争同一个 `sandbox` 服务。
- 禁用内置行也会使其附带的 Windows ACL 诊断 skill 不加载；若新后端需要诊断能力，需另行提供。
- `cordis.patch.yml` 中的 `disabled: true` 依赖 bundle 的 Windows 平台门槛；若以后要在其他平台实验，需同时调整平台声明与 patch。
- 依赖解析：linked checkout 需在 `peerDependencies` 与 `devDependencies` 中声明 `@deepseek-ai/dsh-sandbox`，让 DSH 运行时使用安装副本；本仓库已在临时 profile 中验证该解析路径。

## 3. Seam 契约

`SandboxProvider`（`@deepseek-ai/dsh-sandbox`）要求 `confine(argv, policy, signal)`：

- 返回 `ConfinedArgv`：`argv`、`enforcement`、`denialSignatures`、`runnerFailureRules`；
- 不能静默返回未受限 argv；无法强制执行时必须 fail closed。

当前骨架中：

- `MxcSandboxProvider.confine` 固定抛出 `SandboxUnavailableError`（`SANDBOX_UNAVAILABLE`）。
- `runner.js` 固定输出 `mxc-runner: ...` 并以 127 退出；`src/contract.js` 定义这两个常量。未来 provider 的 `runnerFailureRules` 应与之一致。
- `describe()` 未覆写，返回 `undefined`。原因：`SandboxBackendDescription.runner` 的类型 `SandboxRunner` 目前只允许 `bwrap | landlock | seatbelt | windows-acl`，MXC 没有对应身份。

`describe()` 的可选后续方案：

1. 推动 DSH seam 增加自定义 runner 标识（信息最准确）；
2. 明确返回 `undefined`（当前选择：报告缺失，但不虚构内置 runner）；
3. 不推荐映射为 `windows-acl` 或其他内置 runner。

## 4. MXC 适配结构与已核对事实

分两层：

- **Provider（宿主进程）**：校验、规范化策略，构建 runner argv，并返回 DSH 需要的执行事实。
- **Runner（子进程，`node runner.js`）**：解析策略参数，用 MXC SDK 启动工作负载（继承 stdio），转发退出码与终止信号。

为什么需要 runner 子进程：DSH seam 只允许 provider 返回 argv 前缀，实际 spawn 由消费者（例如 `pwsh-sandbox`）完成；MXC SDK 的 `spawnWithExtendedOptions` 支持继承 stdio，适合封装在 runner 内。MXC 的 `ContainerRequest.command` 是命令行字符串而非 argv，runner 需要实现可靠的 Windows 参数引用；这是实现阶段必须验证的安全点。

runner argv 草案（待实现时定稿）：

```text
[process.execPath, runner.js,
 '--policy', <base64url(JSON 策略)>,
 '--', <caller argv...>]
```

策略载荷包含 mode、workspaceRoot、additionalWritableRoots、读取范围配置、网络/denied 配置等；runner 补充 cwd、环境并执行请求级 probe。`runner.js` 当前仍不解析参数，上述接口尚未实现。

已在本机（Windows 11 26H2 build `26300.10248`，MXC SDK 1.2.0）通过直接调用 SDK 验证的事实：

- `getPlatformSupport()` / `getAvailableBackends()` / `probe(request)`：本机仅支持 BaseContainer（`tier: base-container`、`needsDaclAugmentation: false`）；host 上其他 backend（`wslc`、`isolation_session`、`hyperlight`）不构成支持依据。
- `spawnWithExtendedOptions(request, { stdio: 'inherit' })`：子进程 stdout/stderr 正常继承、退出码可等待；不需要 PTY。`run()` 会捕获输出，不适合作为 DSH runner 的交互执行路径。
- `ui: { disable: false }` 是硬性前提：默认 UI 锁定会使 `node.exe`/`pwsh.exe` 以 `0xC0000142` 退出。
- 文件系统：`readonlyPaths` 的卷根会级联授予读取，`readwritePaths` 的卷根不级联授予写入；`deniedPaths` 优先于显式授权，也可覆盖 `ALL_APPLICATION_PACKAGES` 的隐式访问。`ALL_APPLICATION_PACKAGES` 的可写 ACL 和每轮容器 temp 使 `enforcement: partial` 成为诚实结论。
- 环境：PSEC 会把 `TEMP`/`TMP`/`LOCALAPPDATA` 重定向到每轮容器 profile（`%LOCALAPPDATA%\Packages\sandbox.{GUID}\AC`）；调用方无法通过请求环境固定这三个变量，容器 temp 在只读模式下仍可写。
- 网络：默认拒绝；loopback 需要同时允许 `ingress` 与 `hostLoopback`。是否采用 DSH 兼容的 allow-all 或 MXC 默认 deny 是待确认决策。
- `getTemporaryFilesPolicy()` 返回宿主 temp 读写，不适合 DSH；`getAvailableToolsPolicy` 的 `processcontainer` 过滤会排除具有 `ALL_APPLICATION_PACKAGES` 访问的目录（依赖隐式 ACL）；这些 helper 不是完整 BaseContainer 策略，不能替代显式路径审查。不要把基线样本的 exception 列表复制进 `deniedPaths`。

前置条件：受支持的 Windows 11 24H2+ ProcessContainer/BaseContainer 环境；SDK 要求 Node `>=24.0.0`，DSH 的 Node 范围满足。完整实测与文档依据见 [MXC-INTEGRATION.md](MXC-INTEGRATION.md)。

## 5. Policy 映射摘要

推荐基线（方案 A：ambient 读；待确认项见 MXC-INTEGRATION 第 8 节）：

| DSH 输入 | 推荐 MXC 映射 | 关键约束/待确认 |
| --- | --- | --- |
| `read-only` | `readwritePaths: []`；`readonlyPaths` 为 ambient 只读根（本地盘符根 + 配置追加根）；`ui.disable: false` | 容器 temp 在只读下仍可写；`ALL_APPLICATION_PACKAGES` 可写 ACL 绕过；`enforcement: partial`。是否改用最小读集合（方案 B）待确认。 |
| `workspace-write` | 在上述基础上加 `readwritePaths: [workspaceRoot, ...additionalWritableRoots]` | `readwritePaths` 卷根不级联；workspace 为卷根应 fail closed。宿主 temp 不授权，使用 PSEC 容器 temp。 |
| `danger-full-access` | 不调用 `confine` | 消费者直接 spawn；若意外传入 provider，应 fail closed。 |
| `additionalWritableRoots` | 建议在进程层也遵守（可选开关） | stock Windows 子进程忽略它们；MXC 支持。需校验存在/目录/符号链接，且卷根需拒绝。 |
| `sessionId` | 无等价物；每轮创建容器和容器 temp | 不复刻 stock per-session 私有 temp；依赖跨调用 temp 的工具需验证。 |
| 超时 / 取消 | 默认不设 MXC timeout；消费者外部终止 runner | 需验证 runner 被杀后容器/进程树清理；避免双重超时。 |
| 网络 | 待确认：建议 DSH 兼容 allow-all，可配置 MXC 默认 deny | DSH 词汇表不含网络；默认拒绝会破坏 git/npm/loopback。 |
| 错误 / 拒绝 | `enforcement: partial`；DSH Windows denial 方言；启动前 `mxc-runner:` + 127 | MXC 启动前后必须区分；cmd 本地化拒绝文本的限制与 stock 相同；`describe()` 仍返回 `undefined`。 |

已确定项：仅 Windows + BaseContainer T1；不支持 T2/T3/DACL；UI 必须允许 Win32k；不降级、不回退；无法满足时 fail closed。当前主机满足 MXC build 门槛并通过探测，但实现仍必须每轮/每主机运行时校验。

## 6. 实现顺序建议

1. ~~引入 `@microsoft/mxc-sdk`~~（已完成，1.2.0 精确锁定）；~~调研映射与主机行为~~（已完成，见 MXC-INTEGRATION）。
2. 实现 T1-only 校验器、Windows 命令行序列化与策略规范化（纯函数 + 单测），确定 D1/D2/D4 等决策。
3. 实现 runner：动态导入、双检、请求 probe、继承 stdio、退出码/信号转发、清理；在独立脚本中先验证。
4. 接入 provider：runner 参数编码、`enforcement: partial`、`denialSignatures`、`runnerFailureRules`；任何未覆盖情形继续 fail closed。
5. 在隔离临时 profile 做 DSH 端到端验证（`read-only`、`workspace-write`、额外根、temp、拒绝/runner failure 分类），再验证取消、并发和崩溃清理。
6. 全部通过且用户确认待决项后，才考虑日常 profile 使用。

## 7. 验证现状

- 已覆盖：清单/版本/平台/LF/图标/元数据测试；fail-closed provider 测试；runner 退出 127 测试；插件补丁在 DSH 中的组合检查；隔离临时 profile 的 bundle 安装、headless 启动与 provider 激活验证；MXC SDK 1.2.0 的直接主机探测，以及 UI、文件系统、ACL、环境/temp、loopback 网络、继承 stdio、拒绝文本等实测（见 MXC-INTEGRATION）。
- 未覆盖：T1 校验器与策略映射代码、provider/runner 的 MXC 实现、DSH 消费者下的 MXC 端到端行为、超时/取消/并发/清理可靠性、真实互联网访问、Windows 日常 profile 安装。

## 8. 参考资料

- MXC 项目与文档：<https://github.com/microsoft/mxc>、<https://learn.microsoft.com/windows/apps/develop/mxc/>
- MXC 快速入门（Node 前置要求）：<https://learn.microsoft.com/windows/apps/develop/mxc/quickstart>
- 本仓库：[MXC 接入调研与模式映射](MXC-INTEGRATION.md)
- DSH 插件发布与 linked checkout 解析：安装目录中的 `docs/user/develop/basic/publish.md`
