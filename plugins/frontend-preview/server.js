import { APP_ROOT, directoryDisplay, injectBridge, isMissingFile, mimeType, routeDisplay } from './utils.js';

export function createPreviewServer({ store, bridgeUrl }) {
  function headerFor(request, fields = {}) {
    const headers = new Headers(fields);
    headers.set('cache-control', 'no-store');
    if (request.headers.get('origin') === 'null') headers.set('access-control-allow-origin', 'null');
    return headers;
  }

  function plainResponse(request, status, message, fields = {}) {
    const body = request.method === 'HEAD' ? null : `${message}\n`;
    const headers = headerFor(request, { 'content-type': 'text/plain; charset=utf-8', ...fields });
    if (status >= 400) headers.set('x-lapis-preview-error', encodeURIComponent(message));
    return new Response(body, { status, headers });
  }

  async function serveBinding(binding, request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return plainResponse(request, 405, '预览路由只支持 GET / HEAD', { allow: 'GET, HEAD' });
    }
    let requestUrl;
    try { requestUrl = new URL(request.url); } catch { return plainResponse(request, 400, '无效的请求地址'); }
    if (!requestUrl.pathname.startsWith(binding.prefixPath)) return plainResponse(request, 404, '未绑定到此预览路由');

    let relative;
    try { relative = decodeURIComponent(requestUrl.pathname.slice(binding.prefixPath.length)); }
    catch { return plainResponse(request, 400, '路径编码无效'); }
    if (relative.includes('\0') || relative.includes('\\')) return plainResponse(request, 400, '无效的预览路径');

    const hadSlash = relative === '' || relative.endsWith('/');
    const segments = relative.split('/').filter(Boolean);
    if (segments.some((segment) => segment === '.' || segment === '..')) return plainResponse(request, 400, '无效的预览路径');
    const hasExtension = !hadSlash && /\.[^./]+$/.test(segments.at(-1) || '');
    if (hadSlash) segments.push('index.html');

    const target = [binding.directory, ...segments].filter(Boolean).join('/');
    let filePath;
    try { filePath = store.normalize(`/workspace/${target}`); }
    catch { return plainResponse(request, 400, '路径必须位于工作区内'); }
    if (!filePath) return plainResponse(request, 400, '无效的预览路径');
    if (binding.directory && filePath !== binding.directory && !filePath.startsWith(`${binding.directory}/`)) {
      return plainResponse(request, 400, '路径超出绑定的目录');
    }

    const candidates = [filePath];
    if (!hadSlash && !hasExtension) candidates.push(`${filePath}/index.html`, `${filePath}.html`);
    const acceptsHtml = (request.headers.get('accept') || '').includes('text/html');
    const indexFallback = store.normalize(`/workspace/${[binding.directory, 'index.html'].filter(Boolean).join('/')}`);
    if (acceptsHtml && !hasExtension && indexFallback && !candidates.includes(indexFallback)) candidates.push(indexFallback);

    let bytes = null;
    let servedPath = '';
    for (const candidate of candidates) {
      try {
        bytes = await store.readBytes(candidate);
        servedPath = candidate;
        break;
      } catch (error) {
        if (!isMissingFile(error)) throw error;
      }
    }
    if (!bytes) {
      return plainResponse(request, 404, `未找到预览文件：${relative || 'index.html'}\n目录：${directoryDisplay(binding.directory)}`);
    }

    const type = mimeType(servedPath);
    if (type.startsWith('text/html')) {
      const html = new TextDecoder('utf-8').decode(bytes);
      bytes = new TextEncoder().encode(injectBridge(html, bridgeUrl));
    }
    const headers = headerFor(request, { 'content-type': type, 'content-length': String(bytes.byteLength) });
    return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers });
  }

  function resolvePreviewTarget(value, currentBindings) {
    if (typeof value !== 'string' || !value.trim()) throw new Error('请输入预览路径或 URL');
    const raw = value.trim();
    const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(raw) || raw.startsWith('//');
    let url;
    if (hasScheme) {
      try { url = new URL(raw, location.href); } catch { throw new Error(`无效的预览地址：${raw}`); }
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('预览地址只支持 http:// 或 https://');
    } else {
      let path = raw.replace(/^\.\//, '').replace(/^\/+/, '');
      const base = APP_ROOT.pathname.replace(/^\/+/, '');
      if (base && path.startsWith(base)) path = path.slice(base.length);
      url = new URL(path, APP_ROOT);
    }

    const candidates = [...currentBindings.values()].sort((a, b) => b.route.length - a.route.length);
    const bound = hasScheme
      ? candidates.find((binding) => url.origin === APP_ROOT.origin && url.href.startsWith(binding.prefixHref))
      : candidates.find((binding) => url.href.startsWith(binding.prefixHref));
    if (bound) return { url: url.href, kind: 'bound', binding: bound };
    if (hasScheme) return { url: url.href, kind: 'direct' };

    let relativePath = url.pathname.slice(APP_ROOT.pathname.length);
    try { relativePath = decodeURIComponent(relativePath); } catch { /* keep encoded */ }
    if (relativePath.startsWith('workspace/')) relativePath = relativePath.slice('workspace/'.length);
    const clean = relativePath.replace(/\/+$/, '');
    const matchedDirectory = candidates
      .filter((binding) => binding.directory === '' || clean === binding.directory || clean.startsWith(`${binding.directory}/`))
      .sort((a, b) => b.directory.length - a.directory.length)[0];
    if (!matchedDirectory) {
      const available = [...currentBindings.values()].map((binding) => `${routeDisplay(binding.route)} → ${directoryDisplay(binding.directory)}`).join('；') || '无';
      throw new Error(`没有匹配的预览绑定：${raw}。先让助手用 preview_bind 绑定目录，或输入已绑定的路由/完整 URL。当前绑定：${available}`);
    }
    const remainder = matchedDirectory.directory === '' ? clean : (clean === matchedDirectory.directory ? '' : clean.slice(matchedDirectory.directory.length + 1));
    const suffix = relativePath.endsWith('/') && remainder ? '/' : '';
    const encoded = remainder ? remainder.split('/').map(encodeURIComponent).join('/') + suffix : '';
    const target = new URL(encoded + url.search + url.hash, matchedDirectory.prefixHref);
    return { url: target.href, kind: 'bound', binding: matchedDirectory };
  }

  return { serveBinding, resolvePreviewTarget };
}
