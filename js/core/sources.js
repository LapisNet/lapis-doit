const GITHUB = ['raw.githubusercontent.com', 'github.com'];
const GITHUB_RAW = GITHUB[0];

export function httpUrl(value, base) {
  const fallbackBase = globalThis.location?.href ?? globalThis.location?.origin;
  const url = new URL(value, base ?? fallbackBase);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`不支持的地址：${value}`);
  }
  return url;
}

export function mirrorUrl(value, mirror) {
  const url = httpUrl(value);
  if (!mirror || !GITHUB.includes(url.hostname)) return url.href;
  return httpUrl(mirror.includes('{url}') ? mirror.replaceAll('{url}', url.href)
    : `${mirror.replace(/\/+$/, '')}/${url.href}`).href;
}

export const gitAlias = /^(?!(?:https?|git|ssh)$)[a-z][a-z0-9-]*$/;
const gitSegment = (part) => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..';

export function gitTemplate(value) {
  const template = value.trim();
  const match = /^https?:\/\/([^/{}?#]+)(\/[^?#]*)$/i.exec(template);
  const path = match?.[2];
  if (!path?.includes('{repo}') || !path.includes('{ref}') || !path.endsWith('/{file}') ||
      /[{}\\\s]/.test(path.replaceAll('{repo}', '').replaceAll('{ref}', '').replace('{file}', ''))) {
    throw new Error('Git Raw 模板需要在路径中包含 {repo} 和 {ref}，并以 /{file} 结尾');
  }
  httpUrl(template);
  return template;
}

export const gitSourceSpec = /^([a-z][a-z0-9-]*):([^/].*)$/;

export function sourceUrl(source, kind, aliases, base, catalogUrl = base, gitSources = {}) {
  const value = source.trim();
  if (!value) throw new Error('未填写来源');
  if (Object.hasOwn(aliases, value)) return httpUrl(aliases[value], catalogUrl).href;
  const filename = `${kind}.json`;
  const custom = gitSourceSpec.exec(value);
  if (custom && (Object.hasOwn(gitSources, custom[1]) || custom[2].includes('/'))) {
    const [, alias, spec] = custom;
    if (!Object.hasOwn(gitSources, alias)) throw new Error(`未配置 Git 源：${alias}`);
    const [repoPath, ref = 'HEAD', ...extra] = spec.split('@');
    const parts = repoPath.replace(/\.git$/, '').split('/');
    if (parts.length < 2 || !parts.every(gitSegment) || !ref.split('/').every(gitSegment) || extra.length) {
      throw new Error(`无效的 Git 来源：${value}（用法：${alias}:group/repo@ref）`);
    }
    return httpUrl(gitSources[alias].replaceAll('{repo}', parts.map(encodeURIComponent).join('/'))
      .replaceAll('{ref}', encodeURIComponent(ref)).replace('{file}', filename)).href;
  }
  const repo = /^([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:@([\w./-]+))?$/.exec(value)
    || /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?(?:#([\w./-]+))?$/.exec(value);
  if (repo && !repo.slice(1).some((part) => part?.split('/').some((p) => p === '..' || p === '.'))) {
    return `https://${GITHUB_RAW}/${repo[1]}/${repo[2]}/${repo[3] || 'HEAD'}/${filename}`;
  }
  const url = httpUrl(value, base);
  if (url.pathname.endsWith('/')) url.pathname += filename;
  return url.href;
}

export async function readAsset(url, mirror, type = 'json') {
  const res = await fetch(mirrorUrl(url, mirror), { credentials: 'omit', signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`${url}：HTTP ${res.status}`);
  try { return await res[type](); }
  catch { throw new Error(`${url}：无法读取 ${type}`); }
}

export async function importPlugin(entry, mirror) {
  const url = mirrorUrl(entry, mirror);
  let importError;
  if (!GITHUB.includes(new URL(entry).hostname)) {
    try { return await import(url); }
    catch (error) { importError = error; }
  }
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`${entry}：HTTP ${response.status}`);
  const type = response.headers.get('Content-Type') || '';
  if (/^(?:text|application)\/(?:java|ecma)script\b/i.test(type)) {
    await response.body?.cancel();
    if (importError) throw importError;
    return import(url);
  }
  if (!/^text\/plain\b/i.test(type)) {
    await response.body?.cancel();
    throw new Error(`${entry}：插件入口不是 JavaScript（${type}）`);
  }
  // Git servers may serve JavaScript as text/plain. Bundled entries can still run.
  const blob = URL.createObjectURL(new Blob([await response.text()], { type: 'text/javascript' }));
  try { return await import(blob); }
  catch (error) { throw new Error(`${entry}：${error.message}。如有相对 import，请用支持 JS MIME 的镜像或发布单文件入口。`); }
  finally { URL.revokeObjectURL(blob); }
}

export function parseConfig(value) {
  if (value?.apiVersion !== 1 || !Array.isArray(value.plugins)) throw new Error('配置需要 apiVersion: 1 和 plugins 数组');
  const parsePlugins = (entries) => entries.map((entry) => {
    const item = typeof entry === 'string' ? { source: entry } : entry;
    if (!item || typeof item.source !== 'string') throw new Error('无效的插件来源');
    return { source: item.source, options: item.options || {} };
  });
  const plugins = parsePlugins(value.plugins);
  if (value.requiredPlugins != null && !Array.isArray(value.requiredPlugins)) {
    throw new Error('requiredPlugins 必须是数组');
  }
  const requiredPlugins = parsePlugins(value.requiredPlugins || []);
  const workspace = { id: 'default', env: {}, ...value.workspace,
    network: { enabled: false, origins: [], ...value.workspace?.network } };
  if (!/^[a-zA-Z0-9_-]+$/.test(workspace.id)) throw new Error('无效的工作区 ID');
  if (!workspace.env || typeof workspace.env !== 'object' || Array.isArray(workspace.env) ||
      Object.values(workspace.env).some((v) => typeof v !== 'string')) throw new Error('workspace.env 必须是字符串映射');
  if (Object.hasOwn(workspace.env, 'maxTextFileBytes')) {
    const value = Number.parseInt(workspace.env.maxTextFileBytes.trim(), 10);
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('workspace.env.maxTextFileBytes 必须是正整数字符串');
  }
  if (!Array.isArray(workspace.network?.origins) || workspace.network.origins.some((url) =>
    typeof url !== 'string' || httpUrl(url).origin !== url)) throw new Error('network.origins 必须是 HTTP(S) origin 列表');
  if (typeof workspace.network.enabled !== 'boolean') throw new Error('network.enabled 必须是布尔值');
  if (value.settings && (typeof value.settings !== 'object' || Array.isArray(value.settings))) throw new Error('无效的 settings');
  const limit = value.settings?.maxToolCalls;
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) throw new Error('settings.maxToolCalls 必须是非负整数');
  if (value.settings?.permissionMode !== undefined && !['allow', 'ask'].includes(value.settings.permissionMode)) {
    throw new Error('settings.permissionMode 必须是 allow 或 ask');
  }
  const contextWindow = value.settings?.contextWindow;
  if (contextWindow !== undefined && (!Number.isSafeInteger(contextWindow) || contextWindow < 0)) {
    throw new Error('settings.contextWindow 必须是非负整数');
  }
  const maxTextFileBytes = value.settings?.maxTextFileBytes;
  if (maxTextFileBytes !== undefined && (!Number.isSafeInteger(maxTextFileBytes) || maxTextFileBytes <= 0)) {
    throw new Error('settings.maxTextFileBytes 必须是正整数');
  }
  const modelModalities = value.settings?.modelModalities;
  if (modelModalities !== undefined) {
    if (!modelModalities || typeof modelModalities !== 'object' || Array.isArray(modelModalities)) {
      throw new Error('settings.modelModalities 必须是模型到模态配置的对象映射');
    }
    for (const [modelId, spec] of Object.entries(modelModalities)) {
      if (Array.isArray(spec)) {
        if (spec.some((m) => typeof m !== 'string')) {
          throw new Error(`settings.modelModalities.${modelId} 必须是字符串数组或包含 input/output 的对象`);
        }
        continue;
      }
      if (!spec || typeof spec !== 'object') {
        throw new Error(`settings.modelModalities.${modelId} 必须是字符串数组或包含 input/output 的对象`);
      }
      if (spec.input !== undefined && (!Array.isArray(spec.input) || spec.input.some((m) => typeof m !== 'string'))) {
        throw new Error(`settings.modelModalities.${modelId}.input 必须是字符串数组`);
      }
      if (spec.output !== undefined && (!Array.isArray(spec.output) || spec.output.some((m) => typeof m !== 'string'))) {
        throw new Error(`settings.modelModalities.${modelId}.output 必须是字符串数组`);
      }
    }
  }
  const mcpServers = value.settings?.mcpServers;
  if (mcpServers !== undefined && (!Array.isArray(mcpServers) || mcpServers.some((server) =>
    !server || typeof server !== 'object' || typeof server.url !== 'string' || !server.url.trim() ||
    (server.name !== undefined && typeof server.name !== 'string') ||
    (server.allowProxy !== undefined && typeof server.allowProxy !== 'boolean')))) {
    throw new Error('settings.mcpServers 的每一项需要 url（可选 name、allowProxy）');
  }
  if (value.runtime != null && typeof value.runtime !== 'string') throw new Error('无效的 runtime');
  if (value.layout != null && (!value.layout || typeof value.layout !== 'object' || typeof value.layout.template !== 'string')) throw new Error('layout.template 必须是 URL');
  if (value.providers != null && (!Array.isArray(value.providers) || value.providers.some((p) =>
    !p || typeof p.id !== 'string' || typeof p.provider !== 'string' || typeof p.baseUrl !== 'string' || !httpUrl(p.baseUrl)))) throw new Error('无效的 providers');
  const settings = Object.fromEntries(Object.entries(value.settings || {}).filter(([key]) =>
    ['provider', 'baseUrl', 'model', 'theme', 'reasoningEffort', 'mcpUrl', 'mcpServers', 'maxToolCalls', 'permissionMode', 'contextWindow', 'maxTextFileBytes', 'modelModalities'].includes(key)));
  if (Array.isArray(settings.mcpServers)) {
    // Tokens are local secrets: presets may define endpoints, but never carry credentials.
    settings.mcpServers = settings.mcpServers.map(({ name, url, allowProxy }) => ({
      name: name || '',
      url: url.trim(),
      ...(allowProxy === true ? { allowProxy: true } : {}),
    }));
  }
  return { ...value, settings, workspace, plugins, requiredPlugins };
}
