# VS Code Copilot 工具扩展

每个工具独立维护、测试和打包。只共用仓库根目录的 `dist/`，不共用扩展 ID、配置、凭据或运行时模块。

```text
jira/
  src/        # Jira 扩展、后端、构建脚本
  test/       # Jira 离线测试
confluence/
  src/        # Confluence 扩展和构建脚本
  test/       # Confluence 离线测试
dist/         # 各扩展独立的 .vsix 安装包
```

## 安装 VSIX

使用 **VS Code 桌面版 1.105 或更新版本**，登录可使用 Copilot Chat 的账号，并打开受信任的本地工作区。两个扩展独立安装，**不需要 MCP**。Jira 另外需要 Windows 和带 Tkinter 的 Python 3.9+，且 VS Code 能从 `PATH` 找到 `python.exe`；Confluence 扩展运行时不需要 Python。

1. 在 VS Code 按 `Ctrl+Shift+X` 打开扩展面板。
2. 点击面板右上角 `…` → **从 VSIX 安装…**（**Install from VSIX...**）。也可以按 `Ctrl+Shift+P` 搜索 **Extensions: Install from VSIX...**。
3. 从 `dist/` 选择要安装的扩展。两个都要用就分别安装一次；如果 VS Code 提示重新加载窗口，按提示操作。
   - [Jira Tools for Copilot](dist/jira-copilot-tools-0.1.0.vsix)
   - [Confluence Tools for Copilot](dist/confluence-copilot-tools-0.1.0.vsix)

使用前请确认组织允许安装该扩展、在 Copilot 中启用该扩展的工具，以及把对应的 Jira 或 Confluence 内容交给 Copilot 处理。安装成功不代表这三项均已获准。

## 配置 Jira 和 Confluence

用 `Ctrl+Shift+P` 打开命令面板。两个扩展分别配置，不共享站点或凭据。

| | Jira | Confluence |
|---|---|---|
| 配置命令 | `Jira Tools: Configure Connection` | `Confluence Tools: Configure Connection` |
| 地址示例 | `https://jira.example.com` | `https://confluence.example.com/confluence` |
| Server / Data Center | 选择 **Server / Data Center (PAT)**，输入对应站点的个人访问令牌 | 同左，但使用 Confluence 站点的个人访问令牌 |
| Cloud | 选择 **Cloud (Email + API Token)**，输入 Atlassian 邮箱和 Jira Cloud API Token | 选择 **Cloud (Email + API Token)**，输入 Atlassian 邮箱和无范围（unscoped）API Token。此版本仍使用旧 REST 接口，主要面向 Server / Data Center，Cloud 的部分操作可能不可用 |
| 只读连接检查 | `jira_myself` | `confluence_myself` |

填写实际的 **HTTPS 站点根地址**，如果站点有上下文路径就保留（如 `/jira` 或 `/confluence`；Confluence Cloud 通常是 `/wiki`），不要加 `/rest/api`。核对站点后，把令牌原文粘贴到扩展的遮罩输入框，**不加 `Bearer` 或 `Basic`**。令牌各自保存在 VS Code SecretStorage，不要发到聊天里，也不要写入 `settings.json` 或提交到仓库。

打开 **Copilot Chat**，选择 **Agent** 模式，在工具选择器中启用对应扩展。先试「用 `jira_myself` 检查 Jira 连接，不要修改工单」或「用 `confluence_myself` 检查 Confluence 连接，不要修改页面」。仅用 Confluence 的本地 Markdown 转换工具（`md2cf_*`）时，不需要配置站点或令牌。

- **写入默认关闭。** 如组织允许，可分别运行 `Jira Tools: Security Options` 或 `Confluence Tools: Security Options` 开启写入。Jira 会在独立窗口中列出修改项；Confluence 会先打开只读预览，再让你选提交项。复选项默认不勾选，只提交你勾选并确认的内容。
- **找不到工具**：确认扩展已安装并启用、当前是受信任的本地工作区、Copilot Chat 已切到 Agent 模式；仍不可用时，请管理员核对扩展允许列表和 Copilot 扩展工具策略。
- **连接失败**：先核对站点地址、部署类型、令牌有效期和账号权限。常见的 `401` 指向认证问题，`403` 多与权限或策略有关；遇到代理或证书问题，请联系管理员，不要关闭 TLS 校验。

## 分支命名与提交

推送用于提交变更的分支时，使用 **`AVCT-<数字>`**（格式为 `^AVCT-[0-9]+$`，例如 `AVCT-2`）。有对应任务编号时使用该编号；创建分支前先检查远端，避免复用已有分支。`main` 是受保护的主线，不适用这条命名规则；请推送变更分支后，通过 Pull Request 合入 `main`，不要直接推送到 `main`。

## 构建与测试

在仓库根目录运行，每个构建命令仅生成对应工具的安装包：

```powershell
python -B .\jira\src\build.py
python -B .\confluence\src\build.py
```

```powershell
python -B -m unittest discover -s .\jira\test -v
node --test .\confluence\test\markdown.test.js .\confluence\test\operations.test.js
```

新增工具时，使用 `<工具名>/src/` 和 `<工具名>/test/`；构建脚本只打包自己的文件，输出到 `dist/<扩展名>-<版本>.vsix`。安装和连接说明见 [Jira](jira/src/README.md) 与 [Confluence](confluence/src/README.md)。
