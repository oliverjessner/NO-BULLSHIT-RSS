import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { clickAppNav } from './app-shell-browser.js';

const theme = (page, value) => page.waitForFunction(expected => document.documentElement.dataset.ojTheme === expected, value);
const appearance = async page => {
    await clickAppNav(page, 'settings');
    await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
    return page.getByRole('button', { name: 'Dark theme', exact: true });
};

async function contrast(page, selector, background = '--oj-surface') {
    return page.locator(selector).first().evaluate((node, background) => {
        const style = getComputedStyle(node);
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        const luminance = color => {
            context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1);
            const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
                const component = value / 255;
                return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const text = luminance(style.color);
        const surface = luminance(background === 'self' ? style.backgroundColor : style.getPropertyValue(background));
        return (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05);
    }, background);
}

export async function checkThemes({ page, engine, origin, screenshots }) {
    assert.equal(await page.evaluate(() => localStorage.getItem('oj-theme')), null, 'System mode does not write a preference');
    for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme }); await theme(page, scheme);
        for (const view of ['main', 'digest', 'rankings', 'watchdog', 'analytics', 'settings']) {
            await clickAppNav(page, view);
            assert.ok(await contrast(page, `#view-${view} h1, #view-${view} h2, #view-${view} h3`) >= 4.5, `${scheme}/${view} text contrast`);
            if (view === 'main') {
                assert.ok(await contrast(page, '#search-input', 'self') >= 4.5, `${scheme} field contrast`);
                await page.locator('.article-save-btn').first().click();
                await page.locator('#modal-backdrop').waitFor({ state: 'visible' });
                assert.ok(await contrast(page, '#modal-backdrop') >= 4.5, `${scheme} list dialog contrast`);
                await page.screenshot({ path: path.join(screenshots, `${scheme}-list-dialog.png`) });
                await page.keyboard.press('Escape');
            }
            if (view === 'watchdog') {
                await page.locator('#watchdog-new').click();
                assert.ok(await contrast(page, '#watchdog-name', 'self') >= 4.5, `${scheme} watchdog field contrast`);
                assert.ok(await contrast(page, '#watchdog-save', 'self') >= 4.5, `${scheme} primary action contrast`);
                await page.screenshot({ path: path.join(screenshots, `${scheme}-watchdog-dialog.png`) });
                await page.keyboard.press('Escape');
            }
            if (view === 'analytics') {
                await page.locator('.analytics-chart').first().waitFor();
                // Every series derives from shared semantic colors, including tooltip/legend text.
                for (let index = 0; index < 8; index++) {
                    const probe = await page.locator('.analytics-chart').first().evaluateHandle((chart, index) => {
                        const node = document.createElement('span'); node.id = 'theme-series-probe';
                        node.className = `analytics-series-${index}`; chart.append(node); return node;
                    }, index);
                    assert.ok(await contrast(page, '#theme-series-probe') >= 4.5, `${scheme} chart series ${index} contrast`);
                    await probe.evaluate(node => node.remove()); await probe.dispose();
                }
            }
            if (view === 'settings') {
                for (const tab of ['RSS Feeds', 'Topics', 'Bullshit Rules', 'Lists', 'Notifications', 'Logs', 'Appearance']) {
                    await page.getByRole('tab', { name: tab, exact: true }).click();
                    await page.screenshot({ path: path.join(screenshots, `${scheme}-settings-${tab.replaceAll(' ', '-').toLowerCase()}.png`) });
                }
                assert.equal(await page.locator('[data-oj-theme-toggle]').getAttribute('aria-pressed'), String(scheme === 'dark'));
            }
            await page.screenshot({ path: path.join(screenshots, `${scheme}-${view}.png`) });
        }
        await page.setViewportSize({ width: 390, height: 844 });
        await appearance(page);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
        await page.screenshot({ path: path.join(screenshots, `${scheme}-appearance-narrow.png`) });
        await page.setViewportSize({ width: 1440, height: 1000 });
        assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--oj-accent').trim()), '#fedd3e');
    }
    const toggle = await appearance(page);
    await toggle.focus(); await toggle.press('Space'); await theme(page, 'light');
    assert.equal(await page.evaluate(() => localStorage.getItem('oj-theme')), 'light');
    await page.emulateMedia({ colorScheme: 'light' }); await theme(page, 'light');
    await page.emulateMedia({ colorScheme: 'dark' }); await theme(page, 'light');
    await toggle.press('Enter'); await theme(page, 'dark');
    assert.equal(await toggle.evaluate(node => document.activeElement === node), true, 'Theme toggle preserves focus');

    // Close the browser process and reopen the same on-disk profile, with an opposing system theme.
    const profile = await mkdtemp(path.join(os.tmpdir(), 'rss-theme-profile-'));
    let context;
    try {
        for (const [system, expected] of [['dark', 'dark'], ['dark', 'light'], ['light', 'dark']]) {
            context = await engine.launchPersistentContext(profile, { colorScheme: system, viewport: { width: 1440, height: 1000 } });
            const reopened = context.pages()[0]; const errors = [];
            reopened.on('pageerror', error => errors.push(error.message));
            await context.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.fulfill({ status: 200, body: '' }));
            await reopened.route(`${origin}/`, async route => {
                const response = await route.fetch();
                // Observe parser order; preload-scanner request order cannot prove paint timing.
                const body = (await response.text()).replace('<link rel="stylesheet"', '<script>window.__themeBeforeStyles = document.documentElement.dataset.ojTheme;</script><link rel="stylesheet"');
                await route.fulfill({ response, body });
            });
            await reopened.goto(origin); await reopened.locator('#articles-list .feed-card').first().waitFor();
            await theme(reopened, expected);
            assert.equal(await reopened.evaluate(() => window.__themeBeforeStyles), expected, 'Saved/system theme resolves before styles are parsed');
            const persistedToggle = await appearance(reopened);
            assert.equal(await persistedToggle.getAttribute('aria-pressed'), String(expected === 'dark'));
            await persistedToggle.click();
            assert.equal(await reopened.evaluate(() => localStorage.getItem('oj-theme')), expected === 'dark' ? 'light' : 'dark');
            assert.deepEqual(errors, []);
            await context.close(); context = null;
        }
    } finally {
        await context?.close(); await rm(profile, { recursive: true, force: true });
    }
    console.log(`Themes passed (${engine.name()}): six views, all Settings panels, forms/dialogs, text/chart contrast, keyboard switching, system preference, pre-paint selection and two real browser-process restarts.`);
}
