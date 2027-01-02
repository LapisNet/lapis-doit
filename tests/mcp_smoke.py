"""Browser smoke test for configuring and connecting multiple MCP servers."""
from contextlib import contextmanager
import functools
import http.server
import json
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


@contextmanager
def serving(server):
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        thread.join()


def main():
    root = Path(__file__).resolve().parents[1]
    handler = functools.partial(QuietHandler, directory=root)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, serving(server), sync_playwright() as pw:
        base = f'http://127.0.0.1:{server.server_port}'
        browser = pw.chromium.launch(channel='msedge')
        page = browser.new_page()
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        page.set_default_timeout(8000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))

        mcp_tools = {
            'alpha': [
                {'name': 'search', 'description': 'Search alpha', 'inputSchema': {'type': 'object', 'properties': {'q': {'type': 'string'}}}},
                {'name': 'read.note', 'description': 'Read alpha note'},
            ],
            'beta': [{'name': 'echo', 'description': 'Echo beta'}],
        }
        mcp_requests = []

        def mcp_handler(tag):
            def handle(route):
                request = route.request
                if request.method == 'OPTIONS':
                    route.fulfill(status=204, headers={'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*'})
                    return
                body = request.post_data_json
                mcp_requests.append({
                    'tag': tag, 'method': body['method'],
                    'auth': request.headers.get('authorization'),
                    'tenant': request.headers.get('x-tenant'),
                    'apiKey': request.headers.get('x-api-key'),
                })
                if body['method'] == 'tools/list':
                    result = {'tools': mcp_tools[tag]}
                elif body['method'] == 'tools/call':
                    result = {'content': [{'type': 'text', 'text': f'{tag}: {body["params"]["name"]}'}]}
                else:
                    result = {}
                route.fulfill(status=200, content_type='application/json',
                              headers={'Mcp-Session-Id': f'session-{tag}'},
                              body=json.dumps({'jsonrpc': '2.0', 'id': body['id'], 'result': result}))
            return handle

        page.route(base + '/mock-mcp/alpha', mcp_handler('alpha'))
        page.route(base + '/mock-mcp/beta', mcp_handler('beta'))
        model_requests = []

        def chat(route):
            model_requests.append(route.request.post_data_json)
            route.fulfill(status=200, content_type='text/event-stream',
                          body='data: ' + json.dumps({'choices': [{'delta': {'content': 'ok'}}]}) + '\n\ndata: [DONE]\n\n')

        page.route(base + '/api/chat/completions', chat)
        page.goto(base)
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        page.locator('#btn-settings').click()
        expect(page.locator('[data-feature="mcp"]')).to_be_visible()
        rows = page.locator('#cfg-mcp-servers [data-mcp-row]')
        expect(rows).to_have_count(0)
        page.locator('#cfg-base-url').fill(base + '/api')
        page.locator('#cfg-model').fill('stub-model')
        page.locator('#btn-add-mcp-server').click()
        expect(rows).to_have_count(1)
        rows.nth(0).locator('[data-mcp-name]').fill('alpha')
        rows.nth(0).locator('[data-mcp-url]').fill(base + '/mock-mcp/alpha')
        expect(rows.nth(0).locator('[data-mcp-token]')).to_have_count(0)
        rows.nth(0).locator('[data-mcp-headers]').fill('Authorization: Bearer alpha-token\nX-Tenant: alpha-team')
        expect(rows.nth(0).locator('[data-mcp-allow-proxy]')).not_to_be_checked()
        rows.nth(0).locator('[data-mcp-allow-proxy]').check()
        page.locator('#btn-add-mcp-server').click()
        expect(rows).to_have_count(2)
        rows.nth(1).locator('[data-mcp-name]').fill('beta')
        rows.nth(1).locator('[data-mcp-url]').fill(base + '/mock-mcp/beta')
        rows.nth(1).locator('[data-mcp-headers]').fill('X-API-Key: beta-key')
        page.locator('#btn-test-mcp').click()
        expect(page.locator('#mcp-test-result')).to_contain_text('已连接 2 个 MCP Server，共 3 个工具')
        assert any(item['tag'] == 'alpha' and item['auth'] == 'Bearer alpha-token' and item['tenant'] == 'alpha-team' for item in mcp_requests)
        assert any(item['tag'] == 'beta' and item['apiKey'] == 'beta-key' and item['auth'] is None for item in mcp_requests)
        page.locator('#settings-form button[type=submit]').click()
        expect(page.locator('#settings-dialog')).to_be_hidden()
        saved = page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1'))")
        assert saved['baseUrl'] == base + '/api' and saved['model'] == 'stub-model', saved
        assert saved['mcpServers'] == [
            {'name': 'alpha', 'url': base + '/mock-mcp/alpha', 'headers': {'Authorization': 'Bearer alpha-token', 'X-Tenant': 'alpha-team'}, 'allowProxy': True},
            {'name': 'beta', 'url': base + '/mock-mcp/beta', 'headers': {'X-API-Key': 'beta-key'}},
        ], saved

        page.reload()
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        page.locator('#prompt-input').fill('/mcp')
        page.locator('#prompt-input').press('Enter')
        transcript = page.locator('#transcript')
        expect(transcript).to_contain_text('alpha (' + base + '/mock-mcp/alpha)')
        expect(transcript).to_contain_text('beta (' + base + '/mock-mcp/beta)')
        expect(transcript).to_contain_text('search: Search alpha')
        expect(transcript).to_contain_text('echo: Echo beta')

        # Reopening shows the saved rows, editable and removable.
        page.locator('#btn-settings').click()
        expect(rows).to_have_count(2)
        expect(rows.nth(0).locator('[data-mcp-name]')).to_have_value('alpha')
        expect(rows.nth(1).locator('[data-mcp-url]')).to_have_value(base + '/mock-mcp/beta')
        expect(rows.nth(0).locator('[data-mcp-headers]')).to_have_value('Authorization: Bearer alpha-token\nX-Tenant: alpha-team')
        expect(rows.nth(1).locator('[data-mcp-headers]')).to_have_value('X-API-Key: beta-key')
        expect(rows.nth(0).locator('[data-mcp-allow-proxy]')).to_be_checked()
        expect(rows.nth(1).locator('[data-mcp-allow-proxy]')).not_to_be_checked()
        page.locator('#btn-close-settings').click()
        expect(page.locator('#settings-dialog')).to_be_hidden()

        page.locator('#prompt-input').fill('hello')
        page.locator('#prompt-input').press('Enter')
        expect(transcript).to_contain_text('ok')
        names = {tool['function']['name'] for tool in model_requests[-1]['tools']}
        assert {'mcp__alpha__search', 'mcp__alpha__read_note', 'mcp__beta__echo'} <= names, sorted(names)

        # Removing a row updates the saved list and the tools offered on the next mount.
        page.locator('#btn-settings').click()
        expect(rows).to_have_count(2)
        rows.nth(1).locator('[data-mcp-remove]').click()
        expect(rows).to_have_count(1)
        page.locator('#btn-test-mcp').click()
        expect(page.locator('#mcp-test-result')).to_contain_text('已连接 1 个 MCP Server，共 2 个工具')
        page.locator('#settings-form button[type=submit]').click()
        expect(page.locator('#settings-dialog')).to_be_hidden()
        saved = page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1'))")
        assert [server['name'] for server in saved['mcpServers']] == ['alpha'], saved
        page.reload()
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        page.locator('#prompt-input').fill('/mcp')
        page.locator('#prompt-input').press('Enter')
        expect(page.locator('#transcript')).to_contain_text('alpha (' + base + '/mock-mcp/alpha)')
        expect(page.locator('#transcript')).not_to_contain_text('beta (')
        assert not errors, errors
        browser.close()
    print('MCP browser smoke check passed')


if __name__ == '__main__':
    main()
