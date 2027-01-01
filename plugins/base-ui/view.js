// Mounts the shared base layout by composing the feature modules below.
// `app` is the single shared context: feature modules read/write its state and
// publish their public callbacks on it, so no module needs private access to
// another module's closures.

import { createModelPicker } from './model-picker.js';
import { createDialogs } from './dialogs.js';
import { createContextUsage } from './context-usage.js';
import { createTranscript } from './transcript.js';
import { createMcpSettings } from './mcp-settings.js';
import { createSettings } from './settings.js';
import { createSessions } from './sessions.js';
import { createComposer } from './composer.js';
import { createToolbar } from './toolbar.js';

export async function mount(api) {
  const { root, agent, signal, markdownExtensions = [] } = api;

  // Cache successful lookups; misses are retried so late-mounted elements still resolve.
  const domCache = new Map();
  const $ = (id) => {
    let el = domCache.get(id);
    if (el === undefined) {
      el = root.querySelector(`#${id}`);
      if (el) domCache.set(id, el);
    }
    return el;
  };
  const listen = (element, event, fn) => element?.addEventListener(event, fn, { signal });
  const app = {
    api, root, agent, signal, $, listen, markdownExtensions,
    busy: false,
    commandPending: false,
    directRun: null,
    pendingAttachments: [],
  };

  Object.assign(app, createDialogs(app));
  app.refreshQuickModel = createModelPicker($('quick-model-select'), '快捷切换模型', signal);
  app.refreshUpstreamModel = createModelPicker($('cfg-model-select'), '选择上游模型', signal);

  const transcript = $('transcript');
  const composer = $('composer-form');
  const prompt = $('prompt-input');
  if (!transcript || !composer || !prompt) throw new Error('base-ui 界面需要 transcript、composer-form 和 prompt-input');

  Object.assign(app, {
    transcript,
    composer,
    prompt,
    dialog: $('settings-dialog'),
    popup: $('slash-popup'),
    attachmentsEl: $('composer-attachments'),
    attachmentInput: $('attachment-input'),
    modalityBadgesBtn: $('model-modality-badges'),
    media: matchMedia('(prefers-color-scheme: light)'),
  });

  Object.assign(app, createContextUsage(app));
  Object.assign(app, createTranscript(app));
  Object.assign(app, createMcpSettings(app));
  Object.assign(app, createSettings(app));
  Object.assign(app, createSessions(app));
  Object.assign(app, createComposer(app));
  createToolbar(app);

  api.on('note', (text) => app.note(text));
  api.on('settings', () => app.refresh());
  api.on('turn:end', () => { void app.updateContextUsage(); app.updateRetryButtons(); });
  api.on('mounted', () => { app.refresh(); app.scroll(true); });
  api.on('history:changed', () => { void app.renderHistory(); });

  let mounted = false;
  api.on('mounted', () => { mounted = true; });
  signal.addEventListener('abort', () => {
    if (mounted) delete document.documentElement.dataset.theme;
    app.directRun?.abort();
  }, { once: true });
  listen(app.media, 'change', app.refresh);
  listen($('btn-stop'), 'click', () => { app.directRun?.abort(); agent.stop(); });
  listen($('btn-sync'), 'click', async () => {
    if (app.busy || app.commandPending) return;
    try { app.note(`已同步 ${await agent.task(() => api.runtime()?.sync()) ?? 0} 个文件`); } catch (error) { app.note(error.message); }
  });

  const runtime = api.runtime();
  if ($('storage-badge')) $('storage-badge').textContent = api.store.mode.toUpperCase();
  if ($('sandbox-badge')) $('sandbox-badge').querySelector('.badge-text').textContent = runtime?.label || '无执行环境';
  $('sandbox-badge')?.classList.toggle('ready', !!runtime);

  await app.renderHistory();
  await app.updateSidebar();
}
