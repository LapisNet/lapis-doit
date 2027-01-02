"""Browser smoke test for sandbox Fetch API, workspace proxy, and model API proxy opt-in."""
import functools
import http.server
import json
import os
import re
import threading
import urllib.parse
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def main():
    root = Path(__file__).resolve().parents[1]
    handler = functools.partial(QuietHandler, directory=root)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        browser = pw.chromium.launch(channel=os.environ.get('LAPIS_DOIT_BROWSER_CHANNEL', 'msedge') or None)
        page = browser.new_page()
        page.set_default_timeout(8000)
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.route(base + '/public.txt', lambda route: route.fulfill(
            status=200,
            content_type='text/plain',
            body='network result',
            headers={'Access-Control-Allow-Origin': '*', 'X-Test': 'yes'},
        ))

        def echo(route):
            request = route.request
            route.fulfill(
                status=201,
                content_type='application/json',
                body=json.dumps({
                    'method': request.method,
                    'body': request.post_data,
                    'header': request.headers.get('x-test'),
                }),
                headers={'Access-Control-Allow-Origin': '*'},
            )

        page.route(base + '/echo', echo)
        page.route(base + '/json', lambda route: route.fulfill(
            status=200,
            content_type='application/json',
            body='{"ok":1}',
            headers={'Access-Control-Allow-Origin': '*'},
        ))

        proxied = []

        def proxy(route):
            proxied.append(route.request.url)
            route.fulfill(
                status=200,
                content_type='text/plain',
                body='proxy result',
                headers={'Access-Control-Allow-Origin': '*'},
            )

        page.route(re.compile(re.escape(base) + r'/proxy/.*'), proxy)
        page.goto(base)
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')

        def send(text):
            field = page.locator('#prompt-input')
            field.fill(text)
            field.press('Enter')

        send('!const r = await fetch("' + base + '/public.txt"); console.log(r instanceof Response, r.status, r.ok, r.headers.get("x-test"), await r.text())')
        expect(page.locator('.tool-output').last).to_contain_text('true 200 true yes network result')
        send('!const r = await fetch("' + base + '/echo", { method: "POST", headers: { "x-test": "abc" }, body: "payload" }); const j = await r.json(); console.log(r.status, j.method, j.header, j.body)')
        expect(page.locator('.tool-output').last).to_contain_text('201 POST abc payload')
        send('!const r = await fetch("' + base + '/json"); console.log(JSON.stringify(await r.json()))')
        expect(page.locator('.tool-output').last).to_contain_text('{"ok":1}')

        page.locator('#btn-settings').click()
        page.locator('[data-network-proxy]').fill(base + '/proxy/{url}')
        page.locator('[data-network-save]').click()
        expect(page.locator('[data-network-status]')).to_contain_text('已设置代理')
        page.locator('#btn-close-settings').click()
        send('!const r = await fetch("' + base + '/public.txt"); console.log(r.status, await r.text())')
        expect(page.locator('.tool-output').last).to_contain_text('200 proxy result')
        assert proxied[-1] == base + '/proxy/' + base + '/public.txt', proxied

        proxied.clear()
        page.locator('#btn-settings').click()
        page.locator('[data-network-proxy]').fill(base + '/proxy/?url={urlEncoded}')
        page.locator('[data-network-save]').click()
        page.locator('#btn-close-settings').click()
        send('!console.log(await (await fetch("' + base + '/public.txt")).text())')
        expect(page.locator('.tool-output').last).to_contain_text('proxy result')
        assert proxied[-1] == base + '/proxy/?url=' + urllib.parse.quote(base + '/public.txt', safe=''), proxied

        direct_hits = []
        model_proxy_hits = []

        def sse(reply):
            return 'data: ' + json.dumps({'choices': [{'delta': {'content': reply}}]}) + '\n\ndata: [DONE]\n\n'

        def direct_chat(route):
            direct_hits.append(route.request.url)
            route.fulfill(status=200, content_type='text/event-stream', body=sse('DIRECT REPLY'), headers={'Access-Control-Allow-Origin': '*'})

        def proxy_chat(route):
            model_proxy_hits.append(route.request.url)
            route.fulfill(status=200, content_type='text/event-stream', body=sse('PROXY REPLY'), headers={'Access-Control-Allow-Origin': '*'})

        page.route(base + '/oai/chat/completions', direct_chat)
        page.route(re.compile(re.escape(base) + r'/proxy/.*'), proxy_chat)
        page.locator('#btn-settings').click()
        page.locator('#cfg-provider').select_option('openai')
        page.locator('#cfg-base-url').fill(base + '/oai')
        page.locator('#cfg-model').fill('test-model')
        page.locator('#settings-form button[type=submit]').click()

        page.locator('#btn-settings').click()
        page.locator('[data-network-proxy]').fill(base + '/proxy/{url}')
        page.locator('[data-network-save]').click()
        page.locator('#btn-close-settings').click()
        send('hello direct')
        expect(page.locator('#transcript')).to_contain_text('DIRECT REPLY')
        assert direct_hits, 'model request did not go direct by default'
        assert not model_proxy_hits, model_proxy_hits

        assert not model_proxy_hits, 'model request must never use the workspace proxy'

        assert not errors, errors
        browser.close()
        server.shutdown()
    print('Network proxy smoke check passed')


if __name__ == '__main__':
    main()
