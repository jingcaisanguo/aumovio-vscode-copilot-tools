# jira-full：Windows 本地 Jira MCP（VS Code Copilot）

独立本地 `stdio` 服务，覆盖 SoniXChat 官方包的 19 项能力。工具分组见 [FULL-MCP-SCOPE.md](FULL-MCP-SCOPE.md)。这是功能迁移，并非 SoniXChat 工具参数的逐字兼容层：显式选择 Jira API 版本；不提供 `include_raw`、写后自动刷新或写请求 v2/v3 回退；附件使用明确指定的单一目录。原 `jira-readonly` 仍可用。

## 启动

1. 先让管理员确认本地 MCP 可获批、相应 Jira 项目数据可进入 Copilot。若只允许公司批准的远程 HTTPS MCP，本项目不能直接部署为远程版。需要 Python 3.9+（含 Tkinter）、本机 Windows 桌面、VS Code 的 Copilot 会话和组织允许的 Jira 认证方式。不需要安装 pip 依赖。
2. 完全退出 VS Code，PowerShell 中切到本目录。以下是 Data Center/Server + PAT 示例，把地址换成实际站点（可带 `/jira`，不加 `/rest/api`）：

   ```powershell
   .\Start-CopilotJira.ps1 -Full -BaseUrl 'https://jira.example.com'
   ```

   默认 Jira 写入禁用。获批后，在需要写入时加 `-EnableWrites`：

   ```powershell
   .\Start-CopilotJira.ps1 -Full -EnableWrites -BaseUrl 'https://jira.example.com'
   ```

   Cloud 则加 `-Edition Cloud -Email 'name@example.com'`，使用站点 URL 和支持该 URL 的 API token。内网 CA 可用 `-CaFile 'C:\path\corp-ca.pem'`；始终校验 TLS，不跟随重定向。
3. 在启动时的隐藏提示输入令牌。令牌不会存进聊天、命令行、项目配置文件或 SoniXChat 凭据库，但会进入 VS Code 进程环境，其扩展或子进程可能访问；请使用可信工作区、扩展和 Copilot 工具，采用最小权限令牌。不要给未审核的脚本、终端命令或其他 MCP 授权。
4. 脚本会打开 `full-workspace`。查看 `Chat: Open Customizations` → **MCP Servers** 的 `jira-full`，先用 `jira_myself` 检查账号。要在自己项目用，手动把 `full-workspace/.mcp.json` 的 `jira-full` 合并进项目根目录 `.mcp.json` 或已批准的 Copilot Global 配置（保留原有条目）；启动加 `-Workspace 'D:\path\project'`。移动服务文件后更新配置里的绝对脚本路径。服务为本机运行，不面向终端代理、WSL、远程 SSH 或容器会话。

## 每次怎么确认

比如让 Copilot 提议更新 `ABC-123` 的标题和标签。服务会读取当前字段供核对，再弹出独立的 Windows 窗口，显示 Jira 站点、Issue、当前值（长值截断）及拟提交内容；标题和标签分别有复选框，默认都未勾选。只选标题并点「确认提交勾选项」，请求只提交标题。创建工单时项目、类型和标题（以及子任务的上级）是一组必选项；描述等字段单独可选。流转、关联的附加评论也可不选。Jira 必填字段未选时 Jira 可能拒绝提交；服务不会擅自补齐或自动重试。Jira 的工作流、默认值和自动化可能产生额外变化，旧值预览也不是并发锁。

取消、关窗、42 秒内未确认、窗口无法打开、客户端取消（在请求发出前收到）都不会提交；进行中的 HTTP 请求无法撤回。如果 Jira 响应超时或结果不明确，先读取 Jira 核对，不要直接重发。每个工具调用单独确认，不允许 Copilot 传参数代替用户点选。

## 附件

默认不启用附件目录。加 `-AttachmentDir 'D:\JiraFiles'`，目录必须已经存在、由操作者控制，不要使用其他进程可写或共享的目录。上传还需 `-EnableWrites`。只接受该目录下的普通文件名，每个文件上限 8 MiB，每个文件一项；不接受客户端指定绝对路径、子目录或下载网址。下载保存为 `附件ID-文件名`，必须先勾选，不覆盖现有文件。Cloud 下载走只受信 Jira 的无跳转接口；DC 文件内容端点也必须匹配配置站点和附件 ID。写入或保存多份附件不是事务；若中途失败，工具报告已完成项并停止。

## 验证

```powershell
python -B -m unittest -v
```

包含只读回归、全量工具模拟测试和 stdio 握手。真实 VS Code/Copilot、Jira、权限和 Windows 人工点选尚未联调。获批后的建议顺序：先 `jira_myself`，再用专门测试项目提议两项变更，先取消并核对没有变动；经允许后再只勾一项并核对写入结果。无需也不应在正式工单上验收写入。
