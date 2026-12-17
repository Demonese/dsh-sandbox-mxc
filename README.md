# dsh-sandbox-mxc

用自定义实现替换 DeepSeek Harness（DSH）内置 Windows 沙箱实现（`windows-acl`）的插件。当前已完成 MXC Node SDK 安装与接入调研，但**尚未实现**自定义后端。

> **状态：仅完成 SDK 安装与调研/设计，后端尚未实现。** 当前不会执行任何受限命令：`MxcSandboxProvider.confine()` 固定抛出 `SANDBOX_UNAVAILABLE`，runner 固定以 127 退出。安装后，`read-only` / `workspace-write` 下的命令都会失败（fail closed），不能作为可用的沙箱后端。SDK 已作为依赖安装，但尚未被运行时调用。接入方案、实测结果与待确认决策见 [MXC 接入调研与模式映射](docs/MXC-INTEGRATION.md)；整体结构见[架构与实现计划](docs/ARCHITECTURE.md)。

## 功能范围

- 目标：在 Windows 上用自定义沙箱（Microsoft Execution Containers，MXC）替换 DSH 自带的 `@deepseek-ai/dsh-sandbox-local`（其 Windows 实现为 `windows-acl`）。
- 目标后端范围：仅 Microsoft MXC **BaseContainer（T1）**；不支持 T2/T3（AppContainer BFS / DACL），不支持 ProcessContainer 之外的 backend（如 `wslc`、`isolation_session`、`hyperlight`）。运行时必须强制校验并在不满足时 fail closed，不降级到其他执行层。
- 实现方式：DSH bundle 的 `cordis.patch.yml` 禁用内置 `sandbox` 行，并插入 `sandbox-mxc` 行；该行加载本插件，通过 `ctx.sandbox` 提供 `SandboxProvider` 实现。
- 保持不变的 DSH 能力：`sandbox-policy`、`pwsh-sandbox`、`fs-sandbox` 等行继续使用；本插件只替换 `ctx.sandbox` 的提供方。
- 仅 Windows：bundle 声明 `dsh.bundle.platforms: ["win32"]`；其他平台跳过本 bundle，内置提供方继续工作。

## 版本要求

| 项 | 要求 |
| --- | --- |
| DSH | `>=0.3.0-rc.1`（`engines.dsh`，0.3.0-rc.1 及后续版本） |
| Node.js | `^24.22.3 \|\| >=26.13.1`（`engines.node`，与 DSH 自身的 Node 要求对齐） |
| MXC | `@microsoft/mxc-sdk@1.2.0`（精确锁定）；仅 BaseContainer T1；可选 NVX runtime 不需要 |
| Host | Windows（`win32`）；MXC ProcessContainer 要求 Windows 11 24H2 及以上受支持 build（26H2 ≥ `26300.9550`）；以运行时探测为准 |

已核对 DSH `0.3.0-rc.1` 的包源包含本插件使用的 sandbox seam、`dsh.bundle.platforms` 与 `engines.dsh`；当前仓库测试使用的安装版本是 `0.3.0-rc.3`。本仓库已在隔离的临时 profile 中验证 bundle 安装与加载；本轮已在本机（Windows 11 26H2 build `26300.10248`）直接验证 MXC SDK 的 BaseContainer 调用，但 provider 尚未实现，DSH 端到端验证仍需后续补做。

> 范围选择：`engines.dsh` 按需求写为 `>=0.3.0-rc.1`，覆盖 rc.1 及所有后续版本。DSH 文档通常建议用 caret 范围（例如 `^0.3.0-rc.1`）限制在同一 minor 线；如果后续 DSH 对 sandbox API 做破坏性变更，需要重新核对并收紧范围。

## 依赖与解析

- DSH seam 的 peer 只从 DSH 宿主导入 `@deepseek-ai/dsh-sandbox`。按 DSH 对 linked checkout 的要求，本包在 `peerDependencies` 与 `devDependencies` 中同时声明它，以共享宿主提供的实例。
- 运行时依赖为精确锁定的 `@microsoft/mxc-sdk@1.2.0`（当前已安装，但尚未被 provider/runner 调用）。`koffi`、`node-pty` 由 SDK 引入；本机 npm 12 阻止了它们的安装脚本，但 ProcessContainer、`run` 和继承 stdio 的 `spawnWithExtendedOptions` 正常工作；runner 不依赖 PTY。
- SDK 的可选 peer `@microsoft/mxc-sdk-nvx-runtime-win32-x64`（NVX/MicroVM）未安装且当前不需要；`npm ls` 会显示为 `UNMET OPTIONAL DEPENDENCY`，不影响 ProcessContainer。
- `package-lock.json` 已纳入版本控制，锁定 SDK 版本与传递依赖，保证本机验证结果可复现。
- 当前测试不调用 MXC SDK；provider 测试通过 `DSH_INSTALL_DIR` 从运行中的 DSH 安装解析 peer 与 Cordis。开发前请先运行 `npm install`。
- 本地 `dsh plugin add` 时 pnpm 可能提示 linked package 的 `peerDependencies` 警告；DSH 的运行时 peer 解析会使用安装中的副本，临时 profile 启动已验证可加载。

## 当前行为（安全失败）

1. 安装并启用 bundle 后，Windows 上的内置 `sandbox` 行被禁用，因此内置 `windows-acl` 不会被选择。
2. 本插件注册为 `ctx.sandbox`。`MxcSandboxProvider.confine()` 目前始终拒绝：
   - 抛出 `SandboxUnavailableError`，错误码 `SANDBOX_UNAVAILABLE`；
   - 不启动被包裹的命令，也不会回退到未受限执行。
3. `runner.js` 目前不解析参数、不加载 MXC SDK，直接输出 `mxc-runner: ...` 并退出 127；`@microsoft/mxc-sdk` 虽然已安装，但当前没有运行时代码使用它。
4. `describe()` 继承 `SandboxProvider` 的默认实现，返回 `undefined`。DSH 的 `SandboxRunner` 目前是内置 runner 的封闭联合类型，尚无自定义 runner 身份。

**不要**在依赖受限命令的日常 profile 中启用当前骨架；测试请使用单独 profile。

## 安装与卸载

当前仓库未安装到任何 profile。准备好后，可在 DSH 中通过 **Plugins → Add plugin** 添加本目录，或使用 DSH CLI（profile 名称与安装命令细节以所用 DSH 版本为准）：

```powershell
dsh plugin --profile <profile> add <本目录绝对路径>
```

安装前请确认该 profile 能接受受限命令失败（见“当前行为”）；需要回滚时移除该 bundle，内置 `sandbox` 行会自动恢复。当前仓库没有改动任何现有 profile（包括正在运行的 `web` profile）。SDK 安装完成不等于后端可用，实现与验证完成前不要启用。

## 开发与测试

```powershell
npm install
npm test
```

- 测试本身主要使用 Node 内置模块和 DSH 安装中的模块；运行 MXC 验证前需要 `npm install`。
- 如果运行环境提供 `DSH_INSTALL_DIR`，provider 测试会加载已安装的 DSH 模块，验证 `ctx.sandbox` 注册与安全失败；否则该测试跳过。
- 清单测试会核对 `@microsoft/mxc-sdk` 的精确版本、锁文件一致性，以及新增文档是否存在。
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
├─ package-lock.json        # npm 锁文件（SDK 1.2.0 与开发依赖）
├─ src/
│  ├─ provider.js           # ctx.sandbox 实现骨架
│  └─ contract.js           # runner 失败退出码与 stderr 前缀
├─ cordis.patch.yml         # 替换内置 sandbox 行的 bundle patch
├─ locale/{en,zh}.json      # Plugin Manager 显示元数据
├─ docs/
│  ├─ ARCHITECTURE.md       # 替换机制、接入设计与实现清单
│  └─ MXC-INTEGRATION.md    # MXC 1.2.0 / BaseContainer T1 调研、实测与映射
├─ test/                    # 清单/行尾、provider、runner 测试
├─ icon.svg
└─ package.json             # bundle 清单、版本/平台约束与导出
```

## 实现清单

调研结论、实测证据、推荐映射和待确认决策见 [docs/MXC-INTEGRATION.md](docs/MXC-INTEGRATION.md)，结构见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

- [x] 安装并精确锁定 `@microsoft/mxc-sdk@1.2.0`；核对 Node/OS 要求与可选 NVX runtime。
- [x] 调研 MXC 1.2.0 的 BaseContainer T1 边界、DSH 模式映射与实测行为（UI、文件系统、ACL、temp、网络、拒绝分类）。
- [ ] 实现 provider/runner 共享的 T1-only 校验；不可用时继续 fail closed，不降级。
- [ ] 把 DSH `SandboxPolicy` 映射为 MXC `ContainerRequest`（读范围、workspace/额外可写根、UI、网络、temp、超时与路径校验）。
- [ ] 实现 runner：策略解析、Windows argv/命令行转换、继承 stdio、退出码与终止信号转发、清理。
- [ ] 校准 `denialSignatures`、`runnerFailureRules` 与 `enforcement: partial`，并处理启动前失败与工作负载拒绝的区分。
- [ ] 解决 `describe()` 的自定义 runner 身份问题（DSH seam 类型或返回策略）。
- [ ] 添加 MXC 专属 Config Schema、隔离临时 profile 的 DSH 端到端测试、取消/并发/清理可靠性测试。
- [ ] 先确认 [待确认决策](docs/MXC-INTEGRATION.md#8-待确认决策)（读取范围、网络、只读 temp/ACL 例外、额外可写根等），再进入日常 profile 验证。

## 参考

- DSH 文档（安装版本）：`docs/subsystems/sandbox.md`、`docs/user/develop/basic/publish.md`
- `@deepseek-ai/dsh-sandbox`：`SandboxProvider`、`ConfinedArgv`、`SandboxUnavailableError`
- `@deepseek-ai/dsh-sandbox-local`：内置 Windows ACL backend 的替换目标
- 本仓库：[MXC 接入调研与模式映射](docs/MXC-INTEGRATION.md)、[架构与实现计划](docs/ARCHITECTURE.md)
- Microsoft MXC：<https://learn.microsoft.com/windows/apps/develop/mxc/>、<https://github.com/microsoft/mxc>
