# 安装与使用

本文介绍 `@chuikingshek/dsh-sandbox-mxc` 的环境要求、安装、隔离验证、使用、升级与卸载。插件版本以 `package.json` 为准。

相关文档：[README](../README.md)、[架构与运行流程](ARCHITECTURE.md)、[MXC 执行器与接口](MXC-INTEGRATION.md)、[设计决策](DECISIONS.md)、[限制与验证缺口](LIMITATIONS.md)、[测试与验证](TESTING.md)、[开发与发布](DEVELOPMENT.md)。

## 环境要求

| 项 | 要求 |
| --- | --- |
| DSH | `>=0.3.0-rc.1`（`engines.dsh`）；当前测试集验证状态见 [测试与验证](TESTING.md) |
| Node.js | `^24.22.3 \|\| >=26.13.1`（`engines.node`） |
| Host | Windows（`win32`）；Windows 11 24H2+ 并安装对应月度更新；随包 MXC 1.3.0 的 ProcessContainer 门槛为 24H2 ≥ `26100.9278`、25H2 ≥ `26200.9278`、26H2 ≥ `26300.9550`、26H1 ≥ `28000.2804`；CPU 架构仅 x64 或 arm64；是否可用以运行时 host probe 为准 |
| MXC 执行器 | 随包提供 x64（`bin/wxc-exec.exe`）与 arm64（`bin/arm64/wxc-exec.exe`），来自 `@microsoft/mxc-sdk@1.3.0`；运行时不需要安装 MXC SDK、Node 原生插件或 NVX runtime |

微软未提供 32 位 x86（`ia32`）的 `wxc-exec.exe`；其他 CPU 架构会在启动前报错，不会回退到 x64 或未受限执行。

DSH 的 `danger-full-access` 模式不经过本 provider；若意外传入 `confine()`，会 fail closed。MXC T1 不可用、宿主能力不满足或策略无法强制时，插件不启动工作负载，也不降级到其他 backend。

## 安装

### 从 npm 安装

发布到 npm 的版本可以直接安装；省略版本号时使用 `latest`，需要固定版本时追加 `@<version>`：

```powershell
dsh plugin --profile <profile> add @chuikingshek/dsh-sandbox-mxc
```

### 从发布包安装

发布包是固定快照，适合日常使用和可复现验证。`npm run pack:dist` 生成：

```text
dist/chuikingshek-dsh-sandbox-mxc-<version>.tgz
```

在仓库根目录安装到指定 profile：

```powershell
dsh plugin --profile <profile> add '.\dist\chuikingshek-dsh-sandbox-mxc-<version>.tgz'
```

`dsh plugin --profile <profile> <args...>` 会把参数转发给该 profile 目录中的 pnpm；tarball 安装会记录为 `file:` 依赖。安装或升级后可按 [测试与验证](TESTING.md) 第 4 节了解仍需手工确认的项目。

### 链接本仓库 checkout

开发或需要跟随仓库改动时，可以安装为链接（把 `<仓库路径>` 换成仓库的绝对路径）：

```powershell
dsh plugin --profile <profile> add '<仓库路径>'
```

官方安装方式使用 `link:`；仓库后续改动会在下次运行时生效。`peerDependencies` 警告可忽略（DSH 运行时使用宿主自己的 `@deepseek-ai/dsh-sandbox`）。

### 在隔离 DSH_HOME 中验证

建议首次使用先在**隔离的 DSH home + 测试 profile** 中验证，不要直接启用日常 profile。以下命令用于 Windows PowerShell：

```powershell
$dshHome = Join-Path $env:TEMP ("dsh-mxc-test-" + [guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $dshHome | Out-Null
$env:DSH_HOME = $dshHome          # 必须覆盖；否则会使用当前用户的默认 DSH_HOME
$ws = Join-Path $dshHome 'workspace'
New-Item -ItemType Directory -Path $ws | Out-Null
Push-Location $ws

# 首次会初始化 headless profile，并链接本仓库
dsh plugin --profile headless add '<仓库路径>'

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
- 默认每次调用使用新的 MXC 容器 temp；如需按会话保留临时目录，见下一节。
- `headless` 使用真实模型时需要 `DEEPSEEK_API_KEY`（启动环境、`<cwd>/.env` 或 `$DSH_HOME/.env`）；Web GUI 中保存的凭据不用于 headless。离线 mock 的当前覆盖状态见 [测试与验证](TESTING.md)。

### 按会话持久化临时目录（可选）

在 profile 的 `cordis.patch.yml`（默认 `$DSH_HOME\profiles\<profile>\cordis.patch.yml`，`DSH_HOME` 未设置时为 `~\.dsh`）中，为 `sandbox-mxc` 行增加 `sessionTempRoot`：

```yaml
- id: sandbox-mxc
  config:
    sessionTempRoot: 'C:\Users\<name>\AppData\Local\dsh-sandbox-mxc\sessions'
```

- 该字段为空或省略时关闭功能，继续使用 MXC 每轮容器 temp；非空时必须是本地绝对目录，且不能是卷根或 UNC 路径。目录不存在时会在首次使用时创建。
- 每个 DSH 会话使用 `<sessionTempRoot>\<会话 ID 的 SHA-256 前 32 位十六进制>\tmp`。同一会话跨调用、跨 DSH 重启保持路径和数据；不同会话相互隔离。
- 配置后，`read-only` 与 `workspace-write` 都会把该会话目录作为宿主可写根授予容器；即使 `read-only`，该目录中的写入也会保留。目录必须位于会话工作区之外，否则该次调用会以 `SANDBOX_INVALID_TEMP_ROOT` 失败，工作负载不会启动。
- 工作负载及其后代进程的 `TEMP`/`TMP`/`TMPDIR` 指向该目录；`LOCALAPPDATA`、用户 profile 与其他 PSEC 重写变量仍使用每轮容器 profile。
- 没有 `sessionId` 的无会话调用不会使用该目录，仍使用 MXC 临时 temp。
- 插件不会自动删除这些目录，也不会随 DSH 会话删除而清理；需要自行清理 `sessionTempRoot` 下的数据。首次配置或修改配置后，插件会按 DSH 的配置重载流程生效。
- 若配置目录被预先创建为指向其他位置的 junction/符号链接，插件会拒绝重定向的会话目录（`SANDBOX_PREPARATION_FAILED`）。

## 升级与回滚

- 从 npm 升级：重新执行 `dsh plugin --profile <profile> add @chuikingshek/dsh-sandbox-mxc@<version>`（或 `@latest`）；该版本必须已在 npm 发布。
- 生成新发布包使用 [开发与发布](DEVELOPMENT.md) 中的打包流程；随后再次执行 `dsh plugin --profile <profile> add '.\dist\chuikingshek-dsh-sandbox-mxc-<version>.tgz'` 安装新快照。
- 升级后建议在真实 DSH 会话中复核 `code run`/PTC、拒绝写入与超时取消；这些端到端场景不在当前自动化测试集内，见 [测试与验证](TESTING.md) 与 [限制与验证缺口](LIMITATIONS.md)。
- 需要回滚时，可在停止相关 profile 进程后安装旧的发布包；若不需要该插件，直接移除 bundle 即可恢复内置 `sandbox` 行。

## 卸载

先停止使用该 profile 的进程，然后执行：

```powershell
dsh plugin --profile <profile> remove @chuikingshek/dsh-sandbox-mxc
```

移除后内置 `sandbox` 行恢复（`windows-acl` 重新成为 Windows 上的提供方）。安装前请确认该 profile 能接受 [限制与验证缺口](LIMITATIONS.md)。
