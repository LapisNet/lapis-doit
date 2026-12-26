/**
 * js/mcp.js — Pure Native Fetch Client for Streamable HTTP MCP Servers
 * Implements JSON-RPC 2.0 initialize, tools/list, and tools/call directly from the browser.
 * Note: Target MCP server must support Streamable HTTP + CORS.
 */

export class NativeMCPClient {
  constructor(fetcher = (url, init) => globalThis.fetch(url, init)) {
    this.fetcher = typeof fetcher === 'function' ? fetcher : (url, init) => globalThis.fetch(url, init);
    this.url = '';
    this.headers = {};
    this.sessionId = null;
    this.tools = [];
    this.nextId = 1;
  }

  configure(url, customHeaders = {}) {
    this.url = (url || '').trim();
    if (typeof customHeaders === 'string') {
      const token = customHeaders.trim();
      customHeaders = token ? { Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}` } : {};
    }
    this.headers = customHeaders && typeof customHeaders === 'object' && !Array.isArray(customHeaders)
      ? { ...customHeaders }
      : {};
    this.sessionId = null;
    this.tools = [];
  }

  async _rpc(method, params = {}, signal) {
    if (!this.url) throw new Error('MCP URL 未配置');

    const headers = new Headers({
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    });
    try {
      for (const [name, value] of Object.entries(this.headers)) headers.set(name, value);
    } catch (error) {
      throw new Error(`无效的 MCP Header：${error.message}`);
    }
    if (this.sessionId) headers.set('Mcp-Session-Id', this.sessionId);

    const fetcher = this.fetcher;
    const res = await fetcher(this.url, {
      method: 'POST',
      signal,
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: this.nextId++,
        method,
        params,
      }),
    });

    const sid = res.headers.get('Mcp-Session-Id');
    if (sid) this.sessionId = sid;

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 200)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('text/event-stream')) {
      const text = await res.text();
      const dataLines = text
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .filter(Boolean);
      const last = dataLines[dataLines.length - 1];
      const parsed = JSON.parse(last);
      if (parsed.error) throw new Error(parsed.error.message || 'MCP RPC error');
      return parsed.result;
    }

    const json = await res.json();
    if (json.error) throw new Error(json.error.message || 'MCP RPC error');
    return json.result;
  }

  async connect(signal) {
    if (!this.url) return [];
    await this._rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'Lapis DoIt', version: '0.1.0' },
    }, signal);
    const list = await this._rpc('tools/list', {}, signal);
    this.tools = Array.isArray(list?.tools) ? list.tools : [];
    return this.tools;
  }

  async callTool(name, args = {}, signal) {
    const result = await this._rpc('tools/call', { name, arguments: args }, signal);
    if (Array.isArray(result?.content)) {
      return result.content
        .map((c) => (c.type === 'text' ? c.text : JSON.stringify(c)))
        .join('\n');
    }
    return JSON.stringify(result, null, 2);
  }
}
