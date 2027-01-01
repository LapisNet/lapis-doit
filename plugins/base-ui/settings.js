// Settings dialog: provider / model / modality editing, theme refresh, and
// the model-information fetching flow.

import {
  defaultModalitiesForProvider,
  effectiveModelModalities,
  normalizeModalities,
} from '../../js/core/messages.js';
import { formatInputModalities, permissionModeOf } from './modalities.js';
import { streamRenderInterval, topbarArrowThreshold, topbarVisibleCount } from './utils.js';

export function createSettings(app) {
  const { api, root, $, listen, media, dialog } = app;
  const { refreshQuickModel, refreshUpstreamModel } = app;
  const { mcp, renderMcpServers, collectMcpServers, resetMcpTest } = app;

  let fetchedModels = [];
  let fetchedContexts = null;
  let fetchedModalities = null;
  let draftModalityOverrides = {};

  const get = (id) => $(`cfg-${id}`)?.value.trim() || '';
  const resetFetched = () => {
    fetchedModels = [];
    fetchedContexts = null;
    fetchedModalities = null;
    $('model-select-wrap')?.classList.add('hidden');
  };

  const draftEffectiveModalities = (targetModel = get('model')) => {
    const previous = api.settings();
    const provider = get('provider') || previous.provider;
    const sameEndpoint = provider === previous.provider && get('base-url') === previous.baseUrl;
    const modelModalities = fetchedModels.length && fetchedModalities
      ? fetchedModalities
      : (sameEndpoint ? (previous.modelModalities || {}) : {});
    return effectiveModelModalities(
      { modelModalities, modelModalityOverrides: draftModalityOverrides },
      provider,
      targetModel,
    );
  };

  const draftKnownModels = () => {
    const previous = api.settings();
    const provider = get('provider') || previous.provider;
    const sameEndpoint = provider === previous.provider && get('base-url') === previous.baseUrl;
    const available = fetchedModels.length ? fetchedModels : (sameEndpoint ? (previous.availableModels || []) : []);
    const upstream = fetchedModels.length && fetchedModalities
      ? fetchedModalities
      : (sameEndpoint ? (previous.modelModalities || {}) : {});
    return [...new Set([
      get('model'),
      ...available,
      ...Object.keys(upstream || {}),
      ...Object.keys(draftModalityOverrides || {}),
    ].filter(Boolean))];
  };

  const syncModalitySettingsUI = () => {
    const field = $('cfg-modalities-field');
    if (!field) return;
    const currentModel = get('model');
    const eff = draftEffectiveModalities(currentModel);
    for (const input of field.querySelectorAll('[data-modality-input]')) {
      input.checked = eff.input.includes(input.dataset.modalityInput);
    }
    const modelEl = $('cfg-modalities-model');
    if (modelEl) modelEl.textContent = currentModel || '未选择模型';
    const summaryEl = $('cfg-modalities-summary');
    if (summaryEl) summaryEl.textContent = formatInputModalities(eff.input);
    const sourceEl = $('cfg-modalities-source');
    if (sourceEl) {
      sourceEl.textContent = ({ override: '手动覆盖', upstream: '自动检测', default: '协议默认' })[eff.source] || '协议默认';
    }
    $('btn-reset-modalities')?.classList.toggle('hidden', eff.source !== 'override');

    const listEl = $('cfg-modalities-list');
    if (!listEl) return;
    const models = draftKnownModels();
    listEl.classList.toggle('hidden', !models.length);
    if (!models.length) {
      listEl.replaceChildren();
      return;
    }
    listEl.replaceChildren(...models.map((id) => {
      const rowEff = draftEffectiveModalities(id);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `modality-model-row${id === currentModel ? ' is-active' : ''}`;
      row.dataset.modalityModel = id;
      const nameSpan = document.createElement('span');
      nameSpan.className = 'modality-row-name';
      nameSpan.textContent = id;
      nameSpan.title = id;
      const specSpan = document.createElement('code');
      specSpan.className = 'modality-row-spec';
      specSpan.textContent = formatInputModalities(rowEff.input);
      row.append(nameSpan, specSpan);
      if (rowEff.source === 'override') {
        const tag = document.createElement('span');
        tag.className = 'modality-row-tag';
        tag.textContent = '覆盖';
        row.append(tag);
      }
      row.addEventListener('click', () => {
        if ($('cfg-model')) $('cfg-model').value = id;
        const select = $('cfg-model-select');
        if (select && [...select.options].some((option) => option.value === id)) {
          select.value = id;
          refreshUpstreamModel();
        }
        syncModalitySettingsUI();
      });
      return row;
    }));
  };

  const openSettings = ({ focusModalities = false } = {}) => {
    if (!dialog) return api.manager.open();
    const s = api.settings();
    for (const [id, value] of Object.entries({ provider: s.provider, 'base-url': s.baseUrl, 'api-key': s.apiKey, model: s.model, theme: s.theme })) {
      if ($(`cfg-${id}`)) $(`cfg-${id}`).value = value || '';
    }
    if ($('cfg-api-key')) $('cfg-api-key').type = 'password';
    if ($('cfg-permission-mode')) $('cfg-permission-mode').value = permissionModeOf(s);
    if ($('cfg-max-tool-calls')) $('cfg-max-tool-calls').value = s.maxToolCalls ?? 0;
    if ($('cfg-topbar-visible')) $('cfg-topbar-visible').value = topbarVisibleCount(s);
    if ($('cfg-topbar-threshold')) $('cfg-topbar-threshold').value = topbarArrowThreshold(s);
    if ($('cfg-stream-interval')) $('cfg-stream-interval').value = streamRenderInterval(s);
    if (mcp && $('cfg-mcp-servers')) renderMcpServers(mcp.configured(s));
    resetMcpTest();
    if ($('cfg-provider-preset')) $('cfg-provider-preset').value = '';
    resetFetched();
    draftModalityOverrides = structuredClone(s.modelModalityOverrides && typeof s.modelModalityOverrides === 'object' ? s.modelModalityOverrides : {});
    syncModalitySettingsUI();
    if (!dialog.open) dialog.showModal();
    if (focusModalities) $('cfg-modalities-field')?.scrollIntoView({ block: 'center' });
  };

  const refresh = () => {
    const s = api.settings();
    const theme = s.theme === 'system' ? (media.matches ? 'light' : 'dark') : s.theme;
    document.documentElement.dataset.theme = theme;
    if ($('btn-theme')) $('btn-theme').textContent = ({ system: '◐ 自动', light: '☀ 亮色', dark: '☾ 暗色' })[s.theme] || '◐ 自动';
    const models = [...new Set([s.model, ...(Array.isArray(s.availableModels) ? s.availableModels : [])].filter(Boolean))];
    $('quick-model-select')?.replaceChildren(...(models.length ? models.map((id) => new Option(id, id)) : [new Option('未配置模型', '')]));
    if ($('quick-model-select')) $('quick-model-select').value = s.model || '';
    refreshQuickModel();
    const permission = permissionModeOf(s);
    for (const button of root.querySelectorAll('[data-permission]')) {
      const active = button.dataset.permission === permission;
      button.classList.toggle('active', active);
      button.setAttribute('aria-checked', String(active));
    }
    for (const button of root.querySelectorAll('[data-effort]')) button.classList.toggle('active', button.dataset.effort === s.reasoningEffort);
    app.renderModalityBadges();
    app.renderAttachmentChips();
    void app.updateContextUsage();
  };

  const cycleTheme = () => {
    const themes = ['system', 'light', 'dark'];
    api.updateSettings({ theme: themes[(themes.indexOf(api.settings().theme) + 1) % themes.length] });
  };

  listen($('btn-theme'), 'click', cycleTheme);
  listen($('btn-settings'), 'click', () => openSettings());
  listen(app.modalityBadgesBtn, 'click', () => openSettings({ focusModalities: true }));
  listen($('btn-close-settings'), 'click', () => dialog.close());
  listen($('btn-toggle-key'), 'click', () => { const key = $('cfg-api-key'); key.type = key.type === 'password' ? 'text' : 'password'; });
  listen($('btn-reset-settings'), 'click', () => { api.resetSettings(); openSettings(); });

  const presets = (api.config.providers || []).filter((preset) => api.provider(preset.provider));
  $('cfg-provider')?.replaceChildren(...[...api.providers()].map(([id, p]) => new Option(p.label || id, id)));
  $('cfg-provider-preset')?.append(...presets.map((preset) => new Option(preset.label || preset.id, preset.id)));
  listen($('cfg-provider-preset'), 'change', (event) => {
    const preset = presets.find((p) => p.id === event.target.value);
    if (!preset) return;
    $('cfg-provider').value = preset.provider;
    $('cfg-base-url').value = preset.baseUrl;
    $('cfg-model').value = preset.model || '';
    $('cfg-api-key').value = '';
    resetFetched();
    syncModalitySettingsUI();
  });
  for (const id of ['cfg-provider', 'cfg-base-url', 'cfg-api-key']) listen($(id), 'input', () => {
    resetFetched();
    syncModalitySettingsUI();
  });
  listen($('cfg-model'), 'input', syncModalitySettingsUI);
  listen($('cfg-modalities-field'), 'change', (event) => {
    const box = event.target.closest('[data-modality-input]');
    if (!box) return;
    const model = get('model');
    if (!model) {
      box.checked = !box.checked;
      return;
    }
    const previous = draftEffectiveModalities();
    const checked = [...$('cfg-modalities-field').querySelectorAll('[data-modality-input]:checked')].map((el) => el.dataset.modalityInput);
    draftModalityOverrides[model] = normalizeModalities({
      input: ['text', ...checked],
      output: previous.output || defaultModalitiesForProvider(get('provider')).output,
    });
    syncModalitySettingsUI();
  });
  listen($('btn-reset-modalities'), 'click', () => {
    const model = get('model');
    if (!model) return;
    delete draftModalityOverrides[model];
    syncModalitySettingsUI();
  });

  listen($('btn-fetch-models'), 'click', async (event) => {
    const button = event.currentTarget;
    const status = $('models-fetch-status');
    button.disabled = true;
    status.textContent = '正在获取…';
    try {
      const p = api.provider(get('provider'));
      if (!p?.fetchModels) throw new Error('此提供商不支持获取模型列表');
      const baseUrl = get('base-url'), apiKey = get('api-key'), provider = get('provider');
      const info = typeof p.fetchModelInfo === 'function'
        ? await p.fetchModelInfo({ baseUrl, apiKey })
        : { models: await p.fetchModels({ baseUrl, apiKey }), contexts: {}, modalities: {} };
      const models = Array.isArray(info?.models) ? info.models : [];
      if (baseUrl !== get('base-url') || apiKey !== get('api-key') || provider !== get('provider') || !dialog.open) return;
      fetchedModels = models;
      fetchedContexts = info?.contexts && typeof info.contexts === 'object' && !Array.isArray(info.contexts) ? info.contexts : {};
      fetchedModalities = info?.modalities && typeof info.modalities === 'object' && !Array.isArray(info.modalities) ? info.modalities : {};
      const select = $('cfg-model-select');
      select.replaceChildren(...fetchedModels.map((id) => new Option(id, id)));
      $('model-select-wrap').classList.toggle('hidden', !fetchedModels.length);
      if (fetchedModels.length) select.value = $('cfg-model').value = fetchedModels.includes(get('model')) ? get('model') : fetchedModels[0];
      refreshUpstreamModel();
      syncModalitySettingsUI();
      status.textContent = `已获取 ${fetchedModels.length} 个模型`;
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });
  listen($('cfg-model-select'), 'change', (event) => {
    $('cfg-model').value = event.target.value;
    syncModalitySettingsUI();
  });

  listen($('settings-form'), 'submit', async (event) => {
    event.preventDefault();
    const previous = api.settings();
    const provider = get('provider'), baseUrl = get('base-url');
    const permissionControl = $('cfg-permission-mode');
    const permissionMode = permissionControl ? (permissionControl.value === 'ask' ? 'ask' : 'allow') : permissionModeOf(previous);
    const sameEndpoint = provider === previous.provider && baseUrl === previous.baseUrl;
    const patch = {
      provider, baseUrl, apiKey: get('api-key'), model: get('model'), theme: get('theme'),
      permissionMode, autoApprove: permissionMode === 'allow',
      availableModels: fetchedModels.length ? fetchedModels : (sameEndpoint ? previous.availableModels : []),
      modelContextWindows: fetchedModels.length && fetchedContexts ? fetchedContexts : (sameEndpoint ? (previous.modelContextWindows || {}) : {}),
      modelModalities: fetchedModels.length && fetchedModalities ? fetchedModalities : (sameEndpoint ? (previous.modelModalities || {}) : {}),
      modelModalityOverrides: draftModalityOverrides,
    };
    if ($('cfg-max-tool-calls')) patch.maxToolCalls = Number(get('max-tool-calls'));
    if ($('cfg-topbar-visible')) patch.topbarVisibleCount = topbarVisibleCount({ topbarVisibleCount: get('topbar-visible') });
    if ($('cfg-topbar-threshold')) patch.topbarArrowThreshold = topbarArrowThreshold({ topbarArrowThreshold: get('topbar-threshold') });
    if ($('cfg-stream-interval')) patch.streamRenderIntervalMs = streamRenderInterval({ streamRenderIntervalMs: get('stream-interval') });
    let mcpServers = [];
    if (mcp) {
      try { mcpServers = collectMcpServers(); }
      catch (error) {
        const status = $('mcp-test-result');
        if (status) {
          status.textContent = error.message;
          status.scrollIntoView({ block: 'nearest' });
        }
        return;
      }
      Object.assign(patch, { mcpServers, mcpUrl: '', mcpToken: '' });
    }
    api.updateSettings(patch);
    dialog.close();
    if (mcp) {
      try {
        const result = await mcp.connectAll(mcpServers);
        if (!result.stale) {
          const failed = result.servers.filter((server) => server.error);
          if (failed.length) app.note(`MCP 连接失败：${failed.map((server) => `${server.name}：${server.error}`).join('；')}`);
        }
      } catch (error) { app.note(`MCP 连接失败：${error.message}`); }
    }
  });

  return { openSettings, refresh, cycleTheme, syncModalitySettingsUI };
}
