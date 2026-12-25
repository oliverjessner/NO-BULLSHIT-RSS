import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(os.tmpdir(), 'rss-fetchary-ui-'));
const screenshots = await mkdtemp('/tmp/rss-fetchary-qa-');
const env = { ...process.env, DB_PATH: path.join(directory, 'fixture.db'), TOPIC_RULES_FILE_PATH: path.join(directory, 'topics.json'), SERVER_LOG_PATH: path.join(directory, 'server.log'), DISABLE_SCHEDULER: '1', HOST: '127.0.0.1', DESKTOP_PARENT_WATCHDOG: '1' };
const engine = process.argv.includes('--webkit') ? webkit : chromium;
let backend, browser, output = '', requestId = 0;
const errors = [];

async function waitFor(check, label) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        if (await check()) return;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out: ${label}`);
}

async function startBackend() {
    const socket = createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
    env.PORT = String(socket.address().port); await new Promise(resolve => socket.close(resolve));
    output = '';
    backend = spawn(process.execPath, ['--experimental-test-module-mocks', path.join(directory, 'backend-fixture.mjs')], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    backend.stdout.on('data', chunk => { output += chunk; });
    backend.stderr.on('data', chunk => { output += chunk; });
    await waitFor(() => output.includes('NBS_DESKTOP_READY') || backend.exitCode !== null, 'isolated backend readiness');
    assert.equal(backend.exitCode, null, output);
    return `http://127.0.0.1:${env.PORT}`;
}

async function stopBackend() {
    if (!backend || backend.exitCode !== null) return;
    const exited = once(backend, 'exit'); backend.stdin.end();
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
    if (backend.exitCode === null) { backend.kill(); await exited; }
    assert.equal(backend.exitCode, 0, output);
}

function command(action, data = {}) {
    const id = ++requestId;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { backend.off('message', receive); reject(new Error(`Fixture command timed out: ${action}`)); }, 10_000);
        function receive(result) {
            if (result.id !== id) return;
            clearTimeout(timer); backend.off('message', receive);
            if (result.error) reject(new Error(result.error)); else resolve(result.value);
        }
        backend.on('message', receive); backend.send({ id, action, ...data });
    });
}

async function readErrors(origin) {
    const response = await fetch(`${origin}/api/fetchary/errors`);
    assert.equal(response.status, 200);
    return response.json();
}

try {
    // The test-only launcher seeds the real process-local store over private IPC.
    // It adds no routes or test switches to the application server.
    const moduleUrl = file => JSON.stringify(pathToFileURL(path.join(root, file)).href);
    await writeFile(path.join(directory, 'backend-fixture.mjs'), `
        import { recordFetcharyError, getFetcharyErrors } from ${moduleUrl('backend/services/fetchary-errors.js')};
        import { fetchSiteLogo } from ${moduleUrl('backend/services/logo.js')};
        import { mock } from 'node:test';
        let failRankings = false;
        // Only publisher captures are controlled. The production HTTP router,
        // refresh lifecycle, database, error store and SSE delivery remain real.
        for (const [file, name, medium] of [
            ['golem', 'fetchGolemRankings', 'golem'],
            ['computerbase', 'fetchComputerBaseRankings', 'computerbase'],
        ]) {
            mock.module(new URL(file + '-rankings.js', ${moduleUrl('backend/services/most-read.js')}).href, {
                exports: { [name]: async () => {
                    if (!failRankings) throw new Error('Ranking failure mode must be explicitly enabled by the fixture');
                    if (medium === 'golem') {
                        const cause = Object.assign(new Error('Fixture Golem page does not contain both article rankings'), { code: 'GOLEM_RANKINGS_MISSING', phase: 'parse' });
                        throw Object.assign(new Error('Fixture Golem consent could not be completed', { cause }), { code: 'GOLEM_CONSENT_REQUIRED', phase: 'consent' });
                    }
                    throw Object.assign(new Error('Fixture configured ranking browser is unavailable'), { code: 'RANKING_BROWSER_UNAVAILABLE', phase: 'launch' });
                } },
            });
        }
        process.on('message', async command => {
            try {
                if (command.action === 'logo') await fetchSiteLogo(command.url);
                else if (command.action === 'ranking-failure-mode') failRankings = true;
                else if (command.action === 'seed') for (const entry of command.entries) {
                    recordFetcharyError(entry.operation || 'extractSelector', entry.url || 'https://example.test/article', Object.assign(new Error(entry.message), { code: 'ERR_QA_CAPTURE', phase: 'capture', status: 503 }));
                }
                else throw new Error('Unknown fixture command');
                process.send({ id: command.id, value: getFetcharyErrors() });
            } catch (error) { process.send({ id: command.id, error: error.message }); }
        });
        await import(${moduleUrl('backend/server.js')});
    `);
    const fixture = spawnSync(process.execPath, ['--input-type=module', '-e', `
        const db = await import('./backend/database/datenbank.js'); await db.initSchema();
        const { DEFAULT_FEEDS_MARKER } = await import('./scripts/default-feeds.js');
        await db.run("INSERT INTO app_metadata (key,value,updatedAt) VALUES (?, '1', datetime('now'))", [DEFAULT_FEEDS_MARKER]);
        const { saveMostReadSnapshot } = await import('./backend/services/most-read.js');
        for (const [id, name, website, articleUrl, keys] of [
            [1, 'Golem', 'https://www.golem.de/', 'https://www.golem.de/news/logs-fixture.html', ['most_read', 'most_commented']],
            [2, 'ComputerBase', 'https://www.computerbase.de/', 'https://www.computerbase.de/news/logs-fixture/', ['most_read']],
        ]) {
            await db.run("INSERT INTO sources (id,name,websiteUrl,canonicalWebsiteUrl,createdAt,updatedAt) VALUES (?,?,?,?,datetime('now'),datetime('now'))", [id,name,website,website]);
            await db.run("INSERT INTO feeds (id,sourceId,name,feedUrl,createdAt,updatedAt) VALUES (?,?,?,?,datetime('now'),datetime('now'))", [id,id,name + ' RSS',website + 'rss']);
            await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (?,?,?,'Saved ranking teaser.','Saved article body.',?,?,'fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))", [id,'logs-' + id,'Saved ' + name + ' ranking article',articleUrl,articleUrl]);
            await saveMostReadSnapshot({ sourceId:id, capturedAt:new Date().toISOString(), rankings:Object.fromEntries(keys.map(key => [key,[{canonicalUrl:articleUrl,title:'Saved ' + name + ' ranking article',rank:1}]])) });
        }
        await db.closeDatabase();
    `], { cwd: root, env, encoding: 'utf8' });
    assert.equal(fixture.status, 0, fixture.stderr);
    const origin = await startBackend();
    assert.deepEqual(await readErrors(origin), { errors: [], limit: 100 });
    browser = await engine.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.fulfill({ status: 200, contentType: 'text/plain', body: 'Isolated browser fixture.' }));
    await page.goto(origin);
    await page.locator('[data-view="settings"]').click();
    const tab = page.locator('#settings-fetchary-tab'), terminal = page.locator('#fetchary-error-output');
    await page.locator('#settings-notifications-tab').focus();
    await page.keyboard.press('ArrowRight');
    await waitFor(() => tab.getAttribute('aria-selected').then(value => value === 'true'), 'keyboard access to the Logs tab');
    assert.equal((await tab.textContent()).trim(), 'Logs');
    assert.equal(await page.getByRole('tab', { name: 'Logs', exact: true }).count(), 1, 'The Settings tab exposes the user-facing Logs name');
    await page.locator('#settings-fetchary').waitFor({ state: 'visible' });
    assert.equal((await page.locator('#fetchary-errors-heading').textContent()).trim(), 'Fetch logs');
    assert.doesNotMatch(await page.locator('#settings-fetchary').textContent(), /Fetchary/i, 'The empty panel copy uses Logs rather than an implementation name');
    await waitFor(() => terminal.textContent().then(value => /no fetch errors/i.test(value)), 'empty error terminal');
    assert.equal(await terminal.getAttribute('tabindex'), '0', 'The terminal is keyboard focusable');
    assert.match(await page.locator('#fetchary-error-count').textContent(), /0/);
    await page.screenshot({ path: path.join(screenshots, 'fetchary-empty-desktop.png'), fullPage: true });

    await page.evaluate(() => {
        globalThis.__fetcharyQaEvents = [];
        globalThis.__fetcharyQaSource = new EventSource('/api/events');
        globalThis.__fetcharyQaSource.addEventListener('update', event => globalThis.__fetcharyQaEvents.push(JSON.parse(event.data)));
    });
    await waitFor(() => page.evaluate(() => globalThis.__fetcharyQaEvents.some(event => event.event === 'connected')), 'real SSE connection');
    const failed = await command('logo', { url: 'http://127.0.0.1:1/blocked-private-logo' });
    assert.equal(failed.errors.length, 1, 'A real Fetchary network-policy failure is recorded through the logo service');
    assert.equal(failed.errors[0].operation, 'extractFavicon');
    assert.ok(failed.errors[0].code);
    await waitFor(() => page.evaluate(() => globalThis.__fetcharyQaEvents.some(event => event.event === 'fetchary.errors.updated')), 'real Fetchary SSE event');
    await waitFor(() => terminal.textContent().then(value => value.includes(failed.errors[0].message)), 'live error terminal update without Refresh');

    await command('ranking-failure-mode');
    for (const medium of ['golem', 'all']) {
        const previousId = (await readErrors(origin)).errors.at(-1)?.id || 0;
        const response = await page.request.post(`${origin}/api/rankings/refresh`, { data: { medium } });
        assert.equal(response.status(), 502, `${medium}: the real rankings API reports the failed refresh`);
        const payload = await response.json();
        assert.equal(payload.rankingStatus.state, 'error');
        const collected = (await readErrors(origin)).errors.filter(entry => entry.id > previousId);
        assert.ok(collected.some(entry => entry.message.includes('Fixture Golem consent could not be completed')), `${medium}: final consent/parser failures reach the real log store`);
        if (medium === 'all') assert.ok(collected.some(entry => entry.message.includes('Fixture configured ranking browser is unavailable')), 'All media also retains browser-configuration failures');
        for (const entry of collected) {
            await waitFor(() => terminal.textContent().then(value => value.includes(entry.message)), `${medium}: Logs updates over SSE without Refresh`);
        }
        await page.locator('[data-view="rankings"]').click();
        await page.locator('#rankings-medium').selectOption(medium, { force: true });
        await waitFor(() => page.locator('#publisher-rankings').textContent().then(value => value.includes('Saved Golem ranking article')), `${medium}: last successful ranking remains visible`);
        if (medium === 'all') assert.match(await page.locator('#publisher-rankings').textContent(), /Saved ComputerBase ranking article/);
        await waitFor(() => page.locator('#rankings-refresh').getAttribute('aria-busy').then(value => value === 'false'), `${medium}: failed refresh leaves the reader usable`);

        const previousClickId = (await readErrors(origin)).errors.at(-1)?.id || 0;
        const clickedResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/rankings/refresh' && response.request().method() === 'POST');
        await page.locator('#rankings-refresh').click();
        assert.equal((await clickedResponse).status(), 502, `${medium}: the Most read Refresh button reaches the real failed-refresh endpoint`);
        await waitFor(() => page.locator('#rankings-refresh').getAttribute('aria-busy').then(value => value === 'false'), `${medium}: Refresh button recovers after failure`);
        assert.equal(await page.locator('#rankings-refresh').isEnabled(), true);
        assert.match(await page.locator('#publisher-rankings').textContent(), /Saved Golem ranking article/);
        if (medium === 'all') assert.match(await page.locator('#publisher-rankings').textContent(), /Saved ComputerBase ranking article/);
        const clickedErrors = (await readErrors(origin)).errors.filter(entry => entry.id > previousClickId);
        assert.ok(clickedErrors.some(entry => entry.message.includes('Fixture Golem consent could not be completed')), `${medium}: button-triggered final failures are logged`);
        await page.locator('[data-view="settings"]').click();
        await tab.click();
        for (const entry of clickedErrors) {
            await waitFor(() => terminal.textContent().then(value => value.includes(entry.timestamp) && value.includes(entry.message)), `${medium}: Logs shows each new button-triggered failure`);
        }
    }

    const entries = Array.from({ length: 105 }, (_, index) => ({ message: `Seeded Fetchary failure ${String(index).padStart(3, '0')}` }));
    const retained = await command('seed', { entries });
    assert.equal(retained.limit, 100);
    assert.equal(retained.errors.length, 100);
    assert.equal(retained.errors[0].message, entries[5].message);
    assert.equal(retained.errors.at(-1).message, entries.at(-1).message);
    assert.deepEqual((await readErrors(origin)).errors, retained.errors, 'The real GET endpoint exposes the same capped process-local history');
    await waitFor(() => terminal.textContent().then(value => value.includes(entries.at(-1).message)), 'retained errors painted through SSE');
    let text = await terminal.textContent();
    assert.equal(text.includes(entries[4].message), false, 'Evicted errors leave the terminal');
    assert.ok(text.indexOf(entries[5].message) < text.indexOf(entries.at(-1).message), 'The terminal retains oldest-to-newest order');
    assert.match(await page.locator('#fetchary-error-count').textContent(), /100/);

    const unsafe = 'Untrusted <img src=x onerror="globalThis.__fetcharyLogExecuted=1"> <script>globalThis.__fetcharyLogExecuted=2</script> & text';
    const unsafeResult = await command('seed', { entries: [{ message: unsafe, url: `https://reader:password@example.test/${'long-path-'.repeat(60)}?token=private#fragment` }] });
    const last = unsafeResult.errors.at(-1);
    await waitFor(() => terminal.textContent().then(value => value.includes(last.message)), 'literal untrusted diagnostic text');
    assert.equal(await terminal.locator('img,script,iframe,a').count(), 0, 'Errors render as text without injecting markup or links');
    assert.equal(await page.evaluate(() => globalThis.__fetcharyLogExecuted), undefined);
    assert.doesNotMatch(last.url, /reader|password|token|fragment/);

    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport);
        if (viewport.width === 390) {
            // Let the responsive sidebar finish resizing before testing native keyboard scrolling.
            await page.locator('[data-oj-sidebar-toggle][aria-expanded="false"]').waitFor();
            await page.locator('[data-oj-sidebar]').evaluate(node =>
                Promise.all(node.getAnimations().map(animation => animation.finished)));
        }
        await terminal.scrollIntoViewIfNeeded();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `No document overflow at ${viewport.width}px`);
        assert.ok(await terminal.evaluate(node => node.scrollHeight > node.clientHeight), 'Retained errors scroll inside the bounded terminal');
        await terminal.focus();
        await terminal.evaluate(async node => {
            node.scrollTo({ top: 0, behavior: 'instant' });
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        assert.equal(await terminal.evaluate(node => node.scrollTop), 0);
        await page.keyboard.press('PageDown');
        await waitFor(() => terminal.evaluate(node => node.scrollTop > 0), `terminal keyboard scrolling at ${viewport.width}px`);
        assert.equal(await terminal.evaluate(node => node === document.activeElement), true, 'Keyboard focus stays in the terminal');
        await terminal.evaluate(node => { node.scrollTop = node.scrollHeight; });
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await page.screenshot({ path: path.join(screenshots, `fetchary-errors-${viewport.width}.png`), fullPage: true });
    }

    const failureRoute = route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Temporary diagnostics unavailable' }) });
    await page.route('**/api/fetchary/errors', failureRoute);
    await page.locator('#fetchary-errors-refresh').click();
    await waitFor(() => page.locator('#fetchary-error-status').textContent().then(value => /unavailable|could not|failed/i.test(value)), 'Refresh failure feedback');
    assert.ok((await terminal.textContent()).includes(last.message), 'A failed refresh preserves collected diagnostics');
    await page.unroute('**/api/fetchary/errors', failureRoute);
    await page.locator('#fetchary-errors-refresh').click();
    await waitFor(() => page.locator('#fetchary-error-status').textContent().then(value => value.trim() === ''), 'Refresh error recovery');
    assert.equal(await page.locator('#fetchary-errors-refresh').isEnabled(), true);
    assert.deepEqual(errors, []);
    await page.evaluate(() => globalThis.__fetcharyQaSource.close());
    await browser.close(); browser = null;
    await stopBackend();
    const restartedOrigin = await startBackend();
    assert.deepEqual(await readErrors(restartedOrigin), { errors: [], limit: 100 }, 'Restarting with the same database clears session-only errors');
    console.log(`Logs ${engine.name()} browser checks passed: real single/all rankings API failures, retained last-good rankings, capture failures and SSE updates, 100-entry retention, inert diagnostic text, refresh recovery, keyboard scrolling, session reset and desktop/narrow layouts. Screenshots: ${screenshots}`);
} catch (error) {
    const page = browser?.contexts()[0]?.pages()[0];
    if (page) await page.screenshot({ path: process.env.BROWSER_FAILURE_SCREENSHOT || path.join(screenshots, 'fetchary-failure.png'), fullPage: true, timeout: 5000 }).catch(() => {});
    console.error(`Fetchary QA failure; screenshots: ${screenshots}; browser errors: ${JSON.stringify(errors)}; backend: ${output.slice(-3000)}`);
    throw error;
} finally {
    await browser?.close();
    await stopBackend();
    await rm(directory, { recursive: true, force: true });
}
