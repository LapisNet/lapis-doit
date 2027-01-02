// Plugin-layer smoke test for multi-server MCP connections, routing, and config parsing.
import assert from 'node:assert/strict';
import { activate, normalizeMcpServers, serversFromSettings, toolFunctionName } from '../plugins/mcp/index.js';
import { parseConfig } from '../js/core/sources.js';

const calls = [];
const failUrls = new Set();
const catalog = {
  'https://alpha.example/mcp': [
    { name: 'search', description: 'Search alpha', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
    { name: 'read.note', description: 'Read alpha note' },
  ],
  'https://beta.example/mcp': [{ name: 'echo', description: 'Echo beta' }],
  'https://legacy.example/mcp': [{ name: 'legacy_tool', description: 'Legacy' }],
};

const json = (value, headers = {}) => new Response(JSON.stringify(value), {
  headers: { 'content-type': 'application/json', ...headers },
});

const mockFetch = async (url, init) => {
  const body = JSON.parse(init.body);
  const headers = new Headers(init.headers);
  calls.push({
    url, method: body.method, name: body.params?.name, allowProxy: init.allowProxy,
    auth: headers.get('authorization'), tenant: headers.get('x-tenant'), apiKey: headers.get('x-api-key'),
  });
  if (failUrls.has(url)) return new Response('offline', { status: 503 });
  if (body.method === 'initialize') return json({ jsonrpc: '2.0', id: body.id, result: {} }, { 'Mcp-Session-Id': `sid-${new URL(url).hostname}` });
  if (body.method === 'tools/list') return json({ jsonrpc: '2.0', id: body.id, result: { tools: catalog[url] || [] } });
  if (body.method === 'tools/call') return json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: `${url} -> ${body.params.name}(${JSON.stringify(body.params.arguments)})` }] } });
  throw new Error(`unexpected method ${body.method}`);
};

const services = {};
const notes = [];
let toolSource;
const commands = {};
let settings = {};
const api = {
  fetch: (url, init) => mockFetch(url, init instanceof Request ? { ...init, body: init.body } : init),
  registerService: (name, service) => { services[name] = service; },
  registerToolSource: (name, source) => { assert.equal(name, 'mcp'); toolSource = source; },
  registerCommand: (name, desc, run) => { commands[name] = run; },
  settings: () => settings,
  notify: (name, detail) => notes.push({ name, detail }),
  on: (name, handler) => { api.listeners[name] = handler; },
  listeners: {},
  signal: new AbortController().signal,
};
activate(api);
const mcp = services.mcp;

// Normalization and legacy settings migration.
assert.deepEqual(normalizeMcpServers([{ name: 'Same', url: ' https://a.example/mcp ', token: ' t ' }, { name: 'same', url: 'https://b.example/mcp' }, { url: ' ' }]), [
  { name: 'Same', url: 'https://a.example/mcp', headers: { Authorization: 'Bearer t' } },
  { name: 'same-2', url: 'https://b.example/mcp', headers: {} },
]);
assert.deepEqual(normalizeMcpServers([{ url: 'https://c.example/mcp', token: 'ignored', headers: { 'X-API-Key': ' key ', Authorization: 'Basic abc' } }])[0].headers, {
  'X-API-Key': 'key', Authorization: 'Basic abc',
});
assert.deepEqual(normalizeMcpServers([{ url: 'http://127.0.0.1:8080/mcp' }, { url: 'https://localhost:3000/mcp' }]).map((server) => server.name), ['mcp1', 'localhost']);
assert.deepEqual(normalizeMcpServers([{ name: 'Proxy', url: 'https://proxy.example/mcp', allowProxy: true }]), [
  { name: 'Proxy', url: 'https://proxy.example/mcp', headers: {}, allowProxy: true },
]);
assert.deepEqual(serversFromSettings({ mcpUrl: 'https://legacy.example/mcp', mcpToken: ' old ' }), [
  { name: 'legacy', url: 'https://legacy.example/mcp', headers: { Authorization: 'Bearer old' } },
]);
assert.deepEqual(serversFromSettings({
  mcpServers: [{ name: 'alpha', url: 'https://alpha.example/mcp' }],
  mcpUrl: 'https://legacy.example/mcp',
  mcpToken: 'old',
}).map((server) => server.name), ['alpha', 'legacy']);
assert.equal(serversFromSettings({ mcpServers: [{ name: 'alpha', url: 'https://alpha.example/mcp' }], mcpUrl: 'https://alpha.example/mcp' }).length, 1);

// Two servers connect at once and both contribute tools.
const result = await mcp.connectAll([
  { name: 'alpha', url: 'https://alpha.example/mcp', token: 'alpha-secret', headers: { 'X-Tenant': 'alpha-team' } },
  { name: 'beta', url: 'https://beta.example/mcp', allowProxy: true, headers: { Authorization: 'Bearer beta-secret', 'X-API-Key': 'beta-key' } },
]);
assert.equal(result.stale, undefined);
assert.equal(result.totalTools, 3);
assert.deepEqual(result.servers.map((server) => [server.name, server.toolCount, server.error]), [
  ['alpha', 2, undefined], ['beta', 1, undefined],
]);
const tools = toolSource();
assert.deepEqual(tools.map((tool) => tool.schema.function.name), ['mcp__alpha__search', 'mcp__alpha__read_note', 'mcp__beta__echo']);
assert.match(tools[0].schema.function.description, /alpha/);
assert.equal(tools[0].approval, true);
assert.deepEqual(tools[0].schema.function.parameters, { type: 'object', properties: { q: { type: 'string' } } });
assert.match(await tools[0].run({ q: 'hello' }, { signal: new AbortController().signal }), /alpha\.example.*search/);
assert.match(await tools[2].run({ text: 'hi' }, { signal: new AbortController().signal }), /beta\.example.*echo/);
const initializeCalls = calls.filter((call) => call.method === 'initialize');
assert.deepEqual(new Set(initializeCalls.map((call) => call.url)), new Set(['https://alpha.example/mcp', 'https://beta.example/mcp']));
assert.equal(calls.find((call) => call.url === 'https://alpha.example/mcp').auth, 'Bearer alpha-secret');
assert.equal(calls.find((call) => call.url === 'https://alpha.example/mcp').tenant, 'alpha-team');
assert.equal(calls.find((call) => call.url === 'https://beta.example/mcp').auth, 'Bearer beta-secret');
assert.equal(calls.find((call) => call.url === 'https://beta.example/mcp').apiKey, 'beta-key');
assert.equal(calls.find((call) => call.url === 'https://alpha.example/mcp').allowProxy, false);
assert.ok(calls.filter((call) => call.url === 'https://beta.example/mcp').every((call) => call.allowProxy === true));
assert.match(commands['/mcp'](), /alpha \(https:\/\/alpha\.example\/mcp\)[\s\S]*search[\s\S]*beta \(https:\/\/beta\.example\/mcp\)[\s\S]*echo/);

// One failing server leaves the other server's tools available.
failUrls.add('https://broken.example/mcp');
const partial = await mcp.connectAll([
  { name: 'alpha', url: 'https://alpha.example/mcp' },
  { name: 'broken', url: 'https://broken.example/mcp' },
  { name: 'beta', url: 'https://beta.example/mcp' },
]);
assert.equal(partial.totalTools, 3);
assert.deepEqual(partial.servers.map((server) => [server.name, Boolean(server.error)]), [['alpha', false], ['broken', true], ['beta', false]]);
assert.deepEqual(toolSource().map((tool) => tool.schema.function.name), ['mcp__alpha__search', 'mcp__alpha__read_note', 'mcp__beta__echo']);
assert.match(commands['/mcp'](), /broken 连接失败：MCP HTTP 503/);
failUrls.delete('https://broken.example/mcp');

// Old single-server connect still works and replaces the active set.
const legacyTools = await mcp.connect('https://legacy.example/mcp', 'legacy-secret');
assert.deepEqual(legacyTools.map((tool) => tool.name), ['legacy_tool']);
assert.deepEqual(toolSource().map((tool) => tool.schema.function.name), ['mcp__legacy__legacy_tool']);
assert.equal(calls.filter((call) => call.url === 'https://legacy.example/mcp').at(-1).auth, 'Bearer legacy-secret');

// cleared configuration clears tools
await mcp.connectAll([]);
assert.deepEqual(toolSource(), []);
assert.equal(commands['/mcp'](), '没有连接 MCP 工具');

// Long names fit provider limits, and preset config strips tokens.
assert.ok(toolFunctionName('a'.repeat(24), 'b'.repeat(100)).length <= 64);
const parsed = parseConfig({
  apiVersion: 1, plugins: [],
  settings: { mcpServers: [{ name: 'alpha', url: ' https://alpha.example/mcp ', token: 'must-not-leak', headers: { 'X-Secret': 'must-not-leak' }, extra: true }] },
});
assert.deepEqual(parsed.settings.mcpServers, [{ name: 'alpha', url: 'https://alpha.example/mcp' }]);
assert.equal(parsed.settings.mcpToken, undefined);
const parsedProxy = parseConfig({
  apiVersion: 1, plugins: [],
  settings: { mcpServers: [{ name: 'alpha', url: 'https://alpha.example/mcp', allowProxy: true, token: 'must-not-leak', headers: { 'X-Secret': 'must-not-leak' } }] },
});
assert.deepEqual(parsedProxy.settings.mcpServers, [{ name: 'alpha', url: 'https://alpha.example/mcp', allowProxy: true }]);
assert.throws(() => parseConfig({ apiVersion: 1, plugins: [], settings: { mcpServers: [{ url: 42 }] } }), /mcpServers/);
assert.throws(() => parseConfig({ apiVersion: 1, plugins: [], settings: { mcpServers: [{ url: 'https://a.example/mcp', allowProxy: 'yes' }] } }), /mcpServers/);

// Mounted hook connects configured servers.
settings = { mcpServers: [{ name: 'alpha', url: 'https://alpha.example/mcp' }, { name: 'beta', url: 'https://beta.example/mcp' }], mcpUrl: '', mcpToken: '' };
api.listeners.mounted();
await new Promise((resolve) => setTimeout(resolve, 50));
assert.equal(toolSource().length, 3);
assert.equal(notes.length, 0);

console.log('MCP plugin smoke check passed');
