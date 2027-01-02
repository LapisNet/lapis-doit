# Lapis DoIt

A browser-native coding agent built with HTML, CSS, and ES modules. It requires no build step. The core handles startup, configuration, plugin lifecycle, sessions, and the agent loop; plugins provide the UI, runtimes, model protocols, and tools.

## Getting started

Run the startup script or a static server from the project root:

```sh
sh start.sh
# or
python -m http.server 8080
```

Open <http://localhost:8080>. You can also deploy directly to a static host such as GitHub Pages. `npm start` serves the app the same way, and `npm test` runs every smoke test script under `tests/` in sequence. In **Settings**, choose a model provider, API URL, and model. The model endpoint and remote MCP services must allow browser CORS requests. The **Configuration & Plugins** panel and slash commands use the same loader.

The default configuration force-loads `base-ui` through `requiredPlugins`; a config can declare other required plugins with the same field. The default configuration enables the `neolapis-ui` theme. To switch themes, enable `claudecode-like-ui` and disable `neolapis-ui` in **Configuration & Plugins**. When both themes are enabled, NeoLapis takes precedence. When neither is enabled, the base UI is used.

**First-visit notice:** The default-enabled `notice` plugin shows a one-time dialog on the first visit with safety notes, current limitations and workarounds, a short plugin overview, and project/community information. The **Don't show again** checkbox is unchecked by default; clicking the button or pressing Esc remembers the choice only when it is checked, while leaving it unchecked shows the dialog again on the next visit. Remove `lapis-doit_notice_seen_v1` from `localStorage` to see it again.

The topbar's plugin buttons (Files, Preview, Terminal, and future header buttons) sit in a horizontal tool group. By default it shows only one button in the middle; when there are three or fewer buttons in total, the arrows are hidden and all buttons are shown normally. Above three buttons, an icon-only arrow appears on each side to move one item left or right. **Settings → Topbar tools** lets you customize the maximum number of buttons shown at once (default 1, range 1–20) and the button-count threshold for showing the arrows (default 3, range 0–100). Once the threshold is exceeded, the group shrinks and scrolls by the configured visible count instead of crowding the rest of the topbar.

Useful commands:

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
!await fs.writeFile('hello.txt', 'Hello'); console.log(await fs.readFile('hello.txt'))
```

## Features

- **JavaScript runtime:** Each execution runs in a separate Worker. It supports top-level `await`, `console.log`, `fs.readFile/writeFile/listFiles/deleteFile`, `require()`, and `env`. Use `await require('./helper.js')` to load CommonJS modules from `/workspace`. Text files in `/workspace` are supported. Runs can be interrupted and have a 10-second time limit. `fetch(url, init?)` matches the browser Fetch API: it supports `method`, `headers`, `body`, `redirect`, `credentials`, and `signal`, returns a standard `Response` (with `status`, `ok`, `headers`, `await text()`, `await json()`, `await arrayBuffer()`, etc.), and obeys workspace network policy and proxy settings. The default per-file write limit is 2 MiB; change it in **Settings → Workspace** or with `workspace.env.maxTextFileBytes` in a config.
- **Web access and downloads:** The model can use network tools without writing JavaScript. `cat_url` makes a simple credential-free GET request without following redirects and returns text. `web_fetch` supports custom method, request headers, and request body, and returns response text (up to 16000 characters; credentials omitted, redirects rejected). `download_url` supports the same optional method/headers/body and saves response bytes to a workspace path (redirects followed; non-2xx responses fail). All three require tool approval as configured, obey browser CORS, workspace network policy, and the optional proxy, and share workspace network settings with sandbox `fetch(url, init?)`. The origin allowlist is disabled by default. Enable it in **Settings → Workspace Network** or set `workspace.network.enabled: true`; when enabled, only listed origins are allowed. The same section accepts an optional proxy URL template such as `https://proxy.cors.dev/{url}`: `{url}` expands to the raw target URL (for path-style proxies), and `{urlEncoded}` expands to the `encodeURIComponent`-encoded target URL (for `?url=` query-style proxies). The template must contain `{url}` or `{urlEncoded}`; the allowlist still checks the original target origin. Model API calls always use native direct connections and bypass both the workspace proxy and HTTP request interceptors; the web network tools and sandbox `fetch` enable `allowProxy` and therefore go through the workspace proxy and HTTP request interceptors; JSZip loads directly; whether MCP uses the proxy is configured per server (off by default).
- **Optional terminal:** Enable `terminal`, then click **Terminal** in the top bar or run `/terminal`. It fills the chat area by default; switch to a floating window from its title bar or **Settings → Sandbox Terminal**, then drag it by the title bar. The mode is saved automatically. Both the docked and window terminal follow the current UI theme and custom CSS (colors use `--terminal-bg`, `--terminal-fg`, and related variables); the separate simulated black terminal option is gone. Enter commands at the JavaScript `›` prompt without `!`. xterm.js loads on first use; a plain-text terminal is used if its CDN is unavailable. Press Enter to run, Shift+Enter for a newline, Up/Down to browse history, and Ctrl+L to clear. Stop a running command with the **Stop** button or Ctrl+C. Output and history stay in the terminal instance and are not added to chat or model context. This is a command-by-command panel, not an interactive TTY.
- **Workspace file manager:** The `environment-files` plugin is enabled by default. Click **Files** in the top bar to browse the workspace. Navigate with the path bar, breadcrumbs, or `..`. Files can be previewed, edited, saved, and downloaded; the item menu supports compress, rename, move, copy, and delete. Text and common image formats have built-in previews. Unknown formats are downloaded. Deletion and overwriting existing files require confirmation.
- **Remote MCP:** With the optional `mcp` plugin enabled, **Settings → Remote MCP Servers** accepts multiple Streamable HTTP MCP servers (CORS required). Each server has stacked fields for its name, endpoint URL, and custom headers (one `Name: value` per line, such as `Authorization` or `X-API-Key`), plus a **Use workspace proxy** checkbox (off by default, applies only to that server); the name prefixes its tools as `mcp__<server>__<tool>`, blank names are derived from the URL, and duplicates get a suffix. Saving connects them together, `/mcp` lists each server and its tools, and one failed server does not block the others. The old single `mcpUrl` / `mcpToken` settings remain supported.
- **Local directory sync:** Load `local-files` to import or export files from Settings, or use `/import` and `/export`. When directory read/write and OPFS are supported, **Choose sync directory** remembers a permitted directory per workspace and checks for new or changed files about every 2.5 seconds (up to 2 MiB; `.git` and `node_modules` are skipped). On first connection, files that exist only in the workspace are not written to the local directory. Resolve conflicts and one-sided deletions manually. Stop syncing to forget the directory. The app displays the workspace ID, `/workspace`, and the local directory name supplied by the browser; standard browsers do not expose its absolute path.
- **Persistence and sessions:** Workspace files use OPFS when available. Chat history and tool cards use IndexedDB. The `default` workspace reuses the legacy workspace directory; other workspace IDs keep separate files and histories. Create a session with **New Session** or `/new`. Use the Fork icon beside a session to copy its full history into a new branch. **Manage Sessions** or `/sessions` lets you switch, rename, delete, import, and export sessions. A single JSON export is the raw `messages` array; the combined export is JSONL, with one array per line. Importing one or more files creates sessions and keeps the current session. `/clear` clears only the current session. Sessions in a workspace share files but have separate model contexts.
- **Tool call limit:** Set the maximum number of tool calls per user message in Settings or with `settings.maxToolCalls`. Calls in a batch are counted individually, including rejected calls. The default `0` means unlimited. Use the Stop button to interrupt generation.
- **Tool permissions:** Choose **Allow by default** or **Ask for approval** beside the model selector or in Settings. Approval mode asks before file writes, appends and inserts, directory creation and deletion, file edits, `run_js`/`bash`, `cat_url`, `web_fetch`, `download_url`, and MCP tools. Configure it with `settings.permissionMode: "allow" | "ask"`.
- **Context management:** The enabled-by-default `context-manager` estimates tokens before each request and compresses older messages as the context window fills. Multimodal attachments are estimated by modality rather than counting base64 directly; summaries preserve readable labels such as `[Image: name]`. The status bar shows estimated usage and the context limit. Set the limit in **Settings → Context Management** or with `settings.contextWindow`. Leave it blank or set `0` to use 95% of the detected model limit, or an estimated 16,000 tokens when unavailable. You can also set a value of at least 1,024 tokens. The app reads context length and input modalities from model-list responses when available and saves them with settings. Use `/compact` to compress the current history or `/continue` to continue an unfinished response.
- **Multimodal input and output:** Add images, audio, video, PDFs, and common text/code files with the 📎 button, clipboard paste (Ctrl+V), or drag and drop. Text and code files are sent inline and can also be read by text-only models. The limit is 15 MiB per attachment and 25 MiB per message. Messages may contain attachments without text. Click an image in a message or preview strip to enlarge it in the built-in lightbox or download it; generated images are rendered inline. The toolbar badge reflects the selected model's supported input modalities; hover to see `Input: [...]`. In **Settings → Model API → Current Model Input Modalities**, inspect and configure `text`, `image`, `audio`, `video`, and `file` per model. The interface indicates whether each value was detected, manually overridden, or taken from protocol defaults. Sending a binary attachment whose modality is disabled for the selected model is blocked with a notice.
- **Thinking display:** For models that support reasoning, including local models that return `<think>...</think>` in the response body, a collapsible live preview appears while streaming. It collapses into a duration and word-count summary when the answer starts or generation ends, while respecting manual expand/collapse choices. Thinking text and duration persist in IndexedDB with the session and return collapsed after reload or session switching. OpenAI-compatible requests replay stored thinking as `reasoning_content` to preserve the reasoning chain and prefix cache hits, and the context estimate includes those tokens.
- **Gemini protocol:** The default config enables `provider-gemini`. Select Gemini (`https://generativelanguage.googleapis.com/v1beta`) under **Settings → Provider Presets** to use its native multimodal (image, audio, video, and PDF) and thinking support.
- **Markdown and chat controls:** Assistant messages render code blocks with language labels and copy buttons, H1–H4 headings, lists, quotes, rules, GFM tables, Markdown images `![alt](URL)`, italics, and strikethrough. Plugins can register synchronous Markdown extensions (for example math rendering) with `base-ui/v1.registerMarkdownExtension()`. Message headers have a **Copy** button. The latest response and error notices provide **Retry** without duplicating the user message. Streaming follows the bottom of the page only when the scroll position is already near the bottom. Streamed renders are coalesced every 20ms by default; adjust **Settings → Stream render interval** (0 refreshes every chunk immediately; range 0–5000ms).
- **Ask the user:** The enabled-by-default `ask-user` plugin gives the model an `ask_user` tool. It can show free-text, single-choice, and multiple-choice forms (`options` and `multiple: true`), and can ask several questions at once with `questions[]`. Answers are returned to the model as the tool result.
- **Frontend preview:** The enabled-by-default `frontend-preview` plugin adds a **Preview** topbar button and `/preview [path or URL]`. It opens as a chat-area tab or a draggable small window; in window mode a size selector beside the tab button offers a more compact default floating window plus common device content sizes: at 100% the default outer frame is 480px wide and 384px high (80% of its width), with the iframe taking all remaining space below the title bar, address bar, and bottom history bar; phone 390×844, tablet 768×1024, laptop 1024×768, and desktop 1280×800 specify the previewed content (iframe viewport) size, with the chrome added around it. Beside the size selector is a **Fit window** (`完整显示`) option, on by default: when enabled, the content is scaled down proportionally (for every size preset, if needed below 70%) so the whole floating window fits completely inside the current viewport, and the percentage readout shows the actual ratio. The window keeps a minimum usable width of 320px with the iframe centered at its original aspect ratio. With the option unchecked, use the slider, −/+ step buttons, or clickable percentage readout to scale the previewed content manually from 70% to 120% (default 100%, step 5%; the readout follows the slider while dragging and the resize applies only when released); clicking the percentage resets it to 100%. For device presets, content width and height are the selected preset multiplied by the actual ratio; the default window scales its 100% content viewport proportionally. The interface text and page font sizes stay unchanged. When manually zoomed in beyond the viewport, drag the title bar or bottom history bar to pan; if both are out of view when released, the window snaps to the nearer end. The manual zoom is saved as `previewWindowZoom` and the fit option as `previewWindowFit`; both apply only to the floating window, and the docked tab hides them and keeps its full layout. The address bar accepts workspace paths, bound preview routes, or http(s) URLs. Route serving requires a Service Worker (HTTPS or localhost). A URL history taskbar sits at the bottom of both the tab-mode panel and the floating window: entries show their URL with a fade-out overflow, are separated by thin lines, switch to that URL on click, and have an × to remove them (removing the active entry switches to a neighbor). Entries never overflow the bar and there is no horizontal scrollbar: they shrink equally when there are many entries or the panel narrows, and the oldest entry is automatically dropped and saved once the entry width is five character widths or less. This applies in both tab and window modes. A detail line below shows the active entry's full title (when available) and URL; **Settings → Frontend preview** can hide the history bar. The model can bind URL prefixes to workspace directories with `preview_bind` / `preview_unbind`, open a page with `preview_open`, run scripts inside its iframe with `preview_eval`, and capture a screenshot with `preview_screenshot` that is returned as an image. `preview_screenshot` also accepts an optional `path` (for example `screenshots/home.png`) to save the PNG into the workspace virtual file system, creating parent directories automatically. Detected load failures show an in-area **Error** page with a centered title, explanation, and the error reason when available. The preview page is same-origin with the app and can access local storage, so only preview trusted content.

If `run_js` times out during startup, check that `plugins/js-sandbox/runner.html` and `runner.js` are deployed. A custom CSP must allow the parent page to embed the same-origin runner; the runner itself needs Blob Workers and JavaScript evaluation. When the parent page uses COEP, `runner.html` needs matching COEP headers.

### ZIP tools

The default `environment-files` plugin loads JSZip 3.10.1 on demand. Both tools follow the workspace approval mode and require a new destination under `/workspace`.

| Tool | Example arguments | Result |
| --- | --- | --- |
| `zip_files` | `{"source":"docs","destination":"docs.zip"}` | Archives one file or a directory's contents, including binary files and empty directories. |
| `unzip_files` | `{"source":"docs.zip","destination":"restored"}` | Extracts the archive into a new directory. |

Paths can be relative to `/workspace` or absolute within it. Archives are limited to 5,000 entries and 64 MiB of uncompressed data. Extraction accepts ZIP files up to 72 MiB. The eight file actions appear in two rows of four SVG buttons.

## Configurations and sources

[`catalog.json`](catalog.json) indexes built-in configs and plugins. Load either by catalog ID, manifest URL, directory URL, or GitHub repository as `owner/repo[@ref]`. Directory URLs end in `/`; manifests named `plugin.json` or `config.json` are located in the repository or directory. GitHub uses `HEAD` when no ref is specified. Relative paths in configs resolve from the config URL; plugin assets resolve from the plugin manifest URL.

GitHub file mirrors can be configured in the UI as `https://mirror.example/{url}`, where `{url}` is the original file URL. The mirror must allow browser CORS requests. GitHub Raw's `text/plain` response can load a single-file entry point. Plugins with relative imports or separate CSS need a mirror or static host that preserves relative paths and returns suitable MIME types. Plugin JavaScript shares the page's permissions, and declared capabilities are shown before loading. Pin repositories to a commit when possible.

### Custom team Git services

Under **Configuration & Plugins → Advanced Settings**, save a Git source alias (for example, `team`) and a **raw file URL template**. Replace the domain with your team's Git server:

| Service | Template example |
| --- | --- |
| GitLab | `https://git.example/{repo}/-/raw/{ref}/{file}` |
| Gitea / Forgejo (branch) | `https://git.example/{repo}/raw/branch/{ref}/{file}` |

`{repo}` supports paths such as `group/subgroup/repo`. `{ref}` is a branch, tag, or commit, depending on the service route. The app fills `{file}` with `plugin.json` or `config.json`. Put the manifest at the repository root. Specify a ref explicitly if the raw route does not accept `HEAD`.

```text
/plugin load team:tools/my-plugin@main
/config load team:tools/lapis-doit-config@main
```

The source field in the panel accepts the same syntax. Git source settings are stored in the current browser. Raw files must be readable without login credentials and allow CORS from the app's origin. If authentication is required, publish a static copy on your team network. The JavaScript MIME requirements above also apply.

### Configuration example

```json
{
  "apiVersion": 1,
  "plugins": ["neolapis-ui", "js-sandbox", "workspace-tools", "web-fetch", "provider-openai", { "source": "./my-plugin/plugin.json", "options": { "label": "Tools" } }],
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

Local settings override config settings, which override app defaults. `providers` lists provider presets available in Settings; API keys are entered locally. A config can also include an optional `requiredPlugins` array in the same format as `plugins`. Those plugins load before regular plugins, ignore saved disabled state, and cannot be disabled from the plugin panel or `/plugin unload`. Without `requiredPlugins`, no plugin is force-loaded; `dependencies` still load normally from plugin manifests. Omit `layout` to use the UI plugin's default layout. To keep the base interactions, start from [`template.html`](plugins/base-ui/template.html) and retain the required element IDs, including `transcript`, `composer-form`, and `prompt-input`. The legacy `layout.view: "classic"` is still supported. Configs that reference an old template path should use `plugins/base-ui/template.html`. When `layout.view` is omitted, a plugin can mount its own behavior.

If a new config fails to prepare, the current config stays active. `/plugin load` and `/plugin unload` update the enabled plugin list in the current config. Switching configs uses the plugin list from the new config.

Use `#lapis-doit-manager` in `layout.styles` or plugin CSS to style the **Configuration & Plugins** button. Add `<span data-slot="manager" data-button-class="my-button"></span>` to a template to choose its location and CSS class. If no location is specified, the button appears at the page edge.

The panel lists built-in and added external plugins. Plugin toggles, additions, and runtime selection are staged until **Apply and Close**, closing the panel, or pressing Esc. **Discard Changes** drops the draft. If applying fails, the current runtime and draft remain available. Disabled plugins can be re-enabled from the list. `/plugin load` and `/plugin unload` apply immediately.

Newly enabled runtimes become the current runtime by default. When two runtimes are enabled, choose between them with the panel's **Runtime** menu; the selection persists after reload. Style the panel with `#lapis-doit-dialog`, `.lapis-doit-plugin-row`, `.lapis-doit-plugin-switch`, or CSS variables such as `--manager-bg`, `--manager-text`, and `--manager-accent`. Mirror settings and restoring the default config are under **Advanced Settings**.

## Repository sync and community

- **Repository sync:** [code.lapis-net.top/neolapis/lapis-doit](https://code.lapis-net.top/neolapis/lapis-doit) and [GitHub](https://github.com/LapisNet/lapis-doit) are kept in sync by a bidirectional sync script; future changes on code. are also synced to GitHub, so both repositories' `main` branches stay aligned.
- **Releases:** Alpha, Beta, and Stable versions are available in both repositories; GitHub Releases lists releases published on GitHub.
- [PRs](https://github.com/LapisNet/lapis-doit/pulls) and [issues](https://github.com/LapisNet/lapis-doit/issues) remain welcome, and developers are encouraged to join LapisNet and help improve Lapis DoIt. Developer QQ group: 822693016.

## Writing plugins

See the [plugin development guide](docs/plugins.md) for public APIs, dependencies, lifecycle, and examples. Project structure and collaboration conventions are in [AGENT.md](AGENT.md).

Publish a browser-accessible `plugin.json` and native JavaScript module:

```json
{ "id": "hello", "version": "1.0.0", "apiVersion": 1, "entry": "./index.js", "dependencies": [], "capabilities": ["ui"] }
```

```js
export async function activate(api) {
  api.registerCommand('/hello', 'Example command', () => 'Hello from Lapis DoIt');
  await api.addTemplate({
    selector: '#composer-form', position: 'before',
    html: '<button type="button" id="hello-button">Hello</button>',
  });
  api.afterMount((root) => {
    root.querySelector('#hello-button')?.addEventListener('click', () => {
      api.notify('note', 'Hello from a plugin');
    }, { signal: api.signal });
  });
}
```

Templates use `html` or `path`, positioned by `selector` or a slot such as `header`, `composer`, or `settings`, with optional `append`, `prepend`, `before`, or `after`. Load styles with `await api.addStyle(path)`. Registration points include `registerCommand`, `registerTool` / `registerToolSource`, `registerPromptInjector`, `registerProvider`, `registerRuntime`, `registerService`, and `registerView`. Prompt injectors can add user or system prompt text when a user submits or retries. See the built-in implementations in [`plugins/`](plugins/).

To handle same-origin URLs (for example a workspace frontend preview), register routes with `api.serviceWorker.register(name, { prefix, fetch })` and `await api.serviceWorker.ready()` before opening controlled resources. The API requires HTTPS or localhost; see the [plugin development guide](docs/plugins.md) for the full contract and example.

Use `api.on` to subscribe to events such as `mounted`, `settings`, `turn:start`, `message`, `tool:result`, and `turn:end`. When switching configs, the host destroys old plugin instances and aborts `api.signal`. Release extra resources with `api.cleanup(fn)` or a returned cleanup function. Put registration logic in `activate`.

## Verification

`python tests/browser_smoke.py` runs browser end-to-end checks with Playwright and Edge. Model and GitHub mirror responses are local mocks. Set `LAPIS_DOIT_BROWSER_CHANNEL` to choose a browser channel (an empty value uses Playwright Chromium). Set `LAPIS_DOIT_TEST_XTERM=1` to use the real xterm.js CDN.

`python tests/mcp_smoke.py` uses local mock MCP endpoints to verify multi-server settings, simultaneous connections, tool registration, `/mcp` output, reconnection after reload, and server removal; `node tests/mcp_plugin_smoke.mjs` covers MCP plugin connections, call routing, failure isolation, and config validation.

`python tests/service_worker_smoke.py` checks the shared Service Worker route API on its own: first registration, responses and errors, iframe subresources, route removal, and re-registration after reload.

`python tests/frontend_preview_smoke.py` drives the frontend preview plugin with local mock model responses: binding a route by tool call, opening the page, evaluating a script, capturing a screenshot that is returned as an image, saving PNG bytes to the workspace virtual file system with `path`, switching tab/window modes, floating-window size presets, proportional zoom, and **Fit window** (default auto-fit into the viewport with the iframe aspect ratio intact for every preset, default 480×384 outer frame at 100% (height 80% of width), device presets keeping their aspect ratios, minimum window width with the content centered, then manual zoom from 70% to 120% with slider-release behavior after disabling fit, floating-only application, history bar at the bottom in the floating window, and restore after reload), entering a workspace path, fading taskbar entries with line separators and a detail line, switching/closing them, the hide-history setting, restoring after reload, the Error page and reason on load failures, and unbinding the route.

`python tests/frontend_preview_history_smoke.py` checks that the URL history taskbar shrinks entries equally without overflowing in docked mode, the floating window, and different window sizes, and that it drops the oldest entries once their width reaches five character widths or less and persists the result.

`python tests/frontend_preview_auto_route_smoke.py` checks the automatic workspace file route: its default and custom prefixes, restoration after reload, removal when disabled, and the conflict with a manual binding.

`python tests/js_sandbox_features_smoke.py` checks JSZip and registering, invoking, and unregistering a sandbox-backed Service Worker route inside `run_js`.

`python tests/workspace_tools_smoke.py` checks `read_file` line ranges, `list_files` type/size/line-count metadata, `glob`, `grep`, line-based `edit_file`, and `replace_file` for all or a selected occurrence.

`python tests/user_message_transformers_smoke.py` checks user message transformer ordering, handled return shapes, retained extra fields, and that retries do not run the transformers again.

`python tests/notice_smoke.py` checks the first-visit notice: default visibility, content and links, the remembered dismissed state, and its behavior on subsequent visits.

`python tests/required_plugins_smoke.py` checks config-defined `requiredPlugins`: forced loading, locking `base-ui` in the default config, disabled-state cleanup, no implicit force-loading without a declaration, and validation.

`python tests/stream_buffering_smoke.py` checks configurable streaming render coalescing and immediate end-of-turn flushing, auto-following the bottom, and that a partially streamed heading cannot freeze the page.

`python tests/terminal_theme_smoke.py` checks that the terminal follows the UI theme in both docked and window modes and that custom CSS overrides the floating terminal.
