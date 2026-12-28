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
    if (process.argv.includes('--stories')) env.STORIES_FIXTURE = '1';
    const fixture = spawnSync(process.execPath, ['--input-type=module', '-e', "const db = await import('./backend/database/datenbank.js'); const { seedAnalyticsUiFixture } = await import('./scripts/analytics-ui-fixture.js'); await seedAnalyticsUiFixture(db); if(process.env.STORIES_FIXTURE) await (await import('./scripts/lib/stories-browser.js')).seedStories(db); await db.closeDatabase();"], { cwd: root, env, encoding: 'utf8' });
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
    await page.locator('[data-oj-sidebar]:not([inert])').waitFor();
    await page.locator('#articles-list .feed-card').first().waitFor();
    if (process.argv.includes('--stories')) {
        const { checkStories } = await import('./lib/stories-browser.js');
        await checkStories({ page, origin, screenshots, engine });
        assert.deepEqual(errors, []);
        console.log('Stories passed', engine.name(), screenshots);
    } else await checkShell(origin);
} catch (error) {
    console.error(`App shell screenshots: ${screenshots}`);
    await page?.screenshot({ path: process.env.BROWSER_FAILURE_SCREENSHOT || path.join(screenshots, 'failure.png'), timeout: 5000 }).catch(() => {});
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

async function checkShell(origin) {
    const created = await page.request.post(`${origin}/api/watchdogs`, { data: { name: 'Shell research', includeAny: ['models'], includeHistory: true } });
    assert.equal(created.status(), 201, await created.text());
    await waitFor(async () => Number(await page.locator('#watchdog-nav-badge').textContent()) > 0, 'Watchdog status in the sidebar');
    const badge = await page.locator('#watchdog-nav-badge').textContent();
    const views = ['main', 'digest', 'stories', 'rankings', 'watchdog', 'analytics', 'settings'];
    const sidebar = page.locator('[data-oj-sidebar]');
    const toggle = sidebar.locator('[data-oj-sidebar-toggle]');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--oj-accent').trim()), '#fedd3e');
    assert.equal(await sidebar.locator('.nav-link').count(), 7);
    assert.equal(await sidebar.locator('.oj-sidebar-footer .nav-link').getAttribute('data-view'), 'settings');
    const logo = await sidebar.locator('#home-trigger img').boundingBox();
    assert.equal(logo.width, 32); assert.equal(logo.height, 32);
    const expandedWidth = (await sidebar.boundingBox()).width;
    await toggle.focus();
    await page.keyboard.press('Space');
    assert.equal(await toggle.evaluate(node => node === document.activeElement), true);
    assert.equal(await page.evaluate(() => localStorage.getItem('no-bullshit-rss.sidebar.collapsed')), 'true');
    await page.reload();
    await page.locator('[data-oj-sidebar]:not([inert])').waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.ok((await sidebar.boundingBox()).width < expandedWidth);
    await page.waitForFunction(() => !document.getElementById('watchdog-nav-badge').hidden);
    await sidebar.locator('[data-view="watchdog"]').focus();
    const tooltip = page.getByRole('tooltip').filter({ hasText: 'Watchdog' });
    await tooltip.waitFor();
    await page.keyboard.press('Escape');
    await tooltip.waitFor({ state: 'hidden' });
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['short', { width: 1024, height: 340 }], ['narrow', { width: 390, height: 844 }]]) {
        await page.setViewportSize(viewport);
        await page.evaluate(() => document.fonts.ready);
        assert.equal(Math.round((await sidebar.boundingBox()).height), viewport.height);
        for (const state of ['collapsed', 'expanded']) {
            if ((await toggle.getAttribute('aria-expanded') === 'true') !== (state === 'expanded')) await toggle.click();
            for (const view of views) {
                await clickAppNav(page, view);
                assert.equal(await sidebar.locator('[aria-current="page"]').count(), 1);
                assert.equal(await sidebar.locator(`[data-view="${view}"]`).getAttribute('aria-current'), 'page');
                assert.equal(await page.locator('#watchdog-nav-badge').textContent(), badge);
                if (view === 'watchdog') {
                    const visible = await page.locator('#watchdog-nav-badge').evaluate(node => {
                        const badge = node.getBoundingClientRect();
                        const nav = node.closest('nav').getBoundingClientRect();
                        return node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
                            badge.width > 0 && badge.height > 0 &&
                            badge.left >= nav.left && badge.right <= nav.right &&
                            badge.top >= nav.top && badge.bottom <= nav.bottom;
                    });
                    assert.ok(visible, `${name}/${state}: unread count fits inside the navigation`);
                }
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `${name}/${view} overflow`);
                if (name === 'desktop' || view === 'main') {
                    if (view === 'analytics') await page.locator('.analytics-chart').first().waitFor();
                    await page.mouse.move(0, 0);
                    await page.keyboard.press('Escape');
                    await page.screenshot({ path: path.join(screenshots, `${name}-${state}-${view}.png`), animations: 'disabled' });
                }
            }
        }
    }
    await page.reload();
    await page.locator('[data-oj-sidebar]:not([inert])').waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'A narrow reload respects an expanded sidebar');
    await toggle.click();
    await page.reload();
    await page.locator('[data-oj-sidebar]:not([inert])').waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'A narrow reload respects a collapsed sidebar');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await toggle.click();
    await clickAppNav(page, 'settings');
    await page.locator('#home-trigger').click();
    await page.locator('#view-main').waitFor({ state: 'visible' });
    await page.evaluate(() => window.scrollTo(0, 600));
    assert.equal(Math.round((await sidebar.boundingBox()).y), 0);
    if (process.argv.includes('--themes')) {
        await page.evaluate(() => window.scrollTo(0, 0));
        for (const scheme of ['light', 'dark']) {
            await page.emulateMedia({ colorScheme: scheme });
            await page.waitForFunction(value => document.documentElement.dataset.ojTheme === value, scheme);
            for (const state of ['expanded', 'collapsed']) {
                if ((await toggle.getAttribute('aria-expanded') === 'true') !== (state === 'expanded')) await toggle.click();
                await page.mouse.move(0, 0);
                await toggle.evaluate(node => node.blur());
                await page.screenshot({ path: path.join(screenshots, `rss-${scheme}-${state}.png`), animations: 'disabled' });
            }
        }
        await toggle.click();
    }
    if (process.argv.includes('--themes')) await checkThemes({ page, engine, origin, screenshots });
    if (process.argv.includes('--about')) await checkAbout({ page, browser, origin, screenshots });
    assert.deepEqual(errors, []);
    console.log(`App shell passed (${engine.name()}): seven views, active route, live status badge, persistent sidebar, tooltips, keyboard focus, sticky placement and accent. Screenshots: ${screenshots}`);
}
