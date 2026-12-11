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
const directory = await mkdtemp(path.join(os.tmpdir(), 'rss-viewer-'));
const screenshots = await mkdtemp(path.join(os.tmpdir(), 'rss-viewer-qa-'));
const env = { ...process.env, DB_PATH: path.join(directory, 'fixture.db'), TOPIC_RULES_FILE_PATH: path.join(directory, 'topics.json'), SERVER_LOG_PATH: path.join(directory, 'server.log'), DISABLE_SCHEDULER: '1', HOST: '127.0.0.1', DESKTOP_PARENT_WATCHDOG: '1' };
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const contexts = { main: 'article-viewer', digest: 'digest-article-viewer', rankings: 'rankings-article-viewer', analytics: 'analytics-article-viewer' };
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
async function settle(target) {
    await target.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
}
async function open(target, view = 'main') {
    await target.evaluate(async () => {
        const { openArticle } = await import('/js/services/article-viewer.js');
        openArticle(1);
    });
    await target.locator(`#${contexts[view]}`).waitFor({ state: 'visible' });
    await settle(target);
}
async function fits(target, view, label, native = false) {
    await settle(target);
    if (native) await waitFor(() => target.evaluate(id => {
        const frame = document.getElementById(`${id}-frame`).getBoundingClientRect();
        const payload = [...window.__viewerCalls].reverse().find(call => call.command === 'sync_article_viewer')?.args;
        return payload?.url && ['x', 'y', 'width', 'height'].every(key => Math.abs(payload.bounds[key] - frame[key]) < 1);
    }, contexts[view]), `${label}: native bounds follow the settled frame`);
    const geometry = await target.evaluate(({ id, native }) => {
        const panel = document.getElementById(id);
        const frame = document.getElementById(`${id}-frame`);
        const rect = node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; };
        const bounds = [...(window.__viewerCalls || [])].reverse().find(call => call.command === 'sync_article_viewer')?.args;
        return { panel: rect(panel), frame: rect(frame), viewport: { width: innerWidth, height: innerHeight }, scrollY, bounds: native ? bounds : undefined };
    }, { id: contexts[view], native });
    assert.ok(geometry.frame.height > 100, `${label}: readable article height ${JSON.stringify(geometry)}`);
    assert.ok(geometry.panel.y >= -1 && geometry.frame.y >= geometry.panel.y, `${label}: viewer starts inside viewport ${JSON.stringify(geometry)}`);
    assert.ok(geometry.panel.bottom <= geometry.viewport.height + 1, `${label}: panel stays inside viewport ${JSON.stringify(geometry)}`);
    assert.ok(geometry.frame.bottom <= geometry.panel.bottom + 1, `${label}: article stays inside panel ${JSON.stringify(geometry)}`);
    assert.ok(geometry.frame.right <= geometry.viewport.width + 1, `${label}: article stays inside viewport width ${JSON.stringify(geometry)}`);
    if (native) {
        assert.ok(geometry.bounds?.url, `${label}: native article is visible`);
        for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(geometry.bounds.bounds[key] - geometry.frame[key]) < 1, `${label}: native ${key} matches sized frame ${JSON.stringify(geometry)}`);
    }
    return geometry;
}


async function reachableStackedControls(target, view, label, native) {
    const id = contexts[view];
    const titleHit = await target.locator(`#${id}-title`).evaluate(node => {
        const rect = node.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return { reachable: hit === node || node.contains(hit), hit: hit?.id || hit?.className, top: rect.top };
    });
    assert.equal(titleHit.reachable, true, `${label}: stacked title is unobscured ${JSON.stringify(titleHit)}`);
    for (const width of ['35', '50']) {
        const button = target.locator(`#${id} [data-viewer-width="${width}"]`);
        await button.click({ timeout: 5000 });
        assert.equal(await button.getAttribute('aria-pressed'), 'true', `${label}: stacked width control responds to a real click`);
        await fits(target, view, `${label}/width-${width}`, native);
    }
    await target.locator(`#${id}-hide`).click({ timeout: 5000 });
    await target.locator(`#${id}`).waitFor({ state: 'hidden' });
    await open(target, view);
    await target.locator(`#${id}`).scrollIntoViewIfNeeded();
    await fits(target, view, `${label}/reopened`, native);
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
    const sections = Array.from({ length: 20 }, (_, index) => `<section style="min-height:240px"><h2>Isolated article section ${index + 1}</h2><p>Deterministic article content for the scrolling regression.</p></section>`).join('');
    const article = `<!doctype html><html><head><title>Isolated long article</title></head><body style="margin:0;min-height:5000px;padding:24px;box-sizing:border-box;font:16px sans-serif;background:#fff;color:#111"><h1>Isolated article</h1>${sections}<p id="article-end">End of article</p></body></html>`;
    for (const native of [false, true]) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', timezoneId: 'Europe/Vienna' });
        await context.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.fulfill({ status: 200, contentType: 'text/html', body: article }));
        page = await context.newPage();
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(native => {
            localStorage.setItem('fnnd.layout', 'list');
            if (native) {
                window.__viewerCalls = [];
                window.__TAURI__ = {
                    app: { getName: async () => 'Native viewer fixture', getVersion: async () => 'fixture' },
                    core: { invoke: async (command, args) => {
                        window.__viewerCalls.push({ command, args });
                        if (command === 'watchdog_notification_permission') return 'granted';
                        if (command === 'about_take_request') return false;
                        return null;
                    } },
                };
            }
        }, native);
        await page.goto(origin);
        await page.locator('#articles-list tbody > tr').first().waitFor();
        // Use the same keyboard action as a compact Feed reader.
        await page.locator('#articles-list tbody > tr').first().focus();
        await page.keyboard.press('Enter');
        await page.locator('#article-viewer').waitFor({ state: 'visible' });
        await page.evaluate(() => window.scrollTo(0, 0));
        const mode = native ? 'native' : 'web';
        await fits(page, 'main', `${mode}/compact/initial`, native);
        await page.screenshot({ path: path.join(screenshots, `${mode}-compact-desktop.png`) });
        if (native) {
            await page.locator('#articles-list tbody > tr').first().locator('.article-save-btn').click();
            await page.locator('#modal-backdrop').waitFor({ state: 'visible' });
            await waitFor(() => page.evaluate(() => [...window.__viewerCalls].reverse().find(call => call.command === 'sync_article_viewer')?.args.url === null), 'native viewer hidden behind save dialog');
            await page.locator('#modal-cancel').click();
            await page.locator('#modal-backdrop').waitFor({ state: 'hidden' });
            await fits(page, 'main', 'native/compact/resumed-after-dialog', true);
        }
        if (!native) {
            const parentY = await page.evaluate(() => scrollY);
            const frame = page.frameLocator('#article-viewer-frame');
            await frame.locator('#article-end').waitFor({ state: 'attached' });
            await frame.locator('body').evaluate(() => window.scrollTo(0, 1800));
            assert.ok(await frame.locator('body').evaluate(() => scrollY) >= 1800, 'Long article scrolls inside its own browsing context');
            assert.equal(await page.evaluate(() => scrollY), parentY, 'Article scrolling does not scroll the Feed');
        }
        for (const width of ['35', '50']) {
            await page.locator(`#article-viewer [data-viewer-width="${width}"]`).click();
            await fits(page, 'main', `${mode}/compact/width-${width}`, native);
        }
        await page.locator('#articles-list tbody > tr').first().locator('[data-action="filter-source"]').click();
        await page.locator('#active-filter-row').waitFor({ state: 'visible' });
        await waitFor(() => page.locator('#articles-list tbody > tr').count().then(count => count === 42), 'source-filtered compact Feed');
        await open(page);
        await fits(page, 'main', `${mode}/compact/filter-chips`, native);
        await page.setViewportSize({ width: 1280, height: 720 });
        await fits(page, 'main', `${mode}/compact/short-window`, native);
        await page.screenshot({ path: path.join(screenshots, `${mode}-compact-short.png`) });
        await page.evaluate(() => window.scrollTo(0, 600));
        await waitFor(() => page.evaluate(() => scrollY > 0), 'document scrolling');
        await fits(page, 'main', `${mode}/compact/sticky-scroll`, native);
        await page.screenshot({ path: path.join(screenshots, `${mode}-compact-sticky.png`) });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.setViewportSize({ width: 1440, height: 1000 });
        const layout = page.getByRole('switch', { name: 'Feed cards', exact: true });
        await layout.focus(); await layout.press('Space');
        await page.locator('#articles-list article.feed-card').first().waitFor();
        await fits(page, 'main', `${mode}/cards`, native);
        await page.setViewportSize({ width: 800, height: 600 });
        await page.locator('#article-viewer').scrollIntoViewIfNeeded();
        await fits(page, 'main', `${mode}/cards/stacked`, native);
        await reachableStackedControls(page, 'main', `${mode}/cards/stacked`, native);
        await page.screenshot({ path: path.join(screenshots, `${mode}-stacked.png`) });
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await fits(page, 'main', `${mode}/cards/restored-split`, native);
        await page.locator('#search-input').fill('A detailed look at how independent developers');
        await waitFor(() => page.locator('#articles-list article.feed-card').count().then(count => count === 1), 'one-row Feed');
        await open(page);
        const samples = [];
        for (let step = 0; step < 6; step++) {
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            await settle(page);
            samples.push(await page.evaluate(() => ({ height: document.documentElement.scrollHeight, scrollY, top: document.getElementById('article-viewer').getBoundingClientRect().top })));
        }
        console.log(`${mode} one-row bottom-scroll geometry: ${JSON.stringify(samples)}`);
        const finalHeights = samples.slice(-3).map(sample => sample.height);
        assert.ok(Math.max(...finalHeights) - Math.min(...finalHeights) <= 1, `${mode}: one-row document height stabilizes ${JSON.stringify(samples)}`);
        await fits(page, 'main', `${mode}/one-row/bottom-scroll`, native);
        for (const view of ['digest', 'rankings', 'analytics']) {
            await clickAppNav(page, view);
            await open(page, view);
            await page.evaluate(() => window.scrollTo(0, 0));
            await fits(page, view, `${mode}/${view}`, native);
            if (view === 'digest') {
                await page.setViewportSize({ width: 800, height: 600 });
                await page.locator('#digest-article-viewer').scrollIntoViewIfNeeded();
                await fits(page, view, `${mode}/digest/stacked`, native);
                await reachableStackedControls(page, view, `${mode}/digest/stacked`, native);
                await page.screenshot({ path: path.join(screenshots, `${mode}-digest-stacked.png`) });
                await page.setViewportSize({ width: 1440, height: 1000 });
                await page.evaluate(() => window.scrollTo(0, 0));
                await fits(page, view, `${mode}/digest/restored-split`, native);
            }
        }
        await clickAppNav(page, 'main');
        await open(page);
        await page.evaluate(async () => {
            const { store } = await import('/js/state/store.js');
            const { openArticle } = await import('/js/services/article-viewer.js');
            store.feed.articlesById.set(-1, { id: -1, title: 'No URL fixture', url: null });
            openArticle(-1);
        });
        await page.locator('#article-viewer-message').waitFor({ state: 'visible' });
        assert.match(await page.locator('#article-viewer-message').textContent(), /no valid URL/i);
        assert.equal(await page.locator('#article-viewer-frame').isVisible(), false);
        await page.locator('#article-viewer-hide').click();
        await page.locator('#article-viewer').waitFor({ state: 'hidden' });
        if (native) await waitFor(() => page.evaluate(() => [...window.__viewerCalls].reverse().find(call => call.command === 'sync_article_viewer')?.args.url === null), 'native viewer hidden');
        await context.close();
        page = undefined;
    }
    assert.deepEqual(errors, []);
    console.log(`Article viewer passed (${engine.name()}): compact/cards, actual available height, both widths, filter chips, resize, sticky scrolling, internal article scrolling, all shared contexts, stacked layouts, no-URL/close states, dialog hiding/resuming and matching native IPC bounds. Screenshots: ${screenshots}`);
} catch (error) {
    console.error(`Article viewer screenshots: ${screenshots}`);
    await page?.screenshot({ path: path.join(screenshots, 'failure.png'), animations: 'disabled' }).catch(() => {});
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
