# 架构与实现计划

## 1. 目标与边界

用自定义 `ctx.sandbox` 提供方替换 DSH 在 Windows 上的内置 `windows-acl` 实现。范围只覆盖 sandbox seam；`sandbox-policy`、`pwsh-sandbox`、`fs-sandbox` 等消费者保持原样。

- 包：`@local/dsh-sandbox-mxc`
- bundle：`cordis.patch.yml`，仅 `win32`
- 目标运行时：DSH `>=0.3.0-rc.1`，Node `^24.22.3 || >=26.13.1`
- 计划后端：Microsoft Execution Containers（MXC），`@microsoft/mxc-sdk` v1（尚未引入）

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

## 4. 计划的 MXC 适配结构

计划分两层：

- **Provider（宿主进程）**：校验、规范化策略，构建 runner argv，并返回 DSH 需要的执行事实。
- **Runner（子进程，`node runner.js`）**：解析策略参数，用 MXC SDK 启动工作负载（计划继承 stdio），转发退出码与终止信号。

为什么需要 runner 子进程：DSH seam 只允许 provider 返回 argv 前缀，实际 spawn 由消费者（例如 `pwsh-sandbox`）完成；MXC SDK 的 `spawnWithExtendedOptions` 支持继承 stdio，适合封装在 runner 内。MXC 的 `ContainerRequest.command` 是命令行字符串而非 argv，runner 需要实现可靠的 Windows 参数引用；这是实现阶段必须验证的安全点。

未来 runner argv 草案（未定稿）：

```text
[node, runner.js,
 '--mode', <read-only|workspace-write>,
 '--workspace', <dir>,
 ['--extra-write', <dir>...],
 '--', <caller argv...>]
```

计划使用的 MXC SDK v1 入口（基于 1.2.0 的公开文档与类型核对，尚未接入或实机验证）：

- `getPlatformSupport()` / `probe(request)`：可用性与请求兼容性检查；
- `spawnWithExtendedOptions(request, { stdio: 'inherit' })`：执行并等待，适合透传 DSH 的交互/流式输出；
- `@microsoft/mxc-sdk/v1` 的 `policy.filesystem` helpers（如 `getAvailableToolsPolicy`、`getUserProfilePolicy`、`getTemporaryFilesPolicy`）：构造只读/可写路径片段。

前置条件（据 MXC 公开文档）：Windows 11 24H2 及以上的受支持 ProcessContainer 环境；TypeScript/npm 路径需要 Node 24.21.0+ 或 26.8.0+（DSH 的 Node 范围满足）。

## 5. Policy 映射待决项

| DSH 输入 | MXC 计划 | 待定问题 |
| --- | --- | --- |
| `read-only` | 进程隔离；无可写根 | MXC filesystem 是路径允许列表，省略路径即受限；DSH `read-only` 只承诺禁写、未承诺限制读。是否利用 MXC 收紧读？如何补齐工具/系统读取路径？ |
| `workspace-write` | `readwritePaths` 包含 workspace（以及私有 temp 等） | 私有 temp 的创建与隔离方式；`additionalWritableRoots` 是否在进程层支持（内置 Windows 实现忽略）；MXC 默认拒绝的读取路径如何开放。 |
| `danger-full-access` | 不调用 `confine` | 无需实现；消费者直接 spawn。 |
| `sessionId` | 可能映射为容器或隔离会话身份 | 每次调用创建容器，还是每 session 复用？资源释放与崩溃残留。 |
| 超时 | 暂不设置 MXC timeout（由 DSH 控制） | 取消/强杀 runner 时如何终止 MXC 工作负载；避免双重超时。 |
| 网络 / UI | MXC 默认限制 | DSH sandbox 词汇表不含网络/UI；若默认拒绝会改变现有命令行为，需要明确产品决策。 |
| 错误 / 拒绝 | runner stderr 前缀 + 退出码；`denialSignatures` | MXC 的拒绝诊断文本需要实测后定义；区分 runner 失败与策略拒绝。 |

注意：MXC ProcessContainer 需要 Windows 11 24H2 及以上和受支持的 ProcessContainer 环境；不可用时必须 fail closed。这里不假设当前主机具备条件。

## 6. 实现顺序建议

1. 引入 `@microsoft/mxc-sdk`（核对版本与 Node 要求），先实现可独立运行的 runner 与 MXC 探测/执行。
2. 定义并测试 DSH → MXC 策略映射，尤其是读权限与网络默认值。
3. 接入 provider：返回正确的 `enforcement`、`denialSignatures`、`runnerFailureRules`；任何未覆盖情形继续抛 `SANDBOX_UNAVAILABLE`。
4. 处理信号、超时、容器清理、并发与每 session 状态。
5. 用临时 profile 安装并验证 `read-only` / `workspace-write` 的允许与拒绝行为，再考虑日常使用。

## 7. 验证现状

- 已覆盖：清单/版本/平台/LF/图标/元数据测试；fail-closed provider 测试；runner 退出 127 测试；插件补丁在 DSH 中的组合检查；隔离临时 profile 的 bundle 安装、headless 启动与 provider 激活验证。
- 未覆盖：真实 MXC 调用、Windows 主机约束验证、DSH UI 显示验证、日常 profile 安装。

## 8. 参考资料

- MXC 项目与文档：<https://github.com/microsoft/mxc>、<https://learn.microsoft.com/windows/apps/develop/mxc/>
- MXC 快速入门（Node 前置要求）：<https://learn.microsoft.com/windows/apps/develop/mxc/quickstart>
- DSH 插件发布与 linked checkout 解析：安装目录中的 `docs/user/develop/basic/publish.md`
