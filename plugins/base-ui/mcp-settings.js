// Settings section for remote MCP servers (rows, headers parsing, test button).

export function createMcpSettings({ api, root, $, listen }) {
  const mcp = api.service('mcp');
  const mcpSection = root.querySelector('[data-feature="mcp"]');
  if (!mcp) mcpSection?.remove();
  let mcpTestId = 0;

  const makeMcpServerRow = (server = {}, index = 0) => {
    const row = document.createElement('div');
    row.className = 'mcp-server-row';
    row.setAttribute('data-mcp-row', '');
    const head = document.createElement('div');
    head.className = 'mcp-server-row-head';
    const title = document.createElement('strong');
    title.className = 'mcp-server-title';
    title.textContent = `MCP Server ${index + 1}`;
    head.append(title);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn-secondary btn-compact';
    remove.dataset.mcpRemove = '';
    remove.title = '删除此 MCP Server';
    remove.textContent = '删除';
    head.append(remove);
    row.append(head);
    const addField = (labelText, control) => {
      const label = document.createElement('label');
      const caption = document.createElement('span');
      caption.textContent = labelText;
      label.append(caption, control);
      row.append(label);
    };
    const input = (type, datasetKey, value, placeholder) => {
      const element = document.createElement('input');
      element.type = type;
      element.autocomplete = 'off';
      element.placeholder = placeholder;
      element.dataset[datasetKey] = '';
      element.value = typeof value === 'string' ? value : '';
      return element;
    };
    addField('名称', input('text', 'mcpName', server.name, `mcp${index + 1}`));
    addField('Endpoint URL (需支持 CORS)', input('url', 'mcpUrl', server.url, 'https://your-mcp-server.example.com/mcp'));
    const headers = document.createElement('textarea');
    headers.rows = 2;
    headers.spellcheck = false;
    headers.autocomplete = 'off';
    headers.placeholder = 'Authorization: Bearer ...\nX-API-Key: ...';
    headers.dataset.mcpHeaders = '';
    headers.value = server.headers && typeof server.headers === 'object'
      ? Object.entries(server.headers).map(([name, value]) => `${name}: ${value}`).join('\n')
      : '';
    addField('自定义 Headers（可选，每行一个 Name: value）', headers);
    const proxyLabel = document.createElement('label');
    proxyLabel.className = 'checkbox-row';
    const proxy = document.createElement('input');
    proxy.type = 'checkbox';
    proxy.dataset.mcpAllowProxy = '';
    proxy.checked = server.allowProxy === true;
    const proxyCaption = document.createElement('span');
    proxyCaption.textContent = '使用工作区代理（默认关闭）';
    proxyLabel.append(proxy, proxyCaption);
    row.append(proxyLabel);
    return row;
  };
  const renderMcpServers = (servers) => {
    const list = $('cfg-mcp-servers');
    if (!list) return;
    list.replaceChildren(...(Array.isArray(servers) ? servers : []).map((server, index) => makeMcpServerRow(server, index)));
  };
  const parseMcpHeaders = (text) => {
    const headers = {};
    for (const [index, raw] of String(text || '').split(/\r?\n/).entries()) {
      const line = raw.trim();
      if (!line) continue;
      const separator = line.indexOf(':');
      if (separator <= 0) throw new Error(`自定义 Headers 第 ${index + 1} 行应为 Name: value`);
      const name = line.slice(0, separator).trim();
      if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
        throw new Error(`自定义 Headers 第 ${index + 1} 行名称无效：${name}`);
      }
      headers[name] = line.slice(separator + 1).trim();
    }
    return headers;
  };
  const collectMcpServers = () => [...($('cfg-mcp-servers')?.querySelectorAll('[data-mcp-row]') || [])].map((row) => ({
    name: row.querySelector('[data-mcp-name]').value.trim(),
    url: row.querySelector('[data-mcp-url]').value.trim(),
    headers: parseMcpHeaders(row.querySelector('[data-mcp-headers]').value),
    ...(row.querySelector('[data-mcp-allow-proxy]')?.checked ? { allowProxy: true } : {}),
  })).filter((server) => server.url);
  const describeMcpResult = (result) => {
    if (!result?.servers?.length) return '未配置 MCP Server';
    const failures = result.servers.filter((server) => server.error);
    const connected = result.servers.length - failures.length;
    const pieces = [];
    if (connected) pieces.push(`已连接 ${connected} 个 MCP Server，共 ${result.totalTools} 个工具`);
    if (failures.length) pieces.push(`${failures.length} 个连接失败：${failures.map((server) => `${server.name}：${server.error}`).join('；')}`);
    return pieces.join('；');
  };

  listen($('btn-add-mcp-server'), 'click', () => {
    const list = $('cfg-mcp-servers');
    if (!list) return;
    const row = makeMcpServerRow({}, list.children.length);
    list.append(row);
    row.querySelector('[data-mcp-url]')?.focus();
  });
  listen($('cfg-mcp-servers'), 'click', (event) => {
    const remove = event.target.closest('[data-mcp-remove]');
    if (remove) remove.closest('[data-mcp-row]')?.remove();
  });
  listen($('btn-test-mcp'), 'click', async () => {
    const status = $('mcp-test-result');
    if (!status) return;
    const testId = ++mcpTestId;
    status.textContent = '正在连接…';
    try {
      const result = await mcp.connectAll(collectMcpServers());
      if (testId === mcpTestId && !result.stale) status.textContent = describeMcpResult(result);
    } catch (error) {
      if (testId === mcpTestId) status.textContent = error.message;
    }
  });

  const resetMcpTest = () => {
    mcpTestId += 1;
    if ($('mcp-test-result')) $('mcp-test-result').textContent = '';
  };

  return { mcp, renderMcpServers, collectMcpServers, resetMcpTest };
}
