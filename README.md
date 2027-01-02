# Lapis DoIt

纯前端 Coding Agent，使用原生 HTML、CSS 和 ES Modules，无需构建。核心负责启动、配置、插件生命周期、会话和 Agent 循环；界面、执行环境、模型协议和工具由插件注册。

## 启动

```sh
sh start.sh
# 或
python -m http.server 8080
```

打开 `http://localhost:8080`。也可直接部署到 GitHub Pages 等静态托管平台。`npm start` 同样启动本地服务，`npm test` 会依次运行 `tests/` 下的全部烟测脚本。用右上角「设置」选模型提供商、API 地址和模型名。模型及远程 MCP 服务要允许浏览器跨域调用。「配置与插件」和下列斜杠命令使用同一套加载器：

**界面**：默认配置通过 `requiredPlugins` 强制加载 `base-ui`；配置也可以用同一字段声明其他必须加载的插件。默认配置使用 `neolapis-ui`。要切换主题，在「配置与插件」开启 `claudecode-like-ui` 并关闭 `neolapis-ui`。两者同时启用时优先显示 NeoLapis，都关闭时使用基础界面。

**首次访问告示**：默认启用的 `notice` 插件会在首次打开时弹出 Lapis DoIt 的安全说明、当前限制与解决方案、插件一览和项目/社区信息。「以后不再提示」默认不勾选；点击「我知道了」或按 Esc 关闭时，勾选后会记住选择、不再弹出，未勾选则下次访问仍会显示；清除 `localStorage` 中的 `lapis-doit_notice_seen_v1` 可重新查看。

顶栏的「文件 / 预览 / 终端」等插件按钮位于一个横向工具组中。默认中间只显示一个按钮；当按钮总数不超过 3 个时不显示箭头并全部展开，超过 3 个时才在两侧显示纯图标左右箭头，用于逐项切换。可在「设置 → 顶栏工具组」中自定义「中间最多同时显示的按钮数」（默认 1，范围 1–20）和「显示左右箭头的按钮数阈值」（默认 3，范围 0–100）；高于阈值后工具组会收缩并按设置数量横向滚动，不再挤占顶栏其他按钮。

```text
/plugin list
/plugin load local-files
/plugin load owner/repo@release-tag
/plugin unload local-files
/new
/sessions
/compact
/continue
/config load https://example.com/preset/
/config reset
!await fs.writeFile('hello.txt', '你好'); console.log(await fs.readFile('hello.txt'))
```

- **默认 JavaScript 环境**：每次执行创建独立 Worker，支持顶层 `await`、`console.log`、`fs.readFile/writeFile/listFiles/deleteFile`、`require()` 和 `env`；可用 `await require('./helper.js')` 引用 `/workspace` 中的 CommonJS 模块。也可直接使用 `JSZip`（或 `await require('jszip')`）以及 `serviceWorker.register(name, { prefix, fetch, priority? })` 注册由沙盒处理的 Service Worker 路由（路由处理函数可返回 `Response` 或 `{ status, headers, body }`，脚本结束后会保留到插件停用或注销）。支持 `/workspace` 内的文本文件；可中断，单次执行限时 10 秒。`fetch(url, init?)` 与浏览器 Fetch API 一致：支持 `method`、`headers`、`body`、`redirect`、`credentials` 和 `signal`，返回标准 `Response`（可读取 `status`、`ok`、`headers`、`await text()`、`await json()`、`await arrayBuffer()` 等），并遵守工作区网络策略与代理。单个文本文件写入上限默认 2 MiB，可在「设置 → 工作区」修改，也可在配置的 `workspace.env.maxTextFileBytes` 中设置（字节数）。
- **网络读取与下载**：模型无需写 JS 即可使用网络工具：`cat_url` 发送简单的无凭据 GET 请求（不跟随重定向）并返回文本；`web_fetch` 支持自定义请求方式、请求头和请求正文，返回文本（最多 16000 字符，无凭据、不跟随重定向）；`download_url` 支持同样的可选请求方式/请求头/请求正文，将响应字节保存到 `/workspace` 指定路径（跟随重定向，非 2xx 状态会报错）。三者均需经过工具权限确认，遵守浏览器 CORS、工作区网络策略和可选代理，并与沙盒 `fetch(url, init?)` 共用工作区网络设置。白名单默认关闭；可在「设置 → 工作区网络」勾选并保存，或预设 `workspace.network.enabled: true`。启用后仅允许列出的来源，列表为空时全部禁止。也可在该区域设置可选的代理 URL 模板，例如 `https://proxy.cors.dev/{url}`：`{url}` 会替换为原始目标地址（适合路径式代理），`{urlEncoded}` 会替换为 `encodeURIComponent` 编码后的目标地址（适合 `?url=` 查询式代理）；代理地址需包含 `{url}` 或 `{urlEncoded}`，白名单仍按原始目标来源校验。模型 API 始终使用原生直连，不经过工作区代理或 HTTP 请求拦截器；Web 网络工具和沙盒 `fetch` 会开启 `allowProxy`，经过工作区代理和 HTTP 请求拦截器；JSZip 加载直连；MCP 是否走代理由每个服务器单独设置（默认关闭）。
- **沙盒终端（可选）**：启用 `terminal` 后，点击顶栏「终端」或输入 `/terminal` 打开，默认铺满聊天区域。在终端标题栏或「设置 → 沙盒终端」切换至小窗，拖动标题栏调整位置。模式会自动保存。终端在铺满和小窗模式下都跟随当前界面主题及自定义 CSS（颜色通过 `--terminal-bg`、`--terminal-fg` 等变量控制），不再有单独的仿真黑色主题选项。直接在 JS 的 `›` 提示符后输入，无需 `!`。首次打开时加载 xterm.js，CDN 不可用时使用纯文本终端。Enter 执行、Shift+Enter 换行、↑/↓ 浏览历史、Ctrl+L 清屏，运行中可点「停止」或按 Ctrl+C。输出和历史留在当前终端实例，不进入聊天或模型上下文；这是逐条执行的终端面板，不提供交互式 TTY。
- **环境文件管理器**：默认启用 `environment-files`，顶栏「文件」按钮切换工作区管理视图。路径栏、面包屑和 `..` 可导航目录；文件可预览、编辑、保存、下载，条目菜单可压缩、重命名、移动、复制、删除。文本和常见图片有内置预览，未知后缀点击后下载。删除会确认，写入已有文件也会确认覆盖。

- **远程 MCP**：启用 `mcp` 后，可在「设置 → 远程 MCP Servers」配置多个 Streamable HTTP MCP Server（需支持 CORS）。每个 Server 纵向填写名称、Endpoint URL、自定义 Headers（每行一个 `Name: value`，可写 `Authorization`、`X-API-Key` 等），并可勾选「使用工作区代理」（默认关闭，仅对该 Server 生效）；名称用于工具名前缀（`mcp__服务器名__工具名`），留空时按地址生成，重名会自动加后缀。保存后同时连接，`/mcp` 查看各服务器及工具；单个连接失败不影响其他服务器。兼容旧的单 `mcpUrl` / `mcpToken` 设置。
- **本机目录**：加载 `local-files` 后，可在设置中手动导入、导出（也可用 `/import`、`/export`）。支持目录读写和 OPFS 时，「选择同步目录」按工作区记住授权目录，约每 2.5 秒检查一次新增和修改的文件（≤ 2 MiB，跳过 `.git`、`node_modules`）。首次连接不把工作区独有文件写到本机；冲突和单侧删除需手动处理。忘记目录可停止同步。输入框显示工作区 ID、`/workspace` 和浏览器提供的本机目录名，标准浏览器不提供绝对路径。
- **持久化**：工作区优先用 OPFS，聊天历史与工具卡片用 IndexedDB。`default` 工作区沿用旧版工作区目录；不同工作区 ID 的文件和历史分开保存。
- **会话**：用「＋ 新会话」或 `/new` 新建会话。点击侧栏会话右侧的 Fork 图标可复制完整历史并切换到新分支。「管理会话」或 `/sessions` 可切换、重命名、删除、导入和导出。单个 JSON 是原始 `messages` 数组，全部导出为 JSONL（每行一个数组）。可同时导入多个文件，导入会新建会话，保留当前会话。`/clear` 只清空当前会话。同一工作区的会话共享文件，各自有独立的模型上下文。
- **工具调用上限**：在设置中可调整每条用户消息最多处理多少次工具调用（同一批内逐个计数，拒绝也计数）。默认 `0` 表示应用不限次数；也可在配置中设 `settings.maxToolCalls`。使用停止按钮可随时中止生成。
- **工具权限**：输入框工具栏的模型选择旁可在「默认许可」和「需要审批」间切换，也可在设置中选择。默认许可直接执行工具；需要审批时，写入/追加/插入文件、创建/删除目录、编辑文件、`run_js`/`bash`、`cat_url`、`web_fetch`、`download_url` 及 MCP 工具等在执行前显示确认框。可在配置中设 `settings.permissionMode: "allow" | "ask"`。
- **上下文管理**：启用 `context-manager`（默认配置已启用）后，每次请求前会估算上下文 token 并在接近窗口上限时自动压缩较早消息（多模态附件按独立模态权重估算，不直接对 base64 计数；摘要中以可读标签如 `[图片: name]` 保留附件说明）；底部状态栏实时显示估算上下文占用与窗口上限。可在「设置 → 上下文管理」或 `settings.contextWindow` 调整窗口，填 `0` 或留空时自动使用已获取模型上下文的 95%（获取不到时按 16000 token 估算），也可以手动指定不小于 1024 的 token 数。获取上游模型时会尽量从模型列表响应中读取上下文长度与输入模态并随设置保存。`/compact` 手动压缩当前会话历史，`/continue` 继续上一条未完成的回复。
- **模型多模态输入与输出**：支持通过工具栏 `📎` 按钮选择、输入框剪贴板粘贴（`Ctrl+V`）或拖拽文件到输入卡片添加图片、音频、视频、PDF 文档及常见纯文本/代码文件（文本/代码文件以内联文本块发送，纯文本模型也可读取）。单个附件上限 15 MiB，单条消息总上限 25 MiB。支持无文字仅发附件；点击消息或预览条中的图片可在原生灯箱中放大查看或下载，模型生成的图片也会内联渲染。工具栏模态徽章实时反映当前模型支持的输入模态（悬停可查看 `Input: [...]`）。可在「设置 → 模型 API → 当前模型输入模态」按模型独立查看和勾选 `text` / `image` / `audio` / `video` / `file`，实时显示 `Input: [...]` 并区分「自动检测 / 手动覆盖 / 协议默认」，下方列表可一键切换编辑各模型；若当前模型未启用某二进制附件模态，发送前会提示并拦截。
- **思考过程展开/缩略与持久化**：支持思考/推理的模型（含本地模型正文中的 `<think>...</think>` 标签自动拆分）在流式阶段显示折叠的动态尾部预览；正文开始或生成结束后自动折叠为带耗时与字数的摘要，并严格尊重用户手动展开/收起状态。思考内容与耗时随会话持久化到 IndexedDB，刷新或切换会话后恢复为默认折叠状态，点击可随时展开全文。OpenAI 兼容协议会把历史思考作为 `reasoning_content` 随请求回传，以保留推理链与前缀缓存；上下文估算也计入这部分 token。
- **Gemini 原生协议预设**：默认配置已启用 `provider-gemini` 插件，在「设置 → 提供商预设」中选择 Gemini（`https://generativelanguage.googleapis.com/v1beta`）即可直连原生多模态（图/音/视/PDF）与思考能力。
- **Markdown、消息操作与智能防抢滚**：助手消息支持带语言标签和复制按钮的代码块、H1–H4 标题、列表、引用块、分隔线、GFM 表格、Markdown 图片 `![说明](URL)`、斜体与删除线渲染；插件可通过 `base-ui/v1.registerMarkdownExtension()` 注册同步 Markdown 扩展（如数学公式渲染）。消息头提供「复制」按钮，最新一轮及失败提示后提供「重试」按钮（不重复插入用户消息）。流式输出仅在滚动条接近底部时自动跟随，主动上翻查看历史或展开思考块时不会抢滚；流式渲染默认每 20ms 合并刷新一次，可在设置中调整「流式渲染间隔」（0 为每块立即刷新，范围 0–5000ms）。
- **向用户提问**：启用 `ask-user`（默认配置已启用）后，模型可调用 `ask_user` 工具在工具卡片内展示提问表单，支持自由输入、单选/多选（`options` + `multiple: true`），以及通过 `questions[]` 一次提出多道题；回答作为工具结果返回模型。
- **前端预览**：默认启用 `frontend-preview`。顶栏「预览」或 `/preview [路径或 URL]` 打开页面预览，可在占据聊天区的标签页与可拖动的小窗之间切换。小窗模式下「标签页」按钮旁有常见窗口尺寸下拉框：默认小窗更紧凑，缩放 100% 时外框宽 480px、高 384px（高度为宽度的 80%），iframe 占用标题栏、地址栏和底部历史栏之外的全部剩余区域；手机 390×844、平板 768×1024、笔记本 1024×768、桌面 1280×800 这几种预设指定的是预览内容（iframe 视口）的尺寸，外框在内容之外再加上标题栏、地址栏和底部历史栏。窗口尺寸下拉框旁有「完整显示」开关（默认开启）：开启时自动等比缩小内容，使整个小窗连同界面完整显示在当前视口内（对所有尺寸预设生效，必要时可缩小到低于 70%），百分比读数显示实际比例；外框保持至少 320px 的可用宽度，内容等比居中。取消勾选后可用滑块、−/+ 按钮或可点击的百分比读数手动缩放预览内容 70%–120%（默认 100%，步进 5%；拖动滑块时百分比读数实时变化，松手后才应用），点击百分比恢复 100%；设备预设的内容宽高等于所选预设尺寸乘以实际比例，默认小窗则按 100% 时的内容视口等比缩放；界面文字和预览页面字号保持不变。手动放大超出可用视口时可拖动标题栏或底部历史栏平移查看；松手时若两处都不可见，小窗会自动吸附到较近的一端。手动缩放比例保存在 `previewWindowZoom`，完整显示开关保存在 `previewWindowFit`，只作用于小窗，标签页模式隐藏这些控件并使用铺满布局。地址栏接受工作区路径、已绑定路由或 http(s) URL，绑定路由依赖 Service Worker（HTTPS 或 localhost）；标签页和小窗模式的底部各有一条 URL 历史任务栏，条目文字超出部分渐隐并用线条分隔，点击快速切换，右侧 × 可移除条目（当前条目被移除时自动切到相邻条目）。历史栏不使用横向滚动条，条目较多或面板变窄时会自动等宽压缩，确保总宽不超出栏外；条目宽度小于等于五个字符宽度时自动清理最前面的历史记录并保存，标签页和小窗模式均适用。历史栏下方显示当前条目的完整标题和 URL，设置中可开启「隐藏 URL 历史记录栏」；也可开启「自动创建工作区文件路由」（默认关闭，默认前缀 `/__/files/`，可自定义），每次加载时自动把工作区根目录绑定到该路由，用于在预览中展示工作区文件。每次向模型发送用户消息时，插件都会在用户消息末尾按当前状态追加提示：自动路由开启时告知当前路由、绝对 URL 与 `/workspace` 的映射，关闭时也会明确告知自动路由已关闭（设置开启但路由不可用时也会说明），避免模型猜测当前状态；该注入内容不写入持久化会话历史。模型可通过 `preview_bind` / `preview_unbind` 把 URL 前缀绑定到工作区目录、用 `preview_open` 打开页面，用 `preview_eval` 在 iframe 中执行脚本，用 `preview_screenshot` 截屏并把图片返回模型；截屏可传可选 `path`（如 `screenshots/home.png`）把 PNG 保存到工作区虚拟文件系统并自动创建父目录。加载失败时 iframe 区域会显示居中标题 `Error`、说明文字和能拿到的报错原因。预览页面与主应用同源，可访问应用本地存储，请只预览可信内容。

如果 `run_js` 报执行器启动超时，检查 `plugins/js-sandbox/runner.html` 和 `runner.js` 是否随站点部署。自定义 CSP 需允许父页面嵌入同源执行器；执行器自身的策略允许 Blob Worker 和 JS 求值。若父页面使用 COEP，`runner.html` 也需要对应的 COEP 响应头。

### ZIP 工具

默认启用的 `environment-files` 提供两个需要工具写入权限的调用，按需加载 JSZip 3.10.1：

| 工具 | 参数示例 | 作用 |
| --- | --- | --- |
| `zip_files` | `{"source":"docs","destination":"docs.zip"}` | 压缩单个文件或目录内容，保留子目录、空目录和二进制文件。 |
| `unzip_files` | `{"source":"docs.zip","destination":"restored"}` | 将 ZIP 解压到新目录。 |

路径相对于 `/workspace`，也可填写工作区内的绝对路径。两个工具均拒绝覆盖已有目标。每个 ZIP 最多 5000 项，未压缩内容合计不超过 64 MiB；解压时 ZIP 本身最大 72 MiB。文件菜单的八个操作按两行四列显示。

### 文件预览处理器

文件预览处理器通过 `api.service('environment-files/v1').registerHandler('ext', handler)` 注册。`handler.preview(file)` 返回 HTML；可选的 `handler.edit(file)` 返回编辑器 HTML，并由 `handler.save(container, file)` 保存。文件句柄提供 `path`、`name`、`extension`、`size()`、`readText()`、`writeText(text)`、`readBytes()`、`writeBytes(bytes)`。处理器的 HTML 会经标签和属性白名单过滤。完整示例见 [`plugins/environment-files/handlers.js`](plugins/environment-files/handlers.js)。

## 配置和来源

[`catalog.json`](catalog.json) 统一索引内置配置和插件。两者均可从索引 ID、清单 URL、目录 URL 或 GitHub 仓库 `owner/repo[@ref]` 装载。目录 URL 以 `/` 结尾，仓库和目录下查找相应的 `plugin.json` 或 `config.json`。未指定仓库 ref 时使用 `HEAD`。配置里的相对路径以配置 URL 为基准，插件资产以插件清单 URL 为基准。

GitHub 文件镜像可在 GUI 填 `https://mirror.example/{url}`，其中 `{url}` 是原始文件 URL。镜像需支持浏览器 CORS。GitHub Raw 的 `text/plain` 可加载单文件入口；带相对 import 或独立 CSS 的插件应选保留相对路径、返回正确资源 MIME 类型的镜像或静态托管。插件 JavaScript 与页面共享权限，能力声明会在加载前显示给用户。建议固定仓库 commit。

### 团队自建 Git 服务

在「配置与插件 → 高级设置」保存一个 Git 源别名（例如 `team`）和 **Raw 文件地址模板**，将域名换成团队 Git 服务的地址：

| 服务 | 模板示例 |
| --- | --- |
| GitLab | `https://git.example/{repo}/-/raw/{ref}/{file}` |
| Gitea / Forgejo（分支） | `https://git.example/{repo}/raw/branch/{ref}/{file}` |

`{repo}` 支持 `group/subgroup/repo`，`{ref}` 是分支、标签或提交（取决于模板对应的服务路由），`{file}` 由应用填为 `plugin.json` 或 `config.json`。清单放在仓库根目录。推荐明确写出 ref，以免服务的 Raw 路由不接受默认的 `HEAD`。

```text
/plugin load team:tools/my-plugin@main
/config load team:tools/lapis-doit-config@main
```

面板的来源字段也接受同样的写法，Git 源设置保存在当前浏览器。Raw 文件必须能在不带登录凭据时读取，跨域时还需允许应用来源通过 CORS。如果仓库要求登录，可以在团队内网发布供应用读取的静态副本。同样适用上述 JavaScript MIME 要求。

### 配置示例

```json
{
  "apiVersion": 1,
  "plugins": ["neolapis-ui", "js-sandbox", "workspace-tools", "web-fetch", "provider-openai", { "source": "./my-plugin/plugin.json", "options": { "label": "工具面板" } }],
  "runtime": "js-sandbox",
  "workspace": { "id": "demo", "env": { "MODE": "development", "maxTextFileBytes": "2097152" }, "network": { "enabled": true, "origins": ["https://example.com"] } },
  "providers": [{ "id": "ollama", "label": "Ollama", "provider": "openai", "baseUrl": "http://localhost:11434/v1", "model": "qwen3" }],
  "settings": { "theme": "light" },
  "layout": {
    "template": "./layout.html",
    "view": "base",
    "styles": ["./custom.css"],
    "inserts": [{ "template": "./banner.html", "selector": "#composer-form", "position": "before" }]
  }
}
```

本地设置覆盖配置的 `settings`，配置再覆盖应用默认值。`providers` 是设置页可选的提供商预设，密钥仍在本地输入。配置还可选填与 `plugins` 格式相同的 `requiredPlugins` 数组；其中声明的插件会在普通插件之前加载、不受已保存停用状态影响，且不能在插件面板或 `/plugin unload` 中停用。未声明 `requiredPlugins` 时不会隐式强制加载插件，`dependencies` 仍按插件清单正常加载。`layout` 可省略以使用界面插件提供的默认布局。沿用基础交互时可从 [`template.html`](plugins/base-ui/template.html) 开始，保留所需元素 ID（至少 `transcript`、`composer-form` 和 `prompt-input`）。旧的 `layout.view: "classic"` 仍可用，直接引用旧模板路径的配置请改为 `plugins/base-ui/template.html`。省略 `layout.view` 时可由插件自行挂载行为。

新配置准备失败时保留当前配置。`/plugin load` 和 `/plugin unload` 修改当前配置下的启用列表；切换配置时用新配置的插件列表。

可在 `layout.styles` 或插件 CSS 中用 `#lapis-doit-manager` 定制「配置与插件」按钮。模板加入 `<span data-slot="manager" data-button-class="my-button"></span>` 可指定按钮位置和样式类；不指定位置时，按钮使用页面边缘的默认位置。

「配置与插件」面板列出内置和已添加的外部插件。开关、新增插件和执行环境选择先暂存，点击「应用并关闭」、关闭按钮或按 Esc 后统一生效。「放弃修改」会丢弃草稿；应用失败时保留当前环境和草稿。停用项仍可从列表重新开启。`/plugin load` 和 `/plugin unload` 会立即应用。

新启用的运行时默认成为当前执行环境。两个运行时均已启用时，可以通过面板的「执行环境」下拉框切换，选择会在刷新后恢复。面板可通过 `#lapis-doit-dialog`、`.lapis-doit-plugin-row`、`.lapis-doit-plugin-switch` 或 `--manager-bg`、`--manager-text`、`--manager-accent` 等 CSS 变量覆盖样式。镜像与恢复默认配置位于「高级设置」。

## 仓库同步与社区

- **仓库同步：** [code.lapis-net.top/neolapis/lapis-doit](https://code.lapis-net.top/neolapis/lapis-doit) 与 [GitHub](https://github.com/LapisNet/lapis-doit) 通过双向同步脚本保持同步；后续 code. 上的更改也会同步到 GitHub，两个仓库的 `main` 保持一致。
- **版本发布：** Alpha、Beta 与 Stable 版本统一在两个仓库查看，GitHub Releases 页面可查看 GitHub 上的发布记录。
- 仍然欢迎提交 [PR](https://github.com/LapisNet/lapis-doit/pulls) 和 [Issue](https://github.com/LapisNet/lapis-doit/issues)，也欢迎各位开发者加入我们（LapisNet），一起完善 Lapis DoIt。开发者交流 QQ 群：822693016。

## 写插件

详见 [插件开发指南](docs/plugins.md)，包括公开方法、声明依赖、生命周期和双插件示例。项目结构及协作约定见 [Agent.md](Agent.md)。

发布浏览器可访问的 `plugin.json` 和原生 JavaScript 模块：

```json
{ "id": "hello", "version": "1.0.0", "apiVersion": 1, "entry": "./index.js", "dependencies": [], "capabilities": ["ui"] }
```

```js
export async function activate(api) {
  api.registerCommand('/hello', '示例命令', () => '你好，Lapis DoIt');
  await api.addTemplate({
    selector: '#composer-form', position: 'before',
    html: '<button type="button" id="hello-button">你好</button>',
  });
  api.afterMount((root) => {
    root.querySelector('#hello-button')?.addEventListener('click', () => {
      api.notify('note', '来自插件的问候');
    }, { signal: api.signal });
  });
}
```

- 模板用 `html` 或 `path`，以 `selector` 或 `slot`（如 `header`、`composer`、`settings`）定位，可选 `append`、`prepend`、`before`、`after`。样式用 `await api.addStyle(path)` 加载。
- 注册点包括 `registerCommand`、`registerTool` / `registerToolSource`、`registerPromptInjector`、`registerProvider`、`registerRuntime`、`registerService` 和 `registerView`。提示词注入器可在用户发送或重试时补充用户提示词/系统提示词。参考 [`plugins/`](plugins/) 的内置实现。
- 需要接管同源 URL（例如做工作区前端预览）时，用 `api.serviceWorker.register(name, { prefix, fetch })` 向共享 Service Worker 注册路由，打开受控资源前 `await api.serviceWorker.ready()`。该 API 需要 HTTPS 或 localhost，完整契约和示例见[插件开发指南](docs/plugins.md)。
- 用 `api.on` 订阅 `mounted`、`settings`、`turn:start`、`message`、`tool:result`、`turn:end` 等事件。切换配置时宿主会销毁旧插件实例并中止 `api.signal`；额外资源用 `api.cleanup(fn)` 或返回清理函数。注册逻辑放在 `activate` 中。

## 验证

`python tests/browser_smoke.py` 使用 Playwright 和 Edge 跑端到端验证，模型和 GitHub 镜像使用本地响应。可用 `LAPIS_DOIT_BROWSER_CHANNEL` 切换浏览器通道（空字符串使用 Playwright Chromium）。设置 `LAPIS_DOIT_TEST_XTERM=1` 使用真实 xterm.js CDN。

`python tests/mcp_smoke.py` 用本地模拟的 MCP 端点验证多服务器设置、同时连接、工具名注册、`/mcp` 输出、刷新后重连和删除服务器；`node tests/mcp_plugin_smoke.mjs` 验证 MCP 插件的连接、调用路由、失败隔离和配置校验。

`python tests/service_worker_smoke.py` 单独验证共享 Service Worker 路由 API：首次注册、响应与错误、iframe 子资源、路由注销以及刷新后的重新注册。

`python tests/frontend_preview_smoke.py` 使用本地模拟模型响应验证前端预览插件：工具调用绑定路由、打开页面、执行脚本、截屏并回传图片、按 `path` 把 PNG 保存到工作区虚拟文件系统、切换标签页/小窗、小窗尺寸预设、等比缩放与「完整显示」（默认自动适应视口并保持 iframe 比例、默认小窗 100% 时外框 480×384（高为宽的 80%）、设备预设保持比例、外框最小宽度与居中、关闭完整显示后手动缩放 70%–120% 与滑块交互、仅小窗生效与刷新恢复、历史栏在小窗底部）、地址栏路径、URL 历史任务栏的渐隐/线条/详情行/切换与关闭、隐藏历史栏设置、刷新恢复、加载失败的 Error 页与错误原因，以及注销路由。

`python tests/frontend_preview_history_smoke.py` 验证 URL 历史任务栏在铺满、小窗及不同窗口尺寸下自动等宽压缩且不溢出，条目宽度不大于五个字符宽度时移除最前面的记录并持久化。

`python tests/frontend_preview_auto_route_smoke.py` 验证自动工作区文件路由的默认与自定义前缀、刷新后恢复、关闭后移除，以及与手动绑定冲突时的处理。

`python tests/js_sandbox_features_smoke.py` 验证 `run_js` 中使用 JSZip 以及注册、调用、注销沙盒 Service Worker 路由。

`python tests/workspace_tools_smoke.py` 验证 `read_file` 行范围截取、`list_files` 的类型/大小/行数元数据，以及 `glob`、`grep`、按行编辑的 `edit_file` 与部分/全部替换的 `replace_file`。

`python tests/user_message_transformers_smoke.py` 验证用户消息转换器的执行顺序、返回值处理、额外字段持久化和重试时不重复执行。

`python tests/notice_smoke.py` 验证首次访问告示默认弹出、内容与链接、关闭后记住状态以及重新访问时的行为。

`python tests/required_plugins_smoke.py` 验证配置中的 `requiredPlugins` 强制加载、默认配置的 `base-ui` 锁定、停用状态清理、无声明时不强制加载以及非法字段校验。

`python tests/stream_buffering_smoke.py` 验证高频流式文本与思考内容按配置间隔合并渲染、结束时立即刷新、自动跟随到底部，以及流式输出中出现半截标题时不会卡死。

`python tests/terminal_theme_smoke.py` 验证终端在铺满和小窗模式下都跟随界面主题，以及自定义 CSS 对窗口终端的覆盖。
