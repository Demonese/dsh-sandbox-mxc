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
| [设计决策](docs/DECISIONS.md) | D1–D12 决策及与内置 Windows backend 的差异 |
| [限制与验证缺口](docs/LIMITATIONS.md) | 安全/语义限制、已知差异与验证缺口 |
| [测试与验证](docs/TESTING.md) | 测试方式、覆盖范围与验证记录 |
| [开发与发布](docs/DEVELOPMENT.md) | 开发命令、打包流程、目录结构、当前实现状态与升级重验 |

## 开放源代码许可

MIT，见 [LICENSE](LICENSE) 文件。
