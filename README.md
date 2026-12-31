# @chuikingshek/dsh-sandbox-mxc

![GitHub License](https://img.shields.io/github/license/Demonese/dsh-sandbox-mxc) ![GitHub Tag](https://img.shields.io/github/v/tag/Demonese/dsh-sandbox-mxc) ![NPM Version](https://img.shields.io/npm/v/%40chuikingshek%2Fdsh-sandbox-mxc)

用 Windows BaseContainer 替换 DeepSeek Harness 在 Windows 上的内置沙箱实现（`@deepseek-ai/dsh-sandbox-windows-acl`）。

Windows BaseContainer 是一组新的操作系统 API，用于创建受到沙箱限制的进程。该插件通过微软开发的 `wxc-exec.exe` 命令行工具（`@microsoft/mxc-sdk`）调用 BaseContainer。

**注意：该插件要求 Windows 24H2+ 且尽量更新到 2026 年 10 月及之后的月度累积更新，否则 Windows 系统缺少必要的 BaseContainer 功能支持。** 在不支持 BaseContainer 的 Windows 操作系统上会直接报错不支持，不会回退到未受限执行。

## 安装

该插件已发布到 npm 上：[@chuikingshek/dsh-sandbox-mxc](https://www.npmjs.com/package/@chuikingshek/dsh-sandbox-mxc)

### 桌面版：在插件页安装

打开「插件」页面，点击「添加插件」，输入 `@chuikingshek/dsh-sandbox-mxc@0.3.0` ，点击「安装」，等待安装完成后点击「立即启用」，或稍后在插件页启用。

### 通过命令行安装

输入以下命令给 Web GUI 应用安装该插件：

```powershell
dsh plugin --profile web add "@chuikingshek/dsh-sandbox-mxc@0.3.0"
```

其他 profile 如 `acp`、`headless` 也支持安装该插件。

## 功能

- 通过 Windows BaseContainer 支持沙箱语义“仅可查看” `read-only` 和“工作区内修改” `workspace-write`，并报告为 `enforcement: partial`（详细边界见 [限制与验证缺口](docs/LIMITATIONS.md)）
- “工作区内修改” `workspace-write` 读写范围含工作区（支持多个目录）和 `additionalWritableRoots` 列出的目录，与 macos、linux 平台沙盒行为一致
- 从模型上下文中移除描述 Windows 额外可写根限制的固定句，以反映实际沙盒行为（见 [设计决策](docs/DECISIONS.md) D10）
- 插件详情页可以查看 Windows BaseContainer 支持状态，~~方便用户启用插件后发现系统不支持并光速卸载~~
- 可选配置 `sessionTempRoot`，让同一 DSH 会话的沙箱命令共享并保留临时目录；默认仍使用 MXC 每轮容器 temp

## 按会话持久化临时目录（可选）

默认情况下，MXC 会在每次调用时把 `TEMP`/`TMP` 重写入新的容器 profile，并在退出后清理。若希望同一 DSH 会话的命令共享并保留临时文件，可在 profile 的 `cordis.patch.yml` 中为 `sandbox-mxc` 行配置 `sessionTempRoot`：

```yaml
- id: sandbox-mxc
  config:
    sessionTempRoot: 'C:\Users\<name>\AppData\Local\dsh-sandbox-mxc\sessions'
```

- 实际临时目录为 `<sessionTempRoot>\<会话 ID 的 SHA-256 前 32 位十六进制>\tmp`。同一会话跨调用、跨 DSH 重启保持同一路径；不同会话使用不同目录。
- 配置后，`read-only` 与 `workspace-write` 都会把该会话目录作为宿主可写根授予容器；`read-only` 的其余位置仍保持只读。请使用工作区之外的目录。
- 工作负载及其后代进程的 `TEMP`、`TMP`、`TMPDIR` 指向该目录；`LOCALAPPDATA` 仍是每轮容器 profile。没有 `sessionId` 的调用继续使用临时容器 temp。
- 该目录不会被自动清理，也不会随 DSH 会话删除而移除；请自行管理磁盘占用和清理。不配置 `sessionTempRoot` 时行为与之前一致。

## 环境要求

| 环境 | 要求 |
| --- | --- |
| CPU 架构 | x64 或 arm64 |
| 操作系统 | Windows 11 24H2+（**请尽量更新到 2026 年 10 月及之后的月度累积更新**） |
| Node.js | `^24.22.3 \|\| >=26.13.1`（`engines.node`） |
| DeepSeek Harness | `>=0.3.0-rc.1`（`engines.dsh`） |

## 文档

| 文档 | 内容 |
| --- | --- |
| [安装与使用](docs/INSTALLATION.md) | 环境要求、安装/升级/回滚/卸载、隔离验证与使用示例 |
| [架构与运行流程](docs/ARCHITECTURE.md) | provider/runner 结构、策略映射、控制通道、生命周期与失败分类 |
| [MXC 执行器与接口](docs/MXC-INTEGRATION.md) | 随包执行器来源、T1 校验、行为约束、one-shot 配置与升级重验 |
| [设计决策](docs/DECISIONS.md) | D1–D13 决策及与内置 Windows backend 的差异 |
| [限制与验证缺口](docs/LIMITATIONS.md) | 安全/语义限制、已知差异与验证缺口 |
| [测试与验证](docs/TESTING.md) | 测试方式、覆盖范围与验证记录 |
| [开发与发布](docs/DEVELOPMENT.md) | 开发命令、打包流程、目录结构、当前实现状态与升级重验 |

## 开放源代码许可

MIT，见 [LICENSE](LICENSE) 文件。
