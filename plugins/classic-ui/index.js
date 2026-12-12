export function activate(api) {
  api.service('base-ui/v1').registerSkin({
    priority: -1,
    async apply(root) {
      await api.addStyle('./styles.css');
      for (const [selector, size] of [['.brand-mark', 26], ['.hero-logo-wrap', 44]]) {
        const target = root.querySelector(selector);
        if (!target) continue;
        const image = new Image(size, size);
        image.alt = '';
        image.src = api.asset('./monogram.svg');
        target.replaceChildren(image);
      }
    },
  });
}
