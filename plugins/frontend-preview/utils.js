export const APP_ROOT = new URL('../../', import.meta.url);
export const STORAGE_PREFIX = 'lapis-doit_preview_v1:';
export const HISTORY_LIMIT = 50;
export const HISTORY_MIN_ENTRY_CHARS = 5;
export const WINDOW_SIZES = new Set(['default', 'phone', 'tablet', 'laptop', 'desktop']);
export const WINDOW_DIMENSIONS = {
  phone: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  laptop: { width: 1024, height: 768 },
  desktop: { width: 1280, height: 800 },
};
export const DEFAULT_CONTENT_SIZE = { width: 750, height: 550 };
const RESERVED_ROUTES = ['js/', 'plugins/', 'configs/', 'tests/', 'docs/'];
const MIME_TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', cjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', map: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8',
  xml: 'application/xml; charset=utf-8', svg: 'image/svg+xml', webmanifest: 'application/manifest+json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  ico: 'image/x-icon', bmp: 'image/bmp', wasm: 'application/wasm', pdf: 'application/pdf',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
};

export function mimeType(path) {
  const name = path.split('/').pop() || '';
  const extension = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  return MIME_TYPES[extension] || 'application/octet-stream';
}

export function isMissingFile(error) {
  return ['NotFoundError', 'TypeMismatchError'].includes(error?.name)
    || /not found|not a directory|is a directory|不存在|找不到/i.test(error?.message || '');
}

export function directoryDisplay(directory) { return directory ? `/workspace/${directory}` : '/workspace'; }

export function routeDisplay(relative) {
  try { return `/${decodeURI(relative)}`; } catch { return `/${relative}`; }
}

export function formatPreviewLocation(value) {
  try {
    const url = new URL(value, location.href);
    if (url.origin === location.origin && url.pathname.startsWith(APP_ROOT.pathname)) {
      return `/${url.pathname.slice(APP_ROOT.pathname.length)}${url.search}${url.hash}`;
    }
    return url.href;
  } catch { return String(value ?? ''); }
}

export function isHashOnlyNavigation(previous, next) {
  try {
    const a = new URL(previous), b = new URL(next);
    return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search && a.hash !== b.hash;
  } catch { return false; }
}

export function normalizeRouteValue(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('route 不能为空');
  const raw = value.trim();
  let url;
  if (/^[a-z][a-z\d+.-]*:/i.test(raw) || raw.startsWith('//')) {
    try { url = new URL(raw, location.href); } catch { throw new Error(`无效的预览路由：${raw}`); }
    if (url.origin !== APP_ROOT.origin) throw new Error('预览路由必须与当前应用同源');
    if (!url.pathname.startsWith(APP_ROOT.pathname)) throw new Error(`预览路由必须位于应用路径 ${APP_ROOT.pathname} 下`);
  } else {
    let path = raw.replace(/^\.\//, '').replace(/^\/+/, '');
    const base = APP_ROOT.pathname.replace(/^\/+/, '');
    if (base && path.startsWith(base)) path = path.slice(base.length);
    url = new URL(path, APP_ROOT);
  }
  if (url.search || url.hash) throw new Error('预览路由前缀不能包含查询或哈希');
  if (url.origin !== APP_ROOT.origin || !url.pathname.startsWith(APP_ROOT.pathname)) throw new Error(`预览路由必须位于应用作用域 ${APP_ROOT.href} 内`);
  let relative = url.pathname.slice(APP_ROOT.pathname.length);
  if (!relative.endsWith('/')) relative += '/';
  let decoded;
  try { decoded = decodeURIComponent(relative); } catch { throw new Error('预览路由包含无效的 URL 编码'); }
  if (!decoded || decoded === '/') throw new Error('不能绑定应用根路径；请使用更具体的路由，例如 __preview/app/');
  if (RESERVED_ROUTES.some((prefix) => decoded.startsWith(prefix)) || ['sw.js/', 'index.html/', 'catalog.json/', 'manager.css/'].includes(decoded)) {
    throw new Error(`预览路由不能占用应用自带资源：${routeDisplay(relative)}`);
  }
  return relative;
}

export function normalizeDirectoryValue(store, value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('directory 必须是工作区目录路径');
  let raw = value.trim();
  if (['.', '/', '/workspace', '/workspace/'].includes(raw)) return '';
  if (raw.startsWith('/workspace/')) raw = raw.slice('/workspace/'.length);
  else raw = raw.replace(/^\/+/, '');
  try { return store.normalize(raw); } catch { throw new Error(`无效的工作区目录：${value}`); }
}

export function escapeAttribute(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export function injectBridge(html, bridgeUrl) {
  if (html.includes('data-lapis-doit-preview-bridge')) return html;
  const tag = `<script data-lapis-doit-preview-bridge src="${escapeAttribute(bridgeUrl)}"></script>`;
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (match) => match + tag);
  if (/<html\b[^>]*>/i.test(html)) return html.replace(/<html\b[^>]*>/i, (match) => match + tag);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return html.slice(0, doctype[0].length) + tag + html.slice(doctype[0].length);
  return tag + html;
}
