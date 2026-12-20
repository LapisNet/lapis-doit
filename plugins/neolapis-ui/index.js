export function activate(api) {
  api.service('base-ui/v1').registerSkin({ apply: (root) => applyTheme(api, root) });
}

async function applyTheme(api, root) {
  await api.addStyle('./styles.css');
  const brand = root.querySelector('.brand-name');
  if (brand) {
    brand.innerHTML = '<span class="neo-star" aria-hidden="true">✦</span> Lapis DoIt <span class="neo-slash">/</span> Neo<span class="neo-pink">Lapis</span>';
  }
  const hero = root.querySelector('.welcome-hero');
  if (hero) {
    const bar = document.createElement('div');
    bar.className = 'neo-workspace-bar';
    bar.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 6h8l2 3h10v11H2z"/></svg>
      <span class="neo-workspace-path"></span><span class="neo-runtime"></span>`;
    bar.querySelector('.neo-workspace-path').textContent = `workspace / ${api.config.workspace.id}`;
    bar.querySelector('.neo-runtime').textContent = api.runtime()?.label || '未选择执行环境';
    hero.prepend(bar);
    const heading = hero.querySelector('.hero-greeting');
    if (heading) heading.textContent = '这次想做点什么？';
    const subtitle = hero.querySelector('.hero-subtitle');
    if (subtitle) subtitle.textContent = '在下方描述任务，或选一个操作开始。';
    const hints = document.createElement('div');
    hints.className = 'neo-shortcuts';
    hints.innerHTML = '<span><kbd>/</kbd> 查看命令</span><span><kbd>!</kbd> 运行代码</span><span><kbd>Shift</kbd> + <kbd>Enter</kbd> 换行</span>';
    hero.append(hints);
  }
  api.on('mounted', () => {
    const previousTitle = document.title;
    document.title = '✦ Lapis DoIt / NeoLapis';
    document.documentElement.dataset.skin = 'neolapis';
    api.cleanup(() => {
      document.title = previousTitle;
      delete document.documentElement.dataset.skin;
    });
  });
}
