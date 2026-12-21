# Confluence Tools for Copilot

独立 VS Code 原生扩展 `local-confluence.confluence-copilot-tools`，不走 MCP，不依赖 Jira 扩展、SoniXChat、Python 或 npm 运行时。需要 VS Code 1.105+ 桌面版、Copilot Chat、受信任的本地工作区及组织许可。公司数据即使在本机代为查询，结果也会进入 Copilot 上下文；安装前核对扩展与数据策略。

## 安装与连接

1. 在扩展面板 `…` → **从 VSIX 安装**，选 `dist/confluence-copilot-tools-0.1.0.vsix`。
2. `Ctrl+Shift+P` → `Confluence Tools: Configure Connection`。填写实际 Confluence HTTPS 根地址（如站点部署在 `/confluence`，保留这个子路径；不要填 `/rest/api`）。Server/Data Center 输入 PAT；Cloud 模式支持邮箱 + 无范围 API token，仍要求站点保留相应 REST 接口。不要把令牌发到聊天中。令牌存在扩展自己的 SecretStorage。
3. 在 Copilot Agent 工具选择器中启用 **Confluence Tools for Copilot**，先用 `confluence_myself` 自检。使用 `/rest/api`（Cloud 通常在 `/wiki`），主要针对 Server/DC；Cloud 并非 v2 实现，旧接口已弃用或不开放时对应操作不可用。对公司代理、证书或扩展策略问题应向管理员确认；扩展不关闭 TLS 校验，不跟随重定向。

## 工具与写入

- 查询：当前用户、空间、CQL、按 ID 或标题查页面、附件列表（仅元数据）。
- 写入：创建、更新、评论、页面复制、批量移动。默认禁写。`Confluence Tools: Security Options` 可启用后续写入，但每次提交前都要先看**虚拟只读预览**，再点通知的「选择要提交的项目」。所有复选项初始为空；空选择、取消、关掉选择界面、超时都不提交。更新通过版本号保护；旧 API 要求完整页面时原值随请求保留，不应用未勾选的拟修改。
- 复制/移动默认 `dry_run: true`；设为 `false` 也不能代替人工确认。页面参数用数字 ID。复制的附件、标签、递归都需要分别勾选，不复制权限、属性或自定义内容；复制到目标位置可能改变可见范围。子树依赖服务端原生接口，整批执行、不能同时重命名；站点没有原生复制接口时不自动回退或重试。已发起异步任务不等于完成。移动仅同空间，每批最多 20 页，可显式给 ID 或收集直接子页（可按标题包含筛选）；移动父页会带动其子树。不提供原宿主的正则和叶子过滤。发送请求后取消不能撤回，重试前请核对真实页面。
- Markdown：检查环境、列文件、准备单份和批量准备。只读取受信任工作区内的 Markdown，输出 Confluence Storage 格式供预览；**不写磁盘、不发布、不上传图片**。支持标题、强调、列表、引用、表格、链接和代码块等；不是完整 CommonMark 解析器，原始 HTML 转义、图片转为替代文本。

从项目根目录执行 `python -B .\confluence\src\build.py`，只重建 Confluence 包；Jira 包和源码不受影响。离线测试：`node --test confluence/test/*.test.js`（PowerShell 若不展开通配符，直接传两个测试文件）。
