# dsh-sandbox-mxc

用自定义实现替换 DeepSeek Harness（DSH）内置 Windows 沙箱实现（`windows-acl`）的插件骨架。

> **状态：仅骨架，尚未实现。** 当前不会执行任何受限命令：`MxcSandboxProvider.confine()` 固定抛出 `SANDBOX_UNAVAILABLE`，runner 固定以 127 退出。安装后，`read-only` / `workspace-write` 下的命令都会失败（fail closed），不能作为可用的沙箱后端。详见[架构与实现计划](docs/ARCHITECTURE.md)。

## 功能范围

- 目标：在 Windows 上用自定义沙箱（计划基于 Microsoft Execution Containers，MXC）替换 DSH 自带的 `@deepseek-ai/dsh-sandbox-local`（其 Windows 实现为 `windows-acl`）。
- 实现方式：DSH bundle 的 `cordis.patch.yml` 禁用内置 `sandbox` 行，并插入 `sandbox-mxc` 行；该行加载本插件，通过 `ctx.sandbox` 提供 `SandboxProvider` 实现。
- 保持不变的 DSH 能力：`sandbox-policy`、`pwsh-sandbox`、`fs-sandbox` 等行继续使用；本插件只替换 `ctx.sandbox` 的提供方。
- 仅 Windows：bundle 声明 `dsh.bundle.platforms: ["win32"]`；其他平台跳过本 bundle，内置提供方继续工作。

## 版本要求

| 项 | 要求 |
| --- | --- |
| DSH | `>=0.3.0-rc.1`（`engines.dsh`，0.3.0-rc.1 及后续版本） |
| Node.js | `^24.22.3 \|\| >=26.13.1`（`engines.node`，与 DSH 自身的 Node 要求对齐） |
| Host | Windows（`win32`） |

已核对 DSH `0.3.0-rc.1` 的包源包含本插件使用的 sandbox seam、`dsh.bundle.platforms` 与 `engines.dsh`；当前仓库测试使用的安装版本是 `0.3.0-rc.3`。本仓库已在隔离的临时 profile 中验证 bundle 安装与加载；MXC 运行时验证仍需在具备 MXC/ProcessContainer 的 Windows 环境补做。

> 范围选择：`engines.dsh` 按需求写为 `>=0.3.0-rc.1`，覆盖 rc.1 及所有后续版本。DSH 文档通常建议用 caret 范围（例如 `^0.3.0-rc.1`）限制在同一 minor 线；如果后续 DSH 对 sandbox API 做破坏性变更，需要重新核对并收紧范围。

## 依赖与解析

- 运行时只从 DSH 宿主导入 `@deepseek-ai/dsh-sandbox`。按 DSH 对 linked checkout 的要求，本包在 `peerDependencies` 与 `devDependencies` 中同时声明它，以共享宿主提供的实例。
- 无第三方运行时依赖；`@microsoft/mxc-sdk` 计划在实现阶段引入，当前未安装。
- 测试不需要先执行 `npm install`；provider 测试通过 `DSH_INSTALL_DIR` 从运行中的 DSH 安装解析 peer 与 Cordis。
- 本地 `dsh plugin add` 时 pnpm 可能提示 linked package 的 `peerDependencies` 警告；DSH 的运行时 peer 解析会使用安装中的副本，临时 profile 启动已验证可加载。

## 当前行为（安全失败）

1. 安装并启用 bundle 后，Windows 上的内置 `sandbox` 行被禁用，因此内置 `windows-acl` 不会被选择。
2. 本插件注册为 `ctx.sandbox`。`MxcSandboxProvider.confine()` 目前始终拒绝：
   - 抛出 `SandboxUnavailableError`，错误码 `SANDBOX_UNAVAILABLE`；
   - 不启动被包裹的命令，也不会回退到未受限执行。
3. `runner.js` 目前不解析参数、不加载 MXC SDK，直接输出 `mxc-runner: ...` 并退出 127。
4. `describe()` 继承 `SandboxProvider` 的默认实现，返回 `undefined`。DSH 的 `SandboxRunner` 目前是内置 runner 的封闭联合类型，尚无自定义 runner 身份。

**不要**在依赖受限命令的日常 profile 中启用当前骨架；测试请使用单独 profile。

## 安装与卸载

当前仓库未安装到任何 profile。准备好后，可在 DSH 中通过 **Plugins → Add plugin** 添加本目录，或使用 DSH CLI（profile 名称与安装命令细节以所用 DSH 版本为准）：

```powershell
dsh plugin --profile <profile> add <本目录绝对路径>
```

安装前请确认该 profile 能接受受限命令失败（见“当前行为”）；需要回滚时移除该 bundle，内置 `sandbox` 行会自动恢复。当前仓库没有改动任何现有 profile（包括正在运行的 `web` profile）。

## 开发与测试

```powershell
npm test
```

- 无需安装依赖；测试只使用 Node 内置模块。
- 如果运行环境提供 `DSH_INSTALL_DIR`，provider 测试会加载已安装的 DSH 模块，验证 `ctx.sandbox` 注册与安全失败；否则该测试跳过。
- 手动验证 runner 的安全失败：

```powershell
node runner.js --mode read-only -- node -e "process.exit(0)"
# 预期：stderr 以 "mxc-runner: " 开头，退出码 127，子命令未执行
```

- 行尾：`.gitattributes` 对所有文本设置 `text=auto eol=lf`；修改后可用 `git add --renormalize .` 重新规范化，并用 `git ls-files --eol` 核对。

## 目录结构

```
.
├─ index.js                 # 插件入口：导出默认 SandboxProvider 服务类
├─ runner.js                # 未来的 MXC runner 入口（当前安全失败）
├─ src/
│  ├─ provider.js           # ctx.sandbox 实现骨架
│  └─ contract.js           # runner 失败退出码与 stderr 前缀
├─ cordis.patch.yml         # 替换内置 sandbox 行的 bundle patch
├─ locale/{en,zh}.json      # Plugin Manager 显示元数据
├─ docs/ARCHITECTURE.md     # 替换机制、MXC 映射待决项与实现清单
├─ test/                    # 清单/行尾、provider、runner 测试
├─ icon.svg
└─ package.json             # bundle 清单、版本/平台约束与导出
```

## 实现清单

详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。骨架阶段刻意未做的事：

- [ ] 引入并调用 `@microsoft/mxc-sdk`（计划依赖，当前未加入 manifest）。
- [ ] 把 DSH `SandboxPolicy` 映射为 MXC 的 `ContainerRequest`（只读/可写路径、网络/UI 默认值、超时、会话状态）。
- [ ] 探测 MXC/ProcessContainer 可用性，不可用时继续 fail closed。
- [ ] 实现 runner：参数解析、argv/命令行转换、stdio 继承、退出码与终止信号转发。
- [ ] 定义并校准 `denialSignatures`、`runnerFailureRules` 与 `enforcement`。
- [ ] 解决 `describe()` 的自定义 runner 身份问题（DSH seam 类型或返回策略）。
- [ ] 添加 MXC 专属 Config Schema 与真实 Windows 主机验证。
- [ ] 核对 MXC SDK 的 Node 版本要求（调研：TypeScript/npm SDK 需要 Node 24.21.0+ 或 26.8.0+；DSH 的 Node 范围满足）。

## 参考

- DSH 文档（安装版本）：`docs/subsystems/sandbox.md`、`docs/user/develop/basic/publish.md`
- `@deepseek-ai/dsh-sandbox`：`SandboxProvider`、`ConfinedArgv`、`SandboxUnavailableError`
- `@deepseek-ai/dsh-sandbox-local`：内置 Windows ACL backend 的替换目标
- Microsoft MXC：<https://learn.microsoft.com/windows/apps/develop/mxc/>、<https://github.com/microsoft/mxc>
