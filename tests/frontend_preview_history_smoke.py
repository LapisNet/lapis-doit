"""Browser smoke test for the adaptive frontend-preview URL history bar."""
import functools
import http.server
import os
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
STORAGE_KEY = 'lapis-doit_preview_v1:default'

SNAPSHOT = '''() => {
  const list = document.querySelector('.frontend-preview-task-list');
  const mains = [...document.querySelectorAll('.frontend-preview-task-main')];
  let fiveCh = 0;
  if (mains.length) {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;width:5ch;';
    mains[0].append(probe);
    fiveCh = probe.getBoundingClientRect().width;
    probe.remove();
  }
  const widths = mains.map((main) => main.getBoundingClientRect().width);
  const saved = JSON.parse(localStorage.getItem('lapis-doit_preview_v1:default') || 'null');
  return {
    count: mains.length,
    widths,
    fiveCh,
    barWidth: list.clientWidth,
    scrollWidth: list.scrollWidth,
    overflowX: getComputedStyle(list).overflowX,
    savedUrls: (saved?.history || []).map((item) => typeof item === 'string' ? item : item.url),
  };
}'''


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def assert_fits(snapshot, urls):
    count = snapshot['count']
    assert count > 0, snapshot
    assert snapshot['overflowX'] == 'hidden', snapshot
    assert snapshot['scrollWidth'] <= snapshot['barWidth'], snapshot
    assert min(snapshot['widths']) > snapshot['fiveCh'], snapshot
    assert max(snapshot['widths']) - min(snapshot['widths']) <= 0.5, snapshot
    assert snapshot['savedUrls'] == urls[len(urls) - count:], snapshot


def main():
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(QuietHandler, directory=ROOT)) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        channel = os.environ.get('LAPIS_DOIT_BROWSER_CHANNEL', 'msedge')
        browser = pw.chromium.launch(channel=channel or None)
        page = browser.new_page(viewport={'width': 1280, 'height': 820})
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        page.set_default_timeout(6000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))

        page.goto(base)
        expect(page.locator('#prompt-input')).to_be_enabled()
        urls = [f'https://example.com/history/{index}' for index in range(30)]
        page.evaluate(
            "(urls) => localStorage.setItem('lapis-doit_preview_v1:default', JSON.stringify({ bindings: {}, history: urls, lastTarget: '' }))",
            urls,
        )
        page.reload()
        expect(page.locator('#prompt-input')).to_be_enabled()
        page.locator('[data-fp-toggle]').click()
        expect(page.locator('[data-fp-tasks]')).to_be_visible()
        tasks = page.locator('.frontend-preview-task')
        page.wait_for_function("document.querySelectorAll('.frontend-preview-task').length < 30")

        # Docked mode: entries shrink to fit instead of scrolling, and the oldest ones are pruned.
        docked = page.evaluate(SNAPSHOT)
        assert_fits(docked, urls)
        assert 1 < docked['count'] < len(urls), docked

        # Floating window: narrower space keeps shrinking entries and pruning the oldest history.
        page.locator('[data-fp-mode]').click()
        expect(page.locator('[data-fp-mode]')).to_have_text('标签页')
        page.locator('[data-fp-menu-toggle]').click()
        expect(page.locator('[data-fp-menu-popover]')).to_be_visible()
        page.wait_for_function("(count) => document.querySelectorAll('.frontend-preview-task').length < count", arg=docked['count'])
        floating = page.evaluate(SNAPSHOT)
        assert_fits(floating, urls)
        assert floating['count'] < docked['count'], floating

        # Changing the iframe preset must not move or resize the fixed menu history list.
        page.locator('[data-fp-menu-size]').select_option('phone')
        expect(page.locator('.frontend-preview')).to_have_attribute('data-window-size', 'phone')
        phone = page.evaluate(SNAPSHOT)
        assert_fits(phone, urls)
        assert phone['count'] == floating['count'], (floating, phone)
        assert phone['widths'] == floating['widths'], (floating, phone)

        # Changing back to default preserves the menu history list and its entries.
        page.locator('[data-fp-menu-size]').select_option('default')
        expect(page.locator('.frontend-preview')).to_have_attribute('data-window-size', 'default')
        page.wait_for_function("() => document.querySelectorAll('.frontend-preview-task-main')[0]?.getBoundingClientRect().width > 70")
        wider = page.evaluate(SNAPSHOT)
        assert_fits(wider, urls)
        assert wider['count'] == phone['count'], wider

        page.locator('[data-fp-menu-mode]').click()
        expect(page.locator('[data-fp-mode]')).to_have_text('小窗')
        expect(page.locator('[data-fp-menu-popover]')).to_be_hidden()
        expect(page.locator('[data-fp-tasks]')).to_be_attached()
        assert page.locator('[data-fp-tasks]').evaluate('el => el.parentElement.classList.contains("frontend-preview")')
        page.wait_for_function("() => document.querySelectorAll('.frontend-preview-task-main')[0]?.getBoundingClientRect().width > 120")
        docked_again = page.evaluate(SNAPSHOT)
        assert_fits(docked_again, urls)
        assert docked_again['count'] == phone['count'], docked_again

        # Closing and reopening the panel must not prune history while the bar has no width.
        page.locator('[data-fp-close]').click()
        expect(page.locator('.frontend-preview')).to_be_hidden()
        page.locator('[data-fp-toggle]').click()
        expect(page.locator('[data-fp-tasks]')).to_be_visible()
        reopened = page.evaluate(SNAPSHOT)
        assert_fits(reopened, urls)
        assert reopened['count'] == docked_again['count'], reopened
        expect(tasks).to_have_count(reopened['count'])
        assert not errors, errors
        browser.close()
        server.shutdown()

    print('Frontend preview history smoke check passed')


if __name__ == '__main__':
    main()
