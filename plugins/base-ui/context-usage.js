// Footer badge showing the estimated context-window usage.

import { formatTokenCount } from './utils.js';

export function createContextUsage({ api, $, signal, agent }) {
  let contextUpdateSeq = 0;

  const updateContextUsage = async () => {
    const el = $('context-usage');
    if (!el) return;
    const seq = ++contextUpdateSeq;
    try {
      const history = await agent.history();
      if (seq !== contextUpdateSeq || signal.aborted) return;
      const cm = api.service('context-manager/v1');
      if (!cm?.estimate) { el.textContent = ''; return; }
      const visible = history.filter((m) => m.role !== 'local_tool');
      const estimated = cm.estimate(visible);
      const s = api.settings();
      const modelWin = Number(s.modelContextWindows?.[s.model]) || 0;
      const cfgWin = Number(s.contextWindow) || 0;
      const effectiveWin = cfgWin > 0 ? cfgWin : (modelWin > 0 ? Math.floor(modelWin * 0.95) : 0);
      el.textContent = effectiveWin > 0
        ? `上下文 ~${formatTokenCount(estimated)} / ${formatTokenCount(effectiveWin)}`
        : `上下文 ~${formatTokenCount(estimated)}`;
      el.title = effectiveWin > 0
        ? `估算已用约 ${estimated} tokens（窗口上限约 ${effectiveWin} tokens）`
        : `估算已用约 ${estimated} tokens`;
    } catch {
      if (seq === contextUpdateSeq) el.textContent = '';
    }
  };

  return { updateContextUsage };
}
