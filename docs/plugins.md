# Lapis DoIt 插件开发指南 · API v1

插件是一个 JSON 清单加一个浏览器可加载的 ES 模块。宿主调用模块导出的 `activate(api)`。插件可以通过 `api.registerService(name, object)` **公开方法给其他插件**，通过 `api.registerTool(tool)` **公开工具给模型**。两者独立，注册服务不会自动把方法加入模型工具列表。

## 1. 从两个相互协作的插件开始

在项目根目录临时创建以下结构，不需要改内置索引：

```text
examples/
  greeting/
    plugin.json
    index.js
  welcome/
    plugin.json
    index.js
```

**提供方** `examples/greeting/plugin.json`：

```json
{
  "id": "greeting",
  "version": "1.0.0",
  "apiVersion": 1,
  "entry": "./index.js"
}
```

`examples/greeting/index.js`：

```js
export function activate(api) {
  const prefix = api.options.prefix ?? '你好';
  api.registerService('greeting/v1', {
    greet(name) { return `${prefix}，${name}！`; },
  });
}
```

**调用方** `examples/welcome/plugin.json`：

```json
{
  "id": "welcome",
  "version": "1.0.0",
  "apiVersion": 1,
  "entry": "./index.js",
  "dependencies": ["../greeting/plugin.json"],
  "capabilities": ["commands", "ui"]
}
```

`examples/welcome/index.js`：

```js
export async function activate(api) {
  const greeting = api.service('greeting/v1');
  if (typeof greeting?.greet !== 'function') {
    throw new Error('welcome 需要 greeting/v1.greet(name)');
  }
  api.registerCommand('/hello', '向指定的人问好', (args) =>
    greeting.greet(args.join(' ') || 'Lapis DoIt'));

  await api.addTemplate({
    slot: 'composer',
    html: '<button type="button" data-welcome-button>打招呼</button>',
  });
  api.afterMount((root) => {
    root.querySelector('[data-welcome-button]')?.addEventListener('click', () => {
      api.notify('note', greeting.greet('Lapis DoIt'));
    }, { signal: api.signal });
  });
}
```

在根目录启动 `python -m http.server 8080`，打开 `http://localhost:8080`，使用默认配置依次输入：

```text
/plugin load http://localhost:8080/examples/welcome/
/plugin list
/hello 小明
```

只加载 `welcome` 即可。宿主先激活 `greeting`，再激活 `welcome`。确认加载两个本地示例后，列表中应有这两个 ID，命令返回「你好，小明！」。尝试先停用 `greeting` 会失败；先停用 `welcome` 即可解除依赖。只作为依赖引入的插件在没有引用后不再加载。

项目里的真实例子：[`mcp`](../plugins/mcp/index.js) 通过 `api.service('mcp')` 公开 `connect(url, token)`、`connectAll(servers)` 和 `configured(settings)`，[`base-ui`](../plugins/base-ui/index.js) 用该服务管理多个 MCP Server 的设置与连接。MCP 是可选的，未启用时界面会隐藏对应设置。

### 基于 base-ui 写主题

清单声明 `"dependencies": ["base-ui"]`。默认配置通过 `requiredPlugins` 强制加载 `base-ui`，提供模板、基础 CSS、聊天交互和 `base-ui/v1` 服务。主题可以在 `activate` 时注册外观，只有选中的主题才会执行 `apply(root)`。优先级高者生效，同级后注册者生效。`claudecode-like-ui` 的优先级是 `-1`，默认主题 NeoLapis 使用 `0`。

插件可通过 `api.service('base-ui/v1').dialog({ title, message, actions })` 显示继承当前主题的原生对话框。每个 action 可设 `{ label, value, primary }`；Promise 在选择后返回 `value`，Esc 或关闭时返回 `null`。`base-ui/v1.prompt({ title, message, options, multiple, placeholder, signal })` 显示带可选项和自由输入框的提问对话框；`multiple: true` 时返回选项/输入数组，否则返回字符串。传入 `questions: [{ question, options, multiple, placeholder }]` 可显示多题表单并返回答案数组（多选题为数组）。取消、Esc 或 `signal` 中止时返回 `null`。这些方法在界面挂载后可用。

`api.service('base-ui/v1').registerMarkdownExtension(name, extension, { priority = 0 })` 注册同步的 Markdown 扩展并返回注销函数。`extension(source, { put })` 在 HTML 转义和围栏代码块保护之后、标题/列表/强调等解析之前执行；`source` 是转义后的 Markdown 文本，围栏代码块已替换为占位符，行内代码仍保留反引号。扩展返回新的源文本，并可用 `put(html)` 把已渲染的可信 HTML 替换为不会再被 Markdown 解析的占位符；返回非字符串时保持原文本。多个扩展按 `priority` 从高到低、同优先级按注册顺序执行。扩展抛出的异常只会在控制台记录，不影响当前消息的其余渲染；重复 `name` 会抛错。扩展必须是同步的，需要异步加载渲染库的插件应在注册前完成加载并调用 `api.cleanup(unregister)`。`markdownExtensions()` 返回当前 `{ name, priority }` 列表。

```js
export function activate(api) {
  api.service('base-ui/v1').registerSkin({
    async apply(root) {
      await api.addStyle('./styles.css');
      const brand = root.querySelector('.brand-name');
      if (brand) brand.textContent = '我的工作区';
    },
  });
}
```

## 2. 清单和来源

| 字段 | 必填 | 约定 |
| --- | --- | --- |
| `id` | 是 | 小写字母开头，后续只用小写字母、数字和 `-`，例如 `my-panel` |
| `version` | 是 | 字符串，建议用语义化版本，例如 `1.2.0` |
| `apiVersion` | 是 | 数字 `1`，表示宿主 API 版本 |
| `entry` | 是 | ESM 入口 URL，例如 `./index.js`，须命名导出 `activate` |
| `dependencies` | 否 | 必需插件的**来源字符串数组**，不是服务名数组 |
| `capabilities` | 否 | 能力说明字符串数组，供加载确认时展示，不是权限隔离机制 |

来源解析规则与 `/plugin load` 共用：

- 内置别名：`mcp`、`claudecode-like-ui` 等，来自 [`catalog.json`](../catalog.json)。外部插件的 `id` 不会自动变成索引别名。
- URL：`https://example.com/addons/a/plugin.json`，或以 `/` 结尾的目录 URL。加载插件时目录补 `plugin.json`，加载配置时补 `config.json`。
- 相对路径：用 `./` 或 `../` 开头。`dependencies`、`entry`、`api.asset()` 和 `api.read()` 以当前插件清单为基准；配置里的 `plugins[].source` 以配置清单为基准。ESM 中的相对 `import` 由浏览器相对模块本身解析。
- GitHub：`owner/repo` 默认读 `HEAD`，`owner/repo@ref` 可固定分支、标签或 commit。仓库根目录放清单。镜像在「配置与插件 → 高级设置」配置，例如 `https://mirror.example/{url}`。GitHub Raw 返回 `text/plain` 时请选择单文件入口，带相对导入的模块需使用保留路径且 MIME 正确的静态服务或镜像。
- 团队 Git：在同一面板保存 Git 源别名和 Raw 路径模板，例如 `team` → `https://git.example/{repo}/-/raw/{ref}/{file}`，然后使用 `team:group/repo@main`。命令、面板、配置的 `plugins` 和清单的 `dependencies` 都可引用已保存的别名，配置和插件中的相对资源仍基于各自的清单 URL。跨域源需要允许 CORS；Raw 服务返回 `text/plain` 的 JavaScript 入口需为单文件打包。详见 [团队自建 Git 服务](../README.md#团队自建-git-服务)。

**依赖处理**：宿主递归解析依赖，按依赖优先的顺序逐个 `await activate()`。相同清单 URL 只激活一次；循环引用、不同来源占用同一已启用 ID、停用仍被依赖的插件都会导致本次切换失败。当前不解析版本范围，不支持 `dependencies: { "foo": "^1" }`。需要固定插件版本时固定来源；需要演进服务接口时可用 `greeting/v1`、`greeting/v2` 这样的服务名分别注册。

**可选依赖**：不写进 `dependencies`。在 `afterMount` 或实际使用时查询 `api.service(name)`，未注册时返回 `undefined`。服务实例属于本轮激活，不要把它缓存在模块全局变量中。

## 3. 配置与生命周期

为依赖单独传参数时，将它也显式列入配置，确保两处引用解析到相同的清单 URL。下面是放在项目根目录的配置示例：

```json
{
  "apiVersion": 1,
  "plugins": [
    "neolapis-ui", "js-sandbox", "workspace-tools", "provider-openai",
    { "source": "./examples/greeting/plugin.json", "options": { "prefix": "欢迎" } },
    "./examples/welcome/plugin.json"
  ],
  "runtime": "js-sandbox"
}
```

`requiredPlugins` 是可选数组，条目格式与 `plugins` 相同（来源字符串或 `{ source, options }`）。这些插件在普通 `plugins` 之前加载，不受已保存的停用状态影响，并且不能通过插件面板或 `/plugin unload` 停用；它们依赖的插件也会随之强制加载。没有声明 `requiredPlugins` 时，宿主不会隐式强制加载任何插件；旧配置若依赖原来的隐式 `base-ui` 强制加载，需要在 `requiredPlugins` 中显式加入 `"base-ui"`。

切换配置或应用插件面板中的整批修改时，宿主会重新准备一套插件实例：

1. 宿主读取配置与清单，解析依赖、检查冲突，并对未信任的外部入口请求确认。
2. 初始化工作区，按顺序调用 `activate(api)`。此时 `api.root` 可能为空，注册服务、命令、模板和样式即可。
3. 选定当前运行时，再创建布局、插入配置和插件模板、调用选定视图的挂载函数，最后依次执行 `api.afterMount(fn)`。此时能查询模板元素，但根节点尚未接入可见页面。
4. 准备成功后，旧实例的 `api.signal` 被中止，清理函数按逆序调用。新页面接入 DOM、启用样式，再发出 `mounted`。需要测量尺寸或启动外部连接时用 `api.on('mounted', ...)`。
5. 准备阶段失败会清理新实例并保留当前界面。宿主无法撤销插件已写入的外部数据。把副作用放在合适的生命周期内。

`activate` 可返回清理函数，或通过 `api.cleanup(fn)` 注册多个清理函数。清理过程不等待异步函数。注册接口返回对应的注销函数，注册表内同名注册会抛错。ESM 模块可能由浏览器缓存，每轮实例状态放在 `activate` 闭包内。

## 4. API 速查

### 界面和资源

| 接口 | 作用 |
| --- | --- |
| `api.id`、`api.options`、`api.config` | 当前插件 ID、配置给予的参数、解析后的配置 |
| `api.asset(path)`、`await api.read(path, type)` | 解析资产地址；通过宿主读取资源，`type` 默认 `text`，JSON 用 `json` |
| `await api.addStyle(path)` | 加载 CSS，成功切换后生效，卸载自动移除 |
| `await api.addTemplate(spec)` | 在 `activate` 时登记模板，返回移除已插入节点的函数 |
| `api.root`、`api.afterMount(fn)` | 当前布局根元素；模板和视图准备好后调用 `fn(root)` |
| `api.defaultLayout(path, view)` | 注册默认布局与视图 ID，先注册者生效，配置 `layout` 优先 |
| `api.registerView(id, mount)` | 注册 `mount(context)`。`context` 是共享接口，不含插件私有的 `options`、`signal` 和注册方法；需要时从 `activate` 闭包获取 |
| `api.manager.open()` | 打开宿主的配置与插件面板 |

模板用 `html` 或 `path`，定位用 `slot` 或 `selector`。经典界面有 `header`、`composer` 和 `settings` 等插槽；`manager` 用于宿主管理按钮。位置支持 `prepend`、`append`（默认）、`before`、`after`。选择器相对当前布局根节点，找不到插件挂载目标时跳过插入。`header` 插槽中的按钮位于顶栏的可横向滚动工具组内：默认只同时显示一个按钮，按钮总数不超过 3 时去掉左右箭头并全部展开，超过 3 时才在两侧显示 `base-ui` 提供的纯图标箭头并逐项滚动。`topbarVisibleCount`（默认 1，1–20）和 `topbarArrowThreshold`（默认 3，0–100）可在基础设置的「顶栏工具组」中调整。模板会过滤脚本和内联事件，交互在 JS 内绑定。CSS 作用于整个页面，建议用插件独有的类名限定范围。

```js
await api.addTemplate({ path: './panel.html', selector: '#composer-form', position: 'before' });
await api.addStyle('./panel.css');
```

### 命令、服务与事件

- `api.registerCommand('/name', '说明', async (args, context) => '返回文本', options?)`：经典界面按空白拆分参数，命令需以 `/` 加小写字母开头。`context.view` 提供基础界面的 `busy`、`note`、`user`、`assistant`、`tool` 渲染回调。`/config` 和 `/plugin` 保留；避免与界面已有的 `/help`、`/new`、`/sessions`、`/clear`、`/settings`、`/theme`、`/compact`、`/continue` 冲突。命令默认在 `api.agent.task()` 中执行；需要直接调用 `api.agent.submit()` 渲染生成过程的命令可传 `{ managesTask: true }`。`api.commands()` 返回插件命令条目迭代器。
- `api.registerService(name, service)` / `api.service(name)`：同一运行实例内共享 JS 对象，可以公开同步或异步方法。服务名与插件 ID 独立，不自动校验方法签名。
- `api.registerPromptInjector(name, injector, { position = 'bottom' } = {})`：注册提示词注入器并返回注销函数。每次用户提交或重试时按插件加载与注册顺序依次 `await injector(ctx)`；`position` 可为 `top`（插入用户消息/系统提示词开头）或 `bottom`（默认，插入末尾）。`ctx` 包含 `{ input, prompt, kind, settings, workspace, sessionId, messages, systemPrompt, signal }`，其中 `kind` 为 `submit` 或 `retry`。注入器可返回字符串或字符串数组，按 `position` 补充到本次发送给模型的用户消息（不修改保存的会话历史与界面显示）；也可返回 `{ prompt?, userPrompt?, systemPrompt? }`，`prompt`/`userPrompt` 补充用户消息，`systemPrompt` 补充系统提示词。`messages` 为只读上下文，同一位置的结果按加载顺序拼接。

```js
api.registerPromptInjector('workspace-hint', ({ prompt }) =>
  prompt.includes('workspace') ? '' : '请优先在 /workspace 中操作。',
  { position: 'top' },
);
```
- `api.registerUserMessageTransformer(name, transformer)`：注册用户消息转换器并返回注销函数。每次 `api.agent.submit()` 时按插件加载与注册顺序依次 `await transformer(ctx)`，在消息写入会话历史、生成标题和渲染界面之前执行。`ctx` 包含 `{ content, text, prompt, kind, settings, workspace, sessionId, messages, systemPrompt, signal }`，其中 `kind` 目前为 `submit`，`messages` 是当前会话已有历史（不含本条消息）。回调返回 `string`、`ContentPart`、`ContentPart[]` 或用户消息对象 `{ role?: 'user', content }` 时采用返回值，多个转换器依次以更新后的消息调用下一个；返回其他值或 `null`/`undefined` 时保留原消息。消息对象可携带额外字段；重试（`retryLast`）沿用已保存的消息，不重复触发转换器。
- 启用 `environment-files` 后，`api.service('environment-files/v1')` 提供 `registerHandler(extension, handler)`、`open(path?)` 和 `extensions()`。插件也注册 `zip_files` 与 `unzip_files` 工作区工具；压缩和解压实现位于 `plugins/environment-files/archive.js`，共享的 JSZip 加载器位于 `plugins/jszip.js`。文件处理器的 `preview(file)`、可选 `edit(file)` 与 `save(container, file)` 契约见 [README 文件预览处理器](../README.md#文件预览处理器)。处理器返回的 HTML 经过标签、属性白名单过滤。
- `api.notify(name, detail)` / `api.on(name, handler)`：发布与订阅，处理函数直接收到 `detail`。宿主不等待异步监听器。自定义事件建议加插件前缀。

| 事件 | 数据 |
| --- | --- |
| `mounted` | 页面已接入 DOM |
| `settings` | 更新后的有效设置 |
| `sessions:changed` | 会话列表、标题或当前会话发生变化，可重新查询 `api.agent.sessions()` |
| `history:changed` | 当前会话的 `messages` 被压缩或整体替换，界面应重新渲染历史 |
| `tool:approval` | 基础界面显示或关闭工具审批，值为布尔值 |
| `base-ui:panel` | 主面板切换为 `chat`、`files` 或 `terminal`，其他占用聊天区域的面板应收起 |
| `local-files:directory` | 本机目录显示名称或未选择提示 |
| `local-files:updated` | 同步写入工作区的相对文件路径 |
| `turn:start` / `turn:end` | 开始时 `{ text, content, retry? }`，结束时无参数 |
| `message` | 模型回复记录，可能含 `tool_calls`、`thinking`、`thinkingDurationMs` 与多模态 `content` |
| `tool:result` | `{ name, result, status }` |
| `note` | 经典界面显示的提示字符串 |

### 模型工具

```js
api.registerTool({
  schema: {
    type: 'function',
    function: {
      name: 'workspace_count',
      description: 'Count files in the workspace.',
      parameters: { type: 'object', properties: {} },
    },
  },
  approval: false,
  summary: () => '统计工作区文件',
  async run(args, { signal }) {
    signal.throwIfAborted();
    const runtime = api.runtime();
    if (!runtime) throw new Error('未启用执行环境');
    return { count: (await runtime.listFiles()).length };
  },
});
```

`schema.function.name` 是模型看到的名称。`run` 可返回字符串、可 JSON 序列化的值，或 `{ content: ContentPart[] }`（例如文本加 `{ type: 'image', mediaType, data, name? }` 图片）；失败时抛异常。含图片等非文本部件的工具结果会显示在工具卡片中，并作为多模态内容回传给支持对应输入模态的模型；当前模型未启用该模态时，仅本次模型请求会省略它并附上说明，会话中保存的原始结果不变。写文件、执行代码、联网等有副作用的工具应设 `approval: true` 并向异步操作传递 `signal`；权限为「默认许可」时不弹审批框，「需要审批」时显示确认框。`run(args, { signal, card, view })` 的 `card` 是当前工具卡片（如可用），提供 `approve`、`prompt`、`output`；需要向用户提问时可优先调用 `card.prompt(options, signal)` 将表单嵌在工具卡片内（参考 `plugins/ask-user`），没有卡片时回退到 `api.service('base-ui/v1').prompt()`。`api.registerToolSource(name, () => tools)` 注册同步返回工具数组的动态来源，适用于 MCP。不要在每轮模型请求时重复注册工具。

### 请求拦截器与 `api.fetch`

宿主提供统一的三层洋葱模型拦截 API，支持在 `http`、`model`、`tool` 三个作用域按优先级（`priority` 降序、同优先级按注册顺序）串联执行：

- `api.registerInterceptor(name, handlerOrSpec, options?)`：返回注销函数；宿主销毁或切换时自动清空，同一实例内重复 `name` 会抛错，单个拦截器多次调用 `next()` 会抛错。
  - 函数简写：`api.registerInterceptor('my-http', async (ctx, next) => next(), { scope: 'http', priority: 0, kinds?: ['model:chat'] })`（`scope` 默认 `'http'`，可选 `'http' | 'model' | 'tool'`）。
  - 多钩子对象：`api.registerInterceptor('my-audit', { priority: 0, kinds?: string[], http?, model?, tool? })`。
- `api.interceptors()`：返回已注册拦截器的只读元数据数组 `{ name, pluginId, scopes, priority, kinds }`。
- `api.fetch(input, init = {}, meta = {})`：默认直接调用原生 `fetch()`；仅当 `init.allowProxy === true` 或传入的 `Request` 实例自身带 `allowProxy === true` 时，才会经过 `http` 拦截器链、工作区网络代理和 URL 代理改写。未开启 `allowProxy` 的请求会跳过 `http` 拦截器并直连。
  - `ctx` 包含 `{ url, method, headers (Headers), body, json, signal, credentials, redirect, meta }`。当 `body` 为 JSON 字符串时读取 `ctx.json` 会自动解析；原地修改或重新赋值 `ctx.json` 会自动同步回请求体（除非显式重新赋值 `ctx.body`）。
  - 支持 `meta.kind` 过滤（`kinds` 仅过滤 `http` 作用域，内置调用包括 `'model:list'`、`'model:chat'`、`'web-fetch'`、`'js-sandbox'`、`'mcp'`）、`meta.bypassInterceptors === true` 跳过拦截器、以及基于 `meta._activeInterceptors` 的重入保护。
  - 拦截器不调用 `next()` 而直接返回 `Response` 时会短路真实网络请求。
  - **安全不变量**：原生 `fetch()` 发出前宿主始终校验 `httpUrl(ctx.url)` 并执行原始 `meta.validateUrl?.(finalUrl)`（不可被拦截器从 `ctx.meta` 删除）。`plugins/network.js` 通过 `validateUrl` 在拦截器改写 URL 后再次校验工作区网络白名单，防止绕过；`allowProxy` 请求的代理 URL 改写发生在 `validateUrl` 之后，白名单仍按原始目标地址校验。
  - 模型 API 调用（`model:list`、`model:chat`）不传 `allowProxy`，始终直连，不经过 `http` 拦截器与代理；沙盒 `fetch` 和 `web-fetch` 插件的网络工具（`cat_url`、`web_fetch`、`download_url`）会传 `allowProxy: true`；JSZip 加载直连；MCP 按每个服务器配置的 `allowProxy`（默认 `false`）传入。`settings.mcpServers` 的每一项可包含 `{ name?, url, headers?, allowProxy? }`，其中 `allowProxy` 仅接受布尔值。
- **`model` 拦截器**：在 `context-manager` 准备完消息后、`provider.streamChat` 前执行，`ctx` 为 `{ provider, settings, systemPrompt, messages, tools, headers, extraBody, signal, meta }`。`headers` 与 `extraBody` 会透传给提供商；不调用 `next()` 并直接返回 `{ content, thinking, tool_calls, images, usage }` 时会短路请求并同步驱动 UI 思考/流式回调。
- **`tool` 拦截器**：在解析完参数后、**工具审批弹窗之前**执行，`ctx` 为 `{ name, callId, args, summary, approval, signal, meta }`。前段可改写 `args` / `summary` 或把 `approval` 升级为 `true`（若工具本身 `approval: true` 则不可降级为 `false`）；用户审批看到的是最终 `ctx.args`；后段可转换工具返回值。

```js
api.registerInterceptor('my-auth-header', {
  priority: 10,
  kinds: ['model:chat'],
  async http(ctx, next) {
    ctx.headers.set('X-Client', 'Lapis DoIt');
    if (ctx.json) ctx.json.temperature ??= 0.2;
    return next();
  },
  async model(ctx, next) {
    ctx.systemPrompt += '\n请用简洁的中文回答。';
    return next();
  },
  async tool(ctx, next) {
    const result = await next();
    return typeof result === 'string' ? result : result;
  },
});
```

### Service Worker 路由

宿主提供一个共享的 Service Worker（根目录的 `sw.js`），让插件可以接管应用同源 URL 下的请求，适合做工作区前端预览、虚拟资源等。插件只注册「URL 前缀 → 页面内处理函数」的路由；Service Worker 把匹配的请求通过 MessageChannel 转发给注册它的页面，由页面里的插件代码生成响应。

- `api.serviceWorker.supported`：当前页面能否注册 Service Worker（通常需要 HTTPS 或 localhost）。
- `const unregister = api.serviceWorker.register(name, { prefix, fetch, priority? })`：注册路由并返回注销函数。`name` 在当前插件宿主实例内不能重复；`prefix` 是相对应用根目录的 URL 前缀（如 `'__preview/'` 或 `'./__preview/'`，也可使用应用作用域内的绝对 URL），不能包含查询或哈希；`priority` 默认为 `0`，大的优先，同优先级按注册顺序。等价的顶层方法是 `api.registerServiceWorkerRoute(name, route)`。
- 宿主在第一次注册路由时才安装 `/sw.js` 并接管当前页面。切换配置或停用插件时旧路由会自动注销，新插件实例需要重新注册；Service Worker 本身会留在浏览器中，但没有匹配路由的请求直接走网络。
- `await api.serviceWorker.ready()`：等待 Service Worker 已接管当前页面，并且当前路由已经同步。第一次打开受路由控制的 iframe 或发起请求前请先 `await`；每次插件切换后的新注册也应再次等待。

`fetch(request, context)` 在页面主线程执行，可以使用 `api.store`、`api.runtime()`、`api.signal` 等插件闭包。`request` 是根据原始请求重建的 `Request`（URL、方法、请求头和请求体均可用）。`context` 为 `{ route, destination, mode, redirect, referrer, integrity, clientId }`。处理函数在注册它的页面中执行，因此该页面关闭后它所注册的路由不再可用。

处理函数返回 `Response`，或可直接交给 `new Response(body, init)` 的对象（如 `{ status, headers, body }`）；`Response.redirect(...)` 会按原状态码重定向。返回 `null` / `undefined` 表示跳过这条路由，继续尝试下一条匹配路由或网络。抛出异常会得到包含错误信息的 `500` 响应，处理超过 30 秒会得到 `504`。

```js
export function activate(api) {
  api.serviceWorker.register('workspace-preview', {
    prefix: '__preview/',
    async fetch(request) {
      const url = new URL(request.url);
      const path = decodeURIComponent(url.pathname.split('/__preview/')[1] || 'index.html');
      const body = await api.store.readFile(path);
      const type = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html';
      return new Response(body, { headers: { 'content-type': type } });
    },
  });
}
```

打开预览 iframe 前等待 `await api.serviceWorker.ready()`。路由只匹配当前应用作用域内的同源 URL；`prefix` 设为应用根（`'./'`）会接管应用自身资源，处理函数必须自行跳过或返回 `null`。响应仍属于应用同源；内置 `frontend-preview` 为了执行脚本和截图，会用同源 iframe 加载预览页面，所以预览代码可以访问主应用的本地存储。只应预览可信的工作区内容。

### 内置前端预览插件（frontend-preview）

默认配置已启用 `frontend-preview`。顶栏「预览」或 `/preview [目标]` 打开面板：标签页模式占据聊天区，浮动模式是可拖动的小窗（模式保存在本地设置 `previewFloating`）。小窗模式下「标签页」按钮旁有窗口尺寸下拉框：默认小窗在 100% 时外框宽 480px、高 384px（高度为宽度的 80%），iframe 占用标题栏、地址栏和底部历史栏之外的全部剩余区域；手机 390×844、平板 768×1024、笔记本 1024×768、桌面 1280×800 这几种预设指定的是预览内容（iframe 视口）的大小，外框在内容之外再叠加标题栏、地址栏和底部历史栏；选择保存在 `previewWindowSize`，标签页模式隐藏该下拉框。同一区域有「完整显示」开关（`previewWindowFit`，默认开启）：开启时对所有尺寸预设自动等比缩小内容，使整个小窗完整位于当前视口内（必要时可低于手动下限 70%），百分比读数显示实际比例；外框保持至少 320px 的可用宽度，内容按原比例居中。取消勾选后使用缩放控件（滑块、−/+ 按钮和可点击的百分比读数）手动缩放预览内容：设备预设的内容宽高为所选预设尺寸乘以实际比例，默认小窗按 100% 时的内容视口等比缩放（默认 100%，范围 70%–120%，步进 5%，拖动滑块时百分比读数实时更新、松手后才应用缩放，点击百分比重置为 100%）；界面文字和预览页面字号不随之缩放。手动放大后超出可用视口时可拖动标题栏或底部历史栏平移查看；松手时若两处都不可见，小窗会自动吸附到较近的一端；手动缩放保存在本地设置 `previewWindowZoom`，只作用于小窗，标签页模式隐藏这些控件并使用铺满布局。地址栏接受工作区路径（如 `dist/index.html`）、已绑定路由（如 `/__preview/app/`）或 http(s) URL；直接输入工作区路径时会按绑定的目录映射到对应路由。路由文件以 `cache-control: no-store` 返回并自动补 `index.html`；无扩展名的路径会尝试 `path/index.html`、`path.html`，无扩展名的 HTML 导航未命中时回退到绑定目录的 `index.html`（SPA）；带扩展名且不存在的文件返回 404。HTML 响应会注入预览 bridge，用于执行脚本、截屏和同步 iframe 地址。

预览面板带有一条 URL 历史任务栏：标签页和小窗模式下都位于面板最底部，即预览区域下方。每次导航的 URL 去重后按首次出现顺序追加（最多保留 50 条），当前 URL 用强调色高亮；条目文字最大约 `20ch` 宽（约 `https://example.com/` 的长度），超出部分向右渐隐，悬停可看完整标题和 URL。条目总宽始终不超过历史栏且不显示横向滚动条：条目较多或面板变窄时自动等宽压缩，宽度降到不大于 `5ch` 时自动丢弃最前面的历史条目并写回 `localStorage`，铺满和小窗模式都适用。条目之间用 1px 竖线分隔，右侧的 `×` 移除该条目；移除当前条目时切到右侧相邻条目，没有右侧条目则切到左侧，全部移除后回到空状态。历史栏下方还有一行详情，显示当前条目的完整页面标题（能获取到 `document.title` 时）和完整 URL。历史记录保存标题，记录结构兼容早先的纯 URL 字符串数组。设置 → 前端预览中的「隐藏 URL 历史记录栏」对应 `api.settings().previewHistoryHidden`，开启后隐藏历史栏及详情行但保留记录。同一区域的「自动创建工作区文件路由」对应 `api.settings().previewAutoRoute`（默认关闭）和 `api.settings().previewAutoRoutePath`（默认 `'__/files'`，规范化为 `/__/files/`），每次插件加载时自动把工作区根目录绑定到该路由；自动绑定不写入持久化绑定列表，若前缀已被手动绑定占用则不创建，关闭设置后自动移除。历史、最近目标和绑定按工作区一起保存在 `localStorage`，刷新后恢复。插件通过 `registerPromptInjector('frontend-preview:auto-route-context', ..., { position: 'bottom' })` 在每次发送用户消息时按当前状态热注入：自动路由开启时追加路由到 `/workspace` 的映射和同源绝对 URL，告诉模型可用该地址或 `preview_open` 展示工作区图片/文件；关闭时明确告知自动路由已关闭；设置开启但自动路由不可用时也会说明（注入内容不写入持久化会话历史）。

预览加载失败时可检测的错误会显示在 iframe 区域内的 Error 页：居中标题 `Error`，下方说明「无法加载该站点，可能是由于浏览器安全策略，域名不存在，路径错误等」，再下面以等宽字体显示能拿到的报错原因，例如路由返回的 `未找到预览文件…`、`HTTP 404`、请求超时或目标解析错误。绑定路由和同源目标在导航前会用 `HEAD` 预检状态；路由错误响应的 `x-lapis-preview-error` 头携带原因文本，跨域 URL 用 `no-cors` 请求检测网络层失败，加载超时也会显示 Error 页。之后重新导航或在任务栏点击其他条目会清除错误页；焦点在当前条目上会重试。

模型工具：

| 工具 | 说明 |
| --- | --- |
| `preview_bind(route, directory)` | 把一个应用内的 URL 前缀绑定到已存在的工作区目录并持久化（按工作区保存在 `localStorage`，键为 `lapis-doit_preview_v1:<workspaceId>`）；返回预览 URL 并设为最近目标。`route` 例如 `'/__preview/app/'`，`directory` 例如 `'/workspace/dist'` 或 `'dist'`。更长的前缀优先；不能绑定应用根或应用自带资源路径；不能覆盖由自动工作区文件路由占用的前缀。 |
| `preview_unbind(route)` | 注销绑定并同步 Service Worker 路由。 |
| `preview_list()` | 列出当前绑定和最近目标。 |
| `preview_open(target?, size?)` | 以浮动小窗打开预览面板并导航到工作区路径、绑定路由或 http(s) URL，等待页面载入；省略 `target` 时使用最近目标或保持当前页面。`size` 可选 `default`（750×550 横屏）、`phone`（390×844 竖屏）、`tablet`（768×1024 竖屏）、`laptop`（1024×768 横屏）、`desktop`（1280×800 横屏），省略时保持当前小窗尺寸；仅传 `size` 可调整当前小窗比例。 |
| `preview_eval(code)` | 在当前 iframe 中执行异步函数体或表达式（支持顶层 `await` 和 `console.log` 捕获）；在页面内容里运行，可用 `return` 返回 JSON 可序列化结果。该工具需要工具审批。 |
| `preview_screenshot(selector?, path?)` | 截取当前绑定 HTML 页面（或 CSS 选择器指定的元素）为 PNG，并把图片作为工具结果返回模型和工具卡片。可选 `path`（例如 `screenshots/home.png` 或 `/workspace/screenshots/home.png`）会把 PNG 字节写入工作区虚拟文件系统，自动创建父目录并覆盖同名文件；省略时只返回图片。外部 URL、非 HTML 文件、无效保存路径或尚未打开页面时会报错。 |

`preview_eval` 和 `preview_screenshot` 只支持由 `preview_bind` 托管且注入了 bridge 的页面，并要求该页面已打开；`preview_screenshot` 没有 `target` 参数，已有当前页面时不会切换它。截屏在浏览器里用 html-to-image 克隆当前 DOM 经 SVG foreignObject 和 Canvas 生成 PNG，优先使用随插件提供的 `vendor/html-to-image.min.js`（html-to-image 1.11.13，MIT，许可证见同目录），加载失败时回退到 esm.sh/jsDelivr CDN。预览 iframe 与主应用同源，没有隔离应用存储；只应预览可信内容。

### 提供商、执行环境和会话

`api.agent.forkSession(id)` 复制指定会话的完整消息记录并切换到新分支，沿用同一个工作区，不重新执行工具。

- `api.registerProvider(id, adapter)`：适配器提供 `label`、`streamChat({ settings, messages, signal, tools, systemPrompt, headers, extraBody, onThinking, onDelta })`，可选 `defaultModalities`、`fetchModels({ baseUrl, apiKey })` 和 `fetchModelInfo({ baseUrl, apiKey })`。`fetchModels` 返回模型 ID 数组；`fetchModelInfo` 返回 `{ models, contexts, modalities }`，其中 `contexts` 是模型 ID 到上下文窗口 token 数的映射，`modalities` 是模型 ID 到 `{ input: string[], output: string[] }` 的映射（可由 `js/core/messages.js` 的 `inferModalitiesFromEntry` 解析，未知时省略），基础界面会保存到 `settings.modelContextWindows` 与 `settings.modelModalities`；预设配置 `settings.modelModalities[modelId]` 也支持数组简写如 `["text", "image"]`。流式回调参数为 `(增量, 累积内容)`，最终返回 `{ content, thinking, tool_calls, images?, usage? }`。参考 [模型传输层](../plugins/model-client.js) 与内置 `provider-openai`、`provider-anthropic`、`provider-gemini`。通过 `api.provider(id)`、`api.providers()` 查询。
- **多模态消息与思考持久化**：共享纯函数工具见 [`js/core/messages.js`](../js/core/messages.js)。纯文本用户消息保持 `content: string`；含附件时使用标准 `ContentPart[]`（支持 `{ type: 'text', text }`、`{ type: 'image', mediaType, data?, url?, name?, size? }`、`{ type: 'audio', mediaType, format, data?, url?, name?, size? }`、`{ type: 'video', mediaType, data?, url?, name?, size? }`、`{ type: 'file', mediaType, name, data?, url?, size? }`），导入兼容 OpenAI `image_url` / `input_audio` / `file` 与 Anthropic `image` / `document`。助手消息可选保存 `thinking`（字符串）与 `thinkingDurationMs`（非负毫秒数）；模型输出图片时保存为 `assistant.content` 中的 `image` 块；只有 `thinking` 而正文为空时也会保留记录。OpenAI 兼容请求会把助手的 `thinking` 作为 `reasoning_content` 回传（DeepSeek 思考模式的工具调用要求这样做，也能保留前缀缓存）；Anthropic/Gemini 仍不发送历史 thinking。`context-manager` 的估算包含 `thinking`，并按媒体块估算 token 而不对 base64 字符串计数。
- `api.registerRuntime(id, runtime)` 注册执行环境；`api.runtime(id)` 按 ID 查询，`api.runtimes()` 返回 `[id, runtime]` 条目迭代器。`api.runtime()` 获取当前环境，依赖最终选择的插件应在 `afterMount` 或之后调用。面板显式选择优先；否则宿主优先选用最后启用的运行时，再回退到保存的选择、配置默认值或第一个可用环境。
- 内置运行时提供 `label`、`language`、`example`、`instructions`、`run(code, { signal })` 和共享工作区接口 `readFile(path)`、`writeFile(path, content)`、`readBytes(path)`、`writeBytes(path, bytes)`、`fileSize(path)`、`listFiles(dir)`、`listDirectory(path)`、`createDirectory(path)`、`deleteDirectory(path)`、`deleteFile(path)`、`sync()`。`js-sandbox` 的 `run_js` 额外注入与浏览器 Fetch API 一致的 `fetch(url, init?)`（返回标准 `Response`，支持请求方法、请求头、请求体、重定向、凭据与中止信号，并经过工作区网络策略和代理）、异步 `require(path)`，可从 `/workspace` 加载 CommonJS 风格模块（`module.exports` / `exports`），并支持模块内相对 require；还可直接使用 `JSZip` 类（或 `await require('jszip')`），以及 `serviceWorker` 对象：`supported`、`ready()` 和 `await register(name, { prefix, fetch, priority? })`。沙盒路由的 `fetch(request, context)` 在处理请求时运行于同一 Worker，可返回 `Response`、`{ status, headers, body }` 或 `null`；`register` 返回异步注销函数，脚本正常结束后已注册路由会使 Worker 保持存活，直到路由全部注销或插件停用。路径限制在 `/workspace` 内。遵循该接口的外部运行时（例如 Alpine）应在命令前复制工作区，在返回结果前同步普通文件和目录的变化；发现并发文件修改时应报告冲突。
- `run` 返回 `{ stdout, stderr, exitCode }`。`workspace-tools` 按 `language === 'shell'` 选择 `bash`，其他情况使用 `run_js`。其他语言应配套注册对应工具。
- `api.store`：工作区底层持久化存储，提供 `readFile`、`writeFile`、`deleteFile`、`listAllFiles`、`exportAllEntries`。
- `api.agent`：`sessions()`、`history(id?)` 查询会话；`importSessions([messages, ...])` 批量新建会话并返回 ID 数组，不切换会话；`newSession()`、`selectSession(id)`、`renameSession(id, name)`、`deleteSession(id)`、`clear()`、`replaceHistory(messages)` 管理会话；`submit(input, view)`（`input` 可为 `string`、`{ text?, parts? }` 或 `ContentPart[]`，提交前依次经过 `registerUserMessageTransformer` 转换）、`retryLast(view)`（定位最后一条 `user` 消息，截断其后的 `assistant`/`tool` 记录并保留 `local_tool`，不重复插入用户消息后重新执行模型循环）、`stop()` 控制生成。基础界面的插件命令已在 `agent.task()` 中执行，不能再嵌套调用会获取任务锁的操作；会话切换可由独立按钮触发。自定义视图可参考 [基础界面](../plugins/base-ui/index.js) 的 `agent.submit` 调用。
- 启用 `context-manager` 后，`api.service('context-manager/v1')` 提供 `prepare(messages, { settings, systemPrompt, tools })`、`compact(messages, options)` 和 `estimate(messages)`。Agent 每次请求模型前调用 `prepare`，返回 `{ messages, compacted }` 以自动压缩较早上下文；`/compact` 通过 `api.agent.replaceHistory()` 写回摘要，`/continue` 通过 `context.view` 继续生成。`settings.contextWindow` 为 `0` 或未设置时，优先使用 `settings.modelContextWindows[settings.model]` 的 95%，取不到时回退到默认窗口。
- `api.settings()` 读取有效设置，`api.updateSettings(patch)` 浅合并并保存本地覆盖，`api.resetSettings()` 清除本地覆盖。插件自己的选项优先放在 `api.options`。不要将完整设置对象写入日志或工具返回值。

## 5. 发布前自测

先在本地通过清单地址加载，验证命令、服务和 UI；停用后确认命令和监听器消失，刷新再启用，检查没有重复注册。依赖插件还应验证缺失依赖、循环依赖与停用顺序。正式加入内置目录时更新 `catalog.json`；要默认启用再改 `configs/*.json`。宿主实现见 [`js/core/host.js`](../js/core/host.js)，来源解析见 [`js/core/sources.js`](../js/core/sources.js)。
