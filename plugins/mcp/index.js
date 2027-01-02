import { NativeMCPClient } from './client.js';

const NAME_MAX = 24;
const FUNCTION_NAME_MAX = 64;

export const cleanServerName = (value) => String(value ?? '')
  .trim()
  .replace(/[^A-Za-z0-9_-]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, NAME_MAX);

const fallbackName = (url, index) => {
  try {
    const hostname = new URL(url).hostname.replace(/^www\./, '');
    if (hostname.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return `mcp${index + 1}`;
    return cleanServerName(hostname.split('.')[0]) || `mcp${index + 1}`;
  } catch {
    return `mcp${index + 1}`;
  }
};

export const normalizeMcpServers = (servers) => {
  const used = new Set();
  const result = [];
  for (const [index, server] of (Array.isArray(servers) ? servers : []).entries()) {
    if (!server || typeof server !== 'object') continue;
    const url = typeof server.url === 'string' ? server.url.trim() : '';
    if (!url) continue;
    const base = cleanServerName(server.name) || fallbackName(url, index);
    let name = base;
    for (let suffix = 2; used.has(name.toLowerCase()); suffix += 1) {
      const tail = `-${suffix}`;
      name = `${base.slice(0, NAME_MAX - tail.length)}${tail}`;
    }
    used.add(name.toLowerCase());
    const headers = {};
    if (server.headers && typeof server.headers === 'object' && !Array.isArray(server.headers)) {
      for (const [rawName, rawValue] of Object.entries(server.headers)) {
        const headerName = rawName.trim();
        if (!headerName || !['string', 'number'].includes(typeof rawValue)) continue;
        headers[headerName] = String(rawValue).trim();
      }
    }
    const legacyToken = typeof server.token === 'string' ? server.token.trim() : '';
    if (legacyToken && !Object.keys(headers).some((headerName) => headerName.toLowerCase() === 'authorization')) {
      headers.Authorization = legacyToken.startsWith('Bearer ') ? legacyToken : `Bearer ${legacyToken}`;
    }
    result.push({ name, url, headers, ...(server.allowProxy === true ? { allowProxy: true } : {}) });
  }
  return result;
};

export const serversFromSettings = (settings = {}) => {
  const servers = Array.isArray(settings.mcpServers) ? settings.mcpServers.map((server) => ({ ...server })) : [];
  const legacyUrl = typeof settings.mcpUrl === 'string' ? settings.mcpUrl.trim() : '';
  if (legacyUrl && !servers.some((server) => typeof server?.url === 'string' && server.url.trim() === legacyUrl)) {
    servers.push({ url: legacyUrl, token: typeof settings.mcpToken === 'string' ? settings.mcpToken : '' });
  }
  return normalizeMcpServers(servers);
};

export const toolFunctionName = (serverName, toolName) => {
  const cleaned = String(toolName ?? '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'tool';
  const full = `mcp__${serverName}__${cleaned}`;
  if (full.length <= FUNCTION_NAME_MAX) return full;
  let hash = 2166136261;
  for (let index = 0; index < full.length; index += 1) {
    hash = Math.imul(hash ^ full.charCodeAt(index), 16777619);
  }
  return `${full.slice(0, FUNCTION_NAME_MAX - 10)}_${(hash >>> 0).toString(36).slice(0, 8)}`;
};

export function activate(api) {
  const baseFetcher = typeof api.fetch === 'function' ? api.fetch.bind(api) : null;
  const fetcherFor = (config) => (baseFetcher
    ? (target, init) => baseFetcher(target, { ...(init || {}), allowProxy: config.allowProxy === true }, { kind: 'mcp' })
    : undefined);
  let servers = [];
  let statuses = [];
  let generation = 0;
  let pending;

  const connectAll = async (configs) => {
    const normalized = normalizeMcpServers(configs);
    const run = ++generation;
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const settled = await Promise.all(normalized.map(async (config) => {
      const client = new NativeMCPClient(fetcherFor(config));
      client.configure(config.url, config.headers);
      try {
        const tools = await client.connect(controller.signal);
        return { ...config, client, tools };
      } catch (error) {
        return { ...config, error: error?.name === 'AbortError' ? '连接已取消' : (error?.message || String(error)) };
      }
    }));
    if (run !== generation) return { servers: [], totalTools: 0, stale: true };
    pending = undefined;
    servers = settled.filter((server) => !server.error);
    statuses = settled.map(({ name, url, tools, error }) => error
      ? { name, url, error }
      : { name, url, toolCount: tools.length });
    return {
      servers: statuses,
      totalTools: servers.reduce((total, server) => total + server.tools.length, 0),
    };
  };

  // Kept for callers of the previous single-server API. It replaces the active set.
  const connect = async (url, token) => {
    const result = await connectAll([{ url, token }]);
    const failure = result.servers.find((server) => server.error);
    if (failure) throw new Error(failure.error);
    return servers.flatMap((server) => server.tools);
  };

  api.registerService('mcp', {
    connect,
    connectAll,
    configured: (settings) => serversFromSettings(settings ?? api.settings()),
  });
  api.registerToolSource('mcp', () => {
    const used = new Set();
    const tools = [];
    for (const server of servers) {
      for (const tool of server.tools) {
        let name = toolFunctionName(server.name, tool.name);
        for (let suffix = 2; used.has(name); suffix += 1) {
          name = toolFunctionName(server.name, tool.name).slice(0, FUNCTION_NAME_MAX - String(suffix).length - 1) + `-${suffix}`;
        }
        used.add(name);
        tools.push({
          schema: {
            type: 'function',
            function: {
              name,
              description: `[MCP · ${server.name}] ${tool.description || tool.name}`,
              parameters: tool.inputSchema || { type: 'object' },
            },
          },
          approval: true,
          run: (args, { signal }) => server.client.callTool(tool.name, args, signal),
        });
      }
    }
    return tools;
  });
  api.registerCommand('/mcp', '查看远程 MCP 工具', () => {
    if (!servers.length) {
      const failed = statuses.filter((server) => server.error);
      return failed.length
        ? `MCP 连接失败：\n${failed.map((server) => `${server.name}：${server.error}`).join('\n')}`
        : '没有连接 MCP 工具';
    }
    return [
      ...servers.map((server) => [
        `${server.name} (${server.url})`,
        ...server.tools.map((tool) => `  ${tool.name}: ${tool.description || ''}`),
      ].join('\n')),
      ...statuses.filter((server) => server.error).map((server) => `${server.name} 连接失败：${server.error}`),
    ].join('\n\n');
  });
  api.on('mounted', () => {
    const configured = serversFromSettings(api.settings());
    if (!configured.length) return;
    connectAll(configured).then((result) => {
      if (result.stale) return;
      const failed = result.servers.filter((server) => server.error);
      if (failed.length) {
        api.notify('note', `MCP 连接失败：${failed.map((server) => `${server.name}：${server.error}`).join('；')}`);
      }
    }).catch((error) => api.notify('note', `MCP 连接失败：${error.message}`));
  });
  api.signal.addEventListener('abort', () => pending?.abort(), { once: true });
}
