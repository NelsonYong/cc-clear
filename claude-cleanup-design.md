# Claude 应用残留清理脚本设计

## 目标

提供一个适用于当前 macOS 用户环境的无第三方依赖 Node.js 脚本，用来查询并清理 Claude Code、Claude Desktop 及其直接创建的应用残留。脚本必须默认只扫描，只有用户显式传入删除选项并在交互界面勾选项目后才允许删除。

## 范围

### 默认纳入

- Claude Code 和 Claude Desktop 的用户级配置、状态、缓存、日志、偏好设置、HTTP/WebKit 数据和崩溃记录。
- Claude 应用创建的浏览器 Native Messaging manifest。
- NVM/npm 全局目录中精确匹配的 `@anthropic-ai/claude-code` 和 `claude-code-source-snapshot` 包目录，以及只指向这些包的失效命令链接。
- `/Applications/Claude.app` 和 `~/Applications/Claude.app`（存在时）。
- 精确匹配 Claude/Anthropic 名称、且位于 macOS 应用数据根目录中的其他候选项；这些项目先进入报告，只有高可信规则命中的项目才进入默认删除清单。

### 默认排除

- 普通项目仓库、源码、文档、测试、UI 组件和依赖源码，即使文件内容出现 `claude` 或 `anthropic`。
- pnpm/npm 下载缓存中仅因项目依赖 Anthropic SDK 而出现的元数据。
- Agent Studio、VS Code、Cursor 等第三方应用的 Claude 集成。
- macOS 钥匙串凭据。
- 系统级其他用户的数据和受保护系统目录。

第三方集成仅在传入 `--include-integrations` 时进入删除清单；钥匙串项目仅在同时传入 `--include-credentials` 和 `--delete` 时按精确服务名删除。文件内容匹配永远只能报告，不能成为自动删除依据。

## 当前环境基线

2026-07-16 的只读盘点确认：

- `claude` 命令已不存在。
- Homebrew 和 pnpm 未发现 Claude 全局安装。
- 当前 NVM Node 版本中仍有全局包 `claude-code-source-snapshot`。
- `~/.local/share/claude` 约占 204 MB。
- 还存在 Claude 缓存、日志、偏好设置、HTTP storage、浏览器桥接 manifest、VS Code/Cursor 扩展缓存以及 Agent Studio 的 Claude Code Router 数据。
- `/Applications` 和 `~/Applications` 中未发现 `Claude.app`。

## 命令接口

脚本文件名为 `claude-cleanup.mjs`，并通过 `~/.local/bin/cclear` 软链接提供全局命令。

```text
cclear
cclear --delete
cclear --delete --include-integrations
cclear --delete --include-credentials
cclear --content-scan PATH
cclear --help
```

- 无参数：扫描高可信残留和第三方集成候选，输出分类、路径、类型和大小，不删除。
- `--delete`：打开交互式多选界面；用户勾选项目并按 `Enter` 后，只删除已选项目。
- `--include-integrations`：允许删除第三方应用中精确匹配的 Claude 集成；必须和 `--delete` 一起使用才会产生删除行为。
- `--include-credentials`：检查并删除精确匹配的 Claude 钥匙串服务；必须和 `--delete` 一起使用。脚本不打印密码或令牌。
- `--content-scan PATH`：使用 `rg` 在指定路径中报告内容匹配文件；若 `rg` 不存在则给出说明并跳过。内容匹配不进入删除清单。
- `--help`：打印用法和安全说明。

未知参数、缺少 `--content-scan` 路径、扫描路径不存在或不支持的平台应返回非零退出码和明确错误。

## 候选分类

### 高可信应用残留

固定路径和精确模式包括：

- `~/.claude`、`~/.claude.json`
- `~/.config/{claude,anthropic}`
- `~/.cache/{claude,anthropic}`
- `~/.local/share/claude`、`~/.local/state/claude`
- `~/Library/Application Support/Claude*` 和 `~/Library/Application Support/claude-agent-desktop`
- `~/Library/Caches/claude-cli-nodejs` 和 `~/Library/Caches/com.anthropic.claude*`
- `~/Library/Logs/Claude`
- `~/Library/Preferences/com.anthropic.claude*`
- `~/Library/Preferences/ByHost/com.anthropic.claude*`
- `~/Library/HTTPStorages/com.anthropic.claude*`
- `~/Library/WebKit/com.anthropic.claude*` 和 `~/Library/WebKit/com.claude-code-*`
- `~/Library/Saved Application State/com.anthropic.claude*`
- `~/Library/Application Support/CrashReporter/Claude_*.plist`
- 各受支持浏览器 `NativeMessagingHosts` 目录中精确匹配 `com.anthropic.claude*.json` 的 manifest
- 各 NVM Node 版本下精确匹配的 Claude Code 全局包目录和对应命令链接
- 只包含 `claude-code`（或为空）的 NVM `@anthropic-ai` scope；包含其他包时保留 scope
- `~/.local/bin/claude` 等确认指向 Claude Code 的启动链接
- `/Applications/Claude.app`、`~/Applications/Claude.app` 和 `Claude Code URL Handler.app`

通配规则只能在列出的应用数据根目录内展开，不能在整个用户目录中据文件名直接删除。

### 第三方集成

- VS Code 和 Cursor 的 `anthropic.claude-code-*` 扩展目录及缓存 VSIX。
- Agent Studio 数据目录内部的 `.claude-code-router`、`.claude.json` 等精确子路径。
- 其他浏览器或编辑器中明确属于 Claude 集成、但删除可能影响第三方应用功能的项目。

这些路径默认仅报告，并标记为 `integration`。

### 凭据

仅查询已知精确服务名，例如 `Claude Code-credentials` 和 `Claude Safe Storage`。删除时调用 macOS `security delete-generic-password`，不使用 `dump-keychain`，也不输出凭据内容。未找到项目不是错误。

## 安全约束

- 删除函数拒绝空路径、`/`、用户主目录和允许根目录之外的路径。
- 对符号链接只删除链接本身，不跟随链接目标。
- 所有路径使用数组和引用传递，不通过 `eval`、文本拼接或 `find | xargs rm` 删除。
- 内容匹配、模糊文件名匹配和未知第三方路径永不自动删除。
- dry-run 和删除模式使用同一份候选生成逻辑，避免报告与实际动作不一致。
- 删除单个项目失败时记录错误、继续处理其他项目，并最终返回非零退出码。
- 脚本不自行申请 `sudo`；无权限处理的系统级项目只报告。

## 输出与执行流程

1. 校验参数和 macOS 环境。
2. 收集高可信残留、第三方集成和可选内容匹配。
3. 去重，并按类别输出路径、对象类型和磁盘占用。
4. dry-run 到此结束。
5. 删除模式打开多选界面，初始全部不选，等待用户勾选并执行底部删除操作。
6. 仅删除用户选中的文件残留；启用并选中凭据项目时再删除精确钥匙串服务。
7. 重新扫描相同规则，输出仍存在的残留和失败摘要。

## 交互式删除界面

`--delete` 在交互式终端中不再先打印完整候选明细，也不再要求输入固定确认文本。脚本进入终端备用屏幕，显示一个简洁的多选列表：

```text
Claude 残留清理                         已选 0 项

> [ ] 204M  ~/.local/share/claude
  [ ]  89M  ~/.nvm/.../@anthropic-ai
  [ ]  10M  ~/Library/.../claude-agent-desktop

↑↓ 移动  空格选择  Enter删除  q取消

                 [ 删除 0 项 ]
```

- 初始状态全部不选中。
- `↑`、`↓` 或 `j`、`k` 移动当前行，移动到边界后停留。
- 空格只切换当前行的勾选状态，不直接删除。
- `Enter` 删除已选项目；未选择任何项目时不执行操作。
- `q` 或 `Esc` 取消并以退出码 3 结束，不删除任何内容。
- 默认列表只包含 `core`。传入 `--include-integrations` 后增加 `integration`；传入 `--include-credentials` 后增加精确匹配的钥匙串条目。`review` 永远不进入删除列表。
- 每行只显示复选框、大小和路径；用户主目录缩写为 `~`，超过终端宽度的路径从中间省略。integration 和 credential 使用简短标签区分。
- 候选数超过可用行数时列表滚动，标题、操作提示和底部删除按钮保持可见。
- 删除按钮始终位于底部；零选择时显示为禁用状态，选择后显示 `删除 N 项`。
- 删除开始前退出备用屏幕并恢复终端 raw mode、光标和原始输入状态。正常完成、取消、异常和信号中断都必须恢复终端。
- 删除完成后只打印汇总，例如 `已删除 3 项`；失败项目逐项打印，成功项目不逐项刷屏。删除后仍复核所选路径是否存在。
- `--delete` 在非交互式终端中返回退出码 2 并拒绝删除，提示用户在终端中运行。测试环境可以通过仅在 `CLAUDE_CLEANUP_TESTING=1` 时生效的按键序列注入绕过真实 TTY，但生产环境没有绕过开关。
- 无参数 dry-run 和 `--content-scan` 的只读报告行为保持不变。

## 测试策略

测试使用临时 `HOME` 和伪造的应用目录，不接触真实用户数据。至少覆盖：

- 无参数时能发现高可信残留且不删除。
- 非 TTY 环境或输入流异常时拒绝删除。
- 交互界面初始没有选中项，直接按 `Enter` 不删除。
- 空格切换当前项，`Enter` 只删除已选项目。
- 上下键和 `j/k` 能移动当前项，长列表滚动时底部操作区保持固定。
- `q`、`Esc`、异常和信号中断都能恢复终端状态且不误删。
- 未传 `--include-integrations` 时保留第三方集成，传入后才删除。
- 普通项目中内容含关键词的文件只报告、不删除。
- 删除符号链接时不影响链接目标。
- 空路径、主目录和越界路径被拒绝。
- 单个删除失败时返回非零状态并保留失败摘要。
- 凭据检测不输出秘密；凭据删除只调用精确服务名。
- 删除完成后的复扫能报告剩余项。

最终还应在真实用户环境运行一次无参数扫描，确认报告包含当前已发现的残留，但不执行真实删除。

## 验收标准

- 默认执行没有任何删除副作用。
- 删除必须同时满足：高可信规则或显式集成/凭据选项、`--delete`、交互界面中由用户勾选并按 `Enter`。
- 项目源码、文档和 UI 组件不会因关键词匹配被删除。
- 自动化测试全部通过。
- 真实环境 dry-run 能复现当前 Claude 应用残留清单。
