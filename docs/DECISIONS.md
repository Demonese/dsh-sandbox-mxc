# 设计决策

> **状态：** 决策已确认并写入实现；仓库版本 `0.1.3`，依赖 `@microsoft/mxc-sdk@1.3.0`。live `web` profile 已安装 `0.1.3`（`file:` 包，安装版本已核对），live PTC `code run` 端到端仍待复测。本文件记录 D1–D8 与相对内置 Windows backend 的关键差异；实现流程见 [架构与运行流程](ARCHITECTURE.md)，MXC 实测与调研见 [MXC 接入与实测记录](MXC-INTEGRATION.md)，完整限制见 [已知限制](LIMITATIONS.md)，验证证据见 [测试与验证](TESTING.md)。

相关文档：[README](../README.md)、[安装与使用](INSTALLATION.md)、[架构与运行流程](ARCHITECTURE.md)、[MXC 接入与实测记录](MXC-INTEGRATION.md)、[已知限制](LIMITATIONS.md)、[测试与验证](TESTING.md)、[开发与发布](DEVELOPMENT.md)。

## 决策记录

以下决策已由用户确认并写入实现；UI 约束、workspace/额外根为卷根的约束与读取范围等语义已分别并入对应决策行，不再维护第二份决策表。

| 编号 | 决策 | 实现 |
| --- | --- | --- |
| D1 | 读取范围采用 **ambient 读**：不提供额外只读根配置，也不做最小权限只读集合。 | `readonlyPaths` 包含当前存在的本地盘符根（如 `C:\`、`D:\`）以及未被覆盖的物理 workspace；runner 还会把未被任何读写根覆盖的 cwd 加入只读根。 |
| D2 | 网络采用固定 **allow-all**。DSH 的 `SandboxMode` 不表达网络，这保持内置 Windows backend 不限网络的行为。 | 固定 `network.egress.default = allow`、`ingress.default = allow`、`ingress.hostLoopback = allow`；不提供网络配置（见 D6）。 |
| D3 | 接受只读模式下容器 temp/profile 可写，以及宿主目录上 `ALL_APPLICATION_PACKAGES` 隐式写 ACE 造成的例外，并如实报告 `enforcement: partial`。 | 不生成 `deniedPaths`；`enforcement` 固定为 `partial`。容器 temp/profile 即使 `readwritePaths: []` 仍可写；宿主上带该写 ACE 的目录也可能可写。 |
| D4 | 在进程层遵守 `additionalWritableRoots`：`workspace-write` 下与 workspace 一起进入可写范围，`read-only` 下按 DSH 语义忽略；只接受物理目录路径，卷根、缺失、非目录或符号链接由 DSH/本插件拒绝。 | `workspace-write` 的 `readwritePaths` 包含 canonical workspace 与额外可写根；`read-only` 的 `readwritePaths` 为空。workspace 或额外根为卷根时，`workspace-write` 下 fail closed（`SandboxInvalidRootError`），不静默放行或截断。 |
| D5 | 接受 PSEC 每轮容器 temp/profile 替代 DSH per-session 私有 temp：`TEMP`/`TMP`/`LOCALAPPDATA` 重定向到容器 profile，不尝试复刻内置 backend 语义。 | 不设宿主 temp 写授权，不设置 `timeoutMs`；完整转发环境变量；`SystemRoot` 必须由调用方提供且非空/非纯空白；`LOCALAPPDATA` 缺失时，使用 provider 每次 `confine()` 读取的 Host 值（`hostLocalAppData`）或用户已知目录兜底（不使用 `TEMP`/`TMP`），显式空/纯空白仍拒绝。每轮 profile 不跨调用保留。 |
| D6 | 首版不提供插件 Config Schema；读取范围、额外只读根、网络、deny 列表、内部 timeout 均不可配置，固定为 D1–D5。 | 无配置 schema；`additionalWritableRoots` 的进程层支持固定开启。后续若需要最小权限、网络拒绝或 deny 列表，需要重新设计配置与测试（见 [已知限制](LIMITATIONS.md)）。 |
| D7 | `describe()` 不虚构内置 runner 身份，保持默认实现并返回 `undefined`。 | DSH 的 `SandboxRunner` 目前是封闭联合类型，没有 MXC 身份；待 DSH 上游提供 MXC runner 身份后再评估。 |
| D8 | 不满足 BaseContainer（T1）条件一律 fail closed，不降级、不回退到未受限执行或其他 backend。 | provider 校验平台、所有 `processcontainer` backend 条目（tier 为 `base-container`、具备 loopback capability）与 10 项 UI 能力，并缓存成功结果；runner 每次对实际请求做 T1 `probe()`；启动前失败为 `mxc-runner:` + 退出码 127。UI 固定 `ui: { disable: false }`（否则 `node.exe`/`pwsh.exe` 无法启动），其余 UI 字段保持默认拒绝；host 必须报告全部 10 项 `uiCapabilities` 为 `true`，否则 fail closed。probe 告警仅作可选能力诊断（当前 MXC 的告警仅来自 identity-less loopback proxy 查询失败），升级 SDK 时需复核其语义。`danger-full-access` 不经过 provider；若意外传给 `confine()`，同样 fail closed。 |

## 与 DSH / 内置 Windows backend 的已知差异

- **额外可写根**：内置 Windows 进程沙箱忽略 `additionalWritableRoots`，DSH 提示文本也如此描述；本插件在进程层实际授予（DSH `--add-dir` 端到端已验证）。提示文本位于 DSH 上游，本插件无法修改。
- **temp**：内置 backend 使用 per-session 私有 temp；本插件使用 PSEC 每轮容器 profile，`TEMP`/`TMP`/`LOCALAPPDATA` 被重写且不跨调用保留。
- **`enforcement: partial`**：与内置 Windows `windows-acl` 类似，但具体缺口来自容器 temp 与 `ALL_APPLICATION_PACKAGES`。
- **无额外只读根 / deny 配置 / 网络配置**：内置 provider 可能有平台 temp/per-session 语义；本插件首版按 D6 固定，不提供这些配置。

其他与 DSH 提示文本不一致的语义（例如 pwsh 语言模式）及完整限制清单见 [已知限制](LIMITATIONS.md)，本文件不重复。

## 当前实现边界与非目标

- 仅支持 Windows + MXC ProcessContainer + BaseContainer（T1）；不支持 T2/T3（AppContainer BFS / DACL），也不支持 ProcessContainer 之外的 backend（`wslc`、`isolation_session`、`hyperlight` 等）；不降级、不回退。
- 仅 Windows：bundle 声明 `dsh.bundle.platforms: ["win32"]`，不提供其他平台或其他 backend 的实现。
- 无插件 Config Schema，因而没有额外只读根、deny 列表、网络配置或内部 timeout（见 D6）。

实现流程与模块边界见 [架构与运行流程](ARCHITECTURE.md)，MXC 实测与调研见 [MXC 接入与实测记录](MXC-INTEGRATION.md)，安全与验证缺口见 [已知限制](LIMITATIONS.md)，测试证据见 [测试与验证](TESTING.md)。本文件不重复这些内容。

## 相关文档

- [README](../README.md)：项目概览与入口
- [安装与使用](INSTALLATION.md)：安装、验证、升级与卸载
- [架构与运行流程](ARCHITECTURE.md)：架构、控制通道与生命周期
- [MXC 接入与实测记录](MXC-INTEGRATION.md)：MXC 实测、调研与升级记录
- [已知限制](LIMITATIONS.md)：完整限制与验证缺口
- [测试与验证](TESTING.md)：测试套件与验证记录
- [开发与发布](DEVELOPMENT.md)：开发、打包与升级重验流程
