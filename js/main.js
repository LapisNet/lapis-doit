import { PluginHost } from './core/host.js';
import { gitAlias, gitSourceSpec, gitTemplate, httpUrl, readAsset } from './core/sources.js';

const STATE = 'lapis-doit_host_v1';
const MIRROR = 'lapis-doit_github_mirror';
const GIT_SOURCES = 'lapis-doit_git_sources_v1';
const catalogUrl = new URL('../catalog.json', import.meta.url).href;
const elements = new Map([...document.querySelectorAll('[id^="lapis-doit-"]')].map((el) => [el.getAttribute('id').slice('lapis-doit-'.length), el]));
const byId = (id) => elements.get(id);
const dialog = byId('dialog');
const shell = byId('view');
const result = byId('result');
let catalog, host, active, current, loading;
const pending = new Map();
const addedSources = new Set();
let runtimeChoice;
const manager = {
  open() { if (!dialog.open) dialog.showModal(); },
  mount(root) {
    const button = byId('manager');
    const slot = root.querySelector('[data-slot="manager"]');
    button.className = slot?.dataset.buttonClass || '';
    (slot || document.body).append(button);
  },
  announce(message) { if (message) active?.notify('note', message); },
  commands: [
    { cmd: '/config', desc: '加载配置：/config load <来源>' },
    { cmd: '/plugin', desc: '管理插件：/plugin load <来源> 或 /plugin unload <ID>' },
  ],
  async command(text) {
    const match = /^\/(config|plugin)(?:\s+(load|unload|list|reset)(?:\s+(.+))?)?$/.exec(text.trim());
    if (!match) throw new Error('用法：/config load <来源>；/plugin load <来源>；/plugin unload <ID>');
    const [, kind, action, source] = match;
    if (!action) { manager.open(); return ''; }
    if (kind === 'plugin' && action === 'list') return [...active.records.keys()].join('\n');
    if (kind === 'config' && action === 'reset') return change(defaultState());
    if (!source) throw new Error('请填写来源或插件 ID');
    if (kind === 'config' && action === 'load') {
      const config = Object.hasOwn(host.gitSources, gitSourceSpec.exec(source)?.[1])
        ? host.resolve(source, 'config') : source;
      return change({ ...defaultState(), config });
    }
    if (kind === 'plugin' && action === 'load') {
      const url = host.resolve(source, 'plugin');
      const existing = [...active.records.values()].find((record) => record.url === url);
      if (existing) return `已启用 ${existing.manifest.id}`;
      const manifest = await readAsset(url, host.mirror);
      return change({ ...current, extras: [...new Set([...current.extras, url])], disabled: current.disabled.filter((id) => id !== manifest?.id) }, [url]);
    }
    if (kind === 'plugin' && action === 'unload') {
      if (active.required.has(source)) throw new Error(`${source} 为当前配置的必需插件，不能停用`);
      const record = active.records.get(source);
      if (!record) throw new Error(`没有启用插件：${source}`);
      return change({ ...current, disabled: [...current.disabled, source] });
    }
    throw new Error('不支持的操作');
  },
};

const defaultState = () => ({ config: catalog.defaultConfig, extras: [], disabled: [], approved: current?.approved || [] });

function status(message, error = false) {
  result.textContent = message;
  result.toggleAttribute('data-error', error);
}

function progress(message) {
  const startup = shell.querySelector('.lapis-doit-startup-status');
  if (startup) startup.textContent = message;
  status(message);
}

function updateDraft() {
  const count = pending.size + addedSources.size + Number(runtimeChoice !== undefined);
  byId('discard').hidden = !count;
  byId('apply').textContent = count ? '应用并关闭' : '完成';
  byId('default').disabled = !!count;
  byId('config').querySelector('button').disabled = !!count;
  status(count ? `${count} 项修改将在关闭面板时应用` : '关闭面板时统一应用插件修改');
}

function resetDraft() {
  pending.clear();
  addedSources.clear();
  runtimeChoice = undefined;
  updateDraft();
}

async function finish() {
  if (loading) return;
  if (!pending.size && !addedSources.size && runtimeChoice === undefined) { dialog.close(); return; }
  if (active.agent.busy) { status('请等待当前任务完成，或放弃本次修改', true); return; }
  const disabled = new Set(current.disabled);
  const extras = new Set(current.extras);
  const preferred = [];
  const controls = [...dialog.querySelectorAll('input, button, select')].filter((el) => !el.disabled);
  for (const el of controls) el.disabled = true;
  try {
    status('正在应用插件修改…');
    for (const [id, { enabled, url }] of pending) {
      if (!enabled) { disabled.add(id); continue; }
      disabled.delete(id);
      extras.add(url);
      preferred.push(url);
    }
    for (const url of addedSources) {
      const manifest = await readAsset(url, host.mirror);
      disabled.delete(manifest.id);
      extras.add(url);
      preferred.push(url);
    }
    await change({ ...current, disabled: [...disabled], extras: [...extras], runtime: runtimeChoice ?? current.runtime },
      runtimeChoice === undefined ? preferred : []);
    dialog.close();
  } catch (error) {
    status(`未应用修改：${error.message}`, true);
  } finally {
    for (const el of controls) el.disabled = false;
    byId('runtime').disabled = !active.runtimes.size;
  }
}

function renderPlugins() {
  const list = byId('plugin-list');
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.pluginId : null;
  const entries = new Map(Object.keys(catalog.plugins).map((id) => [id, { manifest: { id }, url: host.resolve(id, 'plugin') }]));
  for (const [id, record] of active.inventory) entries.set(id, record);
  const rows = [...entries].map(([id, { manifest, url }]) => {
    const row = document.createElement('li');
    row.className = 'lapis-doit-plugin-row';
    const label = document.createElement('div');
    const name = document.createElement('strong');
    name.className = 'lapis-doit-plugin-name';
    name.textContent = id;
    const meta = document.createElement('small');
    meta.className = 'lapis-doit-plugin-meta';
    const builtin = host.builtins.has(url);
    meta.textContent = [builtin ? '内置' : '外部', manifest.version && `v${manifest.version}`].filter(Boolean).join(' · ');
    if (!builtin) meta.title = url;
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.className = 'lapis-doit-plugin-switch';
    toggle.dataset.pluginId = id;
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', id);
    toggle.checked = active.records.has(id);
    if (active.required.has(id)) {
      toggle.disabled = true;
      meta.textContent += ' · 必需';
    }
    toggle.addEventListener('change', () => {
      if (toggle.checked === active.records.has(id)) pending.delete(id);
      else pending.set(id, { enabled: toggle.checked, url });
      updateDraft();
    });
    label.append(name, meta);
    row.append(label, toggle);
    return row;
  });
  list.replaceChildren(...rows);
  if (focused) [...list.querySelectorAll('input')].find((el) => el.dataset.pluginId === focused)?.focus({ preventScroll: true });
  byId('summary').textContent = `当前配置：${current.config} · ${active.records.size} 个插件已启用`;
  const select = byId('runtime');
  select.replaceChildren(...[...active.runtimes].map(([id, runtime]) => new Option(runtime.label || id, id)));
  if (!active.runtimes.size) select.add(new Option('无执行环境', ''));
  select.value = active.runtime || '';
  select.disabled = !active.runtimes.size;
}

async function change(next, preferred = []) {
  if (loading || active?.agent.busy) throw new Error('请等待当前操作完成');
  loading = true;
  active?.agent.setPaused(true);
  progress('正在加载…');
  let staged;
  try {
    staged = await host.stage(next, preferred, progress);
    next = {
      ...next,
      approved: staged.approved,
      runtime: staged.runtime,
      disabled: (next.disabled || []).filter((id) => !staged.required.has(id)),
    };
    localStorage.setItem(STATE, JSON.stringify(next));
    active?.dispose();
    staged.commit();
    active = staged;
    current = next;
    resetDraft();
    renderPlugins();
    const message = `当前配置：${next.config} · ${staged.records.size} 个插件已启用`;
    status(message);
    return message;
  } catch (err) {
    staged?.dispose();
    status(err.message, true);
    throw err;
  } finally {
    loading = false;
    active?.agent.setPaused(false);
  }
}

byId('manager').onclick = manager.open;
byId('close').onclick = byId('apply').onclick = finish;
dialog.oncancel = (event) => { event.preventDefault(); if (!byId('apply').disabled) void finish(); };
byId('discard').onclick = () => { resetDraft(); renderPlugins(); dialog.close(); };
byId('runtime').onchange = (event) => {
  runtimeChoice = event.target.value === active.runtime ? undefined : event.target.value;
  updateDraft();
};
byId('default').onclick = () => manager.command('/config reset').catch((err) => status(err.message, true));
for (const [kind, action] of [['config', 'config load'], ['plugin', 'plugin load']]) {
  byId(kind).onsubmit = (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = form.elements.source.value;
    if (kind === 'plugin') {
      try {
        const url = host.resolve(value, 'plugin');
        const known = [...active.inventory].find(([, record]) => record.url === url)?.[0]
          || Object.keys(catalog.plugins).find((id) => host.resolve(id, 'plugin') === url);
        if (known) {
          const toggle = [...byId('plugin-list').querySelectorAll('input')].find((el) => el.dataset.pluginId === known);
          if (!toggle.checked) toggle.click();
          else status(`${known} 已选中`);
        } else {
          addedSources.add(url);
          updateDraft();
        }
        form.reset();
      } catch (error) { status(error.message, true); }
      return;
    }
    if (pending.size || addedSources.size || runtimeChoice !== undefined) return;
    manager.command(`/${action} ${value}`).then((message) => status(message)).catch((err) => status(err.message, true));
  };
}
byId('mirror').onsubmit = (event) => {
  event.preventDefault();
  try {
    const mirror = event.currentTarget.elements.mirror.value.trim();
    if (mirror) httpUrl(mirror.replaceAll('{url}', 'https://raw.githubusercontent.com/'));
    localStorage.setItem(MIRROR, mirror);
    host.mirror = mirror;
    status('镜像已保存');
  } catch (err) { status(err.message, true); }
};

const gitForm = byId('git');
const gitName = gitForm.elements.alias;
const gitAddress = gitForm.elements.template;
function renderGitSources() {
  byId('git-aliases').replaceChildren(...Object.keys(host.gitSources).sort().map((alias) => new Option(alias)));
}
function saveGitSources(sources) {
  localStorage.setItem(GIT_SOURCES, JSON.stringify(sources));
  host.gitSources = sources;
  renderGitSources();
}
gitName.onchange = () => {
  const alias = gitName.value.trim();
  if (Object.hasOwn(host.gitSources, alias)) gitAddress.value = host.gitSources[alias];
};
gitForm.onsubmit = (event) => {
  event.preventDefault();
  try {
    const alias = gitName.value.trim();
    if (!gitAlias.test(alias)) throw new Error('Git 源别名需以小写英文字母开头，仅可包含小写字母、数字和短横线，且不能使用 http、https、git 或 ssh');
    const template = gitTemplate(gitAddress.value);
    saveGitSources({ ...host.gitSources, [alias]: template });
    status(`Git 源 ${alias} 已保存`);
  } catch (error) { status(error.message, true); }
};
byId('git-remove').onclick = () => {
  try {
    const alias = gitName.value.trim();
    if (!Object.hasOwn(host.gitSources, alias)) throw new Error('请选择已保存的 Git 源');
    const sources = { ...host.gitSources };
    delete sources[alias];
    saveGitSources(sources);
    gitForm.reset();
    status(`Git 源 ${alias} 已删除`);
  } catch (error) { status(error.message, true); }
};

try {
  progress(`正在加载插件目录 ${new URL(catalogUrl).pathname.split('/').pop() || 'catalog.json'}…`);
  catalog = await readAsset(catalogUrl);
  for (const type of ['configs', 'plugins']) byId(type).append(...Object.keys(catalog[type]).map((id) => new Option(id, id)));
  const mirror = localStorage.getItem(MIRROR) || '';
  byId('mirror').elements.mirror.value = mirror;
  let gitSources = {};
  try { gitSources = Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem(GIT_SOURCES) || '{}'))
    .filter(([alias, template]) => gitAlias.test(alias) && typeof template === 'string')
    .map(([alias, template]) => [alias, gitTemplate(template)])); } catch { /* recover with no aliases */ }
  host = new PluginHost({ catalog, catalogUrl, mirror, gitSources, manager, shell, confirmPlugin: (manifest, url, entry) => confirm(
    `加载插件 ${manifest.id} ${manifest.version}？\n来源：${url}\n入口：${entry}\n声明能力：${(manifest.capabilities || []).join(', ') || '无'}\n插件模块与应用拥有相同的权限，请只加载信任的代码。`,
  ) });
  renderGitSources();
  let saved;
  try { saved = JSON.parse(localStorage.getItem(STATE)); } catch { /* recover with defaults */ }
  try {
    if (saved) saved.disabled = (saved.disabled || [])
      .map((id) => id === 'classic-ui' ? 'claudecode-like-ui' : id);
    await change(saved || defaultState());
  }
  catch (error) {
    if (!saved) throw error;
    await change(defaultState());
    status(`上次配置启动失败，已恢复默认：${error.message}`, true);
    manager.open();
  }
} catch (error) {
  shell.removeAttribute('data-starting');
  shell.dataset.error = '';
  shell.replaceChildren();
  const startup = document.createElement('div');
  startup.className = 'lapis-doit-startup';
  const brand = document.createElement('h1');
  brand.className = 'lapis-doit-startup-brand';
  brand.textContent = 'Lapis DoIt';
  const message = document.createElement('p');
  message.className = 'lapis-doit-startup-status';
  message.textContent = `加载失败：${error?.message || String(error)}`;
  startup.append(brand, message);
  shell.append(startup);
  status(error.message, true);
  manager.open();
}
