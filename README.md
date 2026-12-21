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
