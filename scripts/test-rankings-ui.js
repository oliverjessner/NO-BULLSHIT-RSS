import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { clickAppNav } from './lib/app-shell-browser.js';
import { boundedUiOperation, cleanupUiFixture } from './lib/watchdog-ui-cleanup.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(os.tmpdir(), 'rss-rankings-ui-'));
const screenshots = await mkdtemp('/tmp/rss-rankings-qa-');
const env = { ...process.env, DB_PATH: path.join(directory, 'fixture.db'), TOPIC_RULES_FILE_PATH: path.join(directory, 'topics.json'), SERVER_LOG_PATH: path.join(directory, 'server.log'), DISABLE_SCHEDULER: '1', HOST: '127.0.0.1', DESKTOP_PARENT_WATCHDOG: '1' };
const compact = process.argv.includes('--compact');
const engine = process.argv.includes('--webkit') ? webkit : chromium;
let backend, browser, browserServer, page, originalError, summary;
let currentPhase = 'initialization';
const topResponses = [];
const url = 'https://www.golem.de/news/rankings-ui-fixture.html';
const unmatchedUrl = 'https://www.golem.de/news/unmatched-ui-fixture.html';
const winFutureUrl = 'https://winfuture.de/news,162334.html';
const computerBaseUrl = 'https://www.computerbase.de/news/pc-systeme/computerbase-fixture.12345/';
const heiseIxUrl = 'https://www.heise.de/ix/news/heise-ix-fixture-12345.html';
const t3nUrl = 'https://t3n.de/news/t3n-fixture-1234567/';
const techCrunchUrl = 'https://techcrunch.com/2026/11/01/techcrunch-fixture/';
const arsTechnicaUrl = 'https://arstechnica.com/space/2026/10/ars-fixture/';
const wiredUrl = 'https://www.wired.com/story/wired-fixture/';
const theVergeUrl = 'https://www.theverge.com/tech/123456/theverge-fixture';
const techCrunchSelection = Array.from({ length: 5 }, (_, index) => ({
    canonicalUrl: index ? `https://techcrunch.com/2026/11/01/techcrunch-fixture-${index + 1}/` : techCrunchUrl,
    title: `TechCrunch editorial fixture headline ${index + 1}`, rank: index + 1,
}));
const historyProviders = [
    { sourceId: 1, name: 'Golem', keys: ['most_read', 'most_commented'], prefix: 'https://www.golem.de/news/mixed-history-', suffix: '.html' },
    { sourceId: 2, name: 'WinFuture', keys: ['most_read', 'most_commented'], prefix: 'https://winfuture.de/news,9100', suffix: '.html' },
    { sourceId: 3, name: 'ComputerBase', keys: ['most_read'], prefix: 'https://www.computerbase.de/news/pc-systeme/mixed-history.9200', suffix: '/' },
    { sourceId: 5, name: 'heise iX', keys: ['top_news'], prefix: 'https://www.heise.de/ix/news/mixed-history-9300', suffix: '.html' },
    { sourceId: 6, name: 't3n', keys: ['most_read'], prefix: 'https://t3n.de/news/mixed-history-9400', suffix: '/' },
    { sourceId: 7, name: 'TechCrunch', keys: ['top_news'], prefix: 'https://techcrunch.com/2025/12/31/mixed-history-', suffix: '/' },
];
const historyEntriesPerProvider = 14;
const currentUniqueCount = new Set([url, `${url}?id=second`, unmatchedUrl, winFutureUrl, computerBaseUrl, heiseIxUrl, t3nUrl, arsTechnicaUrl, wiredUrl, theVergeUrl, ...techCrunchSelection.map(item => item.canonicalUrl)]).size;
const mixedUniqueCount = currentUniqueCount + historyProviders.length * historyEntriesPerProvider;
const watermarkUrl = 'https://www.golem.de/news/new-watermark-ui-fixture.html';

function phase(label) {
    currentPhase = label;
    console.log(`Ranking phase: ${engine.name()}/${compact ? 'compact' : 'cards'} ${label}`);
}

async function waitFor(condition, label) {
    phase(label);
    await boundedUiOperation(async () => {
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
            if (await condition()) return;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw new Error(`Timed out: ${label}`);
    }, { label });
}

async function settleFrames(label) {
    phase(label);
    await boundedUiOperation(() => page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }), { label });
}

async function setViewportReady(viewport) {
    const label = `publisher layout ${viewport.width}x${viewport.height}`;
    phase(label);
    await boundedUiOperation(() => page.setViewportSize(viewport), { label });
    await settleFrames(label);
}

function visibleRankingsReady() {
    const viewport = document.getElementById('rankings-scroll').getBoundingClientRect();
    return [...document.querySelectorAll('#publisher-rankings .feed-card')].filter(card => {
        const rect = card.getBoundingClientRect();
        return rect.top < viewport.bottom && rect.bottom > viewport.top;
    }).every(card => card.checkVisibility({ contentVisibilityAuto: true }));
}

async function prepareRankingClick(label, button = page.locator('#rankings-load-more')) {
    // Realize lazy cards before measuring or clicking. WebKit can move the
    // button while an automatic scroll lays out content-visibility:auto cards.
    phase(`${label} lazy-card scroll`);
    await boundedUiOperation(() => button.scrollIntoViewIfNeeded(), { label: currentPhase });
    await waitFor(() => page.evaluate(visibleRankingsReady), `${label} visible card layout`);
    await settleFrames(`${label} fonts and animation frames`);
    return button;
}

async function checkRankingScroll(name) {
    const results = page.locator('#rankings-scroll');
    const geometry = () => results.evaluate(node => ({
        pageY: window.scrollY,
        header: document.getElementById('rankings-header').getBoundingClientRect().top,
        columns: node.querySelector('th')?.getBoundingClientRect().top,
        first: node.querySelector('.feed-card').getBoundingClientRect().top,
        bottom: node.getBoundingClientRect().bottom,
        height: innerHeight,
    }));
    const before = await geometry();
    assert.ok(before.bottom <= before.height + 1, `${name}: results fit below the header`);
    await results.hover();
    await page.mouse.wheel(0, 400);
    await waitFor(() => results.evaluate(node => node.scrollTop > 100), `${name} independent ranking scroll`);
    const after = await geometry();
    assert.equal(after.pageY, 0, `${name}: document stays at the top`);
    assert.equal(after.header, before.header, `${name}: heading and filters stay fixed`);
    assert.ok(after.first < before.first - 100, `${name}: articles move inside the results`);
    if (compact) assert.ok(Math.abs(after.columns - before.columns) < 2, `${name}: table headings stay visible`);
}

function mutateFixture(code) {
    phase('mutate fixture start');
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
        const db = await import('./backend/database/datenbank.js');
        ${code}
        await db.closeDatabase();
    `], { cwd: root, env, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    phase('mutate fixture complete');
}

try {
    phase('seed fixture start');
    const fixture = spawnSync(process.execPath, ['--input-type=module', '-e', `
        const db = await import('./backend/database/datenbank.js');
        const { DEFAULT_FEEDS_MARKER } = await import('./scripts/default-feeds.js');
        const { DEFAULT_BULLSHIT_RULES_MARKER } = await import('./scripts/default-bullshit-rules.js');
        const { ensureTopicDefinitionsInitialized } = await import('./backend/services/topics.js');
        const { saveMostReadSnapshot } = await import('./backend/services/most-read.js');
        await db.initSchema();
        for (const marker of [DEFAULT_FEEDS_MARKER, DEFAULT_BULLSHIT_RULES_MARKER]) await db.run("INSERT INTO app_metadata (key,value,updatedAt) VALUES (?, '1', datetime('now'))", [marker]);
        await ensureTopicDefinitionsInitialized();
        await db.exec("INSERT INTO sources (id,name,websiteUrl,canonicalWebsiteUrl,createdAt,updatedAt) VALUES (1,'Golem','https://www.golem.de/','https://www.golem.de/',datetime('now'),datetime('now')); INSERT INTO feeds (id,sourceId,name,feedUrl,createdAt,updatedAt) VALUES (1,1,'Golem RSS','https://rss.golem.de/fixture',datetime('now'),datetime('now'));");
        const article = await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (1,'rankings-ui','RSS fixture headline','Actual RSS teaser for the ranking card.','Actual stored RSS article body.',?,?,'fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))", [${JSON.stringify(url)}, ${JSON.stringify(url)}]);
        const second = await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (1,'rankings-ui-second','Second RSS fixture headline','Second stored RSS teaser.','Second article body.',?,?,'fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))", [${JSON.stringify(`${url}?id=second`)}, ${JSON.stringify(`${url}?id=second`)}]);
        const topic = await db.get('SELECT id,slug FROM topics ORDER BY id LIMIT 1');
        await db.run("INSERT INTO article_topics (articleId,topicId,score,classificationVersion,createdAt) VALUES (?,?,10,'fixture',datetime('now'))", [article.lastID,topic.id]);
        await saveMostReadSnapshot({ sourceId: 1, capturedAt: new Date().toISOString(), rankings: {
            most_read: [{ canonicalUrl: ${JSON.stringify(url)}, title: 'Publisher ranking headline', rank: 1 }, { canonicalUrl: ${JSON.stringify(`${url}?id=second`)}, title: 'Second publisher headline', rank: 2 }, { canonicalUrl: ${JSON.stringify(unmatchedUrl)}, title: 'Unmatched publisher headline', rank: 3 }],
            most_commented: [{ canonicalUrl: ${JSON.stringify(url)}, title: 'Publisher ranking headline', rank: 1 }]
        } });
        await db.exec("INSERT INTO sources (id,name,websiteUrl,canonicalWebsiteUrl,createdAt,updatedAt) VALUES (2,'WinFuture','https://winfuture.de/','https://winfuture.de/',datetime('now'),datetime('now')); INSERT INTO feeds (id,sourceId,name,feedUrl,createdAt,updatedAt) VALUES (2,2,'WinFuture RSS','https://static.winfuture.de/fixture',datetime('now'),datetime('now'));");
        const winfuture = await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (2,'winfuture-ui','WinFuture RSS fixture headline','WinFuture stored teaser.','WinFuture article body.',?,?,'fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))", [${JSON.stringify(winFutureUrl)}, ${JSON.stringify(winFutureUrl)}]);
        await saveMostReadSnapshot({ sourceId: 2, capturedAt: new Date().toISOString(), rankings: {
            most_read: [{ canonicalUrl: ${JSON.stringify(winFutureUrl)}, title: 'WinFuture publisher headline', rank: 1 }],
            most_commented: [{ canonicalUrl: ${JSON.stringify(winFutureUrl)}, title: 'WinFuture publisher headline', rank: 1 }]
        } });
        await db.exec("INSERT INTO sources (id,name,websiteUrl,canonicalWebsiteUrl,createdAt,updatedAt) VALUES (3,'ComputerBase','https://www.computerbase.de/','https://www.computerbase.de/',datetime('now'),datetime('now')); INSERT INTO feeds (id,sourceId,name,feedUrl,createdAt,updatedAt) VALUES (3,3,'ComputerBase RSS','https://www.computerbase.de/rss/news.xml',datetime('now'),datetime('now'));");
        await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (3,'computerbase-ui','ComputerBase RSS fixture headline','ComputerBase stored RSS teaser.','ComputerBase article body.',?,?,'fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))", [${JSON.stringify(computerBaseUrl)}, ${JSON.stringify(computerBaseUrl)}]);
        await saveMostReadSnapshot({ sourceId: 3, capturedAt: new Date().toISOString(), rankings: {
            most_read: [{ canonicalUrl: ${JSON.stringify(computerBaseUrl)}, title: 'ComputerBase publisher headline', rank: 1 }]
        } });
        await db.exec("INSERT INTO sources (id,name,websiteUrl,canonicalWebsiteUrl,createdAt,updatedAt) VALUES (4,'Generic Heise','https://www.heise.de/','https://www.heise.de/',datetime('now'),datetime('now')), (5,'heise iX','https://www.heise.de/ix/','https://www.heise.de/ix/',datetime('now'),datetime('now')); INSERT INTO feeds (id,sourceId,name,feedUrl,createdAt,updatedAt) VALUES (4,4,'Generic Heise RSS','https://www.heise.de/rss/heise-atom.xml',datetime('now'),datetime('now')), (5,5,'heise iX RSS','https://www.heise.de/ix/feed.xml',datetime('now'),datetime('now'));");
        await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (5,'heise-ix-ui','heise iX RSS fixture headline','heise iX stored RSS teaser.','heise iX article body.',?,?,'fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))", [${JSON.stringify(heiseIxUrl)}, ${JSON.stringify(heiseIxUrl)}]);
        await saveMostReadSnapshot({ sourceId: 5, capturedAt: new Date().toISOString(), rankings: {
            top_news: [{ canonicalUrl: ${JSON.stringify(heiseIxUrl)}, title: 'heise iX editorial headline', rank: 1 }]
        } });
        await db.exec("INSERT INTO sources (id,name,websiteUrl,canonicalWebsiteUrl,createdAt,updatedAt) VALUES (6,'t3n','https://t3n.de/','https://t3n.de/',datetime('now'),datetime('now')); INSERT INTO feeds (id,sourceId,name,feedUrl,createdAt,updatedAt) VALUES (6,6,'t3n RSS','https://t3n.de/rss.xml',datetime('now'),datetime('now'));");
        await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (6,'t3n-ui','t3n RSS fixture headline','t3n stored RSS teaser.','t3n article body.',?,?,'fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))", [${JSON.stringify(t3nUrl)}, ${JSON.stringify(t3nUrl)}]);
        await saveMostReadSnapshot({ sourceId: 6, capturedAt: new Date().toISOString(), rankings: {
            most_read: [{ canonicalUrl: ${JSON.stringify(t3nUrl)}, title: 't3n publisher headline', rank: 1 }]
        } });
        await db.exec("INSERT INTO sources (id,name,websiteUrl,canonicalWebsiteUrl,createdAt,updatedAt) VALUES (7,'TechCrunch','https://techcrunch.com/','https://techcrunch.com/',datetime('now'),datetime('now')); INSERT INTO feeds (id,sourceId,name,feedUrl,createdAt,updatedAt) VALUES (7,7,'TechCrunch RSS','https://techcrunch.com/feed/',datetime('now'),datetime('now'));");
        await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (7,'techcrunch-ui','TechCrunch RSS fixture headline','TechCrunch stored RSS teaser.','TechCrunch article body.',?,?,'fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))", [${JSON.stringify(techCrunchUrl)}, ${JSON.stringify(techCrunchUrl)}]);
        await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (7,'techcrunch-unranked','TechCrunch unranked latest RSS headline','Unranked RSS teaser.','Unranked article body.','https://techcrunch.com/2026/11/01/unranked-latest-rss/','https://techcrunch.com/2026/11/01/unranked-latest-rss/','fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))");
        await saveMostReadSnapshot({ sourceId: 7, capturedAt: new Date().toISOString(), rankings: {
            top_news: ${JSON.stringify(techCrunchSelection)}
        } });
        await db.exec("INSERT INTO sources (id,name,websiteUrl,canonicalWebsiteUrl,createdAt,updatedAt) VALUES (8,'Ars Technica','https://arstechnica.com/','https://arstechnica.com/',datetime('now'),datetime('now')); INSERT INTO feeds (id,sourceId,name,feedUrl,createdAt,updatedAt) VALUES (8,8,'Ars Technica RSS','https://feeds.arstechnica.com/arstechnica/index',datetime('now'),datetime('now'));");
        await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (8,'ars-ui','Ars Technica RSS fixture headline','Ars Technica stored RSS teaser.','Ars Technica article body.',?,?,'fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))", [${JSON.stringify(arsTechnicaUrl)}, ${JSON.stringify(arsTechnicaUrl)}]);
        await saveMostReadSnapshot({ sourceId: 8, capturedAt: new Date().toISOString(), rankings: {
            most_read: [{ canonicalUrl: ${JSON.stringify(arsTechnicaUrl)}, title: 'Ars publisher title', rank: 3 }]
        } });
        await db.exec("INSERT INTO sources (id,name,websiteUrl,canonicalWebsiteUrl,createdAt,updatedAt) VALUES (9,'WIRED','https://www.wired.com/','https://www.wired.com/',datetime('now'),datetime('now')); INSERT INTO feeds (id,sourceId,name,feedUrl,createdAt,updatedAt) VALUES (9,9,'WIRED RSS','https://www.wired.com/feed/rss',datetime('now'),datetime('now'));");
        await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (9,'wired-ui','WIRED RSS fixture headline','WIRED stored RSS teaser.','WIRED article body.',?,?,'fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))", [${JSON.stringify(wiredUrl)}, ${JSON.stringify(wiredUrl)}]);
        await saveMostReadSnapshot({ sourceId: 9, capturedAt: new Date().toISOString(), rankings: {
            most_read: [{ canonicalUrl: ${JSON.stringify(wiredUrl)}, title: 'WIRED publisher title', rank: 2 }]
        } });
        await db.exec("INSERT INTO sources (id,name,websiteUrl,canonicalWebsiteUrl,createdAt,updatedAt) VALUES (10,'The Verge','https://www.theverge.com/','https://www.theverge.com/',datetime('now'),datetime('now')); INSERT INTO feeds (id,sourceId,name,feedUrl,createdAt,updatedAt) VALUES (10,10,'The Verge RSS','https://www.theverge.com/rss/index.xml',datetime('now'),datetime('now'));");
        await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (10,'theverge-ui','The Verge RSS fixture headline','The Verge stored RSS teaser.','The Verge article body.',?,?,'fixture',datetime('now'),datetime('now'),datetime('now'),datetime('now'))", [${JSON.stringify(theVergeUrl)}, ${JSON.stringify(theVergeUrl)}]);
        await saveMostReadSnapshot({ sourceId: 10, capturedAt: new Date().toISOString(), rankings: {
            top_news: [{ canonicalUrl: ${JSON.stringify(theVergeUrl)}, title: 'The Verge editorial title', rank: 4 }]
        } });
        const historyProviders = ${JSON.stringify(historyProviders)};
        for (const [providerIndex, provider] of historyProviders.entries()) {
            const entries = [];
            for (let index = 1; index <= ${historyEntriesPerProvider}; index += 1) {
                const canonicalUrl = provider.prefix + index + provider.suffix;
                const title = 'Mixed ' + provider.name + ' RSS article ' + index;
                const publishedAt = new Date(Date.UTC(2025, 11, 31, 23, 59 - ((index - 1) * 6 + providerIndex))).toISOString();
                await db.run("INSERT INTO articles (feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,'mixed-fixture',?,datetime('now'),datetime('now'),datetime('now'))", [provider.sourceId, 'mixed-' + provider.sourceId + '-' + index, title, 'Stored mixed RSS teaser from ' + provider.name + '.', 'Stored mixed RSS article body.', canonicalUrl, canonicalUrl, publishedAt]);
                entries.push({ canonicalUrl, title: 'Historical publisher title ' + index, rank: index });
            }
            if (provider.sourceId === 1) entries.push({ canonicalUrl: ${JSON.stringify(url)}, title: 'Older duplicate of the current Golem article', rank: 15 });
            await saveMostReadSnapshot({ sourceId: provider.sourceId, capturedAt: '2026-01-01T00:00:00.000Z', rankings: Object.fromEntries(provider.keys.map(key => [key, entries])) });
        }
        console.log(JSON.stringify({ articleId: article.lastID, secondArticleId: second.lastID, topicSlug: topic.slug }));
        await db.closeDatabase();
    `], { cwd: root, env, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
    assert.ifError(fixture.error);
    assert.equal(fixture.status, 0, fixture.stderr);
    phase('seed fixture complete');
    const { articleId, secondArticleId, topicSlug } = JSON.parse(fixture.stdout.trim().split('\n').at(-1));
    const socket = createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
    env.PORT = String(socket.address().port); await new Promise(resolve => socket.close(resolve));
    backend = spawn(process.execPath, ['backend/server.js'], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    backend.stdout.on('data', value => { output += value; });
    backend.stderr.on('data', value => { output += value; });
    await waitFor(() => output.includes('NBS_DESKTOP_READY') || backend.exitCode !== null, 'fixture readiness');
    assert.equal(backend.exitCode, null, output);
    const origin = `http://127.0.0.1:${env.PORT}`;
    phase('browser launch');
    browserServer = await engine.launchServer({ headless: true, host: '127.0.0.1', timeout: 15_000 });
    browser = await engine.connect(browserServer.wsEndpoint(), { timeout: 15_000 });
    phase('browser ready');
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    await page.addInitScript(compact => {
        if (!localStorage.getItem('fnnd.rankingsLayout')) localStorage.setItem('fnnd.rankingsLayout', compact ? 'list' : 'cards');
    }, compact);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', async response => {
        const requestUrl = new URL(response.url());
        if (requestUrl.origin !== origin || requestUrl.pathname !== '/api/rankings/top') return;
        const payload = await response.json().catch(() => null);
        topResponses.push({ url: response.url(), status: response.status(),
            items: payload?.items?.length, hasMore: payload?.hasMore, nextCursor: payload?.nextCursor });
    });
    await page.route('**/*', route => {
        if (route.request().url().startsWith(origin)) return route.continue();
        return route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Isolated ranking article viewer fixture.</body></html>' });
    });
    await page.addInitScript(() => {
        window.openedFixtureUrls = [];
        window.open = url => { window.openedFixtureUrls.push(String(url)); return null; };
        // Retain native observers for the rest of the app, but let this fixture
        // trigger ranking pagination without viewport timing or click scrolling.
        const NativeIntersectionObserver = window.IntersectionObserver;
        const observers = [];
        window.IntersectionObserver = class extends NativeIntersectionObserver {
            constructor(callback, options) {
                super(callback, options);
                this.fixtureCallback = callback;
                this.fixtureTargets = new Set();
                observers.push(this);
            }
            observe(target) { this.fixtureTargets.add(target); if (target.id !== 'rankings-load-more') super.observe(target); }
            unobserve(target) { this.fixtureTargets.delete(target); super.unobserve(target); }
            disconnect() { this.fixtureTargets.clear(); super.disconnect(); }
        };
        window.triggerRankingsIntersection = () => {
            const target = document.getElementById('rankings-load-more');
            let count = 0;
            for (const observer of observers) if (observer.fixtureTargets.has(target)) {
                observer.fixtureCallback([{ target, isIntersecting: true, intersectionRatio: 1 }], observer);
                count += 1;
            }
            return count;
        };
    });
    const list = await (await page.request.post(`${origin}/api/lists`, { data: { name: 'Ranking reading list' } })).json();
    await page.goto(origin);
    await clickAppNav(page, 'rankings');
    const cards = page.locator('#publisher-rankings .feed-card');
    const matched = () => page.locator(`#publisher-rankings .feed-card[data-article-id="${articleId}"]`);
    const unmatched = page.locator('#publisher-rankings .feed-card:not([data-article-id])');
    const layoutSwitch = page.getByRole('switch', { name: 'Most read cards', exact: true });
    const checkHeaderLayout = async () => {
        const [layout, heading, medium, , actions] = await Promise.all([
            page.locator('#rankings-toggle-layout').boundingBox(), page.locator('.rankings-heading-row').boundingBox(),
            page.locator('.rankings-medium').boundingBox(), page.locator('#rankings-refresh').boundingBox(),
            page.locator('#rankings-export-trigger').boundingBox(),
        ]);
        assert.ok(layout.x + layout.width <= medium.x + 1, 'Most read switch sits to the left of the publisher selector');
        assert.ok(Math.abs(layout.y + layout.height / 2 - medium.y - medium.height / 2) < 2, 'Most read switch is centered beside the publisher selector');
        assert.ok(medium.y >= heading.y + heading.height, 'Publisher controls sit below the heading row');
        assert.ok(actions.y >= heading.y && actions.y + actions.height <= heading.y + heading.height + 1, 'Export actions stay in the top heading row');
        assert.equal(await page.locator('#rankings-count').textContent(), `${(await cards.count()).toLocaleString('en-US')} shown`);
        const typography = await page.evaluate(() => {
            const feed = document.querySelector('#view-main');
            const previous = { hidden: feed.getAttribute('hidden'), style: feed.getAttribute('style') };
            const readTypography = node => {
                const style = getComputedStyle(node);
                return { size: style.fontSize, family: style.fontFamily, spacing: style.letterSpacing };
            };
            try {
                // WebKit can cache viewport units for display:none descendants.
                // Render the actual Feed hierarchy offscreen before comparing it.
                feed.removeAttribute('hidden');
                Object.assign(feed.style, { display: 'block', position: 'fixed', visibility: 'hidden',
                    left: '-100000px', top: '0' });
                const heading = feed.querySelector('.feed-heading h1');
                heading.getBoundingClientRect();
                if (!heading.getClientRects().length) throw new Error('Feed typography reference must be rendered');
                return [readTypography(heading), readTypography(document.querySelector('#rankings-heading'))];
            } finally {
                for (const [attribute, value] of Object.entries(previous)) {
                    if (value === null) feed.removeAttribute(attribute);
                    else feed.setAttribute(attribute, value);
                }
            }
        });
        assert.deepEqual(typography[1], typography[0], 'Most read uses the Feed heading typography');
    };
    const cardUrls = () => cards.evaluateAll(nodes => nodes.map(node => node.dataset.itemUrl));
    const chooseLayout = async value => {
        await layoutSwitch.focus();
        if (await layoutSwitch.isChecked() === value) await layoutSwitch.press('Space');
        assert.equal(await layoutSwitch.isChecked(), !value);
        assert.equal(await cards.first().evaluate(node => node.tagName), value ? 'TR' : 'ARTICLE');
    };
    const checkTeaser = async (card, expected) => {
        if (compact) assert.equal(await card.locator('.teaser').count(), 0);
        else assert.equal(await card.locator('.teaser').textContent(), expected);
    };
    await waitFor(async () => await cards.count() === 40, 'initial mixed page of forty Feed cards');
    await checkHeaderLayout();
    let topRequests = 0;
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/rankings/top') topRequests += 1; });
    const initialUrls = await cardUrls();
    await chooseLayout(!compact); await chooseLayout(compact);
    assert.deepEqual(await cardUrls(), initialUrls);
    assert.equal(topRequests, 0, 'Layout switching uses the already loaded articles');
    assert.equal(await page.locator('#feed-layout-switch').isChecked(), true, 'Most read layout does not change Feed layout');
    await page.reload();
    await clickAppNav(page, 'rankings');
    await waitFor(async () => await cards.count() === 40, 'persisted Most read layout');
    assert.equal(await layoutSwitch.isChecked(), !compact);
    assert.equal(await cards.first().evaluate(node => node.tagName), compact ? 'TR' : 'ARTICLE');
    assert.equal(await page.locator('#rankings-medium').inputValue(), 'all');
    assert.equal(await matched().count(), 1, 'Mixed cards deduplicate current ranking kinds and older snapshots');
    assert.equal(await page.locator('.publisher-ranking-title').count(), 0, 'All media is one Feed card collection');
    assert.ok(await page.locator('.publisher-ranking-provenance').count() >= 40);
    const initialTop = await (await page.request.get(`${origin}/api/rankings/top?medium=all&limit=40`)).json();
    assert.equal(initialTop.items.length, 40);
    assert.equal(initialTop.hasMore, true);
    assert.ok(initialTop.nextCursor);
    assert.deepEqual([...new Set(initialTop.items.flatMap(item => item.rankings.map(ranking => ranking.medium)))].sort(), ['arstechnica', 'computerbase', 'golem', 'heise-ix', 't3n', 'techcrunch', 'theverge', 'winfuture', 'wired']);
    const mixedArs = page.locator(`#publisher-rankings .feed-card[data-item-url="${arsTechnicaUrl}"]`);
    assert.equal(await mixedArs.count(), 1);
    assert.equal(await mixedArs.locator('.article-title-button').textContent(), 'Ars Technica RSS fixture headline');
    await checkTeaser(mixedArs, 'Ars Technica stored RSS teaser.');
    assert.match(await mixedArs.locator('.publisher-ranking-provenance').textContent(), /Ars Technica · Most read #3/);
    const mixedWired = page.locator(`#publisher-rankings .feed-card[data-item-url="${wiredUrl}"]`);
    assert.equal(await mixedWired.count(), 1);
    assert.equal(await mixedWired.locator('.article-title-button').textContent(), 'WIRED RSS fixture headline');
    await checkTeaser(mixedWired, 'WIRED stored RSS teaser.');
    assert.match(await mixedWired.locator('.publisher-ranking-provenance').textContent(), /WIRED · Most Popular #2/);
    const mixedVerge = page.locator(`#publisher-rankings .feed-card[data-item-url="${theVergeUrl}"]`);
    assert.equal(await mixedVerge.count(), 1);
    assert.equal(await mixedVerge.locator('.article-title-button').textContent(), 'The Verge RSS fixture headline');
    await checkTeaser(mixedVerge, 'The Verge stored RSS teaser.');
    assert.match(await mixedVerge.locator('.publisher-ranking-provenance').textContent(), /The Verge · Top Stories #4/);
    assert.equal(new Set(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.itemUrl))).size, 40);
    const mixedProvenance = (await matched().locator('.publisher-ranking-provenance').allTextContents()).join(' ');
    assert.match(mixedProvenance, /Most read/);
    assert.match(mixedProvenance, /Most commented/);
    await matched().locator('.article-title-button').click();
    await page.locator('#rankings-article-viewer').waitFor({ state: 'visible' });
    await page.frameLocator('#rankings-article-viewer-frame').getByText('Isolated ranking article viewer fixture.').waitFor();
    assert.equal(await page.locator('#rankings-article-viewer-frame').getAttribute('data-loaded-url'), url);
    await chooseLayout(!compact); await chooseLayout(compact);
    assert.equal(await matched().evaluate(node => node.classList.contains('is-active')), true, 'Selected article remains active after layout switching');
    assert.equal(await page.locator('#rankings-article-viewer-frame').getAttribute('data-loaded-url'), url);
    await page.locator('#rankings-article-viewer-hide').click();
    const mixedExternal = unmatched.first();
    const mixedExternalUrl = await mixedExternal.getAttribute('data-item-url');
    await mixedExternal.locator('.article-title-button').click();
    assert.deepEqual(await page.evaluate(() => window.openedFixtureUrls), [mixedExternalUrl]);
    await page.evaluate(() => { window.openedFixtureUrls = []; });

    mutateFixture(`
        const { saveMostReadSnapshot } = await import('./backend/services/most-read.js');
        await saveMostReadSnapshot({ sourceId: 1, capturedAt: new Date(Date.now() + 1000).toISOString(), rankings: {
            most_read: [{ canonicalUrl: ${JSON.stringify(watermarkUrl)}, title: 'New watermark fixture article', rank: 1 }],
            most_commented: [{ canonicalUrl: ${JSON.stringify(watermarkUrl)}, title: 'New watermark fixture article', rank: 1 }]
        } });
    `);
    const loadMore = await prepareRankingClick('initial pagination');
    phase('pagination continuation click and response');
    const [continuation] = await boundedUiOperation(() => Promise.all([
        page.waitForResponse(response => {
            const requestUrl = new URL(response.url());
            return requestUrl.origin === origin && requestUrl.pathname === '/api/rankings/top'
                && requestUrl.searchParams.get('medium') === 'all'
                && requestUrl.searchParams.get('cursor') === initialTop.nextCursor;
        }, { timeout: 15_000 }),
        loadMore.click(),
    ]), { label: currentPhase });
    assert.equal(continuation.status(), 200, 'Load more returns the requested continuation page');
    phase('pagination continuation response body');
    const continuationPage = await boundedUiOperation(() => continuation.json(), { label: currentPhase });
    assert.equal(continuationPage.items.length, 40, 'The continuation response contains forty articles');
    await waitFor(async () => await cards.count() === 80, 'second mixed page of forty Feed cards');
    assert.equal(new Set(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.itemUrl))).size, 80);
    phase('pagination observer request');
    assert.ok(await boundedUiOperation(() => page.evaluate(() => window.triggerRankingsIntersection()), { label: currentPhase }) > 0, 'Mixed view must register its pagination observer');
    await waitFor(async () => await cards.count() === mixedUniqueCount, 'observer loads the remaining unique historical articles');
    assert.equal(new Set(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.itemUrl))).size, mixedUniqueCount);
    assert.equal(await page.locator('#rankings-load-more').isVisible(), false);
    const loadedUrls = await cardUrls();
    await chooseLayout(!compact); await chooseLayout(compact);
    assert.deepEqual(await cardUrls(), loadedUrls, 'All loaded pages and their order survive layout switching');
    if (compact) {
        assert.equal(await page.locator('#publisher-rankings table').count(), 1);
        assert.equal(await page.locator('#publisher-rankings tbody > tr').count(), mixedUniqueCount);
        assert.ok(await cards.evaluateAll(nodes => nodes.every(node => getComputedStyle(node).contentVisibility === 'visible')));
    }
    assert.equal(await page.locator(`#publisher-rankings .feed-card[data-item-url="${watermarkUrl}"]`).count(), 0, 'Continuation stays pinned to the initial snapshot watermark');
    const freshTop = await (await page.request.get(`${origin}/api/rankings/top?medium=all&limit=40`)).json();
    assert.equal(freshTop.items.some(item => item.canonicalUrl === watermarkUrl), true, 'A fresh request sees the new snapshot watermark');
    mutateFixture(`await db.run('DELETE FROM most_read WHERE canonicalUrl = ?', [${JSON.stringify(watermarkUrl)}]);`);

    // Save while looking at a later page, keeping that card in the viewport so
    // opening its list dialog does not itself scroll the collection.
    const mixedLast = cards.last();
    const saveLast = await prepareRankingClick('later page save', mixedLast.locator('.article-save-btn'));
    // Lazy card heights can put the button below the fold after the first scroll.
    await saveLast.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await settleFrames('later page save button position');
    assert.ok(await saveLast.evaluate(node => {
        const bounds = node.getBoundingClientRect();
        const viewport = document.getElementById('rankings-scroll').getBoundingClientRect();
        return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
    }), 'Save is fully visible before recording the scroll position');
    const laterPageArticleId = await mixedLast.getAttribute('data-article-id');
    assert.ok(laterPageArticleId);
    const loadedCount = await cards.count();
    const results = page.locator('#rankings-scroll');
    const scrollBeforeSave = await results.evaluate(node => node.scrollTop);
    assert.ok(scrollBeforeSave > 0, 'Save starts on a later page inside the results');
    await saveLast.click();
    await page.locator('#modal-backdrop').waitFor({ state: 'visible' });
    await page.locator('#modal-list-select').selectOption(String(list.id), { force: true });
    await page.locator('#modal-confirm').click();
    await waitFor(async () => await page.locator(`#publisher-rankings .feed-card[data-article-id="${laterPageArticleId}"] .article-save-btn.is-saved`).count() === 1, 'save updates the later mixed card');
    assert.equal(await cards.count(), loadedCount, 'Saving preserves every loaded mixed page');
    await settleFrames('saved card layout');
    const scrollAfterSave = await results.evaluate(node => node.scrollTop);
    assert.ok(Math.abs(scrollAfterSave - scrollBeforeSave) < 80, `Saving retains the mixed-view scroll position (${scrollBeforeSave} → ${scrollAfterSave})`);
    await page.locator(`#publisher-rankings .feed-card[data-article-id="${laterPageArticleId}"] .article-save-btn`).click();
    await page.locator('#modal-existing-lists [data-action="remove-list"]').click();
    await waitFor(async () => await page.locator(`#publisher-rankings .feed-card[data-article-id="${laterPageArticleId}"] .article-save-btn.is-saved`).count() === 0, 'remove later mixed card list membership');
    await page.locator('#modal-cancel').click();
    await page.locator(`#publisher-rankings .feed-card[data-article-id="${laterPageArticleId}"] .article-dismiss-btn`).click();
    await waitFor(async () => await cards.count() === loadedCount - 1, 'dismiss removes only the later mixed card');
    assert.ok(await cards.count() > 40, 'Dismiss must not collapse mixed pagination');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitFor(async () => await cards.count() === loadedCount, 'mixed dismiss Undo restores the loaded collection');
    await page.locator('.oj-toast-dismiss').evaluateAll(buttons => buttons.forEach(button => button.click()));

    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['narrow', { width: 390, height: 844 }]]) {
        await setViewportReady(viewport);
        await results.evaluate(node => node.scrollTo(0, 0));
        await page.waitForFunction(visibleRankingsReady);
        await settleFrames('all-media rendered card layout');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `All media ${name} horizontal overflow`);
        await checkHeaderLayout();
        await page.screenshot({ path: path.join(screenshots, `rankings-all-${name}.png`), fullPage: false });
        await checkRankingScroll(name);
    }
    await setViewportReady({ width: 1440, height: 1000 });
    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 'Ars Technica', exact: true }).click();
    await waitFor(async () => await cards.count() === 1 && (await cards.first().textContent()).includes('Ars Technica RSS fixture headline'), 'Ars Technica most-read RSS card');
    assert.equal(await results.evaluate(node => node.scrollTop), 0, 'Changing publisher resets the results scroll');
    assert.equal(await page.locator('#rankings-medium').inputValue(), 'arstechnica');
    assert.deepEqual(await page.locator('.publisher-ranking-title').allTextContents(), ['Most read']);
    assert.equal(await page.locator('[data-ranking-key="most_commented"], [data-ranking-key="top_news"]').count(), 0);
    assert.equal(await cards.first().locator('.publisher-ranking-rank').textContent(), '#3', 'Preserve the actual publisher rank');
    await checkTeaser(cards.first(), 'Ars Technica stored RSS teaser.');
    assert.equal(await cards.first().locator('.article-save-btn').isEnabled(), true);
    assert.equal(await cards.first().locator('.article-dismiss-btn').isEnabled(), true);
    const arsTechnica = await (await page.request.get(`${origin}/api/rankings?medium=arstechnica`)).json();
    assert.equal(arsTechnica.medium, 'arstechnica');
    assert.equal(arsTechnica.rankings.length, 1);
    assert.equal(arsTechnica.rankings[0].sourceId, 8);
    assert.equal(arsTechnica.rankings[0].rankingKey, 'most_read');
    assert.equal(arsTechnica.rankings[0].items[0].rank, 3);
    assert.equal(arsTechnica.rankings[0].items[0].article.sourceName, 'Ars Technica RSS');
    assert.ok(Number.isFinite(Date.parse(arsTechnica.rankings[0].capturedAt)));
    await cards.first().locator('.article-title-button').click();
    await page.locator('#rankings-article-viewer').waitFor({ state: 'visible' });
    await page.frameLocator('#rankings-article-viewer-frame').getByText('Isolated ranking article viewer fixture.').waitFor();
    assert.equal(await page.locator('#rankings-article-viewer-frame').getAttribute('data-loaded-url'), arsTechnicaUrl);
    await page.locator('#rankings-article-viewer-hide').click();
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['narrow', { width: 390, height: 844 }]]) {
        await setViewportReady(viewport);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `Ars Technica ${name} horizontal overflow`);
        await page.screenshot({ path: path.join(screenshots, `rankings-arstechnica-${name}.png`), fullPage: true });
    }
    await setViewportReady({ width: 1440, height: 1000 });
    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 'WIRED', exact: true }).click();
    await waitFor(async () => await cards.count() === 1 && (await cards.first().textContent()).includes('WIRED RSS fixture headline'), 'WIRED Most Popular RSS card');
    assert.equal(await page.locator('#rankings-medium').inputValue(), 'wired');
    assert.deepEqual(await page.locator('.publisher-ranking-title').allTextContents(), ['Most Popular']);
    assert.equal(await page.locator('[data-ranking-key="most_commented"], [data-ranking-key="top_news"]').count(), 0);
    assert.equal(await cards.first().locator('.publisher-ranking-rank').textContent(), '#2');
    await checkTeaser(cards.first(), 'WIRED stored RSS teaser.');
    assert.equal(await cards.first().locator('.article-save-btn').isEnabled(), true);
    assert.equal(await cards.first().locator('.article-dismiss-btn').isEnabled(), true);
    const wired = await (await page.request.get(`${origin}/api/rankings?medium=wired`)).json();
    assert.equal(wired.medium, 'wired');
    assert.equal(wired.rankings.length, 1);
    assert.equal(wired.rankings[0].sourceId, 9);
    assert.equal(wired.rankings[0].rankingKey, 'most_read');
    assert.equal(wired.rankings[0].label, 'Most Popular');
    assert.equal(wired.rankings[0].items[0].rank, 2);
    assert.equal(wired.rankings[0].items[0].article.sourceName, 'WIRED RSS');
    assert.ok(Number.isFinite(Date.parse(wired.rankings[0].capturedAt)));
    await cards.first().locator('.article-title-button').click();
    await page.locator('#rankings-article-viewer').waitFor({ state: 'visible' });
    await page.frameLocator('#rankings-article-viewer-frame').getByText('Isolated ranking article viewer fixture.').waitFor();
    assert.equal(await page.locator('#rankings-article-viewer-frame').getAttribute('data-loaded-url'), wiredUrl);
    await page.locator('#rankings-article-viewer-hide').click();
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['narrow', { width: 390, height: 844 }]]) {
        await setViewportReady(viewport);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `WIRED ${name} horizontal overflow`);
        await page.screenshot({ path: path.join(screenshots, `rankings-wired-${name}.png`), fullPage: true });
    }
    await setViewportReady({ width: 1440, height: 1000 });
    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 'The Verge', exact: true }).click();
    await waitFor(async () => await cards.count() === 1 && (await cards.first().textContent()).includes('The Verge RSS fixture headline'), 'The Verge Top Stories RSS card');
    assert.equal(await page.locator('#rankings-medium').inputValue(), 'theverge');
    assert.deepEqual(await page.locator('.publisher-ranking-title').allTextContents(), ['Top Stories']);
    assert.equal(await page.locator('[data-ranking-key="most_read"], [data-ranking-key="most_commented"]').count(), 0);
    assert.equal(await cards.first().locator('.publisher-ranking-rank').textContent(), '#4');
    await checkTeaser(cards.first(), 'The Verge stored RSS teaser.');
    assert.equal(await cards.first().locator('.article-save-btn').isEnabled(), true);
    assert.equal(await cards.first().locator('.article-dismiss-btn').isEnabled(), true);
    const theVerge = await (await page.request.get(`${origin}/api/rankings?medium=theverge`)).json();
    assert.equal(theVerge.medium, 'theverge');
    assert.equal(theVerge.rankings.length, 1);
    assert.equal(theVerge.rankings[0].sourceId, 10);
    assert.equal(theVerge.rankings[0].rankingKey, 'top_news');
    assert.equal(theVerge.rankings[0].label, 'Top Stories');
    assert.equal(theVerge.rankings[0].items[0].rank, 4);
    assert.equal(theVerge.rankings[0].items[0].article.sourceName, 'The Verge RSS');
    assert.ok(Number.isFinite(Date.parse(theVerge.rankings[0].capturedAt)));
    await cards.first().locator('.article-title-button').click();
    await page.locator('#rankings-article-viewer').waitFor({ state: 'visible' });
    await page.frameLocator('#rankings-article-viewer-frame').getByText('Isolated ranking article viewer fixture.').waitFor();
    assert.equal(await page.locator('#rankings-article-viewer-frame').getAttribute('data-loaded-url'), theVergeUrl);
    await page.locator('#rankings-article-viewer-hide').click();
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['narrow', { width: 390, height: 844 }]]) {
        await setViewportReady(viewport);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `The Verge ${name} horizontal overflow`);
        await page.screenshot({ path: path.join(screenshots, `rankings-theverge-${name}.png`), fullPage: true });
    }
    await setViewportReady({ width: 1440, height: 1000 });
    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 'Golem', exact: true }).click();
    await waitFor(async () => await cards.count() === 4, 'source selector filters back to current Golem groups');
    assert.equal(await page.locator('#rankings-load-more').isVisible(), false);
    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 'All media', exact: true }).click();
    await waitFor(async () => await cards.count() === 40, 'return to the first mixed page');
    let releasePagination;
    const paginationHeld = new Promise(resolve => { releasePagination = resolve; });
    let paginationStarted, paginationCompleted;
    const paginationRequestStarted = new Promise(resolve => { paginationStarted = resolve; });
    const paginationRequestCompleted = new Promise(resolve => { paginationCompleted = resolve; });
    const paginationRoute = requestUrl => requestUrl.pathname === '/api/rankings/top' && requestUrl.searchParams.has('cursor');
    await page.route(paginationRoute, async route => {
        try {
            const response = await route.fetch();
            paginationStarted();
            await paginationHeld;
            try { await route.fulfill({ response }); }
            catch (error) { if (!route.request().failure()?.errorText?.includes('ABORTED')) throw error; }
        } finally { paginationCompleted(); }
    });
    const sourceSwitchLoadMore = await prepareRankingClick('source-switch pagination');
    phase('source-switch pagination click');
    await sourceSwitchLoadMore.click();
    phase('source-switch pagination request start');
    await boundedUiOperation(() => paginationRequestStarted, { label: currentPhase });
    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 'Golem', exact: true }).click();
    await waitFor(async () => await cards.count() === 4, 'source switch completes while a mixed page is pending');
    releasePagination();
    phase('source-switch pagination request completion');
    await boundedUiOperation(() => paginationRequestCompleted, { label: currentPhase });
    await page.unroute(paginationRoute);
    assert.equal(await page.locator('#rankings-medium').inputValue(), 'golem');
    await waitFor(async () => await cards.count() === 4, 'ranked Feed cards');
    assert.equal(await matched().count(), 2);
    assert.equal(await matched().first().locator('.article-title-button').textContent(), 'RSS fixture headline');
    await checkTeaser(matched().first(), 'Actual RSS teaser for the ranking card.');
    assert.equal(await unmatched.locator('.teaser').isVisible(), false);
    assert.equal(await unmatched.locator('.article-save-btn').isDisabled(), true);
    assert.equal(await unmatched.locator('.article-dismiss-btn').isDisabled(), true);
    assert.deepEqual(await page.locator('.publisher-ranking-title').allTextContents(), ['Most read', 'Most commented']);
    assert.equal(await page.locator('.publisher-rankings-note, .publisher-rankings-title, #rankings-header > p').count(), 0);
    assert.equal(await page.locator('#rankings-export-popover .export-popover-title').textContent(), 'Export');

    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 'WinFuture', exact: true }).click();
    await waitFor(async () => await cards.count() === 2 && (await cards.first().textContent()).includes('WinFuture RSS fixture headline'), 'WinFuture selection and ranked RSS cards');
    assert.equal(await page.locator('#rankings-medium').inputValue(), 'winfuture');
    await checkTeaser(cards.first(), 'WinFuture stored teaser.');
    assert.equal(await matched().count(), 0);
    await cards.first().locator('.article-title-button').click();
    await page.locator('#rankings-article-viewer').waitFor({ state: 'visible' });
    await page.frameLocator('#rankings-article-viewer-frame').getByText('Isolated ranking article viewer fixture.').waitFor();
    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 'ComputerBase', exact: true }).click();
    await waitFor(async () => await cards.count() === 1 && (await cards.first().textContent()).includes('ComputerBase RSS fixture headline'), 'ComputerBase most-read RSS card');
    assert.equal(await page.locator('#rankings-medium').inputValue(), 'computerbase');
    assert.deepEqual(await page.locator('.publisher-ranking-title').allTextContents(), ['Most read']);
    assert.equal(await page.locator('[data-ranking-key="most_commented"]').count(), 0, 'ComputerBase must not invent a most-commented section');
    await checkTeaser(cards.first(), 'ComputerBase stored RSS teaser.');
    const computerbase = await (await page.request.get(`${origin}/api/rankings?medium=computerbase`)).json();
    assert.equal(computerbase.medium, 'computerbase');
    assert.equal(computerbase.rankings.length, 1);
    assert.equal(computerbase.rankings[0].sourceId, 3);
    assert.equal(computerbase.rankings[0].rankingKey, 'most_read');
    assert.equal(computerbase.rankings[0].items[0].article.sourceName, 'ComputerBase RSS');
    assert.ok(Number.isFinite(Date.parse(computerbase.rankings[0].capturedAt)));
    await cards.first().locator('.article-title-button').click();
    await page.locator('#rankings-article-viewer').waitFor({ state: 'visible' });
    await page.frameLocator('#rankings-article-viewer-frame').getByText('Isolated ranking article viewer fixture.').waitFor();
    assert.equal(await page.locator('#rankings-article-viewer-frame').getAttribute('data-loaded-url'), computerBaseUrl);
    await page.locator('#rankings-article-viewer-hide').click();
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['narrow', { width: 390, height: 844 }]]) {
        await setViewportReady(viewport);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `ComputerBase ${name} horizontal overflow`);
        await page.screenshot({ path: path.join(screenshots, `rankings-computerbase-${name}.png`), fullPage: true });
    }
    await setViewportReady({ width: 1440, height: 1000 });
    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 'heise iX', exact: true }).click();
    await waitFor(async () => await cards.count() === 1 && (await cards.first().textContent()).includes('heise iX RSS fixture headline'), 'heise iX editorial Top-News RSS card');
    assert.equal(await page.locator('#rankings-medium').inputValue(), 'heise-ix');
    assert.deepEqual(await page.locator('.publisher-ranking-title').allTextContents(), ['Top-News']);
    assert.equal(await page.locator('[data-ranking-key="most_read"], [data-ranking-key="most_commented"]').count(), 0, 'Editorial Top-News must not be labelled most-read or most-commented');
    await checkTeaser(cards.first(), 'heise iX stored RSS teaser.');
    assert.equal(await cards.first().locator('.article-save-btn').isEnabled(), true);
    assert.equal(await cards.first().locator('.article-dismiss-btn').isEnabled(), true);
    const heiseIx = await (await page.request.get(`${origin}/api/rankings?medium=heise-ix`)).json();
    assert.equal(heiseIx.medium, 'heise-ix');
    assert.equal(heiseIx.rankings.length, 1);
    assert.equal(heiseIx.rankings[0].sourceId, 5, 'Generic Heise RSS must not supply the heise iX selection');
    assert.equal(heiseIx.rankings[0].rankingKey, 'top_news');
    assert.equal(heiseIx.rankings[0].items[0].article.sourceName, 'heise iX RSS');
    assert.ok(Number.isFinite(Date.parse(heiseIx.rankings[0].capturedAt)));
    await cards.first().locator('.article-title-button').click();
    await page.locator('#rankings-article-viewer').waitFor({ state: 'visible' });
    await page.frameLocator('#rankings-article-viewer-frame').getByText('Isolated ranking article viewer fixture.').waitFor();
    assert.equal(await page.locator('#rankings-article-viewer-frame').getAttribute('data-loaded-url'), heiseIxUrl);
    await page.locator('#rankings-article-viewer-hide').click();
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['narrow', { width: 390, height: 844 }]]) {
        await setViewportReady(viewport);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `heise iX ${name} horizontal overflow`);
        await page.screenshot({ path: path.join(screenshots, `rankings-heise-ix-${name}.png`), fullPage: true });
    }
    await setViewportReady({ width: 1440, height: 1000 });
    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 't3n', exact: true }).click();
    await waitFor(async () => await cards.count() === 1 && (await cards.first().textContent()).includes('t3n RSS fixture headline'), 't3n most-read RSS card');
    assert.equal(await page.locator('#rankings-medium').inputValue(), 't3n');
    assert.deepEqual(await page.locator('.publisher-ranking-title').allTextContents(), ['Most read']);
    assert.equal(await page.locator('[data-ranking-key="most_commented"], [data-ranking-key="top_news"]').count(), 0, 't3n must only show its available most-read group');
    await checkTeaser(cards.first(), 't3n stored RSS teaser.');
    assert.equal(await cards.first().locator('.article-save-btn').isEnabled(), true);
    assert.equal(await cards.first().locator('.article-dismiss-btn').isEnabled(), true);
    const t3n = await (await page.request.get(`${origin}/api/rankings?medium=t3n`)).json();
    assert.equal(t3n.medium, 't3n');
    assert.equal(t3n.rankings.length, 1);
    assert.equal(t3n.rankings[0].sourceId, 6);
    assert.equal(t3n.rankings[0].rankingKey, 'most_read');
    assert.equal(t3n.rankings[0].items[0].article.sourceName, 't3n RSS');
    assert.ok(Number.isFinite(Date.parse(t3n.rankings[0].capturedAt)));
    await cards.first().locator('.article-title-button').click();
    await page.locator('#rankings-article-viewer').waitFor({ state: 'visible' });
    await page.frameLocator('#rankings-article-viewer-frame').getByText('Isolated ranking article viewer fixture.').waitFor();
    assert.equal(await page.locator('#rankings-article-viewer-frame').getAttribute('data-loaded-url'), t3nUrl);
    await page.locator('#rankings-article-viewer-hide').click();
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['narrow', { width: 390, height: 844 }]]) {
        await setViewportReady(viewport);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `t3n ${name} horizontal overflow`);
        await page.screenshot({ path: path.join(screenshots, `rankings-t3n-${name}.png`), fullPage: true });
    }
    await setViewportReady({ width: 1440, height: 1000 });
    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 'TechCrunch', exact: true }).click();
    await waitFor(async () => await cards.count() === 5 && (await cards.first().textContent()).includes('TechCrunch RSS fixture headline'), 'TechCrunch Top Headlines RSS card and editorial selection');
    assert.equal(await page.locator('#rankings-medium').inputValue(), 'techcrunch');
    assert.deepEqual(await page.locator('.publisher-ranking-title').allTextContents(), ['Top Headlines']);
    assert.equal(await page.locator('[data-ranking-key="most_read"], [data-ranking-key="most_commented"]').count(), 0, 'TechCrunch editorial headlines must not become most-read/commented lists');
    await checkTeaser(cards.first(), 'TechCrunch stored RSS teaser.');
    assert.equal(await cards.first().locator('.article-save-btn').isEnabled(), true);
    assert.equal(await cards.first().locator('.article-dismiss-btn').isEnabled(), true);
    assert.doesNotMatch(await page.locator('#publisher-rankings').textContent(), /unranked latest RSS headline|Top-News/);
    const techCrunch = await (await page.request.get(`${origin}/api/rankings?medium=techcrunch`)).json();
    assert.equal(techCrunch.medium, 'techcrunch');
    assert.equal(techCrunch.rankings.length, 1);
    assert.equal(techCrunch.rankings[0].sourceId, 7);
    assert.equal(techCrunch.rankings[0].rankingKey, 'top_news');
    assert.equal(techCrunch.rankings[0].label, 'Top Headlines');
    assert.deepEqual(techCrunch.rankings[0].items.map(item => item.rank), [1, 2, 3, 4, 5]);
    assert.equal(techCrunch.rankings[0].items[0].article.sourceName, 'TechCrunch RSS');
    assert.ok(Number.isFinite(Date.parse(techCrunch.rankings[0].capturedAt)));
    await cards.first().locator('.article-title-button').click();
    await page.locator('#rankings-article-viewer').waitFor({ state: 'visible' });
    await page.frameLocator('#rankings-article-viewer-frame').getByText('Isolated ranking article viewer fixture.').waitFor();
    assert.equal(await page.locator('#rankings-article-viewer-frame').getAttribute('data-loaded-url'), techCrunchUrl);
    await page.locator('#rankings-article-viewer-hide').click();
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['narrow', { width: 390, height: 844 }]]) {
        await setViewportReady(viewport);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `TechCrunch ${name} horizontal overflow`);
        await page.screenshot({ path: path.join(screenshots, `rankings-techcrunch-${name}.png`), fullPage: true });
    }
    await setViewportReady({ width: 1440, height: 1000 });
    await page.locator('#rankings-medium-trigger').click();
    await page.getByRole('menuitemradio', { name: 'Golem', exact: true }).click();
    await waitFor(async () => await cards.count() === 4 && await matched().count() === 2, 'return to Golem rankings');
    await chooseLayout(!compact); await chooseLayout(compact);
    assert.equal(await page.locator('#publisher-rankings table').count(), compact ? 2 : 0, 'Publisher groups switch between cards and individual tables');
    assert.equal(await page.locator('#rankings-article-viewer').isVisible(), false);

    await matched().first().locator('.article-title-button').click();
    await page.locator('#rankings-article-viewer').waitFor({ state: 'visible' });
    await page.frameLocator('#rankings-article-viewer-frame').getByText('Isolated ranking article viewer fixture.').waitFor();
    await page.locator('#rankings-article-viewer-hide').click();
    await unmatched.locator('.article-title-button').click();
    await unmatched.locator('.btn-open-external').click();
    assert.deepEqual(await page.evaluate(() => window.openedFixtureUrls), [unmatchedUrl, unmatchedUrl]);

    await matched().first().locator('.article-save-btn').click();
    await page.locator('#modal-backdrop').waitFor({ state: 'visible' });
    await page.locator('#modal-list-select').selectOption(String(list.id), { force: true });
    await page.locator('#modal-confirm').click();
    await waitFor(async () => await page.locator('#publisher-rankings .article-save-btn.is-saved').count() === 2, 'saved badge in both ranking groups');
    assert.equal((await (await page.request.get(`${origin}/api/articles/${articleId}/lists`)).json())[0].id, list.id);
    await matched().first().locator('.article-save-btn').click();
    await page.locator('#modal-backdrop').waitFor({ state: 'visible' });
    await page.locator('#modal-existing-lists [data-action="remove-list"]').click();
    await waitFor(async () => await page.locator('#publisher-rankings .article-save-btn.is-saved').count() === 0, 'removed list membership');
    await page.locator('#modal-cancel').click();

    await matched().first().locator('[data-action="filter-topic"]').click();
    await page.locator('#view-main').waitFor({ state: 'visible' });
    await page.waitForFunction(slug => document.querySelector('#filter-topic').value === slug, topicSlug);
    await page.locator('[data-view="rankings"]').click();
    await matched().first().locator('[data-action="filter-source"]').click();
    await page.locator('#view-main').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#filter-source').inputValue(), '1');
    await page.locator('[data-view="rankings"]').click();

    await matched().first().locator('.article-dismiss-btn').click();
    await waitFor(async () => await matched().count() === 0, 'dismissed RSS card removed from both groups');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitFor(async () => await matched().count() === 2, 'dismiss Undo restores both groups');

    let failFirstDismiss;
    const firstDismissFailure = new Promise(resolve => { failFirstDismiss = resolve; });
    const dismissalUrl = `**/api/articles/${articleId}/dismissed`;
    await page.route(dismissalUrl, async route => {
        if (route.request().postDataJSON().dismissed) {
            await firstDismissFailure;
            return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Isolated dismissal failure' }) });
        }
        return route.continue();
    });
    await matched().first().locator('.article-dismiss-btn').click();
    await page.locator(`#publisher-rankings .feed-card[data-article-id="${secondArticleId}"] .article-dismiss-btn`).click();
    await waitFor(async () => {
        const current = await (await page.request.get(`${origin}/api/rankings?medium=golem`)).json();
        return !current.rankings.some(group => group.items.some(item => item.articleId === secondArticleId));
    }, 'second dismissal committed while the first request is pending');
    failFirstDismiss();
    await waitFor(async () => await matched().count() === 2, 'failed first dismissal reloaded from current server state');
    assert.equal(await page.locator(`#publisher-rankings .feed-card[data-article-id="${secondArticleId}"]`).count(), 0, 'Failed first dismissal must not restore the successful second dismissal');
    await page.unroute(dismissalUrl);
    await page.request.patch(`${origin}/api/articles/${secondArticleId}/dismissed`, { data: { dismissed: false } });
    await page.locator('[data-view="rankings"]').click();
    await waitFor(async () => await cards.count() === 4, 'restored second fixture article');
    await page.locator('.oj-toast-dismiss').evaluateAll(buttons => buttons.forEach(button => button.click()));
    const savedPayload = await (await page.request.get(`${origin}/api/rankings?medium=golem`)).json();
    await page.route('**/api/rankings/refresh', route => route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ ...savedPayload, error: 'Refresh failed', rankingStatus: { state: 'error' } }) }));
    await page.locator('#rankings-refresh').click();
    await page.waitForFunction(() => document.querySelector('#rankings-refresh').textContent.includes('Retry refresh'));
    assert.equal(await page.locator('.publisher-rankings-status').isVisible(), false);
    assert.equal(await cards.count(), 4);

    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['narrow', { width: 390, height: 844 }]]) {
        await setViewportReady(viewport);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `${name} horizontal overflow`);
        const medium = await page.locator('#rankings-medium-trigger').boundingBox();
        const refresh = await page.locator('#rankings-refresh').boundingBox();
        assert.ok(medium.x + medium.width <= refresh.x + 1 || refresh.x + refresh.width <= medium.x + 1
            || medium.y + medium.height <= refresh.y + 1 || refresh.y + refresh.height <= medium.y + 1, `${name} medium and refresh controls overlap`);
        await checkHeaderLayout();
        await page.screenshot({ path: path.join(screenshots, `rankings-${name}.png`), fullPage: true });
    }
    if (compact) {
        const region = page.locator('#publisher-rankings .feed-table-container').first();
        await region.focus(); await page.keyboard.press('ArrowRight');
        await waitFor(() => region.evaluate(node => node.scrollLeft > 0), 'keyboard-accessible compact table overflow');
        await region.evaluate(node => { node.scrollLeft = 0; });
    }
    assert.deepEqual(errors, []);
    summary = `Ranking browser fixture passed (${engine.name()}, ${compact ? 'Compact' : 'Cards'}): independent persistent layout, switching with loaded pages/viewer, All media 40/80/${mixedUniqueCount} pagination, canonical dedup, snapshot watermark, source-switch race, loaded-depth save/dismiss/Undo and scroll; all nine grouped media, RSS viewers/actions, unmatched links, quiet errors and responsive layout. Screenshots: ${screenshots}`;
} catch (error) {
    originalError = error;
    console.error(`Ranking phase failed: ${currentPhase}: ${error.message}`);
    console.error(`Ranking browser screenshots: ${screenshots}`);
    if (page) {
        const diagnostics = await boundedUiOperation(() => page.evaluate(() => ({
            viewport: { width: innerWidth, height: innerHeight },
            scrollWidth: document.documentElement.scrollWidth,
            cards: document.querySelectorAll('#publisher-rankings .feed-card').length,
            loadMore: (() => {
                const button = document.getElementById('rankings-load-more');
                return button && { text: button.textContent, disabled: button.disabled,
                    hidden: button.hidden, busy: button.getAttribute('aria-busy') };
            })(),
            overflowing: [...document.querySelectorAll('body *')].flatMap(node => {
                const rect = node.getBoundingClientRect();
                if (!node.getClientRects().length || rect.right <= innerWidth + 1) return [];
                return [{ tag: node.tagName, id: node.id, class: String(node.className).slice(0, 120),
                    left: rect.left, right: rect.right, width: rect.width }];
            }).slice(0, 20),
        })), { timeoutMs: 5000, label: 'ranking failure diagnostics' }).catch(error => {
            console.error(`Ranking diagnostics failed: ${error.message}`); return null;
        });
        if (diagnostics) console.error(`Ranking viewport diagnostics: ${JSON.stringify({ ...diagnostics, topResponses: topResponses.slice(-8) })}`);
    }
    if (page) await boundedUiOperation(() => page.screenshot({ path: process.env.BROWSER_FAILURE_SCREENSHOT || path.join(screenshots, 'failure.png'), timeout: 5000 }),
        { timeoutMs: 5000, label: 'ranking failure screenshot' }).catch(error => console.error(error.message));
    throw error;
} finally {
    await cleanupUiFixture({ backend, browser, browserServer, directory, originalError, scenario: 'Ranking UI' });
}
console.log(summary);
