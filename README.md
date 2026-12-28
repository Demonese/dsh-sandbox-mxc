# @chuikingshek/dsh-sandbox-mxc

用 Windows BaseContainer 替换 DeepSeek Harness（DSH）在 Windows 上的内置沙箱实现（`@deepseek-ai/dsh-sandbox-windows-acl`）。

Windows BaseContainer 是一组新的操作系统 API，用于创建受到沙箱限制的进程。当前项目通过微软开发的 `@microsoft/mxc-sdk` 抽象层调用 BaseContainer。

**注意：该插件要求 Windows 24H2+ 且尽量更新到最新的月度累积更新，否则 Windows 系统缺少必要的 BaseContainer 功能支持。** 在不支持 BaseContainer 的 Windows 操作系统上会直接报错不支持，不会回退到未受限执行。

## 安装

npm 包名：`@chuikingshek/dsh-sandbox-mxc`

### 插件页安装

打开 DSH 的「插件」页面，点击「添加插件」，输入 `@chuikingshek/dsh-sandbox-mxc`，点击「安装」。安装完成后选择「立即启用」，或稍后在插件页启用。

### 命令行安装

```powershell
dsh plugin --profile <profile> add @chuikingshek/dsh-sandbox-mxc
```

需要固定版本时，在包名后追加 `@<version>`（例如 `@0.1.4`）。

## 功能

- **Windows + MXC BaseContainer（T1）**：通过 bundle patch 禁用内置 `sandbox` 行并插入 `sandbox-mxc` 行，`sandbox-policy`、`pwsh-sandbox`、`fs-sandbox` 等消费者保持不变。
- **仅支持 BaseContainer T1**：不支持 T2/T3（AppContainer BFS / DACL）或 ProcessContainer 之外的 backend；不降级、不回退、不执行未受限的原始 argv。
- **DSH 沙箱语义**：支持 `read-only` 与 `workspace-write`；`workspace-write` 下 workspace 与 `additionalWritableRoots` 在进程层生效，`read-only` 忽略额外可写根。
- **PTC `code run`**：支持 DSH 子进程控制通道（额外继承的 fd 7），控制模式通过容器内 bridge 与 runner 侧 proxy 转发。
- **平台限制**：bundle 声明仅 `win32`；其他平台跳过本 bundle，内置提供方继续工作。Windows 上随包提供 x64 与 arm64 的 `wxc-exec.exe`，按 CPU 架构选择；不支持 32 位 x86（微软未提供构建）或其他架构。

当前实现固定为 ambient 读、allow-all 网络、无插件 Config Schema，并如实报告 `enforcement: partial`；详细边界见 [限制与验证缺口](docs/LIMITATIONS.md)。

## 系统要求

| 项 | 要求 |
| --- | --- |
| DSH | `>=0.3.0-rc.1`（`engines.dsh`） |
| Node.js | `^24.22.3 \|\| >=26.13.1`（`engines.node`） |
| MXC | `@microsoft/mxc-sdk@1.3.0`（精确锁定）；仅 BaseContainer T1；可选 NVX runtime 不需要 |
| 主机 | Windows 11 24H2+（26H2 ≥ `26300.9550`；以运行时探测为准）；CPU 架构 x64 或 arm64（不支持 32 位 x86） |

## 文档

| 文档 | 内容 |
| --- | --- |
| [安装与使用](docs/INSTALLATION.md) | 环境要求、安装/升级/回滚/卸载、隔离验证与使用示例 |
| [架构与运行流程](docs/ARCHITECTURE.md) | provider/runner 结构、策略映射、控制通道、生命周期与失败分类 |
| [MXC 执行器与接口](docs/MXC-INTEGRATION.md) | 随包执行器来源、T1 校验、行为约束、one-shot 配置与升级重验 |
| [设计决策](docs/DECISIONS.md) | D1–D9 决策及与内置 Windows backend 的差异 |
| [限制与验证缺口](docs/LIMITATIONS.md) | 安全/语义限制、已知差异与验证缺口 |
| [测试与验证](docs/TESTING.md) | 测试方式、覆盖范围与验证记录 |
| [开发与发布](docs/DEVELOPMENT.md) | 开发命令、打包流程、目录结构、当前实现状态与升级重验 |

## 许可

MIT，见 [LICENSE](LICENSE)。
