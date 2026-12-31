"""Browser smoke test for the shared Service Worker route API."""
import functools
import http.server
import json
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HANDLER_URL = '/test-service-worker/'

PLUGIN_INDEX = r'''export async function activate(api) {
  api.registerCommand('/sw-ready', 'Wait for service worker routes', async () => {
    await api.serviceWorker.ready();
    document.body.dataset.swReady = String(Number(document.body.dataset.swReady || 0) + 1);
    return 'sw-ready';
  });
  api.serviceWorker.register('test', {
    prefix: './__sw-test/',
    async fetch(request, context) {
      const name = new URL(request.url).pathname.split('/').pop();
      if (name === 'json') return new Response(JSON.stringify({
        method: request.method,
        route: context.route,
        header: request.headers.get('x-sw-test'),
      }), { status: 201, headers: { 'content-type': 'application/json' } });
      if (name === 'asset.js') return new Response('document.body.dataset.asset = "loaded";', {
        headers: { 'content-type': 'text/javascript' },
      });
      if (name === 'page') return new Response('<!doctype html><html><body><h1>SW preview</h1><script src="./asset.js"></script></body></html>', {
        headers: { 'content-type': 'text/html' },
      });
      if (name === 'echo') return new Response(await request.text(), { headers: { 'content-type': 'text/plain' } });
      if (name === 'bytes') return new Response(new Uint8Array([0, 1, 2, 255]));
      if (name === 'redirect') return Response.redirect(new URL('./target', request.url), 302);
      if (name === 'target') return new Response('redirect target', { headers: { 'content-type': 'text/plain' } });
      if (name === 'object') return { status: 200, headers: { 'content-type': 'text/plain', 'x-object': 'yes' }, body: 'plain object' };
      if (name === 'skip' || name === 'fallback') return null;
      if (name === 'fail') throw new Error('boom from sw handler');
      return new Response('missing', { status: 404 });
    },
  });
  api.registerServiceWorkerRoute('fallback', {
    prefix: './__sw-test/',
    priority: -1,
    async fetch(request) {
      if (new URL(request.url).pathname.endsWith('/fallback')) return new Response('fallback route', { status: 202 });
      return null;
    },
  });
  await api.addTemplate({ selector: '#composer-form', position: 'before', html: '<span data-sw-test-ready></span>' });
}'''


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        files = {
            HANDLER_URL + 'plugin.json': json.dumps({
                'id': 'sw-test', 'version': '1.0.0', 'apiVersion': 1, 'entry': './index.js', 'capabilities': ['ui'],
            }),
            HANDLER_URL + 'index.js': PLUGIN_INDEX,
        }
        if self.path in files:
            body = files[self.path].encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json' if self.path.endswith('.json') else 'text/plain; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()


def main():
    handler = functools.partial(Handler, directory=ROOT)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        browser = pw.chromium.launch(channel='msedge')
        page = browser.new_page()
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        page.set_default_timeout(8000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('dialog', lambda dialog: dialog.accept())

        def send(text):
            field = page.locator('#prompt-input')
            field.fill(text)
            field.press('Enter')

        page.goto(base)
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        expect(page.locator('#prompt-input')).to_be_enabled()
        assert page.evaluate('navigator.serviceWorker.controller === null')
        assert page.evaluate('navigator.serviceWorker.getRegistrations().then(rs => rs.length)') == 0

        handler_url = base + HANDLER_URL
        send('/plugin load ' + handler_url)
        expect(page.locator('[data-sw-test-ready]')).to_have_count(1)
        send('/sw-ready')
        expect(page.locator('body')).to_have_attribute('data-sw-ready', '1')
        assert page.evaluate('navigator.serviceWorker.controller !== null')
        assert page.evaluate('navigator.serviceWorker.controller.scriptURL.endsWith("/sw.js")')

        result = page.evaluate('''async () => {
            const response = await fetch('./__sw-test/json', { headers: { 'x-sw-test': 'yes' } });
            return { status: response.status, type: response.headers.get('content-type'), body: await response.json() };
        }''')
        assert result == {
            'status': 201, 'type': 'application/json',
            'body': {'method': 'GET', 'route': 'test', 'header': 'yes'},
        }, result

        page.evaluate('''() => {
            const frame = document.createElement('iframe');
            frame.id = 'sw-preview-frame';
            frame.src = './__sw-test/page';
            document.body.append(frame);
        }''')
        frame = page.frame_locator('#sw-preview-frame')
        expect(frame.locator('h1')).to_have_text('SW preview')
        expect(frame.locator('body')).to_have_attribute('data-asset', 'loaded')

        assert page.evaluate("(async () => (await fetch('./__sw-test/echo', { method: 'POST', body: 'hello-sw' })).text())()") == 'hello-sw'
        assert page.evaluate("(async () => Array.from(new Uint8Array(await (await fetch('./__sw-test/bytes')).arrayBuffer())))()") == [0, 1, 2, 255]

        fallback = page.evaluate('''async () => {
            const response = await fetch('./__sw-test/fallback');
            return { status: response.status, text: await response.text() };
        }''')
        assert fallback == {'status': 202, 'text': 'fallback route'}, fallback

        redirected = page.evaluate('''async () => {
            const response = await fetch('./__sw-test/redirect');
            return { status: response.status, redirected: response.redirected, url: response.url, text: await response.text() };
        }''')
        assert redirected['status'] == 200 and redirected['redirected'] is True, redirected
        assert redirected['url'].endswith('/__sw-test/target'), redirected
        assert redirected['text'] == 'redirect target', redirected

        plain = page.evaluate('''async () => {
            const response = await fetch('./__sw-test/object');
            return { status: response.status, object: response.headers.get('x-object'), text: await response.text() };
        }''')
        assert plain == {'status': 200, 'object': 'yes', 'text': 'plain object'}, plain

        skipped = page.evaluate('''async () => {
            const response = await fetch('./__sw-test/skip');
            return response.status;
        }''')
        assert skipped == 404, skipped

        failed = page.evaluate('''async () => {
            const response = await fetch('./__sw-test/fail');
            return { status: response.status, text: await response.text() };
        }''')
        assert failed['status'] == 500, failed
        assert 'boom from sw handler' in failed['text'], failed

        send('/plugin unload sw-test')
        expect(page.locator('[data-sw-test-ready]')).to_have_count(0)
        removed = page.evaluate('''async () => (await fetch('./__sw-test/json')).status''')
        assert removed == 404, removed

        send('/plugin load ' + handler_url)
        expect(page.locator('[data-sw-test-ready]')).to_have_count(1)
        send('/sw-ready')
        expect(page.locator('body')).to_have_attribute('data-sw-ready', '2')
        page.reload()
        expect(page.locator('[data-sw-test-ready]')).to_have_count(1)
        send('/sw-ready')
        expect(page.locator('body')).to_have_attribute('data-sw-ready', '1')
        expect(page.locator('#sw-preview-frame')).to_have_count(0)
        restored = page.evaluate('''async () => {
            const response = await fetch('./__sw-test/json');
            return { status: response.status, body: await response.json() };
        }''')
        assert restored['status'] == 201 and restored['body']['route'] == 'test', restored

        assert not errors, errors
        browser.close()
        server.shutdown()
    print('Service Worker smoke check passed')


if __name__ == '__main__':
    main()
