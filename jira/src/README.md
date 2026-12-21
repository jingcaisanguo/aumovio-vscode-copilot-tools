# Jira Tools for Copilot

VS Code 原生扩展，使用 Language Model Tools API，不启动、不注册 MCP。扩展 ID：`local-jira.jira-copilot-tools`。需本机 Windows 桌面、信任的本地工作区、Python 3.9+（PATH 可找到 `python.exe`，含 Tkinter）。VSIX 是本地构建包，未发布到 Marketplace；遵循组织的扩展安装、Copilot 扩展工具和数据政策。管理员批准扩展并不自动批准 Jira 内容发送至 Copilot。不要降低公司设置以运行它。

1. 获批准后在 VS Code 的扩展面板 `…` → `Install from VSIX...`，选 `jira-copilot-tools-0.1.0.vsix`。无需关闭所有 VS Code 窗口或运行 PowerShell 启动脚本。
2. 用 `Ctrl+Shift+P`，运行 `Jira Tools: Configure Connection`。输入 Jira HTTPS URL，选择 Server/Data Center PAT 或 Cloud（邮箱 + API token），按提示输入令牌。扩展以 VS Code SecretStorage 存储令牌，只传给自身的短生命周期 Python 子进程；不从 SoniXChat 读取令牌。支持系统信任的 TLS 证书，不接受关闭验证。
3. 在本地 VS Code Copilot Chat 的 Agent 工具选择器里找 `Jira Tools for Copilot`（或在 `#` 后搜索 `jira_myself`）；让 Copilot 用 `jira_myself` 检查连接。若工具不可见，先确认扩展已启用、工作区受信任、正在本机 VS Code Copilot 会话，然后请管理员核实 `ChatAgentExtensionTools` / `chat.extensionTools.enabled` 及扩展允许列表。不要改受管设置。不要用 CLI、云端或远程 Agent 验证本机弹窗。
4. 默认禁写。获准后用 `Jira Tools: Security Options` →「启用写入」，或选择专用附件目录。每个写调用仍须在本机独立窗口中勾选并确认，默认均不选；取消、超时、无界面则不提交。发送后的请求无法撤回，超时先查结果再决定是否重试。附件限制和 Jira 工作流的注意事项同 `FULL-README.md`。

构建：从本文件所在目录运行 `python -B build.py`。无 npm 或网络依赖。仅在批准的 Jira 测试项目里做写入验收。
