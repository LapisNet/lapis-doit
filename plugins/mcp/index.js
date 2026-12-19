import { NativeMCPClient } from './client.js';

export function activate(api) {
  let client;
  const connect = async (url, token) => {
    const fetcher = typeof api.fetch === 'function'
      ? (target, init) => api.fetch(target, init, { kind: 'mcp' })
      : undefined;
    const next = new NativeMCPClient(fetcher);
    next.configure(url, token);
    client = next;
    return next.connect();
  };
  api.registerService('mcp', { connect });
  api.registerToolSource('mcp', () => {
    const current = client;
    return (current?.tools || []).map((t) => ({
      schema: { type: 'function', function: { name: `mcp__${t.name}`, description: `[MCP] ${t.description || t.name}`, parameters: t.inputSchema || { type: 'object' } } },
      approval: true,
      run: (args, { signal }) => current.callTool(t.name, args, signal),
    }));
  });
  api.registerCommand('/mcp', '查看远程 MCP 工具', () => client?.tools.map((t) => `${t.name}: ${t.description || ''}`).join('\n') || '没有连接 MCP 工具');
  api.on('mounted', () => {
    const settings = api.settings();
    if (settings.mcpUrl) connect(settings.mcpUrl, settings.mcpToken).catch((err) => api.notify('note', `MCP 连接失败：${err.message}`));
  });
}
