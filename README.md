# cc-clear

一个仅面向 macOS 的 Claude Code / Claude Desktop 残留查询与清理工具，使用 Node.js 编写，无第三方依赖。

默认只扫描和报告，不会删除文件。只有传入 `--delete`、在交互界面中按空格勾选项目并按 Enter 后，才会删除已选内容。

## 安装

```bash
chmod +x claude-cleanup.mjs
mkdir -p ~/.local/bin
ln -s "$(pwd)/claude-cleanup.mjs" ~/.local/bin/cclear
```

请确保 `~/.local/bin` 已加入 `PATH`。

## 使用

```bash
# 只扫描，不删除
cclear

# 打开交互式多选删除界面
cclear --delete

# 将编辑器、Agent Studio 等第三方 Claude 集成加入候选项
cclear --delete --include-integrations

# 将精确匹配的 Claude 钥匙串凭据加入候选项
cclear --delete --include-credentials

# 只报告指定目录内内容包含 claude / anthropic 的文件
cclear --content-scan PATH

cclear --help
```

交互界面默认不选中任何项目：使用方向键或 `j` / `k` 移动，空格切换选择，Enter 删除已选项目，`q` 或 Esc 取消。

## 安全范围

- 普通项目源码、文档、测试和 UI 组件不会因名称或内容包含 `claude` / `anthropic` 而自动删除。
- 第三方集成默认只报告，必须显式传入 `--include-integrations` 才能进入删除列表。
- 文件内容匹配始终只报告，不进入删除列表。
- 符号链接只删除链接本身，不跟随删除目标。
- 脚本不会自行申请 `sudo`。

详细规则见 [设计说明](./claude-cleanup-design.md)。
