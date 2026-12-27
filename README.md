# @chuikingshek/dsh-sandbox-mxc

用 Windows BaseContainer 替换 DeepSeek Harness（DSH）在 Windows 上的内置沙箱实现（`@deepseek-ai/dsh-sandbox-windows-acl`）。

Windows BaseContainer 是一组新的操作系统 API，用于创建受到沙箱限制的进程。当前项目通过微软开发的 `@microsoft/mxc-sdk` 抽象层调用 BaseContainer。

**注意：该插件要求 Windows 24H2+ 且尽量更新到最新的月度累积更新，否则 Windows 系统缺少必要的 BaseContainer 功能支持。** 在不支持 BaseContainer 的 Windows 操作系统上会直接报错不支持，不会回退到未受限执行。

## 安装

### 通过产物包安装

你可以在 [GitHub Releases 页面](https://github.com/Demonese/dsh-sandbox-mxc/releases) 下载打包好的产物包。

或者将 [当前项目](https://github.com/Demonese/dsh-sandbox-mxc) git clone 到本地，然后执行 `npm install`、`npm run pack:dist`，产物包会保存到 dist 文件夹下。

得到产物包后，你可以在插件管理页面添加插件，要填完整路径。

或者通过命令行安装：

```powershell
dsh plugin --profile <profile> add '产物包完整路径，比如 dist/chuikingshek-dsh-sandbox-mxc-0.1.4.tgz'
```

### 通过 npm 安装

_暂不支持，我没买硬件密钥， npm 不让我发布上去。_

## 功能

- **Windows + MXC BaseContainer（T1）**：通过 bundle patch 禁用内置 `sandbox` 行并插入 `sandbox-mxc` 行，`sandbox-policy`、`pwsh-sandbox`、`fs-sandbox` 等消费者保持不变。
- **仅支持 BaseContainer T1**：不支持 T2/T3（AppContainer BFS / DACL）或 ProcessContainer 之外的 backend；不降级、不回退、不执行未受限的原始 argv。
- **DSH 沙箱语义**：支持 `read-only` 与 `workspace-write`；`workspace-write` 下 workspace 与 `additionalWritableRoots` 在进程层生效，`read-only` 忽略额外可写根。
- **PTC `code run`**：支持 DSH 子进程控制通道（额外继承的 fd 7），控制模式通过容器内 bridge 与 runner 侧 proxy 转发。
- **平台限制**：bundle 声明仅 `win32`；其他平台跳过本 bundle，内置提供方继续工作。

当前实现固定为 ambient 读、allow-all 网络、无插件 Config Schema，并如实报告 `enforcement: partial`；详细边界见 [已知限制](docs/LIMITATIONS.md)。

## 系统要求

| 项 | 要求 |
| --- | --- |
| DSH | `>=0.3.0-rc.1`（`engines.dsh`） |
| Node.js | `^24.22.3 \|\| >=26.13.1`（`engines.node`） |
| MXC | `@microsoft/mxc-sdk@1.3.0`（精确锁定）；仅 BaseContainer T1；可选 NVX runtime 不需要 |
| 主机 | Windows 11 24H2+（26H2 ≥ `26300.9550`；以运行时探测为准） |

## 文档

| 文档 | 内容 |
| --- | --- |
| [安装与使用](docs/INSTALLATION.md) | 环境要求、安装/升级/回滚/卸载、隔离验证与使用示例 |
| [架构与运行流程](docs/ARCHITECTURE.md) | provider/runner 结构、策略映射、控制通道、生命周期与失败分类 |
| [MXC 接入与实测记录](docs/MXC-INTEGRATION.md) | MXC 行为事实、T1 校验、请求构造与 SDK 升级记录 |
| [设计决策](docs/DECISIONS.md) | D1–D8 已确认决策及与内置 Windows backend 的差异 |
| [已知限制](docs/LIMITATIONS.md) | 安全/语义限制、已知差异与验证缺口 |
| [测试与验证](docs/TESTING.md) | 测试方式、覆盖范围与验证记录 |
| [开发与发布](docs/DEVELOPMENT.md) | 开发命令、打包流程、目录结构、版本历史与升级重验 |

## 许可

MIT，见 [LICENSE](LICENSE)。
