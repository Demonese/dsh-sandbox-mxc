# 安装与使用

本文介绍 `dsh-sandbox-mxc` 的环境要求、安装、隔离验证、使用、升级与卸载。当前文档对应插件 `0.1.3`（MXC SDK `1.3.0`）。

相关文档：[README](../README.md)、[架构与运行流程](ARCHITECTURE.md)、[MXC 接入与实测记录](MXC-INTEGRATION.md)、[设计决策](DECISIONS.md)、[已知限制](LIMITATIONS.md)、[测试与验证](TESTING.md)、[开发与发布](DEVELOPMENT.md)。

## 环境要求

| 项 | 要求 |
| --- | --- |
| DSH | `>=0.3.0-rc.1`（`engines.dsh`）；当前主机为 `0.3.0-rc.5`，完整 136 项已在 MXC 沙箱外、独立 `DSH_HOME` 中通过。`0.1.2` 的完整验证基线为 `0.3.0-rc.3`；`rc.1`/`rc.2` 未运行 |
| Node.js | `^24.22.3 \|\| >=26.13.1`（`engines.node`）；本机验证 Node `v26.15.0` |
| MXC SDK | `@microsoft/mxc-sdk@1.3.0`（精确锁定）；仅使用 ProcessContainer + BaseContainer（T1）；不需要安装可选的 NVX runtime |
| Host | Windows（`win32`）；MXC ProcessContainer 要求受支持的 Windows 11 24H2+ build（26H2 ≥ `26300.9550`；本机 26H2 build `26300.10248`）；以运行时探测为准 |

DSH 的 `danger-full-access` 模式不经过本 provider；若意外传入 `confine()`，会 fail closed。MXC T1 不可用、宿主能力不满足或策略无法强制时，插件不启动工作负载，也不降级到其他 backend。

## 安装

### 从发布包安装

发布包是固定快照，适合日常使用和可复现验证。当前 `dist/` 下的安装包名为：

```text
dist/local-dsh-sandbox-mxc-0.1.3.tgz
```

在仓库根目录安装到指定 profile：

```powershell
dsh plugin --profile <profile> add '.\dist\local-dsh-sandbox-mxc-0.1.3.tgz'
```

`dsh plugin --profile <profile> <args...>` 会把参数转发给该 profile 目录中的 pnpm；tarball 安装会记录为 `file:` 依赖。当前 live `web` profile 已安装 `0.1.3`（`file:` 指向上述压缩包，安装后的包版本已核对为 `0.1.3`）；但 live PTC `code run` 端到端仍未复测，详见 [测试与验证](TESTING.md)。

`koffi`/`node-pty` 的安装脚本可能被包管理器阻止：本机验证环境中是被 npm 12 阻止，`file:` 安装首次也可能被 pnpm 阻止；可在确认包来源可信后使用 `--ignore-scripts`。本插件不使用 PTY；ProcessContainer、继承 stdio 与真实 DSH 调用在构建脚本被阻止时仍已验证可用。

### 链接本仓库 checkout

开发或需要跟随仓库改动时，可以安装为链接：

```powershell
dsh plugin --profile <profile> add 'D:/DevelopmentTool/dsh-plugins/dsh-sandbox-mxc'
```

官方安装方式使用 `link:`；仓库后续改动会在下次运行时生效。`peerDependencies` 警告可忽略（DSH 运行时使用宿主自己的 `@deepseek-ai/dsh-sandbox`）。

### 在隔离 DSH_HOME 中验证

建议首次使用先在**隔离的 DSH home + 测试 profile** 中验证，不要直接启用日常 profile。以下命令已在本机验证（PowerShell）：

```powershell
$dshHome = Join-Path $env:TEMP ("dsh-mxc-test-" + [guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $dshHome | Out-Null
$env:DSH_HOME = $dshHome          # 必须覆盖；否则会使用当前 live DSH_HOME
$ws = Join-Path $dshHome 'workspace'
New-Item -ItemType Directory -Path $ws | Out-Null
Push-Location $ws

# 首次会初始化 headless profile，并链接本仓库
dsh plugin --profile headless add 'D:/DevelopmentTool/dsh-plugins/dsh-sandbox-mxc'

# 检查组合：应看到 sandbox 被本 bundle 禁用，并插入 sandbox-mxc
dsh --profile headless --dump-config | Select-String 'sandbox'
```

如需固定快照，将最后一条 `add` 的路径换成发布包路径即可。

## 使用

安装后无需修改 DSH 工具或消费者；由 DSH 的沙箱模式选择 `read-only` 或 `workspace-write`：

```powershell
# 只读：workspace 写入被拒，读取仍允许
dsh --profile headless --permission-mode read-only --approval-policy never `
  --json "Use pwsh to try writing a file in the workspace"

# 工作区可写；--add-dir 必须是物理绝对目录
dsh --profile headless --permission-mode workspace-write --approval-policy never `
  --add-dir 'C:\path\to\extra' --json "Use pwsh to write inside the workspace and the extra directory"
```

- `workspace-write` 下 workspace 与 `additionalWritableRoots` 都进入进程层可写范围；`read-only` 忽略额外可写根。
- 额外可写根只接受物理绝对目录；8.3 短路径、符号链接和 UNC 路径会被拒绝。
- `headless` 使用真实模型时需要 `DEEPSEEK_API_KEY`（启动环境、`<cwd>/.env` 或 `$DSH_HOME/.env`）；Web GUI 中保存的凭据不用于 headless。离线 mock 验证方式见 [测试与验证](TESTING.md)。

## 升级与回滚

- 生成新发布包使用 [开发与发布](DEVELOPMENT.md) 中的打包流程；随后再次执行 `dsh plugin --profile <profile> add '.\dist\local-dsh-sandbox-mxc-<version>.tgz'` 安装新快照。
- 当前 live `web` profile 已从旧快照升级到 `0.1.3`；升级后应复测 live PTC `code run` 端到端。
- 需要回滚时，可在停止相关 profile 进程后安装旧的发布包；若不需要该插件，直接移除 bundle 即可恢复内置 `sandbox` 行。

## 卸载

先停止使用该 profile 的进程，然后执行：

```powershell
dsh plugin --profile <profile> remove @local/dsh-sandbox-mxc
```

移除后内置 `sandbox` 行恢复（`windows-acl` 重新成为 Windows 上的提供方）。安装前请确认该 profile 能接受 [已知限制](LIMITATIONS.md)。
