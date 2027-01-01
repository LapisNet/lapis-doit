// base-ui plugin entry. The shared layout and chat UI are split into the
// modules imported by view.js; this file only wires the plugin API surface.

import { mount } from './view.js';

export async function activate(api) {
  api.defaultLayout('./template.html', 'base');
  const view = api.config.layout?.view;
  if (!api.config.layout || view === 'base' || view === 'classic') await api.addStyle('./styles.css');
  const markdownExtensions = [];
  let markdownExtensionSeq = 0;
  const mountBase = (context) => mount({ ...context, signal: api.signal, markdownExtensions });
  api.registerView('base', mountBase);
  api.registerView('classic', mountBase); // Existing layout.view configurations
  // Select one skin before loading its assets, even when several are enabled.
  let skin;
  api.registerService('base-ui/v1', {
    showDialog: null,
    showPrompt: null,
    registerSkin({ priority = 0, apply }) {
      if (!skin || priority >= skin.priority) skin = { priority, apply };
    },
    dialog(options) {
      if (!this.showDialog) return Promise.reject(new Error('基础界面对话框尚未挂载'));
      return this.showDialog(options);
    },
    prompt(options) {
      if (!this.showPrompt) return Promise.reject(new Error('基础界面对话框尚未挂载'));
      return this.showPrompt(options);
    },
    registerMarkdownExtension(name, extension, { priority = 0 } = {}) {
      if (typeof name !== 'string' || !name.trim()) throw new Error('无效的 Markdown 扩展名称');
      if (typeof extension !== 'function') throw new Error(`Markdown 扩展 ${name} 必须是函数`);
      if (markdownExtensions.some((entry) => entry.name === name.trim())) throw new Error(`重复的 Markdown 扩展：${name.trim()}`);
      const entry = {
        name: name.trim(),
        extension,
        priority: Number.isFinite(Number(priority)) ? Number(priority) : 0,
        seq: markdownExtensionSeq++,
      };
      markdownExtensions.push(entry);
      markdownExtensions.sort((a, b) => (b.priority - a.priority) || (a.seq - b.seq));
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const index = markdownExtensions.indexOf(entry);
        if (index >= 0) markdownExtensions.splice(index, 1);
      };
    },
    markdownExtensions() {
      return markdownExtensions.map(({ name, priority }) => ({ name, priority }));
    },
  });
  api.afterMount((root) => skin?.apply(root));
}
