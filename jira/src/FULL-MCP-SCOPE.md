# SoniXChat Jira 全量 MCP 迁移范围

基线：本机 `D:\tools\SoniXChat\bin\extensions\agent_tools\official_jira_tools\main.py` 的 `JiraToolPack.register_tools()` 与 `manifest.json`（0.1.1）。另有 `jira_ext_tools`，其六个工具的名称和主要用途已由官方包覆盖，不重复对 Copilot 注册；如有依赖旧扩展特有参数或行为，另行核对。现有 `jira-readonly` 的 4 个工具保持不变。`jira-full` 的运行办法、实现差异及验证状态见 [FULL-README.md](FULL-README.md)；本文不代表组织审批。

| 类别 | 全量 MCP 工具 | 验收重点 |
|---|---|---|
| 已有核心读取 | `jira_myself`, `jira_get_issue`, `jira_search_issues`, `jira_get_issue_comments` | 新版补齐仍需保留的字段选择、分页和精简结果语义；Cloud 搜索与 DC 分页分别验证 |
| 补充读取 | `jira_list_projects`, `jira_search_users`, `jira_list_transitions`, `jira_list_link_types`, `jira_get_issue_field`, `jira_list_fields` | 字段 ID、自定义字段、工作流转换、Cloud/DC 用户标识与权限错误 |
| Jira 写入 | `jira_create_issue`, `jira_create_subtask`, `jira_add_comment`, `jira_assign_issue`, `jira_transition_issue`, `jira_update_issue`, `jira_link_issues` | 默认不开放；启用后以用户确认和 Jira 自身权限为前提；验证取消无写请求；写结果不确定时不得自动重发 |
| 附件 | `jira_upload_attachment`, `jira_download_attachment` | 本地版只允许配置目录，检查实际解析路径及大小；上传单独确认；默认不覆盖本地文件，不把任意 URL 当下载地址；托管版需另定文件交接机制，不把 Copilot 工作区路径解释成服务器路径 |

## 部署待决

- 组织允许经批准的本地 stdio：独立 MCP 子进程可在用户机器上直接访问 Jira，附件按允许的本地目录处理，用 Jira 用户权限访问；不需要占用端口或依赖 SoniXChat 常驻。
- 组织只接受批准的 HTTPS 端点：由企业托管 Streamable HTTP MCP，需用户级认证、Jira 权限映射、审核/确认机制、日志与附件交接；不能把本地脚本直接暴露成 HTTP，也不应把共享高权 PAT 当作默认身份。
- 截图中的组织审批是部署前提；本地配置、MCP 注解和插件封装不能替代审批。写入确认应不可由模型传布尔参数绕过，审批范围和 Jira 数据进入 Copilot 的范围由公司确认。

交付验收：工具列表无重名、工具参数和版本差异明确；离线模拟覆盖全部 19 个工具及拒绝路径；在组织批准的 VS Code 会话、测试项目和测试账号上做端到端验证，写入测试须另行得到明确同意。
