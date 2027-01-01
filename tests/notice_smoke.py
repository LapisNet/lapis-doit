"""Browser smoke test for the first-visit notice plugin."""
import functools
import http.server
import os
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SEEN_KEY = 'lapis-doit_notice_seen_v1'


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def main():
    handler = functools.partial(QuietHandler, directory=ROOT)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        channel = os.environ.get('LAPIS_DOIT_BROWSER_CHANNEL', 'msedge')
        browser = pw.chromium.launch(channel=channel or None)
        page = browser.new_page(viewport={'width': 1280, 'height': 820})
        page.set_default_timeout(8000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        field = page.locator('#prompt-input')
        notice = page.locator('#lapis-doit-notice')

        page.goto(base)
        expect(field).to_be_enabled()
        expect(notice).to_be_visible()
        dont_show = notice.locator('[data-notice-dont-show]')
        expect(dont_show).not_to_be_checked()
        assert dont_show.evaluate('el => getComputedStyle(el).flexDirection') == 'row'
        assert page.evaluate('(key) => localStorage.getItem(key)', SEEN_KEY) is None

        notice_text = notice.inner_text()
        for expected in (
            'Lapis DoIt', '安全说明', '当前限制与解决方案', '插件一览', '项目与社区',
            '跨域', 'corsfix', 'Shell', 'run_js', '持久化', 'local-files',
            'terminal', 'claudecode-like-ui', 'LapisNet', '822693016', '欢迎 PR 和 Issue',
            '欢迎各位开发者加入我们（LapisNet）', '想寻找一家中转站合作', '以后不再提示', '双向同步',
        ):
            assert expected in notice_text, expected

        def link_text(href):
            return notice.locator(f'a[href="{href}"]').inner_text()

        assert link_text('https://github.com/LapisNet/lapis-doit') == 'github.com/LapisNet/lapis-doit'
        assert link_text('https://code.lapis-net.top/neolapis/lapis-doit') == 'code.lapis-net.top/neolapis/lapis-doit'
        assert link_text('https://doit-doc.lapis-net.top/') == 'doit-doc.lapis-net.top'
        for link in notice.locator('a').all():
            assert link.get_attribute('target') == '_blank'
            assert 'noopener' in (link.get_attribute('rel') or '')

        notice.locator('[data-notice-close]').click()
        expect(notice).to_be_hidden()
        page.wait_for_function("(key) => localStorage.getItem(key) === null", arg=SEEN_KEY)
        expect(field).to_be_enabled()

        page.reload()
        expect(field).to_be_enabled()
        expect(notice).to_be_visible()
        expect(dont_show).not_to_be_checked()
        dont_show.check()
        notice.locator('[data-notice-close]').click()
        expect(notice).to_be_hidden()
        page.wait_for_function("(key) => localStorage.getItem(key) === '1'", arg=SEEN_KEY)

        page.reload()
        expect(field).to_be_enabled()
        expect(notice).to_be_hidden()
        assert notice.evaluate('(dialog) => dialog.open') is False

        page.evaluate('(key) => localStorage.removeItem(key)', SEEN_KEY)
        page.reload()
        expect(field).to_be_enabled()
        expect(notice).to_be_visible()
        expect(dont_show).not_to_be_checked()
        page.keyboard.press('Escape')
        expect(notice).to_be_hidden()
        page.wait_for_function("(key) => localStorage.getItem(key) === null", arg=SEEN_KEY)

        page.reload()
        expect(field).to_be_enabled()
        expect(notice).to_be_visible()
        expect(dont_show).not_to_be_checked()
        dont_show.check()
        page.keyboard.press('Escape')
        expect(notice).to_be_hidden()
        page.wait_for_function("(key) => localStorage.getItem(key) === '1'", arg=SEEN_KEY)

        assert not errors, errors
        browser.close()
        server.shutdown()
    print('Notice smoke check passed')


if __name__ == '__main__':
    main()
