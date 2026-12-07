import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { clickAppNav } from './lib/app-shell-browser.js';
import { checkThemes } from './lib/theme-browser.js';
import { checkAbout } from './lib/about-browser.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(os.tmpdir(), 'rss-app-shell-'));
const screenshots = await mkdtemp(path.join(os.tmpdir(), 'rss-app-shell-qa-'));
const env = { ...process.env, DB_PATH: path.join(directory, 'fixture.db'), TOPIC_RULES_FILE_PATH: path.join(directory, 'topics.json'), SERVER_LOG_PATH: path.join(directory, 'server.log'), DISABLE_SCHEDULER: '1', HOST: '127.0.0.1', DESKTOP_PARENT_WATCHDOG: '1' };
const engine = process.argv.includes('--webkit') ? webkit : chromium;
let backend, browser, page, output = '';
const errors = [];
async function waitFor(check, label) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        if (await check()) return;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out: ${label}`);
}

try {
    const fixture = spawnSync(process.execPath, ['--input-type=module', '-e', "const db = await import('./backend/database/datenbank.js'); const { seedAnalyticsUiFixture } = await import('./scripts/analytics-ui-fixture.js'); await seedAnalyticsUiFixture(db); await db.closeDatabase();"], { cwd: root, env, encoding: 'utf8' });
    assert.equal(fixture.status, 0, fixture.stderr);
    const socket = createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
    env.PORT = String(socket.address().port); await new Promise(resolve => socket.close(resolve));
    backend = spawn(process.execPath, ['backend/server.js'], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] });
    backend.stdout.on('data', chunk => { output += chunk; }); backend.stderr.on('data', chunk => { output += chunk; });
    await waitFor(() => output.includes('NBS_DESKTOP_READY') || backend.exitCode !== null, 'isolated backend readiness');
    assert.equal(backend.exitCode, null, output);
    const origin = `http://127.0.0.1:${env.PORT}`;
    browser = await engine.launch();
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark', reducedMotion: 'reduce', timezoneId: 'Europe/Vienna' });
    page.on('pageerror', error => errors.push(error.message));
    await page.context().route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Isolated app shell fixture.</p>' }));
    await page.goto(origin);
    await page.locator('[data-oj-app-header-ready]').waitFor();
    await page.locator('#articles-list .feed-card').first().waitFor();
    const created = await page.request.post(`${origin}/api/watchdogs`, { data: { name: 'Shell research', includeAny: ['models'], includeHistory: true } });
    assert.equal(created.status(), 201, await created.text());
    await waitFor(async () => Number(await page.locator('#watchdog-nav-badge').textContent()) > 0, 'Watchdog status in the shared header');
    const badge = await page.locator('#watchdog-nav-badge').textContent();
    const views = ['main', 'digest', 'rankings', 'watchdog', 'analytics', 'settings'];
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['narrow', { width: 390, height: 844 }]]) {
        await page.setViewportSize(viewport);
        await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
        const header = page.locator('.oj-app-header');
        const logo = await header.locator('.oj-app-header-logo').boundingBox();
        assert.equal(logo.width, 32); assert.equal(logo.height, 32);
        assert.equal(Math.round((await header.boundingBox()).height), 64, 'Shared standard header height');
        assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--oj-accent').trim()), '#fedd3e');
        assert.equal(await header.locator('.nav-link').count(), 6, 'No cloned navigation');
        assert.equal(await header.locator('.nav-link').last().getAttribute('data-view'), 'settings', 'Settings remains last');
        for (const view of views) {
            await clickAppNav(page, view);
            assert.equal(await header.locator('[aria-current="page"]').count(), 1);
            assert.equal(await header.locator(`[data-view="${view}"]`).getAttribute('aria-current'), 'page');
            assert.equal(await page.locator('#watchdog-nav-badge').textContent(), badge);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `${name}/${view} overflow`);
            await page.screenshot({ path: path.join(screenshots, `${name}-${view}.png`), animations: 'disabled' });
        }
        if (name === 'narrow') {
            const more = page.locator('.oj-app-header-more [data-oj-dropdown-trigger]');
            await more.focus(); await more.press('Enter');
            await page.locator('.oj-app-header-more [role="menuitem"]').first().waitFor({ state: 'visible' });
            await page.keyboard.press('ArrowDown'); await page.keyboard.press('Escape');
            assert.equal(await more.evaluate(node => node === document.activeElement), true, 'More returns keyboard focus');
        }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator('#home-trigger').click();
    await page.locator('#view-main').waitFor({ state: 'visible' });
    await page.evaluate(() => window.scrollTo(0, 600));
    assert.equal(Math.round((await page.locator('.oj-app-header').boundingBox()).y), 0);
    if (process.argv.includes('--themes')) await checkThemes({ page, engine, origin, screenshots });
    if (process.argv.includes('--about')) await checkAbout({ page, browser, origin, screenshots });
    assert.deepEqual(errors, []);
    console.log(`App shell passed (${engine.name()}): six views, active route, original status badge, shared 64px header/32px logo, responsive More menu, keyboard focus, sticky placement and accent. Screenshots: ${screenshots}`);
} catch (error) {
    console.error(`App shell screenshots: ${screenshots}`);
    await page?.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
    throw error;
} finally {
    await browser?.close();
    if (backend && backend.exitCode === null) {
        const exited = once(backend, 'exit'); backend.stdin.end();
        await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
        if (backend.exitCode === null) { backend.kill(); await exited; }
    }
    await rm(directory, { recursive: true, force: true });
}
