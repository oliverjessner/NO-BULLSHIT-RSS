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

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(os.tmpdir(), 'rss-feed-layout-'));
const screenshots = await mkdtemp(path.join(os.tmpdir(), 'rss-feed-layout-qa-'));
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

async function checkListScroll(selector, header, item) {
    const pane = page.locator(selector);
    await pane.evaluate(node => { node.scrollTop = 0; });
    const read = () => pane.evaluate((node, { header, item }) => ({
        pageTop: window.scrollY,
        heading: document.querySelector(header).getBoundingClientRect().top,
        columns: node.querySelector('th')?.getBoundingClientRect().top,
        first: node.querySelector(item).getBoundingClientRect().top,
        fits: node.getBoundingClientRect().bottom <= innerHeight + 1,
    }), { header, item });
    const before = await read();
    await pane.hover();
    await page.mouse.wheel(0, 400);
    await waitFor(() => pane.evaluate(node => node.scrollTop > 100), `${selector} wheel scroll`);
    const after = await read();
    assert.ok(after.fits && after.pageTop === 0, `${selector} stays inside the window`);
    assert.equal(after.heading, before.heading, `${selector} controls stay fixed`);
    assert.ok(after.first < before.first - 100, `${selector} content moves`);
    if (item === 'tr.feed-card') assert.ok(Math.abs(after.columns - before.columns) < 2, 'Feed table headings stay visible');
    await pane.evaluate(node => { node.scrollTop = 0; });
}

async function checkDigestScroll() {
    const clusters = Array.from({ length: 75 }, (_, index) => {
        const article = { id: index + 1, title: `Digest story ${index + 1}`, sourceName: 'Test source',
            url: `https://publisher.example/digest/${index}`, publishedAt: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString() };
        return { representative: article, items: [article], clusterCount: 1 };
    });
    await page.route(/\/api\/articles\/digest\?/, route => route.fulfill({ json: {
        variant: new URL(route.request().url()).searchParams.get('variant'), clusters,
        totalArticles: clusters.length, totalClusters: clusters.length,
    } }));
    await clickAppNav(page, 'digest');
    const pane = page.locator('.digest-scroll');
    const stories = pane.locator('.digest-cluster');
    await waitFor(async () => await stories.count() === 60, 'initial Digest batch');
    await checkListScroll('.digest-scroll', '.digest-header', '.digest-cluster');
    await pane.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await waitFor(async () => await stories.count() === clusters.length, 'Digest loads the next batch inside the list');
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    await page.locator('[data-digest-sort="asc"]').click();
    assert.equal(await pane.evaluate(node => node.scrollTop), 0, 'Sorting resets the Digest list');
    await page.setViewportSize({ width: 800, height: 600 });
    await checkListScroll('.digest-scroll', '.digest-header', '.digest-cluster');
    await pane.evaluate(node => { node.scrollTop = 500; });
    await page.locator('[data-digest-range="week"]').click();
    await waitFor(async () => await stories.count() === 60 && (await page.locator('#digest-subtitle').textContent()).includes('Week'), 'weekly Digest');
    assert.equal(await pane.evaluate(node => node.scrollTop), 0, 'Changing range resets the Digest list');
    await page.screenshot({ path: path.join(screenshots, 'digest.png') });
}

try {
    const fixture = spawnSync(process.execPath, ['--input-type=module', '-e', "const db = await import('./backend/database/datenbank.js'); const { seedFeedLayoutFixture } = await import('./scripts/feed-layout-ui-fixture.js'); await seedFeedLayoutFixture(db); await db.closeDatabase();"], { cwd: root, env, encoding: 'utf8' });
    assert.equal(fixture.status, 0, fixture.stderr);
    const socket = createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
    env.PORT = String(socket.address().port); await new Promise(resolve => socket.close(resolve));
    backend = spawn(process.execPath, ['backend/server.js'], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] });
    backend.stdout.on('data', chunk => { output += chunk; }); backend.stderr.on('data', chunk => { output += chunk; });
    await waitFor(() => output.includes('NBS_DESKTOP_READY') || backend.exitCode !== null, 'isolated backend readiness');
    assert.equal(backend.exitCode, null, output);
    const origin = `http://127.0.0.1:${env.PORT}`;
    browser = await engine.launch();
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', timezoneId: 'Europe/Vienna' });
    page.on('pageerror', error => errors.push(error.message));
    await page.context().route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Isolated Feed article viewer fixture.</p>' }));
    await page.addInitScript(() => { if (!localStorage.getItem('fnnd.layout')) localStorage.setItem('fnnd.layout', 'list'); });
    await page.goto(origin);
    const rows = page.locator('#articles-list tbody > tr');
    const layoutSwitch = page.getByRole('switch', { name: 'Feed cards', exact: true });
    const ids = () => rows.evaluateAll(items => items.map(item => item.dataset.articleId));
    const screenshot = name => page.screenshot({ path: path.join(screenshots, `${name}.png`), animations: 'disabled' });
    const top = () => page.locator('.articles-scroll').evaluate(node => node.scrollTo(0, 0));
    const chooseLayout = async compact => {
        await layoutSwitch.focus();
        if (await layoutSwitch.isChecked() === compact) await layoutSwitch.press('Space');
        assert.equal(await layoutSwitch.isChecked(), !compact);
    };
    const resetFilters = async () => { await page.locator('#run-fetch').click(); await waitFor(async () => await rows.count() === 50, 'cleared Feed filters'); await top(); };
    await waitFor(async () => await rows.count() === 50, 'first compact page');
    assert.equal(await page.locator('#articles-list table').count(), 1);
    assert.equal(await page.getByRole('table', { name: 'Feed articles, newest first' }).count(), 1);
    assert.equal(await page.locator('#articles-list th[scope="col"]').count(), 4);
    assert.equal(await rows.first().getAttribute('data-article-id'), '1');
    assert.equal(await rows.locator('.teaser').count(), 0);
    assert.ok(await rows.nth(1).locator('.article-save-btn').getAttribute('class').then(value => value.includes('is-saved')));
    assert.equal(await rows.locator('.article-bullshit-chip').count(), 1);
    const geometry = await rows.evaluateAll(items => items.map(row => ({ height: row.getBoundingClientRect().height, display: getComputedStyle(row).display, visibility: getComputedStyle(row).contentVisibility })));
    assert.ok(geometry.every(row => row.display === 'table-row' && row.visibility === 'visible' && row.height < 115), JSON.stringify(geometry));
    assert.ok(geometry.slice(1).filter(row => row.height <= 80).length > 40, 'Most rows stay compact');
    await screenshot('desktop');
    await checkListScroll('.articles-scroll', '.toolbar', 'tr.feed-card');

    const sidebarToggle = page.locator('[data-oj-sidebar-toggle]');
    await sidebarToggle.click();
    await page.evaluate(() => document.fonts.ready);
    await page.locator('[data-oj-sidebar] [data-view="digest"]').hover();
    const tooltip = page.getByRole('tooltip').filter({ hasText: 'Digest' });
    await tooltip.waitFor();
    // The tooltip starts in the gutter. Only its right edge overlaps the table.
    const overlap = await tooltip.evaluate(node => {
        const bounds = node.getBoundingClientRect();
        const stack = document.elementsFromPoint(bounds.right - 4, bounds.top + bounds.height / 2);
        return {
            overTable: stack.some(element => element.closest('#articles-list table')),
            onTop: node.contains(stack[0]),
        };
    });
    assert.ok(overlap.overTable, 'The Digest tooltip reaches into the compact Feed table');
    assert.ok(overlap.onTop, 'The Feed table must not cover the Digest tooltip');
    await screenshot('desktop-digest-tooltip');
    await page.keyboard.press('Escape');
    await sidebarToggle.click();

    const initialIds = await ids();
    await chooseLayout(false);
    await waitFor(async () => await page.locator('#articles-list article.feed-card').count() === 50, 'Cards layout');
    assert.equal(await page.locator('#articles-list table').count(), 0);
    assert.equal(await page.locator('#articles-list .teaser').first().isVisible(), true);
    await checkListScroll('.articles-scroll', '.toolbar', 'article.feed-card');
    await chooseLayout(true);
    assert.deepEqual(await ids(), initialIds, 'Switching layouts preserves order and loaded articles');
    await page.reload();
    await waitFor(async () => await rows.count() === 50, 'persisted compact preference');
    assert.equal(await layoutSwitch.isChecked(), false);

    await rows.first().focus(); await page.keyboard.press('j');
    assert.equal(await rows.nth(1).evaluate(row => row === document.activeElement), true);
    await page.keyboard.press('k'); await page.keyboard.press('Enter');
    await page.locator('#article-viewer').waitFor({ state: 'visible' });
    assert.equal(await rows.first().evaluate(row => row.classList.contains('is-active')), true);
    assert.equal(await page.locator('#article-viewer-frame').getAttribute('src'), 'https://publisher-2.example/articles/1');
    assert.ok(await rows.first().evaluate(row => row.getBoundingClientRect().height < 115), 'Long titles remain compact beside the viewer');
    await top(); await screenshot('viewer');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Viewer does not widen the page');
    await page.keyboard.press('Escape');
    await page.locator('#article-viewer').waitFor({ state: 'hidden' });
    const externalPage = page.context().waitForEvent('page');
    await rows.first().locator('.btn-open-external').click();
    const external = await externalPage;
    await external.waitForURL('https://publisher-2.example/articles/1');
    await external.close();

    await rows.first().locator('.article-save-btn').click();
    await page.locator('#modal-backdrop').waitFor({ state: 'visible' });
    await page.locator('#modal-list-select').selectOption('1', { force: true });
    await page.locator('#modal-confirm').click();
    await waitFor(async () => (await rows.first().locator('.article-save-btn').getAttribute('class')).includes('is-saved'), 'saved row state');
    await rows.nth(1).locator('.article-dismiss-btn').click();
    await waitFor(async () => !(await ids()).includes('2'), 'dismissed row removed');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitFor(async () => (await ids()).includes('2'), 'Undo restores dismissed article');

    await rows.first().locator('[data-action="filter-source"]').click();
    await waitFor(async () => await rows.count() === 42, 'source-filtered table');
    assert.equal(await page.locator('#filter-source').inputValue(), '2');
    await resetFilters();
    await rows.first().locator('[data-action="filter-topic"]').click();
    await waitFor(async () => await page.locator('#filter-topic').inputValue() === 'feed-technology' && await rows.count() === 50 && await rows.locator('[data-topic-slug="feed-technology"]').count() === 50, 'topic-filtered table');
    await resetFilters();
    await page.locator('#search-input').fill('no-matching-fixture-article');
    await page.locator('#articles-state').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#articles-list table').count(), 0);
    await resetFilters();

    await page.locator('#articles-load-more').scrollIntoViewIfNeeded();
    await waitFor(async () => await rows.count() >= 100, 'second page appended');
    assert.equal(new Set(await ids()).size, await rows.count());
    assert.equal(await page.locator('#articles-list thead').count(), 1);
    const loadedIds = await ids();
    await chooseLayout(false); await chooseLayout(true);
    assert.deepEqual(await ids(), loadedIds, 'Switching after pagination retains every loaded page');
    await rows.nth(80).scrollIntoViewIfNeeded();
    assert.ok(await rows.nth(80).evaluate(row => row.getBoundingClientRect().height < 115), 'Deep scrolling never restores card-sized placeholders');
    await screenshot('scrolled');
    await top();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Narrow layout does not widen the page');
    const region = page.getByRole('region', { name: 'Feed articles', exact: true });
    assert.equal(await region.getAttribute('tabindex'), '0');
    await region.focus(); await page.keyboard.press('ArrowRight');
    await waitFor(() => region.evaluate(node => node.scrollLeft > 0), 'keyboard-reachable horizontal overflow');
    await region.evaluate(node => { node.scrollLeft = 0; });
    await top();
    assert.ok(await rows.first().evaluate(row => row.getBoundingClientRect().height < 115), 'Long titles remain compact on narrow screens');
    await screenshot('narrow');
    await checkListScroll('.articles-scroll', '.toolbar', 'tr.feed-card');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await checkDigestScroll();
    assert.deepEqual(errors, []);
    console.log(`Feed table passed in ${engine.name()}: layouts, persistence, keyboard, viewer, save, dismiss/Undo, filters, empty state, pagination and narrow scrolling. Screenshots: ${screenshots}`);
} catch (error) {
    console.error(`Feed layout screenshots: ${screenshots}`);
    if (page) {
        await page.screenshot({ path: process.env.BROWSER_FAILURE_SCREENSHOT || path.join(screenshots, 'failure.png'), timeout: 5000 }).catch(() => {});
        console.error(await page.evaluate(() => ({
            viewport: innerWidth, page: document.documentElement.scrollWidth,
            overflow: [...document.querySelectorAll('body *')].filter(node => !node.closest('.feed-table') && node.getClientRects().length && node.getBoundingClientRect().right > innerWidth + 1).slice(0, 15).map(node => ({ tag: node.tagName, id: node.id, class: node.className, width: node.getBoundingClientRect().width })),
        })).catch(() => 'Feed viewport diagnostics unavailable'));
    }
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
