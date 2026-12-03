import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const directory = await mkdtemp(path.join(os.tmpdir(), 'rss-most-read-'));
process.env.DB_PATH = path.join(directory, 'rankings.db');
const db = await import('../database/datenbank.js');
const { saveMostReadSnapshot, reconcileMostReadArticles, refreshMostReadRankings, isRankingRefreshRunning } = await import('./most-read.js');
const { readMostReadRankings } = await import('./most-read-reader.js');
const { readRankingRefreshStatus, RANKING_STATUS_KEY } = await import('./ranking-status.js');
const { getStoredDigestPayload } = await import('./digest-store.js');
const { readPublisherRankingsPayload } = await import('./publisher-rankings-reader.js');
const { openReadOnlyDatabase } = await import('../../cli/lib/read-only-database.js');
const { rankingMediumForSource } = await import('./ranking-media.js');
const { getFetcharyErrors } = await import('./fetchary-errors.js');
const { fetchGolemRankings, GOLEM_RANKINGS_URL } = await import('./golem-rankings.js');
await db.initSchema();

const firstCapture = '2026-10-31T20:00:00.000Z';
const nextCapture = '2026-10-31T20:05:00.000Z';
const url = slug => `https://www.golem.de/news/${slug}.html`;
const item = (slug, rank = 1) => ({ canonicalUrl: url(slug), title: `Title ${slug}`, rank });
const rankings = () => ({ most_read: [item('one', 1), item('two', 2)], most_commented: [item('three', 1)] });
const save = (extra = {}) => saveMostReadSnapshot({ sourceId: 101, capturedAt: firstCapture, rankings: rankings(), ...extra });
const latestErrorId = () => getFetcharyErrors().errors.at(-1)?.id || 0;
const errorsAfter = id => getFetcharyErrors().errors.filter(error => error.id > id);
const emptyGolemCapture = () => ({ status: 200, finalUrl: GOLEM_RANKINGS_URL, capturedAt: nextCapture,
    consent: { detected: true, status: 'failed' }, data: { values: [] } });

test.beforeEach(async () => {
    await db.run('DELETE FROM app_metadata WHERE key = ?', [RANKING_STATUS_KEY]);
    await db.exec(`DELETE FROM digest_periods; DELETE FROM sources; DELETE FROM bullshit_rules;
        DELETE FROM app_metadata WHERE key LIKE 'rankings.refresh.status%';
        INSERT INTO sources (id, name, websiteUrl, canonicalWebsiteUrl, createdAt, updatedAt) VALUES
            (101, 'Golem', 'https://www.golem.de/', 'https://www.golem.de/', datetime('now'), datetime('now')),
            (102, 'Other', 'https://other.test/', 'https://other.test/', datetime('now'), datetime('now')),
            (103, 'Manual Golem', 'https://www.golem.de/manual', 'https://www.golem.de/manual', datetime('now'), datetime('now'));
        INSERT INTO feeds (id, sourceId, name, feedUrl, createdAt, updatedAt) VALUES
            (201, 101, 'Golem RSS', 'https://rss.golem.de/rss.php', datetime('now'), datetime('now')),
            (202, 101, 'Golem imports', 'nbs-import:https://www.golem.de', datetime('now'), datetime('now')),
            (203, 102, 'Other RSS', 'https://other.test/feed', datetime('now'), datetime('now')),
            (204, 103, 'Manual only', 'nbs-import:https://golem.de', datetime('now'), datetime('now'));`);
});

async function winFutureSource() {
    await db.run(`INSERT INTO sources (id, name, websiteUrl, canonicalWebsiteUrl, createdAt, updatedAt)
        VALUES (301, 'WinFuture', 'https://winfuture.de/', 'https://winfuture.de/', datetime('now'), datetime('now'))`);
    await db.run(`INSERT INTO feeds (id, sourceId, name, feedUrl, createdAt, updatedAt)
        VALUES (401, 301, 'WinFuture RSS', 'https://static.winfuture.de/feeds/WinFuture-News-rss2.0.xml', datetime('now'), datetime('now'))`);
}
const winFutureRankings = () => ({
    most_read: [{ rank: 1, canonicalUrl: 'https://winfuture.de/news,162334.html', title: 'FritzOS 8.40' }],
    most_commented: [{ rank: 1, canonicalUrl: 'https://winfuture.de/news,162318.html', title: 'VW ID. Golf' }],
});

async function computerBaseSource() {
    await db.run(`INSERT INTO sources (id, name, websiteUrl, canonicalWebsiteUrl, createdAt, updatedAt)
        VALUES (501, 'ComputerBase', 'https://www.computerbase.de/', 'https://www.computerbase.de/', datetime('now'), datetime('now'))`);
    await db.run(`INSERT INTO feeds (id, sourceId, name, feedUrl, createdAt, updatedAt)
        VALUES (601, 501, 'ComputerBase RSS', 'https://www.computerbase.de/rss/news.xml', datetime('now'), datetime('now'))`);
}
const computerBaseUrl = 'https://www.computerbase.de/news/gaming/fixture.100081/';
const computerBaseRankings = () => ({ most_read: [{ rank: 1, canonicalUrl: computerBaseUrl, title: 'ComputerBase chart title' }] });

async function heiseIxSources() {
    const sources = [
        [701, 'heise iX', 'https://www.heise.de/ix', 'https://www.heise.de/ix/feed.xml'],
        [702, 'heise online', 'https://www.heise.de/', 'https://www.heise.de/newsticker/heise-atom.xml'],
        [703, 'c’t', 'https://www.heise.de/ct', 'https://www.heise.de/ct/rss/artikel.rdf'],
        [704, 'Lookalike path', 'https://www.heise.de/ix-other', 'https://www.heise.de/ix/feed.xml?scope=lookalike'],
        [705, 'Wrong feed', 'https://www.heise.de/ix/archive', 'https://www.heise.de/newsticker/heise-atom.xml?scope=wrong-feed'],
        [706, 'iX imports', 'https://www.heise.de/ix/import', 'nbs-import:https://www.heise.de/ix'],
    ];
    for (const [id, name, websiteUrl, feedUrl] of sources) {
        await db.run(`INSERT INTO sources (id, name, websiteUrl, canonicalWebsiteUrl, createdAt, updatedAt)
            VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`, [id, name, websiteUrl, websiteUrl]);
        await db.run(`INSERT INTO feeds (id, sourceId, name, feedUrl, createdAt, updatedAt)
            VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`, [id + 100, id, name, feedUrl]);
    }
}
const heiseIxUrl = 'https://www.heise.de/news/ix-fixture-11505931.html';
const heiseIxRankings = () => ({ top_news: [
    { rank: 1, canonicalUrl: heiseIxUrl, title: 'Editorial iX title' },
    { rank: 2, canonicalUrl: 'https://www.heise.de/news/ix-second-11505793.html', title: 'Second iX top news' },
] });

async function t3nSource() {
    await db.run(`INSERT INTO sources (id, name, websiteUrl, canonicalWebsiteUrl, createdAt, updatedAt)
        VALUES (901, 't3n', 'https://t3n.de/', 'https://t3n.de/', datetime('now'), datetime('now'))`);
    await db.run(`INSERT INTO feeds (id, sourceId, name, feedUrl, createdAt, updatedAt)
        VALUES (1001, 901, 't3n RSS', 'https://t3n.de/rss.xml', datetime('now'), datetime('now'))`);
}
const t3nUrl = 'https://t3n.de/news/t3n-fixture-1769905/';
const t3nRankings = () => ({ most_read: [
    { rank: 1, canonicalUrl: t3nUrl, title: 't3n publisher headline' },
    { rank: 2, canonicalUrl: 'https://t3n.de/news/second-fixture-1770379/', title: 'Second publisher headline' },
] });

async function techCrunchSource() {
    await db.run(`INSERT INTO sources (id, name, websiteUrl, canonicalWebsiteUrl, createdAt, updatedAt)
        VALUES (1101, 'TechCrunch', 'https://techcrunch.com/', 'https://techcrunch.com/', datetime('now'), datetime('now'))`);
    await db.run(`INSERT INTO feeds (id, sourceId, name, feedUrl, createdAt, updatedAt)
        VALUES (1201, 1101, 'TechCrunch RSS', 'https://techcrunch.com/feed/', datetime('now'), datetime('now'))`);
}
const techCrunchUrl = 'https://techcrunch.com/2026/10/31/techcrunch-fixture/';
const techCrunchRankings = () => ({ top_news: [
    { rank: 1, canonicalUrl: techCrunchUrl, title: 'TechCrunch publisher headline' },
    { rank: 2, canonicalUrl: 'https://techcrunch.com/2026/10/30/second-fixture/', title: 'Second TechCrunch headline' },
] });

async function arsTechnicaSource() {
    await db.run(`INSERT INTO sources (id, name, websiteUrl, canonicalWebsiteUrl, createdAt, updatedAt)
        VALUES (1301, 'Ars Technica', 'https://arstechnica.com/', 'https://arstechnica.com/', datetime('now'), datetime('now'))`);
    await db.run(`INSERT INTO feeds (id, sourceId, name, feedUrl, createdAt, updatedAt)
        VALUES (1401, 1301, 'Ars RSS', 'https://feeds.arstechnica.com/arstechnica/index', datetime('now'), datetime('now'))`);
}
const arsUrl = 'https://arstechnica.com/space/2026/10/ars-fixture/';
const arsRankings = () => ({ most_read: [
    { rank: 1, canonicalUrl: arsUrl, title: 'Ars publisher headline' },
    { rank: 5, canonicalUrl: 'https://arstechnica.com/gadgets/2026/10/second-ars-fixture/', title: 'Second Ars headline' },
] });

async function wiredSource() {
    await db.run(`INSERT INTO sources (id, name, websiteUrl, canonicalWebsiteUrl, createdAt, updatedAt)
        VALUES (1501, 'WIRED renamed source', 'https://www.wired.com/', 'https://www.wired.com/', datetime('now'), datetime('now'))`);
    await db.run(`INSERT INTO feeds (id, sourceId, name, feedUrl, createdAt, updatedAt)
        VALUES (1601, 1501, 'WIRED RSS', 'https://www.wired.com/feed/rss', datetime('now'), datetime('now'))`);
}
const wiredUrl = 'https://www.wired.com/story/wired-fixture/';
const wiredRankings = () => ({ most_read: [
    { rank: 1, canonicalUrl: wiredUrl, title: 'WIRED publisher headline' },
    { rank: 4, canonicalUrl: 'https://www.wired.com/story/second-wired-fixture/', title: 'Second WIRED headline' },
] });

async function theVergeSource() {
    await db.run(`INSERT INTO sources (id, name, websiteUrl, canonicalWebsiteUrl, createdAt, updatedAt)
        VALUES (1701, 'Renamed Verge source', 'https://www.theverge.com/', 'https://www.theverge.com/', datetime('now'), datetime('now'))`);
    await db.run(`INSERT INTO feeds (id, sourceId, name, feedUrl, createdAt, updatedAt)
        VALUES (1801, 1701, 'The Verge RSS', 'https://www.theverge.com/rss/index.xml', datetime('now'), datetime('now'))`);
}
const theVergeUrl = 'https://www.theverge.com/tech/1024108/verge-fixture';
const theVergeRankings = () => ({ top_news: [
    { rank: 1, canonicalUrl: theVergeUrl, title: 'Verge editorial headline' },
    { rank: 4, canonicalUrl: 'https://www.theverge.com/2024/10/31/24284123/older-verge-fixture', title: 'Second Verge headline' },
] });

async function article(slug, feedId = 201, extra = {}) {
    const result = await db.run(`INSERT INTO articles
        (feedId, externalId, title, teaser, content, url, canonicalUrl, contentHash, publishedAt, fetchedAt, createdAt, updatedAt)
        VALUES (?, ?, ?, 'Teaser', 'Article body', ?, ?, 'fixture', ?, ?, ?, ?)`,
    [feedId, `${slug}-${feedId}`, extra.title || `RSS ${slug}`, extra.url || url(slug), extra.canonicalUrl || url(slug),
        firstCapture, firstCapture, firstCapture, firstCapture]);
    return Number(result.lastID);
}

test('stores both lists atomically and idempotently, matches only the same source and prefers real RSS', async () => {
    await article('one', 203);
    const rssId = await article('one');
    await article('one', 202);
    assert.deepEqual(await save(), { inserted: 3, capturedAt: firstCapture });
    assert.deepEqual(await save(), { inserted: 0, capturedAt: firstCapture });
    assert.equal((await db.get("SELECT articleId FROM most_read WHERE rankingKey = 'most_read' AND rank = 1")).articleId, rssId);
    assert.equal((await db.get("SELECT articleId FROM most_read WHERE rankingKey = 'most_read' AND rank = 2")).articleId, null);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3);
    await assert.rejects(save({ rankings: { most_read: [item('different')], most_commented: [item('three')] } }), /already exists/);
    await assert.rejects(save({ capturedAt: nextCapture, rankings: { most_read: [item('one')] } }), /Both complete/);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3);
});

test('rolls back the entire capture if a later ranking insert fails', async () => {
    await save();
    await db.exec(`CREATE TRIGGER reject_ranking_fixture BEFORE INSERT ON most_read
        WHEN NEW.rankingKey = 'most_commented' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;`);
    try {
        await assert.rejects(save({ capturedAt: nextCapture }), /fixture failure/);
        assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3);
    } finally { await db.exec('DROP TRIGGER reject_ranking_fixture'); }
});

test('reconciles later and legacy tracked RSS URLs without rewriting historical captures', async () => {
    const manualId = await article('one', 202);
    await save();
    await save({ capturedAt: nextCapture });
    const rssId = await article('one', 201, { url: `${url('one')}?utm_source=legacy#top`, canonicalUrl: `${url('one')}?utm_source=legacy` });
    assert.equal(await reconcileMostReadArticles(), 1);
    assert.equal((await db.get("SELECT articleId FROM most_read WHERE capturedAt = ? AND rankingKey = 'most_read' AND rank = 1", [firstCapture])).articleId, manualId);
    assert.equal((await db.get("SELECT articleId FROM most_read WHERE capturedAt = ? AND rankingKey = 'most_read' AND rank = 1", [nextCapture])).articleId, rssId);
    assert.equal(await reconcileMostReadArticles(), 0);
    const groups = await readMostReadRankings(db);
    const group = groups.find(group => group.rankingKey === 'most_read');
    assert.equal(group.capturedAt, nextCapture);
    assert.equal(group.items[0].article.id, rssId);
    assert.equal(group.items[0].article.url, url('one'));
    assert.equal(group.items[1].article, null);
});

test('filters excluded feeds and Bullshit matches immediately while preserving original ranks and external links', async () => {
    const cleanId = await article('one');
    const noisyId = await article('two');
    await db.run(`INSERT INTO feeds (id, sourceId, name, feedUrl, createdAt, updatedAt)
        VALUES (205, 101, 'Golem subset', 'https://rss.golem.de/subset', datetime('now'), datetime('now'))`);
    await article('three', 205);
    await db.run("INSERT INTO digest_excluded_feeds VALUES (205, datetime('now'))");
    const rule = await db.run(`INSERT INTO bullshit_rules (name, enabled, field, operator, value, createdAt, updatedAt)
        VALUES ('Fixture', 1, 'title', 'contains', 'two', datetime('now'), datetime('now'))`);
    await db.run("INSERT INTO article_bullshit_matches VALUES (?, ?, datetime('now'))", [noisyId, rule.lastID]);
    await save({ rankings: { most_read: [item('one', 1), item('two', 2), item('unmatched', 3)], most_commented: [item('three')] } });
    const groups = await readMostReadRankings(db);
    const read = groups.find(group => group.rankingKey === 'most_read');
    assert.deepEqual(read.items.map(item => item.rank), [1, 3]);
    assert.equal(read.items[0].articleId, cleanId);
    assert.equal(read.items[1].articleId, null);
    assert.equal(groups.find(group => group.rankingKey === 'most_commented').items.length, 0);
    await db.run("INSERT INTO digest_excluded_feeds VALUES (201, datetime('now'))");
    assert.deepEqual(await readMostReadRankings(db), []);
    const standalone = await readPublisherRankingsPayload('golem', db);
    assert.deepEqual(standalone.rankings.find(group => group.rankingKey === 'most_read').items.map(item => item.rank), [1, 3]);
});

test('matches raw functional query bytes as well as a legacy canonical URL that reserialized them', async () => {
    const raw = `${url('encoded')}?id=a%20b`;
    const id = await article('encoded', 201, { url: raw, canonicalUrl: `${url('encoded')}?id=a+b` });
    await save({ rankings: { most_read: [{ canonicalUrl: raw, title: 'Encoded', rank: 1 }], most_commented: [item('three')] } });
    assert.equal((await db.get("SELECT articleId FROM most_read WHERE rankingKey = 'most_read'")).articleId, id);
    const read = (await readMostReadRankings(db)).find(group => group.rankingKey === 'most_read');
    assert.equal(read.items[0].articleId, id);
    assert.equal(read.items[0].canonicalUrl, raw);
    assert.equal(read.items[0].article.url, raw);
});

test('ranking RSS cards expose live saved/read metadata and suppress dismissed articles in every group', async () => {
    const id = await article('one');
    await save({ rankings: { most_read: [item('one'), item('unmatched', 2)], most_commented: [item('one')] } });
    const list = await db.run("INSERT INTO lists (name,createdAt,updatedAt) VALUES ('Reading',datetime('now'),datetime('now'))");
    await db.run("INSERT INTO list_items VALUES (?,?,datetime('now'))", [list.lastID, id]);
    await db.run("INSERT INTO article_state (articleId,readAt,createdAt,updatedAt) VALUES (?,datetime('now'),datetime('now'),datetime('now'))", [id]);
    let groups = await readMostReadRankings(db);
    for (const group of groups) {
        const entry = group.items.find(item => item.articleId === id);
        assert.equal(entry.article.saved, true);
        assert.ok(entry.article.readAt);
        assert.equal(entry.article.title, 'RSS one');
        assert.equal(entry.article.teaser, 'Teaser');
        assert.equal(entry.article.content, 'Article body');
    }
    await db.run('DELETE FROM list_items WHERE articleId = ?', [id]);
    groups = await readMostReadRankings(db);
    assert.equal(groups[0].items[0].article.saved, false);
    await db.run("UPDATE article_state SET dismissedAt = datetime('now') WHERE articleId = ?", [id]);
    groups = await readMostReadRankings(db);
    assert.equal(groups.some(group => group.items.some(item => item.articleId === id)), false);
    assert.equal(groups.find(group => group.rankingKey === 'most_read').items[0].rank, 2);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3, 'Dismissal never changes the captured publisher history');
});

test('failed/partial publisher captures preserve the last good snapshot and skip manual/unsupported sources', async () => {
    await save();
    let calls = 0;
    assert.deepEqual(await refreshMostReadRankings({ capture: async () => { calls += 1; throw new Error('Consent page'); } }), { updated: 0, total: 1 });
    assert.equal(calls, 1);
    assert.equal((await readRankingRefreshStatus(db)).state, 'error');
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3);
    assert.deepEqual(await refreshMostReadRankings({ capture: async () => ({ capturedAt: nextCapture, rankings: { most_read: [item('one')] } }) }), { updated: 0, total: 1 });
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3);
});

test('ranking refresh status persists failures and clears them after a successful capture', async () => {
    await refreshMostReadRankings({ capture: async () => { throw new Error('could not launch Chromium'); } });
    assert.equal((await readPublisherRankingsPayload('golem', db)).rankingStatus.state, 'error');
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 0);
    await refreshMostReadRankings({ capture: async () => ({ capturedAt: firstCapture, rankings: rankings() }) });
    const status = await readRankingRefreshStatus(db);
    assert.equal(status.state, 'ready');
    assert.ok(status.attemptedAt);
    assert.equal(status.message, null);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3);
});

test('single-publisher refresh diagnostics include consent/parser failures after successful Fetchary captures', async () => {
    await save();
    const modes = [];
    const before = latestErrorId();
    const result = await refreshMostReadRankings({ medium: 'golem', capture: () => fetchGolemRankings({
        configureBrowser() {},
        extract: async (_url, options) => { modes.push(options.mode); return emptyGolemCapture(); },
    }) });
    assert.deepEqual(result, { updated: 0, total: 1 });
    assert.deepEqual(modes, ['http', 'browser']);
    assert.equal((await readRankingRefreshStatus(db, 'golem')).errorCode, 'GOLEM_CONSENT_REQUIRED');
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3);
    const entries = errorsAfter(before);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].operation, 'refreshRankings');
    assert.equal(entries[0].medium, 'golem');
    assert.equal(entries[0].sourceId, 101);
    assert.equal(entries[0].code, 'GOLEM_CONSENT_REQUIRED');
    assert.equal(entries[0].phase, 'consent');
    assert.match(entries[0].message, /GOLEM_RANKINGS_MISSING/);
    assert.match(entries[0].message, /Golem page does not contain both article rankings/);
});

test('all-publisher refresh diagnostics retain parser failures while saving other publishers and previous history', async () => {
    await save();
    await winFutureSource();
    const before = latestErrorId();
    const result = await refreshMostReadRankings({ capture: ({ medium }) => medium === 'golem'
        ? fetchGolemRankings({ configureBrowser() {}, extract: async () => emptyGolemCapture() })
        : Promise.resolve({ capturedAt: firstCapture, rankings: winFutureRankings() }) });
    assert.deepEqual(result, { updated: 1, total: 2 });
    assert.equal((await readRankingRefreshStatus(db)).state, 'error');
    assert.equal((await readRankingRefreshStatus(db, 'winfuture')).state, 'ready');
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read WHERE sourceId = 101')).count, 3);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read WHERE sourceId = 301')).count, 2);
    assert.equal(errorsAfter(before).length, 1);
    assert.equal(errorsAfter(before)[0].medium, 'golem');
    assert.match(errorsAfter(before)[0].message, /GOLEM_RANKINGS_MISSING/);
});

test('refresh diagnostics include missing browser configuration and the incomplete HTTP capture that required fallback', async () => {
    await save();
    const before = latestErrorId();
    const modes = [];
    const result = await refreshMostReadRankings({ medium: 'golem', capture: () => fetchGolemRankings({
        extract: async (_url, options) => { modes.push(options.mode); return { ...emptyGolemCapture(), consent: undefined }; },
        configureBrowser() { throw new Error('Configured ranking browser is unavailable: browser executable is missing or not executable'); },
    }) });
    assert.deepEqual(result, { updated: 0, total: 1 });
    assert.deepEqual(modes, ['http']);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3);
    const entries = errorsAfter(before);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].phase, 'capture');
    assert.equal(entries[0].medium, 'golem');
    assert.match(entries[0].message, /browser executable is missing/);
    assert.match(entries[0].message, /GOLEM_RANKINGS_MISSING, parse/);
});

test('final refresh diagnostics enrich rejected Fetchary calls without adding a duplicate transport error', async () => {
    const failure = Object.assign(new Error('Publisher unavailable'), { code: 'HTTP_ERROR', phase: 'request', status: 503 });
    const before = latestErrorId();
    assert.deepEqual(await refreshMostReadRankings({ medium: 'golem', capture: () => fetchGolemRankings({
        extract: async () => { throw failure; },
    }) }), { updated: 0, total: 1 });
    const entries = errorsAfter(before);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].operation, 'extractSelector');
    assert.equal(entries[0].medium, 'golem');
    assert.equal(entries[0].sourceId, 101);
    assert.equal(entries[0].code, 'HTTP_ERROR');
    assert.equal(entries[0].phase, 'request');
    assert.equal(entries[0].status, 503);
});

test('reused capture errors remain visible for different publishers and consecutive refresh attempts', async () => {
    await winFutureSource();
    const before = latestErrorId();
    const failure = new Error('Shared failed capture');
    const capture = async () => { throw failure; };
    assert.deepEqual(await refreshMostReadRankings({ capture }), { updated: 0, total: 2 });
    assert.deepEqual(await refreshMostReadRankings({ medium: 'golem', capture }), { updated: 0, total: 1 });
    assert.deepEqual(errorsAfter(before).map(entry => [entry.medium, entry.sourceId]), [['golem', 101], ['winfuture', 301], ['golem', 101]]);
});

test('snapshot persistence failures are logged while atomic history and other publisher updates survive', async () => {
    await save();
    await winFutureSource();
    const before = latestErrorId();
    await db.exec(`CREATE TRIGGER reject_refresh_snapshot BEFORE INSERT ON most_read
        WHEN NEW.sourceId = 101 AND NEW.rankingKey = 'most_commented'
        BEGIN SELECT RAISE(ABORT, 'snapshot persistence fixture failure'); END;`);
    try {
        const result = await refreshMostReadRankings({ capture: async ({ medium }) => ({
            capturedAt: nextCapture, rankings: medium === 'golem' ? rankings() : winFutureRankings(),
        }) });
        assert.deepEqual(result, { updated: 1, total: 2 });
        assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read WHERE sourceId = 101')).count, 3);
        assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read WHERE sourceId = 301')).count, 2);
        assert.equal((await readRankingRefreshStatus(db, 'winfuture')).state, 'ready');
        const entries = errorsAfter(before);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].phase, 'storage');
        assert.equal(entries[0].sourceId, 101);
        assert.match(entries[0].code, /^SQLITE_CONSTRAINT(?:_TRIGGER)?$/);
        assert.match(entries[0].message, /snapshot persistence fixture failure/);
    } finally { await db.exec('DROP TRIGGER reject_refresh_snapshot'); }
});

test('reconciliation database failures are logged and reject without changing saved history', async () => {
    await save();
    await article('one');
    const before = latestErrorId();
    await db.exec(`CREATE TRIGGER reject_refresh_reconcile BEFORE UPDATE ON most_read
        BEGIN SELECT RAISE(ABORT, 'reconcile database fixture failure'); END;`);
    try {
        await assert.rejects(refreshMostReadRankings({ medium: 'golem', capture: async () => assert.fail('Capture must not run after failed reconciliation') }), /reconcile database fixture failure/);
        assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3);
        assert.equal((await db.get("SELECT articleId FROM most_read WHERE rankingKey = 'most_read' AND rank = 1")).articleId, null);
        const entries = errorsAfter(before);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].phase, 'reconcile');
        assert.equal(entries[0].medium, 'golem');
        assert.match(entries[0].code, /^SQLITE_CONSTRAINT(?:_TRIGGER)?$/);
        assert.equal((await readRankingRefreshStatus(db, 'golem')).state, 'error');
    } finally { await db.exec('DROP TRIGGER reject_refresh_reconcile'); }
});

test('initial ranking-status database failures appear in diagnostics before capture begins', async () => {
    const before = latestErrorId();
    await db.exec(`CREATE TRIGGER reject_initial_ranking_status BEFORE INSERT ON app_metadata
        WHEN NEW.key = 'rankings.refresh.status.golem'
        BEGIN SELECT RAISE(ABORT, 'initial status fixture failure'); END;`);
    try {
        await assert.rejects(refreshMostReadRankings({ medium: 'golem', capture: async () => assert.fail('Capture must not begin') }), /initial status fixture failure/);
        const entries = errorsAfter(before);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].phase, 'status');
        assert.equal(entries[0].medium, 'golem');
        assert.match(entries[0].code, /^SQLITE_CONSTRAINT(?:_TRIGGER)?$/);
    } finally { await db.exec('DROP TRIGGER reject_initial_ranking_status'); }
});

test('final ranking-status database failures are logged after the captured history has been saved', async () => {
    const before = latestErrorId();
    await db.exec(`CREATE TRIGGER reject_ready_ranking_status BEFORE UPDATE ON app_metadata
        WHEN NEW.key = 'rankings.refresh.status.golem' AND json_extract(NEW.value, '$.state') = 'ready'
        BEGIN SELECT RAISE(ABORT, 'final status fixture failure'); END;`);
    try {
        await assert.rejects(refreshMostReadRankings({ medium: 'golem', capture: async () => ({ capturedAt: firstCapture, rankings: rankings() }) }), /final status fixture failure/);
        assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3);
        const entries = errorsAfter(before);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].phase, 'status');
        assert.equal(entries[0].medium, 'golem');
        assert.match(entries[0].code, /^SQLITE_CONSTRAINT(?:_TRIGGER)?$/);
        assert.equal((await readRankingRefreshStatus(db, 'golem')).state, 'error');
    } finally { await db.exec('DROP TRIGGER reject_ready_ranking_status'); }
});

test('standalone publisher data is read-only and separate from Digest periods', async () => {
    await article('one');
    await save();
    const independent = await openReadOnlyDatabase(process.env.DB_PATH);
    try {
        const current = await readPublisherRankingsPayload('golem', db);
        const readonly = await readPublisherRankingsPayload('golem', independent);
        assert.equal(current.rankings.length, 2);
        assert.deepEqual(readonly, current);
        assert.equal(current.rankings[0].capturedAt, firstCapture);
        assert.deepEqual(current.media, [{ id: 'golem', name: 'Golem' }, { id: 'winfuture', name: 'WinFuture' }, { id: 'computerbase', name: 'ComputerBase' }, { id: 'heise-ix', name: 'heise iX' }, { id: 't3n', name: 't3n' }, { id: 'techcrunch', name: 'TechCrunch' }, { id: 'arstechnica', name: 'Ars Technica' }, { id: 'wired', name: 'WIRED' }, { id: 'theverge', name: 'The Verge' }]);
        assert.equal(current.configured, true);
        await assert.rejects(readPublisherRankingsPayload('other', independent), /Unsupported/);
        assert.equal(Object.hasOwn(await getStoredDigestPayload('day'), 'rankings'), false);
        assert.equal((await independent.get('SELECT total_changes() AS count')).count, 0);
    } finally { await independent.close(); }
});

test('concurrent manual and scheduled ranking refreshes share a single capture', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let captures = 0;
    const capture = async () => {
        captures += 1;
        await gate;
        return { capturedAt: firstCapture, rankings: rankings() };
    };
    const first = refreshMostReadRankings({ capture });
    const second = refreshMostReadRankings({ capture });
    assert.equal(isRankingRefreshRunning(), true);
    assert.equal(first, second);
    release();
    await Promise.all([first, second]);
    assert.equal(captures, 1);
    assert.equal(isRankingRefreshRunning(), false);
});

test('Golem consent failures retain an actionable typed status instead of generic retries', async () => {
    await refreshMostReadRankings({ capture: async () => {
        const error = new Error('Cookie choice required');
        error.code = 'GOLEM_CONSENT_REQUIRED';
        throw error;
    } });
    const status = await readRankingRefreshStatus(db);
    assert.equal(status.errorCode, 'GOLEM_CONSENT_REQUIRED');
    assert.match(status.message, /Automatic Golem consent could not be completed/);
});

test('old read-only databases without the new table return no rankings without querying article bodies', async () => {
    let queries = 0;
    assert.deepEqual(await readMostReadRankings({ all: async sql => {
        queries += 1;
        assert.match(sql, /sqlite_master/);
        return [];
    } }), []);
    assert.equal(queries, 1);
});

test('dispatches WinFuture by source host and reuses atomic ranking history and RSS matching separately from Golem', async () => {
    await winFutureSource();
    const article = await db.run(`INSERT INTO articles (feedId, externalId, title, url, canonicalUrl, contentHash, publishedAt, fetchedAt, createdAt, updatedAt)
        VALUES (401, 'wf-fixture', 'WinFuture RSS story', 'https://winfuture.de/news,162334.html', 'https://winfuture.de/news,162334.html', 'fixture', ?, ?, ?, ?)`,
    [firstCapture, firstCapture, firstCapture, firstCapture]);
    const media = [];
    const result = await refreshMostReadRankings({ capture: async ({ medium }) => {
        media.push(medium);
        return { capturedAt: firstCapture, rankings: medium === 'golem' ? rankings() : winFutureRankings() };
    } });
    assert.deepEqual(media, ['golem', 'winfuture']);
    assert.deepEqual(result, { updated: 2, total: 2 });
    const payload = await readPublisherRankingsPayload('winfuture', db);
    assert.equal(payload.configured, true);
    assert.equal(payload.rankings.length, 2);
    assert.ok(payload.rankings.every(group => group.sourceId === 301));
    const read = payload.rankings.find(group => group.rankingKey === 'most_read');
    assert.equal(read.items[0].articleId, article.lastID);
    assert.equal(payload.rankings.find(group => group.rankingKey === 'most_commented').items[0].articleId, null);
    assert.ok((await readPublisherRankingsPayload('golem', db)).rankings.every(group => group.sourceId === 101));
});

test('manual WinFuture refresh captures only that medium and cannot postpone the all-publisher schedule or inherit legacy Golem failures', async () => {
    await winFutureSource();
    const legacy = JSON.stringify({ state: 'error', attemptedAt: firstCapture, errorCode: 'GOLEM_CONSENT_REQUIRED' });
    await db.run("INSERT INTO app_metadata (key, value, updatedAt) VALUES (?, ?, datetime('now'))", [RANKING_STATUS_KEY, legacy]);
    assert.equal((await readRankingRefreshStatus(db, 'golem')).errorCode, 'GOLEM_CONSENT_REQUIRED');
    assert.equal((await readRankingRefreshStatus(db, 'winfuture')).state, 'idle');
    const captured = [];
    assert.deepEqual(await refreshMostReadRankings({ medium: 'winfuture', capture: async ({ medium }) => {
        captured.push(medium);
        return { capturedAt: firstCapture, rankings: winFutureRankings() };
    } }), { updated: 1, total: 1 });
    assert.deepEqual(captured, ['winfuture']);
    assert.equal((await readRankingRefreshStatus(db, 'winfuture')).state, 'ready');
    assert.equal((await readRankingRefreshStatus(db, 'winfuture')).errorCode, null);
    assert.equal((await db.get('SELECT value FROM app_metadata WHERE key = ?', [RANKING_STATUS_KEY])).value, legacy);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read WHERE sourceId = 101')).count, 0);
});

test('an all-publisher pass records independent outcomes when Golem fails and WinFuture succeeds', async () => {
    await winFutureSource();
    const result = await refreshMostReadRankings({ capture: async ({ medium }) => {
        if (medium === 'golem') {
            const error = new Error('Automatic Golem consent failed');
            error.code = 'GOLEM_CONSENT_REQUIRED';
            throw error;
        }
        return { capturedAt: firstCapture, rankings: winFutureRankings() };
    } });
    assert.deepEqual(result, { updated: 1, total: 2 });
    const golem = await readPublisherRankingsPayload('golem', db);
    const winfuture = await readPublisherRankingsPayload('winfuture', db);
    assert.equal(golem.rankingStatus.state, 'error');
    assert.equal(golem.rankingStatus.errorCode, 'GOLEM_CONSENT_REQUIRED');
    assert.equal(winfuture.rankingStatus.state, 'ready');
    assert.equal(winfuture.rankingStatus.errorCode, null);
    assert.equal(winfuture.rankings.length, 2);
    assert.equal((await readRankingRefreshStatus(db)).state, 'error');
    assert.ok((await readRankingRefreshStatus(db)).attemptedAt);
});

test('ComputerBase stores one complete most-read chart, matches RSS by source and reads it without creating another ranking', async () => {
    await computerBaseSource();
    await article('cross-source-cb', 203, { url: computerBaseUrl, canonicalUrl: computerBaseUrl });
    const rssId = await article('computerbase', 601, { url: `${computerBaseUrl}?utm_source=rss`, canonicalUrl: computerBaseUrl, title: 'ComputerBase RSS title' });
    const snapshot = { sourceId: 501, capturedAt: firstCapture, rankings: computerBaseRankings() };
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 1, capturedAt: firstCapture });
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 0, capturedAt: firstCapture });
    const readonly = await openReadOnlyDatabase(process.env.DB_PATH);
    try {
        const payload = await readPublisherRankingsPayload('computerbase', readonly);
        assert.equal(payload.configured, true);
        assert.equal(payload.rankings.length, 1);
        assert.equal(payload.rankings[0].rankingKey, 'most_read');
        assert.equal(payload.rankings[0].items[0].articleId, rssId);
        assert.equal(payload.rankings[0].items[0].article.title, 'ComputerBase RSS title');
        assert.equal(payload.rankings[0].items[0].article.teaser, 'Teaser');
        assert.equal((await readonly.get('SELECT total_changes() AS count')).count, 0);
    } finally { await readonly.close(); }
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, capturedAt: nextCapture, rankings: {} }), /complete most-read/);
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, capturedAt: nextCapture, rankings: {
        ...computerBaseRankings(), most_commented: computerBaseRankings().most_read,
    } }), /Invalid ranking keys/);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read WHERE sourceId = 501')).count, 1);
    assert.equal((await db.get('SELECT articleId FROM most_read WHERE sourceId = 501')).articleId, rssId);
});

test('ComputerBase refresh failures preserve its saved chart and manual refresh leaves the global eight-hour cadence unchanged', async () => {
    await computerBaseSource();
    await saveMostReadSnapshot({ sourceId: 501, capturedAt: firstCapture, rankings: computerBaseRankings() });
    const legacy = JSON.stringify({ state: 'ready', attemptedAt: firstCapture });
    await db.run("INSERT INTO app_metadata (key, value, updatedAt) VALUES (?, ?, datetime('now'))", [RANKING_STATUS_KEY, legacy]);
    const captured = [];
    const result = await refreshMostReadRankings({ medium: 'computerbase', capture: async ({ medium }) => {
        captured.push(medium);
        return { capturedAt: nextCapture, rankings: { most_read: [] } };
    } });
    assert.deepEqual(captured, ['computerbase']);
    assert.deepEqual(result, { updated: 0, total: 1 });
    const payload = await readPublisherRankingsPayload('computerbase', db);
    assert.equal(payload.rankingStatus.state, 'error');
    assert.equal(payload.rankingStatus.errorCode, null);
    assert.equal(payload.rankings[0].capturedAt, firstCapture);
    assert.equal((await db.get('SELECT value FROM app_metadata WHERE key = ?', [RANKING_STATUS_KEY])).value, legacy);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read WHERE sourceId = 101')).count, 0);
});

test('the all-publisher schedule includes ComputerBase and preserves the two-list requirements for Golem and WinFuture', async () => {
    await computerBaseSource();
    await winFutureSource();
    const captured = [];
    const result = await refreshMostReadRankings({ capture: async ({ medium }) => {
        captured.push(medium);
        return { capturedAt: firstCapture, rankings: { golem: rankings(), winfuture: winFutureRankings(), computerbase: computerBaseRankings() }[medium] };
    } });
    assert.deepEqual(captured, ['golem', 'winfuture', 'computerbase']);
    assert.deepEqual(result, { updated: 3, total: 3 });
    for (const medium of captured) assert.equal((await readRankingRefreshStatus(db, medium)).state, 'ready');
    assert.equal((await readRankingRefreshStatus(db)).state, 'ready');
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 6);
});

test('heise iX stores editorial Top-News separately and matches its RSS source without relabeling them as readership rankings', async () => {
    await heiseIxSources();
    await article('heise-online', 802, { url: heiseIxUrl, canonicalUrl: heiseIxUrl, title: 'Generic heise title' });
    const rssId = await article('heise-ix', 801, { url: heiseIxUrl, canonicalUrl: heiseIxUrl, title: 'Actual iX RSS title' });
    const snapshot = { sourceId: 701, capturedAt: firstCapture, rankings: heiseIxRankings() };
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 2, capturedAt: firstCapture });
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 0, capturedAt: firstCapture });
    const readonly = await openReadOnlyDatabase(process.env.DB_PATH);
    try {
        const payload = await readPublisherRankingsPayload('heise-ix', readonly);
        assert.equal(payload.configured, true);
        assert.equal(payload.rankings.length, 1);
        assert.equal(payload.rankings[0].rankingKey, 'top_news');
        assert.equal(payload.rankings[0].sourceId, 701);
        assert.equal(payload.rankings[0].items[0].articleId, rssId);
        assert.equal(payload.rankings[0].items[0].article.title, 'Actual iX RSS title');
        assert.equal(payload.rankings[0].items[1].articleId, null);
        assert.equal((await readonly.get('SELECT total_changes() AS count')).count, 0);
    } finally { await readonly.close(); }
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, capturedAt: nextCapture, rankings: { most_read: heiseIxRankings().top_news } }), /Invalid ranking keys/);
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, capturedAt: nextCapture, rankings: { top_news: [] } }), /complete Top-News/);
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, sourceId: 705 }), /RSS feed for that medium/);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read WHERE sourceId = 701')).count, 2);
});

test('heise iX matching requires the iX website path and RSS feed, excluding generic heise, c’t and lookalike paths', async () => {
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://www.heise.de/ix/' }).id, 'heise-ix');
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://heise.de/ix', feedUrl: 'https://heise.de/ix/feed.xml' }).id, 'heise-ix');
    for (const websiteUrl of ['https://www.heise.de/', 'https://www.heise.de/ct/', 'https://www.heise.de/ix-other', 'https://heise.de.evil.test/ix']) {
        assert.equal(rankingMediumForSource({ websiteUrl, feedUrl: 'https://www.heise.de/ix/feed.xml' }), null);
    }
    await heiseIxSources();
    const captured = [];
    await refreshMostReadRankings({ medium: 'heise-ix', capture: async ({ medium, source }) => {
        captured.push([medium, source.id]);
        return { capturedAt: firstCapture, rankings: heiseIxRankings() };
    } });
    assert.deepEqual(captured, [['heise-ix', 701]]);
    await db.run('DELETE FROM feeds WHERE id = 801');
    assert.equal((await readPublisherRankingsPayload('heise-ix', db)).configured, false, 'Other heise feeds do not configure iX');
});

test('all-publisher updates include iX Top-News while a failed manual iX refresh keeps history and the global cadence', async () => {
    await heiseIxSources();
    await winFutureSource();
    await computerBaseSource();
    const captured = [];
    const result = await refreshMostReadRankings({ capture: async ({ medium }) => {
        captured.push(medium);
        return { capturedAt: firstCapture, rankings: { golem: rankings(), winfuture: winFutureRankings(), computerbase: computerBaseRankings(), 'heise-ix': heiseIxRankings() }[medium] };
    } });
    assert.deepEqual(captured, ['golem', 'winfuture', 'computerbase', 'heise-ix']);
    assert.deepEqual(result, { updated: 4, total: 4 });
    const cadence = (await db.get('SELECT value FROM app_metadata WHERE key = ?', [RANKING_STATUS_KEY])).value;
    await refreshMostReadRankings({ medium: 'heise-ix', capture: async () => { throw new Error('iX unavailable'); } });
    const payload = await readPublisherRankingsPayload('heise-ix', db);
    assert.equal(payload.rankingStatus.state, 'error');
    assert.equal(payload.rankings[0].capturedAt, firstCapture);
    assert.equal((await db.get('SELECT value FROM app_metadata WHERE key = ?', [RANKING_STATUS_KEY])).value, cadence);
    assert.equal((await readRankingRefreshStatus(db, 'golem')).state, 'ready');
});

test('t3n stores only genuine most-read snapshots and matches RSS by URL within that source', async () => {
    await t3nSource();
    await article('other-t3n', 203, { url: t3nUrl, canonicalUrl: t3nUrl });
    const rssId = await article('actual-t3n', 1001, { url: `${t3nUrl}?utm_source=rss`, canonicalUrl: t3nUrl, title: 'Actual t3n RSS headline' });
    const snapshot = { sourceId: 901, capturedAt: firstCapture, rankings: t3nRankings() };
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 2, capturedAt: firstCapture });
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 0, capturedAt: firstCapture });
    const readonly = await openReadOnlyDatabase(process.env.DB_PATH);
    try {
        const payload = await readPublisherRankingsPayload('t3n', readonly);
        assert.equal(payload.configured, true);
        assert.equal(payload.rankings.length, 1);
        assert.equal(payload.rankings[0].rankingKey, 'most_read');
        assert.equal(payload.rankings[0].items[0].articleId, rssId);
        assert.equal(payload.rankings[0].items[0].article.title, 'Actual t3n RSS headline');
        assert.equal(payload.rankings[0].items[0].article.teaser, 'Teaser');
        assert.equal(payload.rankings[0].items[1].articleId, null);
        assert.equal((await readonly.get('SELECT total_changes() AS count')).count, 0);
    } finally { await readonly.close(); }
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, capturedAt: nextCapture, rankings: { ...t3nRankings(), most_commented: t3nRankings().most_read } }), /Invalid ranking keys/);
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, capturedAt: nextCapture, rankings: { most_read: [] } }), /complete most-read/);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read WHERE sourceId = 901')).count, 2);
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://www.t3n.de/' }).id, 't3n');
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://t3n.de.evil.test/' }), null);
});

test('a failed manual t3n refresh keeps its last captured list without fetching other media or changing the all-publisher cadence', async () => {
    await t3nSource();
    await saveMostReadSnapshot({ sourceId: 901, capturedAt: firstCapture, rankings: t3nRankings() });
    const cadence = JSON.stringify({ state: 'ready', attemptedAt: firstCapture });
    await db.run("INSERT INTO app_metadata (key, value, updatedAt) VALUES (?, ?, datetime('now'))", [RANKING_STATUS_KEY, cadence]);
    const captured = [];
    const result = await refreshMostReadRankings({ medium: 't3n', capture: async ({ medium }) => {
        captured.push(medium);
        throw new Error('UpScore list unavailable');
    } });
    assert.deepEqual(captured, ['t3n']);
    assert.deepEqual(result, { updated: 0, total: 1 });
    const payload = await readPublisherRankingsPayload('t3n', db);
    assert.equal(payload.rankingStatus.state, 'error');
    assert.equal(payload.rankings[0].capturedAt, firstCapture);
    assert.equal((await db.get('SELECT value FROM app_metadata WHERE key = ?', [RANKING_STATUS_KEY])).value, cadence);
});

test('the all-publisher schedule captures t3n alongside all existing media and their supported list types', async () => {
    await winFutureSource(); await computerBaseSource(); await heiseIxSources(); await t3nSource();
    const captured = [];
    const result = await refreshMostReadRankings({ capture: async ({ medium }) => {
        captured.push(medium);
        return { capturedAt: firstCapture, rankings: { golem: rankings(), winfuture: winFutureRankings(), computerbase: computerBaseRankings(), 'heise-ix': heiseIxRankings(), t3n: t3nRankings() }[medium] };
    } });
    assert.deepEqual(captured, ['golem', 'winfuture', 'computerbase', 'heise-ix', 't3n']);
    assert.deepEqual(result, { updated: 5, total: 5 });
    for (const medium of captured) assert.equal((await readRankingRefreshStatus(db, medium)).state, 'ready');
});

test('TechCrunch stores Top Headlines separately from readership lists and matches only its RSS source', async () => {
    await techCrunchSource();
    await article('other-techcrunch', 203, { url: techCrunchUrl, canonicalUrl: techCrunchUrl });
    const rssId = await article('actual-techcrunch', 1201, { url: `${techCrunchUrl}?utm_source=rss`, canonicalUrl: techCrunchUrl, title: 'Actual TechCrunch RSS title' });
    const snapshot = { sourceId: 1101, capturedAt: firstCapture, rankings: techCrunchRankings() };
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 2, capturedAt: firstCapture });
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 0, capturedAt: firstCapture });
    const readonly = await openReadOnlyDatabase(process.env.DB_PATH);
    try {
        const payload = await readPublisherRankingsPayload('techcrunch', readonly);
        assert.equal(payload.configured, true);
        assert.equal(payload.rankings.length, 1);
        assert.equal(payload.rankings[0].rankingKey, 'top_news');
        assert.equal(payload.rankings[0].label, 'Top Headlines');
        assert.equal(payload.rankings[0].items[0].articleId, rssId);
        assert.equal(payload.rankings[0].items[0].article.title, 'Actual TechCrunch RSS title');
        assert.equal(payload.rankings[0].items[0].article.teaser, 'Teaser');
        assert.equal(payload.rankings[0].items[1].articleId, null);
        assert.equal((await readonly.get('SELECT total_changes() AS count')).count, 0);
    } finally { await readonly.close(); }
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, capturedAt: nextCapture, rankings: { most_read: techCrunchRankings().top_news } }), /Invalid ranking keys/);
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, capturedAt: nextCapture, rankings: { top_news: [] } }), /complete Top-News/);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read WHERE sourceId = 1101')).count, 2);
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://www.techcrunch.com/' }).id, 'techcrunch');
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://techcrunch.com.evil.test/' }), null);
});

test('TechCrunch labels do not relabel iX Top-News and a failed manual capture keeps history and the all-publisher cadence', async () => {
    await techCrunchSource(); await heiseIxSources();
    await saveMostReadSnapshot({ sourceId: 1101, capturedAt: firstCapture, rankings: techCrunchRankings() });
    await saveMostReadSnapshot({ sourceId: 701, capturedAt: firstCapture, rankings: heiseIxRankings() });
    const cadence = JSON.stringify({ state: 'ready', attemptedAt: firstCapture });
    await db.run("INSERT INTO app_metadata (key, value, updatedAt) VALUES (?, ?, datetime('now'))", [RANKING_STATUS_KEY, cadence]);
    const captured = [];
    await refreshMostReadRankings({ medium: 'techcrunch', capture: async ({ medium }) => {
        captured.push(medium); throw new Error('Top Headlines unavailable');
    } });
    assert.deepEqual(captured, ['techcrunch']);
    const payload = await readPublisherRankingsPayload('techcrunch', db);
    assert.equal(payload.rankingStatus.state, 'error');
    assert.equal(payload.rankings[0].capturedAt, firstCapture);
    assert.equal(payload.rankings[0].label, 'Top Headlines');
    assert.equal(Object.hasOwn((await readPublisherRankingsPayload('heise-ix', db)).rankings[0], 'label'), false);
    assert.equal((await db.get('SELECT value FROM app_metadata WHERE key = ?', [RANKING_STATUS_KEY])).value, cadence);
});

test('the all-publisher schedule includes TechCrunch Top Headlines with all existing list types', async () => {
    await winFutureSource(); await computerBaseSource(); await heiseIxSources(); await t3nSource(); await techCrunchSource();
    const captured = [];
    const result = await refreshMostReadRankings({ capture: async ({ medium }) => {
        captured.push(medium);
        return { capturedAt: firstCapture, rankings: { golem: rankings(), winfuture: winFutureRankings(), computerbase: computerBaseRankings(), 'heise-ix': heiseIxRankings(), t3n: t3nRankings(), techcrunch: techCrunchRankings() }[medium] };
    } });
    assert.deepEqual(captured, ['golem', 'winfuture', 'computerbase', 'heise-ix', 't3n', 'techcrunch']);
    assert.deepEqual(result, { updated: 6, total: 6 });
    for (const medium of captured) assert.equal((await readRankingRefreshStatus(db, medium)).state, 'ready');
});

test('Ars Technica preserves most-read ranks and matches only its RSS source despite the external feed hostname', async () => {
    await arsTechnicaSource();
    await article('other-ars', 203, { url: arsUrl, canonicalUrl: arsUrl });
    const rssId = await article('actual-ars', 1401, { url: `${arsUrl}?utm_source=rss`, canonicalUrl: arsUrl, title: 'Actual Ars RSS title' });
    const snapshot = { sourceId: 1301, capturedAt: firstCapture, rankings: arsRankings() };
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 2, capturedAt: firstCapture });
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 0, capturedAt: firstCapture });
    const readonly = await openReadOnlyDatabase(process.env.DB_PATH);
    try {
        const payload = await readPublisherRankingsPayload('arstechnica', readonly);
        assert.equal(payload.configured, true);
        assert.equal(payload.rankings.length, 1);
        assert.equal(payload.rankings[0].rankingKey, 'most_read');
        assert.deepEqual(payload.rankings[0].items.map(item => item.rank), [1, 5]);
        assert.equal(payload.rankings[0].items[0].articleId, rssId);
        assert.equal(payload.rankings[0].items[0].article.title, 'Actual Ars RSS title');
        assert.equal(payload.rankings[0].items[1].articleId, null);
        assert.equal((await readonly.get('SELECT total_changes() AS count')).count, 0);
    } finally { await readonly.close(); }
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, capturedAt: nextCapture, rankings: { ...arsRankings(), most_commented: arsRankings().most_read } }), /Invalid ranking keys/);
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://www.arstechnica.com/' }).id, 'arstechnica');
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://arstechnica.com.evil.test/' }), null);
});

test('failed manual Ars capture preserves its saved chart and global cadence while the collected reader includes it', async () => {
    await arsTechnicaSource();
    await saveMostReadSnapshot({ sourceId: 1301, capturedAt: firstCapture, rankings: arsRankings() });
    const cadence = JSON.stringify({ state: 'ready', attemptedAt: firstCapture });
    await db.run("INSERT INTO app_metadata (key, value, updatedAt) VALUES (?, ?, datetime('now'))", [RANKING_STATUS_KEY, cadence]);
    const captured = [];
    await refreshMostReadRankings({ medium: 'arstechnica', capture: async ({ medium }) => {
        captured.push(medium); throw new Error('Ars chart unavailable');
    } });
    assert.deepEqual(captured, ['arstechnica']);
    const payload = await readPublisherRankingsPayload('arstechnica', db);
    assert.equal(payload.rankingStatus.state, 'error');
    assert.equal(payload.rankings[0].capturedAt, firstCapture);
    assert.equal((await db.get('SELECT value FROM app_metadata WHERE key = ?', [RANKING_STATUS_KEY])).value, cadence);
    const { readTopArticles } = await import('./top-articles-reader.js');
    const top = await readTopArticles(db, { medium: 'arstechnica' });
    assert.equal(top.items.length, 2);
    assert.ok(top.items.every(item => item.rankings[0].medium === 'arstechnica' && item.rankings[0].label === 'Most read'));
});

test('all-publisher captures include Ars Technica with every existing medium and selection type', async () => {
    await winFutureSource(); await computerBaseSource(); await heiseIxSources(); await t3nSource(); await techCrunchSource(); await arsTechnicaSource();
    const captured = [];
    const result = await refreshMostReadRankings({ capture: async ({ medium }) => {
        captured.push(medium);
        return { capturedAt: firstCapture, rankings: { golem: rankings(), winfuture: winFutureRankings(), computerbase: computerBaseRankings(), 'heise-ix': heiseIxRankings(), t3n: t3nRankings(), techcrunch: techCrunchRankings(), arstechnica: arsRankings() }[medium] };
    } });
    assert.deepEqual(captured, ['golem', 'winfuture', 'computerbase', 'heise-ix', 't3n', 'techcrunch', 'arstechnica']);
    assert.deepEqual(result, { updated: 7, total: 7 });
    for (const medium of captured) assert.equal((await readRankingRefreshStatus(db, medium)).state, 'ready');
});

test('WIRED Most Popular keeps its label and ranks, matches its RSS source and remains read-only', async () => {
    await wiredSource();
    await article('other-wired', 203, { url: wiredUrl, canonicalUrl: wiredUrl });
    const rssId = await article('actual-wired', 1601, { url: `${wiredUrl}?utm_source=rss#intcid=fixture`, canonicalUrl: wiredUrl, title: 'Actual WIRED RSS title' });
    const snapshot = { sourceId: 1501, capturedAt: firstCapture, rankings: wiredRankings() };
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 2, capturedAt: firstCapture });
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 0, capturedAt: firstCapture });
    const readonly = await openReadOnlyDatabase(process.env.DB_PATH);
    try {
        const payload = await readPublisherRankingsPayload('wired', readonly);
        assert.equal(payload.configured, true);
        assert.equal(payload.rankings.length, 1);
        assert.equal(payload.rankings[0].rankingKey, 'most_read');
        assert.equal(payload.rankings[0].label, 'Most Popular');
        assert.deepEqual(payload.rankings[0].items.map(item => item.rank), [1, 4]);
        assert.equal(payload.rankings[0].items[0].articleId, rssId);
        assert.equal(payload.rankings[0].items[0].article.title, 'Actual WIRED RSS title');
        assert.equal(payload.rankings[0].items[1].articleId, null);
        const { readTopArticles } = await import('./top-articles-reader.js');
        const top = await readTopArticles(readonly, { medium: 'wired' });
        assert.equal(top.items.length, 2);
        assert.ok(top.items.every(item => item.rankings[0].medium === 'wired' && item.rankings[0].label === 'Most Popular'));
        const mixed = await readTopArticles(readonly);
        assert.equal(mixed.items.filter(item => item.rankings.some(group => group.medium === 'wired')).length, 2);
        assert.equal((await readonly.get('SELECT total_changes() AS count')).count, 0);
    } finally { await readonly.close(); }
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, capturedAt: nextCapture, rankings: { ...wiredRankings(), most_commented: wiredRankings().most_read } }), /Invalid ranking keys/);
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://wired.com/about/sitemap/' }).id, 'wired');
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://www.wired.com.evil.test/' }), null);
});

test('manual WIRED refresh is scoped, preserves saved data on failure and leaves the global cadence intact', async () => {
    await wiredSource();
    const cadence = JSON.stringify({ state: 'ready', attemptedAt: firstCapture });
    await db.run("INSERT INTO app_metadata (key, value, updatedAt) VALUES (?, ?, datetime('now'))", [RANKING_STATUS_KEY, cadence]);
    const captured = [];
    const result = await refreshMostReadRankings({ medium: 'wired', capture: async ({ medium }) => {
        captured.push(medium); return { capturedAt: firstCapture, rankings: wiredRankings() };
    } });
    assert.deepEqual(result, { updated: 1, total: 1 });
    assert.deepEqual(captured, ['wired']);
    assert.equal((await readRankingRefreshStatus(db, 'wired')).state, 'ready');
    await refreshMostReadRankings({ medium: 'wired', capture: async () => { throw new Error('WIRED unavailable'); } });
    const payload = await readPublisherRankingsPayload('wired', db);
    assert.equal(payload.rankingStatus.state, 'error');
    assert.equal(payload.rankings[0].capturedAt, firstCapture);
    assert.equal(payload.rankings[0].items.length, 2);
    assert.equal((await db.get('SELECT value FROM app_metadata WHERE key = ?', [RANKING_STATUS_KEY])).value, cadence);
});

test('all-publisher captures include WIRED with all seven existing media and preserve selection types', async () => {
    await winFutureSource(); await computerBaseSource(); await heiseIxSources(); await t3nSource(); await techCrunchSource(); await arsTechnicaSource(); await wiredSource();
    const captured = [];
    const result = await refreshMostReadRankings({ capture: async ({ medium }) => {
        captured.push(medium);
        return { capturedAt: firstCapture, rankings: { golem: rankings(), winfuture: winFutureRankings(), computerbase: computerBaseRankings(), 'heise-ix': heiseIxRankings(), t3n: t3nRankings(), techcrunch: techCrunchRankings(), arstechnica: arsRankings(), wired: wiredRankings() }[medium] };
    } });
    assert.deepEqual(captured, ['golem', 'winfuture', 'computerbase', 'heise-ix', 't3n', 'techcrunch', 'arstechnica', 'wired']);
    assert.deepEqual(result, { updated: 8, total: 8 });
    for (const medium of captured) assert.equal((await readRankingRefreshStatus(db, medium)).state, 'ready');
});

test('The Verge Top Stories keeps its editorial label and RSS associations in grouped and mixed read-only queries', async () => {
    await theVergeSource();
    await article('other-verge', 203, { url: theVergeUrl, canonicalUrl: theVergeUrl });
    const rssId = await article('actual-verge', 1801, { url: `${theVergeUrl}?utm_source=rss#comments`, canonicalUrl: theVergeUrl, title: 'Actual Verge RSS headline' });
    const snapshot = { sourceId: 1701, capturedAt: firstCapture, rankings: theVergeRankings() };
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 2, capturedAt: firstCapture });
    assert.deepEqual(await saveMostReadSnapshot(snapshot), { inserted: 0, capturedAt: firstCapture });
    const readonly = await openReadOnlyDatabase(process.env.DB_PATH);
    try {
        const payload = await readPublisherRankingsPayload('theverge', readonly);
        assert.equal(payload.configured, true);
        assert.equal(payload.rankings.length, 1);
        assert.equal(payload.rankings[0].rankingKey, 'top_news');
        assert.equal(payload.rankings[0].label, 'Top Stories');
        assert.deepEqual(payload.rankings[0].items.map(item => item.rank), [1, 4]);
        assert.equal(payload.rankings[0].items[0].articleId, rssId);
        assert.equal(payload.rankings[0].items[0].article.title, 'Actual Verge RSS headline');
        assert.equal(payload.rankings[0].items[1].articleId, null);
        const { readTopArticles } = await import('./top-articles-reader.js');
        const top = await readTopArticles(readonly, { medium: 'theverge' });
        assert.equal(top.items.length, 2);
        assert.ok(top.items.every(item => item.rankings[0].medium === 'theverge' && item.rankings[0].label === 'Top Stories'));
        const mixed = await readTopArticles(readonly);
        assert.equal(mixed.items.filter(item => item.rankings.some(group => group.medium === 'theverge')).length, 2);
        assert.equal((await readonly.get('SELECT total_changes() AS count')).count, 0);
    } finally { await readonly.close(); }
    await assert.rejects(saveMostReadSnapshot({ ...snapshot, capturedAt: nextCapture, rankings: { most_read: theVergeRankings().top_news } }), /Invalid ranking keys/);
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://theverge.com/#topStories' }).id, 'theverge');
    assert.equal(rankingMediumForSource({ websiteUrl: 'https://www.theverge.com.evil.test/' }), null);
});

test('manual Verge refresh captures only Top Stories, preserves saved results on failure and leaves the global cadence intact', async () => {
    await theVergeSource();
    const cadence = JSON.stringify({ state: 'ready', attemptedAt: firstCapture });
    await db.run("INSERT INTO app_metadata (key, value, updatedAt) VALUES (?, ?, datetime('now'))", [RANKING_STATUS_KEY, cadence]);
    const captured = [];
    const result = await refreshMostReadRankings({ medium: 'theverge', capture: async ({ medium }) => {
        captured.push(medium); return { capturedAt: firstCapture, rankings: theVergeRankings() };
    } });
    assert.deepEqual(result, { updated: 1, total: 1 });
    assert.deepEqual(captured, ['theverge']);
    assert.equal((await readRankingRefreshStatus(db, 'theverge')).state, 'ready');
    await refreshMostReadRankings({ medium: 'theverge', capture: async () => { throw new Error('Verge unavailable'); } });
    const payload = await readPublisherRankingsPayload('theverge', db);
    assert.equal(payload.rankingStatus.state, 'error');
    assert.equal(payload.rankings[0].capturedAt, firstCapture);
    assert.equal(payload.rankings[0].items.length, 2);
    assert.equal((await db.get('SELECT value FROM app_metadata WHERE key = ?', [RANKING_STATUS_KEY])).value, cadence);
});

test('all-publisher captures include The Verge alongside every existing publisher and selection type', async () => {
    await winFutureSource(); await computerBaseSource(); await heiseIxSources(); await t3nSource(); await techCrunchSource(); await arsTechnicaSource(); await wiredSource(); await theVergeSource();
    const captured = [];
    const result = await refreshMostReadRankings({ capture: async ({ medium }) => {
        captured.push(medium);
        return { capturedAt: firstCapture, rankings: { golem: rankings(), winfuture: winFutureRankings(), computerbase: computerBaseRankings(), 'heise-ix': heiseIxRankings(), t3n: t3nRankings(), techcrunch: techCrunchRankings(), arstechnica: arsRankings(), wired: wiredRankings(), theverge: theVergeRankings() }[medium] };
    } });
    assert.deepEqual(captured, ['golem', 'winfuture', 'computerbase', 'heise-ix', 't3n', 'techcrunch', 'arstechnica', 'wired', 'theverge']);
    assert.deepEqual(result, { updated: 9, total: 9 });
    for (const medium of captured) assert.equal((await readRankingRefreshStatus(db, medium)).state, 'ready');
});

test('migration constraints, source deletion and article deletion preserve ranking history safely', async () => {
    const id = await article('one');
    await save();
    await assert.rejects(db.run(`INSERT INTO most_read (sourceId, canonicalUrl, rank, rankingKey, capturedAt)
        VALUES (101, ?, 0, 'most_read', ?)`, [url('invalid'), nextCapture]));
    await assert.rejects(db.run(`INSERT INTO most_read (sourceId, canonicalUrl, rank, rankingKey, capturedAt)
        VALUES (101, ?, 1, 'unknown', ?)`, [url('invalid'), nextCapture]));
    await db.run('DELETE FROM articles WHERE id = ?', [id]);
    assert.equal((await db.get("SELECT articleId FROM most_read WHERE rankingKey = 'most_read' AND rank = 1")).articleId, null);
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 3);
    await db.run('DELETE FROM sources WHERE id = 101');
    assert.equal((await db.get('SELECT COUNT(*) AS count FROM most_read')).count, 0);
    assert.deepEqual(await db.all('PRAGMA foreign_key_check'), []);
});

test.after(async () => { await db.closeDatabase(); await rm(directory, { recursive: true, force: true }); });
