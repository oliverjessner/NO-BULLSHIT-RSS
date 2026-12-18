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
async function fits(target, view, label, native = false, minimumFrameHeight = 100) {
    await settle(target);
    if (native) await waitFor(() => target.evaluate(id => {
        const frame = document.getElementById(`${id}-frame`).getBoundingClientRect();
        const payload = [...window.__viewerCalls].reverse().find(call => call.command === 'sync_article_viewer')?.args;
        return payload?.url && ['x', 'y', 'width', 'height'].every(key => Math.abs(payload.bounds[key] - frame[key]) < 1);
    }, contexts[view]), `${label}: native bounds follow the settled frame`);
    const geometry = await target.evaluate(({ id, native }) => {
        const panel = document.getElementById(id);
        const frame = document.getElementById(`${id}-frame`);
        const header = panel.querySelector('.article-viewer-header');
        const panelStyle = getComputedStyle(panel), frameStyle = getComputedStyle(frame);
        const border = side => parseFloat(panelStyle[`border${side}Width`]) || 0;
        const edges = { panelBorders: { left: border('Left'), right: border('Right'), bottom: border('Bottom') }, frameBorders: ['Top', 'Right', 'Bottom', 'Left'].map(side => parseFloat(frameStyle[`border${side}Width`]) || 0), frameRadii: ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map(corner => parseFloat(frameStyle[`border${corner}Radius`]) || 0), panelTopRadii: ['TopLeft', 'TopRight'].map(corner => parseFloat(panelStyle[`border${corner}Radius`]) || 0), panelBottomRadii: ['BottomLeft', 'BottomRight'].map(corner => parseFloat(panelStyle[`border${corner}Radius`]) || 0) };
        const rect = node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; };
        const bounds = [...(window.__viewerCalls || [])].reverse().find(call => call.command === 'sync_article_viewer')?.args;
        return { panel: rect(panel), frame: rect(frame), header: rect(header), edges, viewport: { width: innerWidth, height: innerHeight }, scrollY, documentHeight: document.documentElement.scrollHeight, documentClientHeight: document.documentElement.clientHeight, bodyBottom: document.body.getBoundingClientRect().bottom, bounds: native ? bounds : undefined };
    }, { id: contexts[view], native });
    assert.ok(geometry.frame.height > minimumFrameHeight, `${label}: visible article height ${JSON.stringify(geometry)}`);
    assert.ok(geometry.panel.y >= -1 && geometry.frame.y >= geometry.panel.y, `${label}: viewer starts inside viewport ${JSON.stringify(geometry)}`);
    assert.ok(geometry.panel.bottom <= geometry.viewport.height + 1, `${label}: panel stays inside viewport ${JSON.stringify(geometry)}`);
    assert.ok(geometry.frame.bottom <= geometry.panel.bottom + 1, `${label}: article stays inside panel ${JSON.stringify(geometry)}`);
    assert.ok(geometry.frame.right <= geometry.viewport.width + 1, `${label}: article stays inside viewport width ${JSON.stringify(geometry)}`);
    assert.ok(Math.abs(geometry.frame.x - geometry.panel.x - geometry.edges.panelBorders.left) < 1, `${label}: article fills the panel to its inner left edge ${JSON.stringify(geometry)}`);
    assert.ok(Math.abs(geometry.frame.right - geometry.panel.right + geometry.edges.panelBorders.right) < 1, `${label}: article fills the panel to its inner right edge ${JSON.stringify(geometry)}`);
    assert.ok(Math.abs(geometry.frame.bottom - geometry.panel.bottom + geometry.edges.panelBorders.bottom) < 1, `${label}: article fills the panel to its inner bottom edge ${JSON.stringify(geometry)}`);
    assert.ok(Math.abs(geometry.frame.y - geometry.header.bottom) < 1, `${label}: article starts directly below the viewer header ${JSON.stringify(geometry)}`);
    assert.deepEqual(geometry.edges.frameBorders, [0, 0, 0, 0], `${label}: article has no inner frame border`);
    assert.deepEqual(geometry.edges.frameRadii, [0, 0, 0, 0], `${label}: article has no inner frame rounding`);
    assert.deepEqual(geometry.edges.panelBottomRadii, [0, 0], `${label}: visible article has square outer bottom corners for native bounds`);
    assert.ok(geometry.edges.panelTopRadii.every(radius => radius > 0), `${label}: viewer retains its rounded upper corners`);
    if (native) {
        assert.ok(geometry.bounds?.url, `${label}: native article is visible`);
        for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(geometry.bounds.bounds[key] - geometry.frame[key]) < 1, `${label}: native ${key} matches sized frame ${JSON.stringify(geometry)}`);
    }
    return geometry;
}



async function feedScrollState(target) {
    return target.evaluate(() => {
        const scroll = document.querySelector('#view-main .articles-scroll');
        const row = document.querySelector('#articles-list .feed-card[data-article-id]');
        return { documentY: window.scrollY, listY: scroll.scrollTop, firstRowY: row?.getBoundingClientRect().top, count: document.querySelectorAll('#articles-list .feed-card[data-article-id]').length };
    });
}
async function feedScrollIdle(target) {
    let previous = '', stable = 0;
    await waitFor(async () => {
        const state = JSON.stringify(await feedScrollState(target));
        stable = state === previous ? stable + 1 : 0;
        previous = state;
        return stable >= 3;
    }, 'Feed wheel scrolling settles');
}
async function wheelOverFeed(target, delta) {
    const point = await target.locator('#view-main .articles-scroll').evaluate(node => {
        const r = node.getBoundingClientRect();
        return { x: r.x + Math.min(r.width / 2, 100), y: Math.min(innerHeight - 40, r.y + 100) };
    });
    await target.mouse.move(point.x, point.y);
    await target.mouse.wheel(0, delta);
    await feedScrollIdle(target);
    await settle(target);
}
async function stationaryFeed(target, label, native) {
    await target.locator('#view-main .articles-scroll').evaluate(node => { node.scrollTop = 0; });
    await target.evaluate(() => window.scrollTo(0, 0));
    await settle(target);
    const initial = await fits(target, 'main', `${label}/before-wheel`, native);
    const initialScroll = await feedScrollState(target);
    const nativeCalls = native ? await target.evaluate(() => window.__viewerCalls.filter(call => call.command === 'sync_article_viewer').length) : null;
    const articleBody = native ? null : target.frameLocator('#article-viewer-frame').locator('body');
    if (articleBody) await target.frameLocator('#article-viewer-frame').locator('#article-end').waitFor({ state: 'attached' });
    const articleY = articleBody ? await articleBody.evaluate(() => scrollY) : null;
    for (const [index, delta] of [360, 480, 640].entries()) {
        const before = await feedScrollState(target);
        await wheelOverFeed(target, delta);
        const after = await feedScrollState(target);
        const geometry = await fits(target, 'main', `${label}/wheel-${index + 1}`, native);
        if (native) assert.equal(await target.evaluate(() => window.__viewerCalls.filter(call => call.command === 'sync_article_viewer').length), nativeCalls, `${label}: stationary Feed wheels do not resend identical native bounds`);
        if (articleBody) assert.equal(await articleBody.evaluate(() => scrollY), articleY, `${label}: scrolling Feed preserves article reading position`);
        const toolbarBottom = await target.locator('#view-main .toolbar').evaluate(node => node.getBoundingClientRect().bottom);
        assert.ok(geometry.panel.y >= toolbarBottom - 1, `${label}: stationary browser stays below the toolbar`);
        assert.equal(after.documentY, initialScroll.documentY, `${label}: wheel over Feed keeps document stationary ${JSON.stringify({ initialScroll, after, initial, geometry })}`);
        assert.ok(after.listY > before.listY + 10, `${label}: Feed rows scroll independently ${JSON.stringify({ before, after })}`);
        assert.ok(after.firstRowY < initialScroll.firstRowY - 10, `${label}: visible row geometry follows the Feed scroll`);
        for (const part of ['panel', 'frame']) for (const key of ['x', 'y', 'width', 'height']) {
            assert.ok(Math.abs(geometry[part][key] - initial[part][key]) < 1, `${label}: ${part} ${key} stays fixed while Feed scrolls ${JSON.stringify({ initial, geometry })}`);
        }
        const titleVisible = await target.locator('#article-viewer-title').evaluate(node => {
            const r = node.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return hit === node || node.contains(hit);
        });
        assert.equal(titleVisible, true, `${label}: toolbar never obscures the stationary viewer title`);
    }
    if (label === 'web/compact/filter-chips/short/width-50' || label === 'web/cards/filter-chips/width-50') {
        await target.screenshot({ path: path.join(screenshots, `${label.startsWith('web/compact') ? 'web-compact' : 'web-cards'}-wheel-after.png`) });
    }
    await target.locator('#view-main .articles-scroll').evaluate(node => { node.scrollTop = 0; });
    await target.evaluate(() => window.scrollTo(0, 0));
    await settle(target);
}


async function stationaryPagination(target, label, native) {
    const initial = await fits(target, 'main', `${label}/before-pagination`, native);
    for (const minimum of [100, 126]) {
        await wheelOverFeed(target, 100000);
        await waitFor(async () => (await feedScrollState(target)).count >= minimum, `${label}: automatic Feed pagination to ${minimum} articles`);
        await feedScrollIdle(target);
        const geometry = await fits(target, 'main', `${label}/pagination-${minimum}`, native);
        assert.equal(await target.evaluate(() => scrollY), 0, `${label}: pagination keeps the document stationary`);
        for (const part of ['panel', 'frame']) for (const key of ['x', 'y', 'width', 'height']) {
            assert.ok(Math.abs(geometry[part][key] - initial[part][key]) < 1, `${label}: ${part} ${key} stays fixed during pagination`);
        }
    }
    await wheelOverFeed(target, 100000);
    const deep = await feedScrollState(target);
    assert.ok(deep.listY > 1000 && deep.documentY === 0, `${label}: deep Feed scrolling stays independent ${JSON.stringify(deep)}`);
    const rows = target.locator('#articles-list .feed-card[data-article-id]');
    const ids = await rows.evaluateAll(nodes => nodes.map(node => node.dataset.articleId));
    assert.equal(new Set(ids).size, 126, `${label}: automatic pagination retains all unique articles`);
    await rows.nth(80).evaluate(node => node.focus({ preventScroll: true }));
    await target.keyboard.press('j');
    await waitFor(() => rows.nth(81).evaluate(node => document.activeElement === node), `${label}: keyboard follows the focused Feed row`);
    await feedScrollIdle(target);
    const focused = await rows.nth(81).evaluate(node => {
        const row = node.getBoundingClientRect(), scroll = node.closest('.articles-scroll').getBoundingClientRect();
        return { rowTop: row.top, rowBottom: row.bottom, scrollTop: scroll.top, scrollBottom: scroll.bottom, documentY: window.scrollY };
    });
    assert.ok(focused.rowTop >= focused.scrollTop - 1 && focused.rowBottom <= focused.scrollBottom + 1 && focused.documentY === 0, `${label}: keyboard brings its row into the independent Feed viewport ${JSON.stringify(focused)}`);
    await fits(target, 'main', `${label}/keyboard`, native);
    await target.locator('#feed-back-to-top').waitFor({ state: 'visible' });
    await target.locator('#feed-back-to-top').click();
    await waitFor(async () => (await feedScrollState(target)).listY === 0, `${label}: Back to top scrolls the Feed`);
    assert.equal(await target.evaluate(() => scrollY), 0, `${label}: Back to top leaves the document in place`);
    await fits(target, 'main', `${label}/back-to-top`, native);
}
async function hideRestoresFeedFlow(target, label, native) {
    await wheelOverFeed(target, 1600);
    const deep = await feedScrollState(target);
    assert.ok(deep.listY > 1000 && deep.documentY === 0, `${label}: transfer starts from a real deep Feed scroll ${JSON.stringify(deep)}`);
    await target.locator('#article-viewer-hide').click();
    await target.locator('#article-viewer').waitFor({ state: 'hidden' });
    if (native) await waitFor(() => target.evaluate(() => [...window.__viewerCalls].reverse().find(call => call.command === 'sync_article_viewer')?.args.url === null), `${label}: native viewer hides`);
    await feedScrollIdle(target);
    const hidden = await feedScrollState(target);
    assert.ok(Math.abs(hidden.documentY - deep.listY) < 2, `${label}: Hide keeps the deep reading position in normal page flow ${JSON.stringify({ deep, hidden })}`);
    assert.equal(hidden.listY, 0, `${label}: closing releases the constrained Feed scroller`);
    await wheelOverFeed(target, 360);
    const normal = await feedScrollState(target);
    assert.ok(normal.documentY > hidden.documentY + 10, `${label}: closing restores normal page wheel scrolling ${JSON.stringify({ hidden, normal })}`);
    const deepRow = target.locator('#articles-list .feed-card[data-article-id]').nth(80);
    await deepRow.evaluate(node => {
        node.scrollIntoView({ block: 'center', behavior: 'instant' });
        node.focus({ preventScroll: true });
    });
    await feedScrollIdle(target);
    await target.keyboard.press('Enter');
    await target.locator('#article-viewer').waitFor({ state: 'visible' });
    await feedScrollIdle(target);
    const reopened = await feedScrollState(target);
    const selected = await deepRow.evaluate(node => {
        const row = node.getBoundingClientRect(), scroll = node.closest('.articles-scroll').getBoundingClientRect();
        return { rowTop: row.top, rowBottom: row.bottom, scrollTop: scroll.top, scrollBottom: scroll.bottom, active: node.classList.contains('is-active') };
    });
    assert.ok(reopened.listY > 1000 && reopened.documentY === 0 && selected.active && selected.rowTop >= selected.scrollTop - 1 && selected.rowBottom <= selected.scrollBottom + 1, `${label}: opening a deep normal-flow article keeps its selected row visible in the split Feed ${JSON.stringify({ normal, reopened, selected })}`);
    await clickAppNav(target, 'main');
    await target.evaluate(async () => { const { navigate } = await import('/js/ui/navigation.js'); for (const name of ['not-a-view', 'constructor', 'toString', '__proto__']) await navigate(name); });
    assert.equal(await target.evaluate(async () => (await import('/js/services/article-viewer.js')).isViewerOpen()), true, `${label}: same-view and invalid navigation retain the open viewer`);
    await feedScrollIdle(target);
    const returned = await feedScrollState(target);
    assert.ok(Math.abs(returned.listY - reopened.listY) < 2 && returned.documentY === 0, `${label}: same-view navigation retains the deep Feed position ${JSON.stringify({ reopened, returned })}`);
    await target.setViewportSize({ width: 800, height: 600 });
    await feedScrollIdle(target);
    const narrow = await feedScrollState(target);
    assert.ok(Math.abs(narrow.documentY - returned.listY) < 2, `${label}: switching to stacked layout retains the deep reading position ${JSON.stringify({ returned, narrow })}`);
    await target.setViewportSize({ width: 1440, height: 1000 });
    await feedScrollIdle(target);
    const desktop = await feedScrollState(target);
    assert.ok(Math.abs(desktop.listY - narrow.documentY) < 2 && desktop.documentY === 0, `${label}: restoring desktop retains the deep Feed position ${JSON.stringify({ narrow, desktop })}`);
    await fits(target, 'main', `${label}/deep-restored`, native);
    await clickAppNav(target, 'settings');
    await assertViewerClosed(target, `${label}/left-feed`, native);
    await clickAppNav(target, 'main');
    await assertViewerClosed(target, `${label}/returned-feed`, native);
    await open(target);
    await stationaryFeed(target, `${label}/reopened`, native);
}



async function assertViewerClosed(target, label, native) {
    await settle(target);
    const state = await target.evaluate(async () => ({
        open: (await import('/js/services/article-viewer.js')).isViewerOpen(),
        visiblePanels: [...document.querySelectorAll('.article-viewer')].filter(node => !node.classList.contains('hide')).length,
        loadedFrames: [...document.querySelectorAll('.article-viewer-frame')].filter(node => node.hasAttribute('src') || node.hasAttribute('data-loaded-url')).length,
        selectedArticles: document.querySelectorAll('.feed-card.is-active, .digest-item-card.is-active').length,
    }));
    assert.deepEqual(state, { open: false, visiblePanels: 0, loadedFrames: 0, selectedArticles: 0 }, `${label}: menu navigation clears and closes every shared article viewer`);
    if (native) await waitFor(() => target.evaluate(() => {
        const last = [...window.__viewerCalls].reverse().find(call => call.command === 'sync_article_viewer')?.args;
        return last?.url === null && last?.bounds === null;
    }), `${label}: native article is hidden after navigation`);
}
async function navigationClosesViewer(target, native) {
    for (const destination of ['digest', 'rankings', 'watchdog', 'analytics', 'settings']) {
        await clickAppNav(target, 'main');
        await open(target);
        const initialUrl = await target.locator('#article-viewer-frame').getAttribute('data-loaded-url');
        await clickAppNav(target, 'main');
        await target.evaluate(async () => { const { navigate } = await import('/js/ui/navigation.js'); for (const name of ['not-a-view', 'constructor', 'toString', '__proto__']) await navigate(name); });
        assert.equal(await target.evaluate(async () => (await import('/js/services/article-viewer.js')).isViewerOpen()), true, 'Same-view and invalid navigation retain the current article');
        assert.equal(await target.locator('#article-viewer-frame').getAttribute('data-loaded-url'), initialUrl);
        await clickAppNav(target, destination);
        await assertViewerClosed(target, `Feed to ${destination}`, native);
        await clickAppNav(target, 'main');
        await assertViewerClosed(target, `${destination} back to Feed`, native);
        if (contexts[destination]) {
            await clickAppNav(target, destination);
            await assertViewerClosed(target, `${destination} before explicit opening`, native);
            await open(target, destination);
            await fits(target, destination, `Explicit article after navigating to ${destination}`, native);
            await clickAppNav(target, 'main');
            await assertViewerClosed(target, `${destination} article closes when returning to Feed`, native);
        }
    }
}

async function revealStacked(target, view) {
    const panel = target.locator(`#${contexts[view]}`);
    await panel.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await feedScrollIdle(target);
    // Rendering previously offscreen cards can refine the document extent.
    await panel.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await feedScrollIdle(target);
    await panel.evaluate(node => {
        const bottom = node.getBoundingClientRect().bottom;
        if (bottom > innerHeight) window.scrollBy({ top: Math.ceil(bottom - innerHeight) + 24, behavior: 'instant' });
    });
    await feedScrollIdle(target);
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
    await revealStacked(target, view);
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
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce', timezoneId: 'Europe/Vienna' });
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
        const expanded = await fits(page, 'main', `${mode}/compact/initial`, native);
        const toggle = page.locator('[data-oj-sidebar-toggle]');
        const viewerFrame = page.locator('#article-viewer-frame');
        const url = await viewerFrame.getAttribute('data-loaded-url');
        await toggle.click();
        const collapsed = await fits(page, 'main', `${mode}/compact/collapsed`, native);
        assert.ok(collapsed.frame.width > expanded.frame.width, 'The viewer uses the space freed by the sidebar');
        assert.equal(await viewerFrame.getAttribute('data-loaded-url'), url);
        await toggle.click();
        const restored = await fits(page, 'main', `${mode}/compact/expanded`, native);
        assert.ok(Math.abs(restored.frame.width - expanded.frame.width) < 1);
        await page.screenshot({ path: path.join(screenshots, `${mode}-compact-desktop.png`) });
        if (!native) {
            await page.emulateMedia({ colorScheme: 'dark' });
            await waitFor(() => page.evaluate(() => document.documentElement.dataset.ojTheme === 'dark'), 'dark viewer theme');
            await fits(page, 'main', `${mode}/compact/dark`, false);
            await page.screenshot({ path: path.join(screenshots, 'web-compact-desktop-dark.png') });
            await page.emulateMedia({ colorScheme: 'light' });
            await waitFor(() => page.evaluate(() => document.documentElement.dataset.ojTheme === 'light'), 'restored light viewer theme');
        }
        if (native) {
            const beforeResize = await page.evaluate(() => window.__viewerCalls.filter(call => call.command === 'sync_article_viewer').length);
            await page.evaluate(() => window.dispatchEvent(new Event('resize')));
            await waitFor(() => page.evaluate(count => window.__viewerCalls.filter(call => call.command === 'sync_article_viewer').length > count, beforeResize), 'native coordinates refresh when viewport changes without different CSS bounds');
            await fits(page, 'main', 'native/compact/same-client-bounds-resize', true);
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
            await stationaryFeed(page, `${mode}/compact/width-${width}`, native);
        }
        await stationaryPagination(page, `${mode}/compact`, native);
        await page.screenshot({ path: path.join(screenshots, `${mode}-compact-paginated.png`) });
        await hideRestoresFeedFlow(page, `${mode}/compact`, native);
        await page.locator('#articles-list tbody > tr').first().locator('[data-action="filter-source"]').click();
        await page.locator('#active-filter-row').waitFor({ state: 'visible' });
        await waitFor(() => page.locator('#articles-list tbody > tr').count().then(count => count === 42), 'source-filtered compact Feed');
        await open(page);
        await fits(page, 'main', `${mode}/compact/filter-chips`, native);
        await page.setViewportSize({ width: 1280, height: 720 });
        await fits(page, 'main', `${mode}/compact/short-window`, native);
        await page.screenshot({ path: path.join(screenshots, `${mode}-compact-short.png`) });
        for (const width of ['35', '50']) {
            await page.locator(`#article-viewer [data-viewer-width="${width}"]`).click();
            await stationaryFeed(page, `${mode}/compact/filter-chips/short/width-${width}`, native);
        }
        await page.screenshot({ path: path.join(screenshots, `${mode}-compact-stationary.png`) });
        await page.setViewportSize({ width: 1280, height: 600 });
        const minimumWindow = await fits(page, 'main', `${mode}/compact/minimum-window`, native, 0);
        assert.equal(await page.evaluate(() => scrollY), 0, 'Minimum-height desktop window keeps its Feed shell stationary');
        await page.locator('#filter-source-trigger').click();
        await page.locator('#filter-source-menu').waitFor({ state: 'visible' });
        await page.locator('#filter-source-menu [data-oj-value="2"]').click({ timeout: 5000 });
        await page.locator('#filter-source-menu').waitFor({ state: 'hidden' });
        assert.equal(await page.locator('#filter-source').inputValue(), '2', 'Minimum-height toolbar dropdown remains usable');
        await page.screenshot({ path: path.join(screenshots, `${mode}-compact-minimum-window.png`) });
        console.log(`${mode} minimum-window viewer geometry: ${JSON.stringify(minimumWindow)}`);
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.setViewportSize({ width: 1440, height: 1000 });
        const layout = page.getByRole('switch', { name: 'Feed cards', exact: true });
        await layout.focus(); await layout.press('Space');
        await page.locator('#articles-list article.feed-card').first().waitFor();
        await fits(page, 'main', `${mode}/cards`, native);
        for (const width of ['35', '50']) {
            await page.locator(`#article-viewer [data-viewer-width="${width}"]`).click();
            await stationaryFeed(page, `${mode}/cards/filter-chips/width-${width}`, native);
        }
        await page.screenshot({ path: path.join(screenshots, `${mode}-cards-stationary.png`) });
        await page.setViewportSize({ width: 800, height: 600 });
        await revealStacked(page, 'main');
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
                await revealStacked(page, 'digest');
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
        const messageSpacing = await page.locator('#article-viewer-message').evaluate(node => {
            const style = getComputedStyle(node), box = node.getBoundingClientRect(), panel = node.closest('.article-viewer').getBoundingClientRect();
            return { padding: ['Top', 'Right', 'Bottom', 'Left'].map(side => parseFloat(style[`padding${side}`]) || 0), left: box.left, right: box.right, height: box.height, panelLeft: panel.left, panelRight: panel.right };
        });
        assert.ok(messageSpacing.padding.every(padding => padding > 0) && messageSpacing.height > 0, `Viewer error text retains its own spacing ${JSON.stringify(messageSpacing)}`);
        assert.ok(messageSpacing.left >= messageSpacing.panelLeft && messageSpacing.right <= messageSpacing.panelRight, 'Viewer error text stays inside the panel');
        assert.equal(await page.locator('#article-viewer-frame').isVisible(), false);
        await page.locator('#article-viewer-hide').click();
        await page.locator('#article-viewer').waitFor({ state: 'hidden' });
        if (native) await waitFor(() => page.evaluate(() => [...window.__viewerCalls].reverse().find(call => call.command === 'sync_article_viewer')?.args.url === null), 'native viewer hidden');
        await navigationClosesViewer(page, native);
        await context.close();
        page = undefined;
    }
    assert.deepEqual(errors, []);
    console.log(`Article viewer passed (${engine.name()}): compact/cards, actual available height, both widths, filter chips, resize, stationary viewer during independent Feed wheel scrolling and pagination, normal flow after Hide, internal article scrolling, all shared contexts, stacked layouts, no-URL/close states, dialog hiding/resuming, navigation closure without restoration, same-view/invalid navigation and matching native IPC bounds. Screenshots: ${screenshots}`);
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
