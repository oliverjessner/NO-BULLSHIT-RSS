import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { clickAppNav } from './app-shell-browser.js';

const website = 'https://oliverjessner.at/NO-BULLSHIT-RSS';
const source = 'https://github.com/oliverjessner/NO-BULLSHIT-RSS';
async function aboutButton(page) {
    await clickAppNav(page, 'settings');
    const first = page.locator('.settings-tabs').getByRole('tab').first();
    assert.equal(await first.innerText(), 'General');
    assert.equal(await first.getAttribute('aria-selected'), 'true');
    return page.locator('#app-settings button');
}
async function shown(page) {
    await page.locator('.oj-about-modal').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.oj-about-modal .oj-about-panel').count(), 1);
    assert.equal(await page.locator('.oj-about-modal [autofocus]').evaluate(node => document.activeElement === node), true);
}

export async function checkAbout({ page, browser, origin, screenshots }) {
    const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
    const metadata = await (await page.request.get(`${origin}/api/app-info`)).json();
    assert.equal(metadata.version, pkg.version);
    // A slow metadata request must not leave the sidebar accepting clicks before navigation is wired.
    const pending = Promise.withResolvers();
    await page.route('**/api/app-info', async route => {
        await pending.promise;
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
    });
    const request = page.waitForRequest('**/api/app-info');
    await page.reload();
    await request;
    const sidebar = page.locator('[data-oj-sidebar]');
    assert.ok(await sidebar.evaluate(node => node.inert));
    pending.resolve();
    // A failed metadata read remains recoverable on the next opening.
    const trigger = await aboutButton(page);
    assert.equal(await sidebar.evaluate(node => node.inert), false);
    await trigger.click();
    await page.getByText('Could not open About: Could not load application metadata.', { exact: true }).waitFor();
    assert.equal(await page.locator('.oj-about-modal').isVisible(), false);
    await page.unroute('**/api/app-info');
    await page.locator('.oj-toast-dismiss').evaluateAll(nodes => nodes.forEach(node => node.click()));
    for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForFunction(expected => document.documentElement.dataset.ojTheme === expected, scheme);
        await trigger.evaluate(node => { node.click(); node.click(); });
        await shown(page);
        const dialog = page.locator('.oj-about-modal');
        const presentation = await dialog.evaluate(node => {
            const panel = getComputedStyle(node.querySelector('.oj-about-panel'));
            const buttons = [...node.querySelectorAll('button')];
            return { border: panel.borderTopWidth, padding: panel.paddingTop,
                labels: buttons.map(button => button.textContent.trim()),
                sizes: buttons.map(button => { const r = button.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }) };
        });
        assert.equal(presentation.border, '0px', 'Only the library dialog supplies a frame');
        assert.equal(presentation.padding, '0px');
        assert.deepEqual(presentation.labels, ['Website', 'Source code', 'Close']);
        assert.equal(new Set(presentation.sizes.map(size => JSON.stringify(size))).size, 1, 'All About actions have identical dimensions');
        assert.equal(await dialog.locator('.oj-about-panel-title').textContent(), metadata.appName);
        assert.equal(await dialog.locator('.oj-about-panel-version').textContent(), pkg.version);
        assert.match(await dialog.textContent(), /Oliver Jessner/); assert.match(await dialog.textContent(), /MIT/);
        assert.match(await dialog.textContent(), /A local RSS reader for news, digests and Watchdog alerts/);
        assert.equal(await dialog.locator('img').evaluate(node => node.complete && node.naturalWidth > 0), true);
        assert.equal(await dialog.evaluate(node => getComputedStyle(node).getPropertyValue('--oj-accent').trim()), '#fedd3e');
        await page.locator('#search-input').evaluate(node => node.focus());
        assert.equal(await dialog.evaluate(node => node.contains(document.activeElement)), true, 'Background controls are inert while About is modal');
        for (let index = 0; index < 5; index++) {
            await page.keyboard.press('Tab');
            // Native dialog traversal can visit browser chrome (reported as body).
            assert.equal(await page.evaluate(() => document.activeElement === document.body || Boolean(document.activeElement.closest('.oj-about-modal'))), true, 'Tab never reaches background app controls');
        }
        for (const [label, url] of [['Website', website], ['Source code', source]]) {
            const opened = page.waitForEvent('popup');
            await dialog.getByRole('button', { name: label, exact: true }).click();
            const popup = await opened; await popup.waitForURL(url); await popup.close();
            assert.equal(page.url(), `${origin}/`, 'External actions retain the reader page');
        }
        await page.screenshot({ path: path.join(screenshots, `${scheme}-about.png`) });
        await dialog.getByRole('button', { name: 'Close', exact: true }).click();
        assert.equal(await trigger.evaluate(node => document.activeElement === node), true, 'Close restores the opening button');
        await page.setViewportSize({ width: 390, height: 844 });
        await trigger.click(); await shown(page);
        const bounds = await dialog.boundingBox(); assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 391);
        await page.screenshot({ path: path.join(screenshots, `${scheme}-about-narrow.png`) });
        await page.keyboard.press('Escape');
        assert.equal(await trigger.evaluate(node => document.activeElement === node), true, 'Escape restores the opening button');
        await page.setViewportSize({ width: 640, height: 320 });
        await trigger.click(); await shown(page);
        await dialog.getByRole('button', { name: 'Close', exact: true }).scrollIntoViewIfNeeded();
        const closeBounds = await dialog.getByRole('button', { name: 'Close', exact: true }).boundingBox();
        assert.ok(closeBounds.y >= 0 && closeBounds.y + closeBounds.height <= 321, 'Close stays reachable in low windows');
        await page.screenshot({ path: path.join(screenshots, `${scheme}-about-low.png`) });
        await page.keyboard.press('Escape');
        await page.setViewportSize({ width: 1440, height: 1000 });
    }

    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
    const desktop = await context.newPage(); const errors = [];
    desktop.on('pageerror', error => errors.push(error.message));
    try {
        await context.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.fulfill({ status: 200, body: '' }));
        await desktop.addInitScript(() => {
            window.__aboutPending = true; window.__nativeCalls = []; window.__rejectLink = false;
            window.__TAURI__ = {
                app: {
                    getName: async () => { window.__nativeCalls.push({ command: 'getName' }); return 'Native RSS'; },
                    getVersion: async () => { window.__nativeCalls.push({ command: 'getVersion' }); return '9.8.7-native'; },
                },
                core: { invoke: async (command, args) => {
                    window.__nativeCalls.push({ command, args });
                    if (command === 'about_take_request') { const pending = window.__aboutPending; window.__aboutPending = false; return pending; }
                    if (command === 'open_external' && window.__rejectLink) throw 'Native browser unavailable';
                    if (command === 'watchdog_notification_permission') return 'granted';
                    return null;
                } },
            };
        });
        await desktop.goto(origin);
        await shown(desktop); // Menu requested before frontend initialization.
        const nativeDialog = desktop.locator('.oj-about-modal');
        assert.equal(await nativeDialog.locator('.oj-about-panel-title').textContent(), 'Native RSS');
        assert.equal(await nativeDialog.locator('.oj-about-panel-version').textContent(), '9.8.7-native');
        await desktop.keyboard.press('Escape');
        await desktop.locator('#articles-list .feed-card').first().waitFor();
        const nativeTrigger = await aboutButton(desktop);
        await nativeTrigger.click(); await shown(desktop);
        await desktop.keyboard.press('Escape');
        await desktop.evaluate(() => {
            window.__aboutPending = true;
            window.dispatchEvent(new Event('nbs:about'));
            window.dispatchEvent(new Event('nbs:about'));
        });
        await shown(desktop);
        assert.equal(await desktop.locator('dialog[open]').count(), 1, 'Menu and Settings reuse one modal');
        for (const label of ['Website', 'Source code']) await nativeDialog.getByRole('button', { name: label, exact: true }).click();
        const urls = await desktop.evaluate(() => window.__nativeCalls.filter(call => call.command === 'open_external').map(call => call.args.url));
        assert.deepEqual(urls, [website, source], 'Shared About actions use the host Tauri link handler');
        assert.equal(context.pages().length, 1, 'No webview popup for native links');
        await desktop.evaluate(() => { window.__rejectLink = true; });
        await nativeDialog.getByRole('button', { name: 'Website', exact: true }).click();
        await nativeDialog.getByText('Could not open the link in your browser.', { exact: true }).waitFor();
        await desktop.keyboard.press('Escape');
        assert.equal(await nativeTrigger.evaluate(node => document.activeElement === node), true);
        const metadataCalls = await desktop.evaluate(() => window.__nativeCalls.filter(call => ['getName', 'getVersion'].includes(call.command)).map(call => call.command));
        assert.deepEqual(metadataCalls, ['getName', 'getVersion'], 'Runtime metadata is loaded once for the shared modal');
        await nativeTrigger.click(); await shown(desktop);
        await desktop.evaluate(() => window.dispatchEvent(new Event('pagehide')));
        assert.equal(await nativeDialog.count(), 0, 'Host disposal removes the library modal');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
    console.log('About passed: shared panel/modal, web and native runtime metadata, early/repeated menu requests, Settings, light/dark/narrow layouts, focus containment/restoration, external host links and recoverable errors.');
}
