const SEEN_KEY = 'lapis-doit_notice_seen_v1';

export async function activate(api) {
  await api.addStyle('./styles.css');
  await api.addTemplate({ path: './notice.html' });
  api.afterMount((root) => {
    const dialog = root.querySelector('#lapis-doit-notice');
    if (!dialog) return;
    const dontShow = dialog.querySelector('[data-notice-dont-show]');
    dialog.querySelector('[data-notice-close]')?.addEventListener('click', () => dialog.close(), { signal: api.signal });
    dialog.addEventListener('close', () => {
      try {
        if (dontShow?.checked) localStorage.setItem(SEEN_KEY, '1');
        else localStorage.removeItem(SEEN_KEY);
      } catch { /* storage may be unavailable */ }
    }, { signal: api.signal });
    api.on('mounted', () => {
      if (dialog.open) return;
      let seen = false;
      try { seen = localStorage.getItem(SEEN_KEY) === '1'; } catch { /* storage may be unavailable */ }
      if (!seen) dialog.showModal();
    });
  });
}
