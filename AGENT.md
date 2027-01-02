# lapis-doit 开发指南

给接手项目的开发者和编码 Agent。首次修改前先看 [README](README.md) 和 [插件开发指南](docs/plugins.md)。当前行为以代码和配置为准。

## 本地运行

在项目根目录运行 `sh start.sh` 或 `python -m http.server 8080`，打开 `http://localhost:8080`。应用是浏览器原生 ES Modules，默认无需安装 npm 包或构建。`file://` 不能替代静态服务器，支持静态托管的平台（如 GitHub Pages）也可直接部署。

## 从哪里改

| 需求 | 入口 |
| --- | --- |
| 启动、配置切换、插件管理面板 | `index.html`、`manager.css`、`js/main.js` |
| 插件清单、依赖排序、注册表、生命周期 | `js/core/host.js` |
| 来源解析、镜像、配置校验 | `js/core/sources.js` |
| HTML 模板过滤与挂载 | `js/core/ui.js` |
| 会话、模型与工具调用循环、停止与审批 | `js/core/agent.js` |
| 上下文自动压缩、`/compact` 与 `/continue` | `plugins/context-manager/` |
| `ask_user` 向用户提问工具 | `plugins/ask-user/` |
| 设置、会话存储、旧历史迁移、工作区文件 | `js/storage.js` |
| 共享布局、会话侧栏、聊天交互、模型菜单 | `plugins/base-ui/` |
| 独立主题 | `plugins/claudecode-like-ui/`、默认 `plugins/neolapis-ui/`，均依赖 `base-ui`（默认配置用 `requiredPlugins` 强制加载） |
| 首次访问告示 | `plugins/notice/` |
| JS 沙盒、工作区工具、网络 | `plugins/js-sandbox/`、`plugins/workspace-tools/`、`plugins/web-fetch/`、`plugins/network.js` |
| 环境文件管理器和预览处理器 | `plugins/environment-files/`；共享工作区接口在 `plugins/workspace.js`、`js/storage.js` |
| 共享 Service Worker、同源 URL 路由 | `sw.js`、`js/core/service-worker.js`、`js/core/host.js` |
| 内置前端预览（标签页/小窗、iframe、预览工具） | `plugins/frontend-preview/`；截图库 `plugins/frontend-preview/vendor/html-to-image.min.js`（MIT） |
| 模型协议、MCP | `plugins/provider-*/`、`plugins/model-client.js`、`plugins/mcp/` |
| 本机目录 | `plugins/local-files/` |
| 内置索引、默认启用项 | `catalog.json`、`configs/*.json` |

`plugins/base-ui/` 已按职责拆分：`index.js` 只注册视图、皮肤与 Markdown 扩展，`view.js` 创建共享的 `app` 上下文并组合各模块。`assistant.js` 负责助手流式卡片（文本/思考/结果），`transcript.js` 负责用户与工具消息、媒体预览和历史重放，`dialogs.js` 负责共享对话框与提示表单，`composer.js` 负责附件、斜杠命令与提交，`settings.js` / `mcp-settings.js` 负责设置与远程 MCP，`sessions.js` 负责会话侧栏与导入导出，`toolbar.js` 负责顶栏工具组，`context-usage.js` 负责上下文占用；`markdown.js`、`modalities.js`、`utils.js`、`constants.js`、`model-picker.js` 是纯函数或小组件。新增行为放进对应模块，不要堆回入口文件。

`plugins/frontend-preview/index.js` 只负责插件生命周期与模板注册；`server.js` 负责 Service Worker 路由响应与目标解析，`bindings.js` 负责绑定、持久化与自动路由，`panel.js` 协调浮动窗口与停靠面板，`panel-frame.js` 负责 iframe 导航、bridge 与截图，`panel-history.js` 负责历史记录栏，`panel-layout.js` 负责布局、拖拽与菜单定位；`utils.js` 放路由、路径、MIME 与 URL 纯函数，`tools.js` 注册预览工具。新增预览工具放进 `tools.js`，避免扩张入口文件。

## 开发约定

- 新增可选功能优先写插件。加入索引只会让它可发现；需要默认启用时再加入对应配置的 `plugins`。不要在核心里静态导入可选插件。
- 插件之间优先通过服务交互。必需的提供方写入 `plugin.json` 的 `dependencies`，可选服务在调用时查询。不要跨插件读取私有实例或依赖列表顺序。
- 宿主切换时会先准备新实例，再销毁旧实例。用 `api.root` 限定 DOM 查询范围；把全局副作用推迟到 `mounted`，监听器绑定 `api.signal`，额外资源通过 `api.cleanup()` 释放。
- 会话上下文按会话隔离，文件按工作区共享。修改存储格式时保留旧数据迁移；恢复工具卡片不能重新执行工具。手动 `!` 记录不应进入模型请求。
- 区分插件代码与模型生成代码。普通插件和页面共享权限；模型生成的 JS 在隔离 Worker 内执行。保留文件路径约束、网络策略、工具审批及中止链路。不要把用户密钥放进预设、测试样例或日志。
- 默认 JS 路径不依赖 Wasm 或 COI。GitHub 仓库加载测试使用可用镜像或本地模拟响应。
- 改完插件记得给插件版本号推一个数，或者日期做版本号比如261217。

## 验证

按改动选择检查。改 JS 时可执行 `node --check 路径`。涉及界面、插件生命周期、会话、工具或运行环境时，使用浏览器集成测试：

```powershell
python -m pip install -r tests/requirements.txt
python tests/browser_smoke.py
```

测试默认使用已安装的 Edge；可用 `LAPIS_DOIT_BROWSER_CHANNEL` 指定其他 Playwright 通道。测试会启动临时静态服务器，模型和 GitHub 镜像使用模拟响应。

Service Worker 路由可用 `python tests/service_worker_smoke.py` 单独验证。

多 MCP Server 的连接、工具注册和设置界面可用 `python tests/mcp_smoke.py` 验证；插件层的连接、调用路由、失败隔离和配置校验可用 `node tests/mcp_plugin_smoke.mjs` 验证。

前端预览可用 `python tests/frontend_preview_smoke.py` 验证（本地模拟模型响应和工具调用）。

前端预览自动工作区文件路由（含自动路由的 LLM 提示注入）可用 `python tests/frontend_preview_auto_route_smoke.py` 验证；历史任务栏自适应宽度可用 `python tests/frontend_preview_history_smoke.py` 验证。

JavaScript 沙盒的 JSZip 和 Service Worker 路由可用 `python tests/js_sandbox_features_smoke.py` 验证；工作区读取、列表、搜索与编辑工具可用 `python tests/workspace_tools_smoke.py` 验证。沙盒 Fetch API、工作区代理与模型 API 默认直连/可选代理可用 `python tests/network_proxy_smoke.py` 验证。

用户消息转换器可用 `python tests/user_message_transformers_smoke.py` 验证。

首次访问告示可用 `python tests/notice_smoke.py` 验证。

配置中的强制加载插件可用 `python tests/required_plugins_smoke.py` 验证。

流式输出的合并渲染可用 `python tests/stream_buffering_smoke.py` 验证。

终端主题跟随和自定义 CSS 覆盖可用 `python tests/terminal_theme_smoke.py` 验证。

顶栏工具组的左右箭头和溢出滚动可用 `python tests/topbar_tools_smoke.py` 验证。

改动扩展接口时同步更新 [插件文档](docs/plugins.md)；影响用户操作或配置时同步更新 [README](README.md)。交付时说明实际验证的路径，区分模拟响应与真实外部服务。
