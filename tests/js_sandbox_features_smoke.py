"""Browser smoke test for JSZip and Service Worker routes exposed to the JS sandbox."""
import functools
import http.server
import json
import os
import threading
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
JSZIP_URL = 'https://esm.sh/jszip@3.10.1?bundle'


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def wait_fetch_status(page, path, expected, timeout=10000):
    deadline = time.monotonic() + timeout / 1000
    status = None
    while time.monotonic() < deadline:
        status = page.evaluate(
            "async (path) => { try { return (await fetch(path, { cache: 'no-store' })).status; } catch { return 0; } }",
            path,
        )
        if status == expected:
            return
        time.sleep(0.05)
    raise AssertionError(f'{path}: expected HTTP {expected}, got {status}')


def main():
    handler = functools.partial(QuietHandler, directory=ROOT)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        channel = os.environ.get('LAPIS_DOIT_BROWSER_CHANNEL', 'msedge')
        browser = pw.chromium.launch(channel=channel or None)
        page = browser.new_page()
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        page.set_default_timeout(12000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('dialog', lambda dialog: dialog.accept())

        page.route(JSZIP_URL, lambda route: route.fulfill(
            status=200,
            content_type='application/javascript',
            headers={'Access-Control-Allow-Origin': '*'},
            body='''export default class JSZip {
              constructor(){ this.entries = [] }
              file(name, content){ this.entries.push(name + '=' + content); return this }
              folder(name){ this.entries.push(name + '/'); return this }
              async generateAsync(){ return new Uint8Array([80, 75, 3, 4, ...new TextEncoder().encode(this.entries.join('|'))]) }
            }''',
        ))

        page.goto(base)
        expect(page.locator('#prompt-input')).to_be_enabled()
        field = page.locator('#prompt-input')

        def run(code):
            field.fill('!' + code)
            field.press('Enter')

        def run_ok(code, marker):
            run(code)
            output = page.locator('.tool-output').last
            expect(output).to_contain_text(marker)
            expect(output).to_contain_text('[exit_code: 0]')
            expect(field).to_be_enabled()

        # JSZip is injected as a global and can also be loaded with require('jszip').
        run_ok(
            '''
            const direct = new JSZip();
            direct.file('a.txt', 'hello');
            const bytes = await direct.generateAsync();
            const ViaRequire = await require('jszip');
            const indirect = new ViaRequire();
            indirect.file('b.txt', 'bye');
            const bytes2 = await indirect.generateAsync();
            console.log('jszip-ok', Array.from(bytes.slice(0, 4)).join(','), new TextDecoder().decode(bytes.slice(4)),
              Array.from(bytes2.slice(0, 4)).join(','), new TextDecoder().decode(bytes2.slice(4)));
            ''',
            'jszip-ok 80,75,3,4 a.txt=hello 80,75,3,4 b.txt=bye',
        )

        # A route registered inside run_js stays alive after the script resolves.
        run_ok(
            '''
            const unregister = await serviceWorker.register('smoke', {
              prefix: '__sandbox-smoke/',
              async fetch(request, context) {
                const pathname = new URL(request.url).pathname;
                if (pathname.endsWith('/json')) {
                  const body = request.method === 'POST' ? await request.text() : '';
                  return new Response(JSON.stringify({
                    method: request.method,
                    route: context.route,
                    header: request.headers.get('x-sandbox-test'),
                    body,
                  }), { status: 201, headers: { 'content-type': 'application/json', 'x-from-sandbox': 'yes' } });
                }
                if (pathname.endsWith('/object')) {
                  return { status: 202, headers: { 'content-type': 'text/plain', 'x-object': 'yes' }, body: 'plain object' };
                }
                if (pathname.endsWith('/stop')) {
                  await unregister();
                  return new Response('stopping');
                }
                if (pathname.endsWith('/skip')) return null;
                return new Response('same worker', { headers: { 'content-type': 'text/plain' } });
              },
            });
            await serviceWorker.ready();
            console.log('sw-registered', typeof unregister, serviceWorker.supported, sw === serviceWorker);
            ''',
            'sw-registered function true true',
        )
        page.wait_for_function('navigator.serviceWorker.controller !== null')

        result = page.evaluate('''async () => {
            const read = async (path, init) => {
              const response = await fetch(path, init);
              return { status: response.status, body: await response.text(), header: response.headers.get('x-from-sandbox') };
            };
            return {
              base: await read('/__sandbox-smoke/hello'),
              json: await read('/__sandbox-smoke/json', { method: 'POST', headers: { 'x-sandbox-test': 'abc' }, body: 'payload' }),
              object: await read('/__sandbox-smoke/object'),
              skip: await read('/__sandbox-smoke/skip'),
            };
        }''')
        assert result['base'] == {'status': 200, 'body': 'same worker', 'header': None}, result
        assert result['json']['status'] == 201 and result['json']['header'] == 'yes', result
        payload = json.loads(result['json']['body'])
        assert payload == {'method': 'POST', 'route': 'smoke', 'header': 'abc', 'body': 'payload'}, payload
        assert result['object'] == {'status': 202, 'body': 'plain object', 'header': None}, result
        assert result['skip']['status'] == 404, result

        # Unregistering the only route releases the kept-alive worker and removes the route.
        stopped = page.evaluate("async () => (await fetch('/__sandbox-smoke/stop')).text()")
        assert stopped == 'stopping', stopped
        wait_fetch_status(page, '/__sandbox-smoke/hello', 404)
        assert not errors, errors
        browser.close()
        server.shutdown()
    print('JS sandbox features smoke check passed')


if __name__ == '__main__':
    main()
