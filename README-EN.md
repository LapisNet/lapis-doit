# Lapis DoIt

A browser-native coding agent built with HTML, CSS, and ES modules. It requires no build step. The core handles startup, configuration, plugin lifecycle, sessions, and the agent loop; plugins provide the UI, runtimes, model protocols, and tools.

## Naming note

The project was originally named PortaAgent and later renamed Lapis DoIt. UI element IDs and style classes now consistently use `#lapis-doit-*` (such as `#lapis-doit-manager` and `#lapis-doit-dialog`) and `.lapis-doit-*`. To avoid breaking existing local data, some historical `porta` / `portacode` names remain in code and documentation: local storage keys (`portacode_*`), compatibility environment variables (`PORTACODE_*`), the `portaboxUrl` config field, the `js-sandbox` `porta-run` message and `portacode-workspace/` source URL, and legacy compatibility names in tests. These are only internal identifiers or compatibility items and do not represent the current project name.The PortaBox plugin has been removed from the project, and the repository no longer includes it or its preset; `portabox` / `portaboxUrl` remain only as legacy config residue.

## Getting started

Run the startup script or a static server from the project root:

```sh
sh start.sh
# or
python -m http.server 8080
```

Open <http://localhost:8080>. You can also deploy directly to a static host such as GitHub Pages. In **Settings**, choose a model provider, API URL, and model. The model endpoint and remote MCP services must allow browser CORS requests. The **Configuration & Plugins** panel and slash commands use the same loader.

The `base-ui` plugin is always loaded. The default configuration enables the `neolapis-ui` theme. To switch themes, enable `claudecode-like-ui` and disable `neolapis-ui` in **Configuration & Plugins**. When both themes are enabled, NeoLapis takes precedence. When neither is enabled, the base UI is used.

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

- **JavaScript runtime:** Each execution runs in a separate Worker. It supports top-level `await`, `console.log`, `fs.readFile/writeFile/listFiles/deleteFile`, `require()`, and `env`. Use `await require('./helper.js')` to load CommonJS modules from `/workspace`. Text files in `/workspace` are supported. Runs can be interrupted and have a 10-second time limit. `fetch(url)` returns `{ ok, status, text, truncated }`. The default per-file write limit is 2 MiB; change it in **Settings → Workspace** or with `workspace.env.maxTextFileBytes` in a config.
- **Web access:** The model can use `web_fetch` to read HTTP(S) text without writing JavaScript. `web_fetch` and sandbox `fetch(url)` share workspace network settings. Both make credential-free GET requests, do not follow redirects, and obey browser CORS. The origin allowlist is disabled by default. Enable it in **Settings → Workspace Network** or set `workspace.network.enabled: true`; when enabled, only listed origins are allowed.
- **Alpine runtime (external, optional):** The PortaBox plugin has been removed from this project; the repository no longer bundles the plugin or its `local/portabox/` preset, and no Alpine runtime is built in. If you load an external runtime that requires cross-origin isolation, a static host can set `COOP: same-origin` and `COEP: credentialless` and send `Cross-Origin-Resource-Policy: cross-origin` for `plugins/js-sandbox/runner.html` so isolated pages can keep using the JavaScript runtime. The default JavaScript runtime does not require cross-origin isolation. Alpine command syncing and terminal behavior depend on the external plugin.
- **Shared workspace:** JavaScript and an external Alpine runtime share persistent text files. If the external runtime follows the shared interface, each command gets its own Wasm instance, copies current files into `/workspace`, and syncs newly created, modified, and deleted ordinary files back before returning. Other sandbox state does not persist between commands.
- **Optional terminal:** Enable `terminal`, then click **Terminal** in the top bar or run `/terminal`. It fills the chat area by default; switch to a floating window from its title bar or **Settings → Sandbox Terminal**, then drag it by the title bar. The mode is saved automatically. Enter commands at the external Alpine `$` or JavaScript `›` prompt without `!`. xterm.js loads on first use; a plain-text terminal is used if its CDN is unavailable. Press Enter to run, Shift+Enter for a newline, Up/Down to browse history, and Ctrl+L to clear. Stop a running command with the **Stop** button or Ctrl+C. Output and history stay in the terminal instance and are not added to chat or model context. This is a command-by-command panel, not an interactive TTY.
- **Workspace file manager:** The `environment-files` plugin is enabled by default. Click **Files** in the top bar to browse the workspace. Navigate with the path bar, breadcrumbs, or `..`. Files can be previewed, edited, saved, and downloaded; the item menu supports compress, rename, move, copy, and delete. Text and common image formats have built-in previews. Unknown formats are downloaded. Deletion and overwriting existing files require confirmation.
- **Local directory sync:** Load `local-files` to import or export files from Settings, or use `/import` and `/export`. When directory read/write and OPFS are supported, **Choose sync directory** remembers a permitted directory per workspace and checks for new or changed files about every 2.5 seconds (up to 2 MiB; `.git` and `node_modules` are skipped). On first connection, files that exist only in the workspace are not written to the local directory. Resolve conflicts and one-sided deletions manually. Stop syncing to forget the directory. The app displays the workspace ID, `/workspace`, and the local directory name supplied by the browser; standard browsers do not expose its absolute path.
- **Persistence and sessions:** Workspace files use OPFS when available. Chat history and tool cards use IndexedDB. The `default` workspace reuses legacy files and chat data; other workspace IDs keep separate files and histories. Create a session with **New Session** or `/new`. Use the Fork icon beside a session to copy its full history into a new branch. **Manage Sessions** or `/sessions` lets you switch, rename, delete, import, and export sessions. A single JSON export is the raw `messages` array; the combined export is JSONL, with one array per line. Importing one or more files creates sessions and keeps the current session. `/clear` clears only the current session. Sessions in a workspace share files but have separate model contexts.
- **Tool call limit:** Set the maximum number of tool calls per user message in Settings or with `settings.maxToolCalls`. Calls in a batch are counted individually, including rejected calls. The default `0` means unlimited. Use the Stop button to interrupt generation.
- **Tool permissions:** Choose **Allow by default** or **Ask for approval** beside the model selector or in Settings. Approval mode asks before file writes, appends and inserts, directory creation and deletion, file edits, `run_js`/`bash`, `web_fetch`, and MCP tools. Configure it with `settings.permissionMode: "allow" | "ask"`.
- **Context management:** The enabled-by-default `context-manager` estimates tokens before each request and compresses older messages as the context window fills. Multimodal attachments are estimated by modality rather than counting base64 directly; summaries preserve readable labels such as `[Image: name]`. The status bar shows estimated usage and the context limit. Set the limit in **Settings → Context Management** or with `settings.contextWindow`. Leave it blank or set `0` to use 95% of the detected model limit, or an estimated 16,000 tokens when unavailable. You can also set a value of at least 1,024 tokens. The app reads context length and input modalities from model-list responses when available and saves them with settings. Use `/compact` to compress the current history or `/continue` to continue an unfinished response.
- **Multimodal input and output:** Add images, audio, video, PDFs, and common text/code files with the 📎 button, clipboard paste (Ctrl+V), or drag and drop. Text and code files are sent inline and can also be read by text-only models. The limit is 15 MiB per attachment and 25 MiB per message. Messages may contain attachments without text. Click an image in a message or preview strip to enlarge it in the built-in lightbox or download it; generated images are rendered inline. The toolbar badge reflects the selected model's supported input modalities; hover to see `Input: [...]`. In **Settings → Model API → Current Model Input Modalities**, inspect and configure `text`, `image`, `audio`, `video`, and `file` per model. The interface indicates whether each value was detected, manually overridden, or taken from protocol defaults. Sending a binary attachment whose modality is disabled for the selected model is blocked with a notice.
- **Thinking display:** For models that support reasoning, including local models that return `<think>...</think>` in the response body, a collapsible live preview appears while streaming. It collapses into a duration and word-count summary when the answer starts or generation ends, while respecting manual expand/collapse choices. Thinking text and duration persist in IndexedDB with the session and return collapsed after reload or session switching.
- **Gemini protocol:** The default config enables `provider-gemini`. Select Gemini (`https://generativelanguage.googleapis.com/v1beta`) under **Settings → Provider Presets** to use its native multimodal (image, audio, video, and PDF) and thinking support.
- **Markdown and chat controls:** Assistant messages render code blocks with language labels and copy buttons, H1–H4 headings, lists, quotes, rules, GFM tables, italics, and strikethrough. Message headers have a **Copy** button. The latest response and error notices provide **Retry** without duplicating the user message. Streaming follows the bottom of the page only when the scroll position is already near the bottom.
- **Ask the user:** The enabled-by-default `ask-user` plugin gives the model an `ask_user` tool. It can show free-text, single-choice, and multiple-choice forms (`options` and `multiple: true`), and can ask several questions at once with `questions[]`. Answers are returned to the model as the tool result.

The default project does not include the PortaBox plugin; if you load an external Alpine runtime, see that plugin's own documentation for options such as `moduleUrl` and CDN entry points. If `run_js` times out during startup, check that `plugins/js-sandbox/runner.html` and `runner.js` are deployed. A custom CSP must allow the parent page to embed the same-origin runner; the runner itself needs Blob Workers and JavaScript evaluation. When the parent page uses COEP, `runner.html` needs matching COEP headers.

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

Local settings override config settings, which override app defaults. `providers` lists provider presets available in Settings; API keys are entered locally. Omit `layout` to use the UI plugin's default layout. To keep the base interactions, start from [`template.html`](plugins/base-ui/template.html) and retain the required element IDs, including `transcript`, `composer-form`, and `prompt-input`. The legacy `layout.view: "classic"` is still supported. Configs that reference an old template path should use `plugins/base-ui/template.html`. When `layout.view` is omitted, a plugin can mount its own behavior.

If a new config fails to prepare, the current config stays active. `/plugin load` and `/plugin unload` update the enabled plugin list in the current config. Switching configs uses the plugin list from the new config.

Use `#lapis-doit-manager` in `layout.styles` or plugin CSS to style the **Configuration & Plugins** button. Add `<span data-slot="manager" data-button-class="my-button"></span>` to a template to choose its location and CSS class. If no location is specified, the button appears at the page edge.

The panel lists built-in and added external plugins. Plugin toggles, additions, and runtime selection are staged until **Apply and Close**, closing the panel, or pressing Esc. **Discard Changes** drops the draft. If applying fails, the current runtime and draft remain available. Disabled plugins can be re-enabled from the list. `/plugin load` and `/plugin unload` apply immediately.

Newly enabled runtimes become the current runtime by default. When two runtimes are enabled, choose between them with the panel's **Runtime** menu; the selection persists after reload. Style the panel with `#lapis-doit-dialog`, `.lapis-doit-plugin-row`, `.lapis-doit-plugin-switch`, or CSS variables such as `--manager-bg`, `--manager-text`, and `--manager-accent`. Mirror settings and restoring the default config are under **Advanced Settings**.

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

Use `api.on` to subscribe to events such as `mounted`, `settings`, `turn:start`, `message`, `tool:result`, and `turn:end`. When switching configs, the host destroys old plugin instances and aborts `api.signal`. Release extra resources with `api.cleanup(fn)` or a returned cleanup function. Put registration logic in `activate`.

## Verification

`python tests/browser_smoke.py` runs browser end-to-end checks with Playwright and Edge. Model and GitHub mirror responses are local mocks. Set `LAPIS_DOIT_BROWSER_CHANNEL` to choose a browser channel (an empty value uses Playwright Chromium; the legacy `PORTACODE_BROWSER_CHANNEL` remains supported). Set `LAPIS_DOIT_TEST_ALPINE=1` only to check the CDN/COI path with an external legacy PortaBox plugin loaded (the default project does not include it), or `LAPIS_DOIT_TEST_XTERM=1` to use the real xterm.js CDN. The legacy `PORTACODE_TEST_ALPINE` and `PORTACODE_TEST_XTERM` variables are also supported.
