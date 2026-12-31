"""Browser smoke test for the terminal plugin's theme-driven styling and overrides."""
import functools
import http.server
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class QuietServer(http.server.ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        pass


STYLE_PROBE = '''() => {
    const root = document.documentElement;
    const panel = document.querySelector('.sandbox-terminal');
    const cs = getComputedStyle(panel);
    const probe = document.createElement('div');
    document.body.append(probe);
    probe.style.background = 'var(--bg-panel)';
    const panelBg = getComputedStyle(probe).backgroundColor;
    probe.style.background = 'var(--bg)';
    const logBg = getComputedStyle(probe).backgroundColor;
    probe.style.color = 'var(--text)';
    const text = getComputedStyle(probe).color;
    probe.style.color = '';
    probe.style.boxShadow = '0 18px 70px #0008';
    const expectedShadow = getComputedStyle(probe).boxShadow;
    probe.remove();
    return {
        theme: root.dataset.theme,
        skin: root.dataset.skin,
        panelBg: cs.backgroundColor,
        panelColor: cs.color,
        expectedPanelBg: panelBg,
        expectedText: text,
        expectedLogBg: logBg,
        logBg: getComputedStyle(panel.querySelector('.sandbox-terminal-log')).backgroundColor,
        panelRadius: cs.borderRadius,
        buttonRadius: getComputedStyle(panel.querySelector('button')).borderRadius,
        boxShadow: cs.boxShadow,
        expectedShadow,
        position: cs.position,
        classes: panel.className,
    };
}'''


def main():
    handler = functools.partial(Handler, directory=str(ROOT))
    with QuietServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        browser = pw.chromium.launch(channel='msedge')
        page = browser.new_page()
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        page.set_default_timeout(12000)
        page.on('dialog', lambda dialog: dialog.accept())
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))

        page.goto(base)
        page.evaluate("localStorage.setItem('lapis-doit_settings_v1', JSON.stringify({ theme: 'light' }))")
        page.reload()
        expect(page.locator('#prompt-input')).to_be_enabled()
        field = page.locator('#prompt-input')
        field.fill('/plugin load terminal')
        field.press('Enter')
        expect(page.locator('[data-terminal-open]')).to_be_visible()
        expect(page.locator('[data-terminal-black]')).to_have_count(0)

        for pattern in ('https://esm.sh/@xterm/**', 'https://cdn.jsdelivr.net/npm/@xterm/**'):
            page.route(pattern, lambda route: route.abort())
        page.locator('[data-terminal-open]').click()
        panel = page.locator('.sandbox-terminal')
        expect(panel).to_be_visible()
        page.wait_for_timeout(300)

        docked = page.evaluate(STYLE_PROBE)
        assert docked['theme'] == 'light' and docked['skin'] == 'neolapis', docked
        assert 'is-docked' in docked['classes'] and 'follow-theme' not in docked['classes'], docked
        assert docked['panelBg'] == docked['expectedPanelBg'], docked
        assert docked['panelColor'] == docked['expectedText'], docked
        assert docked['logBg'] == docked['expectedLogBg'], docked
        assert docked['panelRadius'] == '0px' and docked['buttonRadius'] == '2px', docked
        assert docked['boxShadow'] == 'none', docked

        page.locator('[data-terminal-mode]').click()
        expect(panel).not_to_have_class('is-docked')
        floating = page.evaluate(STYLE_PROBE)
        assert floating['position'] == 'fixed', floating
        assert floating['panelBg'] == floating['expectedPanelBg'], floating
        assert floating['panelColor'] == floating['expectedText'], floating
        assert floating['logBg'] == floating['expectedLogBg'], floating
        assert floating['panelRadius'] == '12px' and floating['buttonRadius'] == '2px', floating
        assert floating['boxShadow'] == floating['expectedShadow'], floating

        # User/theme CSS loaded after the plugin overrides the floating terminal too.
        page.add_style_tag(content='.sandbox-terminal { background: rgb(1, 2, 3); --terminal-bg: rgb(4, 5, 6); } .sandbox-terminal button { border-radius: 9px; }')
        overridden = page.evaluate(STYLE_PROBE)
        assert overridden['panelBg'] == 'rgb(1, 2, 3)', overridden
        assert overridden['logBg'] == 'rgb(4, 5, 6)', overridden
        assert overridden['buttonRadius'] == '9px', overridden

        page.locator('#btn-settings').click()
        expect(page.locator('[data-terminal-floating]')).to_be_visible()
        expect(page.locator('[data-terminal-black]')).to_have_count(0)
        page.locator('#btn-close-settings').click()

        assert not errors, errors
        browser.close()
        server.shutdown()
    print('Terminal theme smoke check passed')


if __name__ == '__main__':
    main()
