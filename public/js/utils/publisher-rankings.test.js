import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import {
    publisherRankingsFingerprint,
    normalizePublisherRankings,
    renderPublisherRankings,
    normalizeTopArticles,
    renderTopArticles,
} from '../components/publisher-rankings.js';

const markup = await readFile(new URL('../../index.html', import.meta.url), 'utf8');

const snapshot = () => [
    {
        sourceId: 1,
        sourceName: 'Golem',
        rankingKey: 'most_read',
        capturedAt: '2026-10-31T20:00:00Z',
        items: [
            {
                id: 901,
                articleId: 7,
                rank: 1,
                canonicalUrl: 'https://www.golem.de/news/article.html#comments',
                title: 'Article',
                article: {
                    id: 7,
                    feedId: 201,
                    url: 'https://www.golem.de/news/article.html',
                    title: 'RSS article',
                    teaser: 'RSS summary',
                    content: 'Stored article',
                    publishedAt: '2026-10-31T19:00:00Z',
                    sourceName: 'Golem RSS',
                    saved: true,
                    topics: [{ slug: 'tech', label: 'Tech' }],
                },
            },
        ],
    },
];

test('publisher rankings use RSS article IDs for the viewer and clean HTTP links', () => {
    const input = snapshot();
    const [group] = normalizePublisherRankings(input);
    assert.equal(group.label, 'Most read');
    assert.equal(group.capturedAt, '2026-10-31T20:00:00.000Z');
    assert.equal(group.items[0].id, 901);
    assert.equal(group.items[0].articleId, 7, 'Snapshot row IDs must never be used as article IDs');
    assert.equal(group.items[0].article.id, 7);
    assert.equal(group.items[0].canonicalUrl, 'https://www.golem.de/news/article.html');
    assert.equal(group.items[0].article.url, group.items[0].canonicalUrl);
    assert.match(input[0].items[0].canonicalUrl, /#comments/, 'Normalization must not mutate the stored payload');
});

test('functional query parameters survive ranking links and viewer article URLs', () => {
    const input = snapshot();
    input[0].items[0].canonicalUrl = 'https://www.golem.de/news/functional?id=7#comments';
    input[0].items[0].article.url = 'https://www.golem.de/news/functional?id=7#article';
    const [group] = normalizePublisherRankings(input);
    assert.equal(group.items[0].canonicalUrl, 'https://www.golem.de/news/functional?id=7');
    assert.equal(group.items[0].article.url, 'https://www.golem.de/news/functional?id=7');
});

test('rankings preserve publisher positions and keep unresolved or mismatched articles external', () => {
    const input = snapshot();
    input[0].rankingKey = 'most_commented';
    input[0].items.push({
        id: 902,
        rank: 3,
        canonicalUrl: 'https://www.golem.de/news/third.html',
        title: 'Third',
        articleId: null,
        article: null,
    });
    input[0].items.reverse();
    const [group] = normalizePublisherRankings(input);
    assert.equal(group.label, 'Most commented');
    assert.deepEqual(
        group.items.map(item => item.rank),
        [1, 3]
    );
    assert.equal(group.items[1].article, null);
    input[0].items[1].article.id = 8;
    assert.equal(
        normalizePublisherRankings(input)[0].items[0].article,
        null,
        'Do not open a different article after stale reassociation'
    );
});

test('unsafe links, invalid ranks, unsupported groups and empty groups produce no article items', () => {
    for (const canonicalUrl of [
        'javascript:alert(1)',
        'data:text/html,test',
        'file:///tmp/article',
        'https://user:secret@golem.de/story',
        'invalid',
    ]) {
        const input = snapshot();
        input[0].items[0].canonicalUrl = canonicalUrl;
        assert.deepEqual(normalizePublisherRankings(input), []);
    }
    for (const rank of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        const input = snapshot();
        input[0].items[0].rank = rank;
        assert.deepEqual(normalizePublisherRankings(input), []);
    }
    assert.deepEqual(normalizePublisherRankings([{ ...snapshot()[0], rankingKey: 'other' }]), []);
    assert.deepEqual(normalizePublisherRankings([{ ...snapshot()[0], items: [] }]), []);
    assert.deepEqual(normalizePublisherRankings(null), []);
});

test('Most read has its own main menu, publisher selector and viewer outside Digest', async () => {
    const html = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
    const { document } = parseHTML(html);
    const container = document.querySelector('#view-rankings #publisher-rankings');
    assert.ok(container);
    assert.equal(container.hasAttribute('hidden'), false);
    assert.equal(document.querySelector('#view-digest #publisher-rankings'), null);
    assert.equal(document.querySelectorAll('.nav-link[data-view="rankings"]').length, 1);
    assert.deepEqual(
        [...document.querySelectorAll('#rankings-medium option')].map(option => [option.value, option.textContent]),
        [
            ['all', 'All media'],
            ['golem', 'Golem'],
            ['winfuture', 'WinFuture'],
            ['computerbase', 'ComputerBase'],
            ['heise-ix', 'heise iX'],
            ['t3n', 't3n'],
            ['techcrunch', 'TechCrunch'],
            ['arstechnica', 'Ars Technica'],
            ['wired', 'WIRED'],
            ['theverge', 'The Verge'],
        ]
    );
    assert.equal(document.querySelector('#rankings-medium').hasAttribute('data-oj-select-dropdown'), true);
    assert.ok(document.querySelector('#view-rankings #rankings-refresh'));
    assert.ok(document.querySelector('#view-rankings #rankings-article-viewer-frame'));
    assert.equal(container.querySelector('.publisher-rankings-note'), null);
    assert.match(document.querySelector('#rankings-refresh').title, /Refresh all media/);
    assert.ok(document.querySelector('#rankings-load-more[hidden]'));
    assert.equal(document.querySelector('[id^="rankings-access-"]'), null);
    assert.equal(container.querySelector('h2'), null);
    assert.match(container.querySelector('[role="status"]').textContent, /Loading/);
    assert.equal(container.querySelectorAll('li').length, 0);
});

test('rankings show one compact empty or error state without repeated introductory prose', () => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML('<html><body><section id="rankings" hidden></section></body></html>');
    globalThis.document = document;
    try {
        const container = document.querySelector('#rankings');
        const cases = [
            [[], undefined, /No rankings yet/],
            [[], { state: 'loading' }, /Loading/],
            [[], { state: 'refreshing' }, /Refreshing/],
            [[{ ...snapshot()[0], items: [] }], { state: 'ready' }, /No articles available/],
            [
                [],
                { state: 'error', message: 'chrome --no-sandbox\nError: failed at browser.js:12' },
                /Could not load rankings/,
            ],
            [
                [],
                { state: 'error', errorCode: 'GOLEM_CONSENT_REQUIRED' },
                /Consent could not be completed.*Retry refresh/,
            ],
        ];
        for (const [rankings, status, message] of cases) {
            renderPublisherRankings(container, rankings, new Map(), { status });
            assert.equal(container.hidden, false);
            assert.equal(container.querySelector('h2'), null);
            assert.match(container.querySelector('[role="status"]').textContent, message);
            assert.equal(container.querySelectorAll('li').length, 0, 'Status displays must never invent articles');
            assert.doesNotMatch(container.textContent, /--no-sandbox|browser\.js|Error:/);
        }
        renderPublisherRankings(container, [], new Map(), { configured: false, publisherName: 'WinFuture' });
        assert.match(container.textContent, /Add a WinFuture RSS feed/);
        assert.doesNotMatch(container.textContent, /Golem/);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('refreshing or failed rankings keep the actual captured snapshot and its viewer article IDs', () => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    try {
        const container = document.querySelector('#publisher-rankings');
        const articles = new Map();
        for (const state of ['refreshing', 'error']) {
            renderPublisherRankings(container, snapshot(), articles, { status: { state } });
            assert.equal(container.hidden, false);
            assert.equal(container.querySelector('[role="status"]').hidden, true);
            assert.equal(container.querySelectorAll('li').length, 1);
            assert.equal(container.querySelector('.feed-card').dataset.articleId, '7');
            assert.equal(container.querySelector('time').dateTime, '2026-10-31T20:00:00.000Z');
            assert.equal(articles.get(7).id, 7);
        }
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('rankings reuse Feed cards with actual RSS details and a title-only unmatched fallback', () => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    try {
        const input = snapshot();
        input[0].items.push({
            id: 902,
            articleId: null,
            rank: 3,
            canonicalUrl: 'https://www.golem.de/news/unmatched.html',
            title: 'Actual publisher title',
            article: null,
        });
        const container = document.querySelector('#publisher-rankings');
        renderPublisherRankings(container, input, new Map(), { status: { state: 'ready' } });
        const cards = container.querySelectorAll('.feed-card');
        assert.equal(cards.length, 2);
        assert.deepEqual(
            [...container.querySelectorAll('.publisher-ranking-rank')].map(rank => rank.textContent),
            ['#1', '#3']
        );
        assert.equal(container.querySelector('.publisher-ranking-title').textContent, 'Most read');
        assert.equal(cards[0].querySelector('.article-title-button').textContent, 'RSS article');
        assert.equal(cards[0].querySelector('.teaser').textContent, 'RSS summary');
        assert.equal(cards[0].querySelector('.article-save-btn').classList.contains('is-saved'), true);
        assert.equal(cards[0].querySelector('.meta-source').dataset.feedId, '201');
        assert.equal(cards[0].querySelector('[data-action="filter-topic"]').dataset.topicSlug, 'tech');
        assert.equal(cards[1].hasAttribute('data-article-id'), false);
        assert.equal(cards[1].querySelector('.article-title-button').textContent, 'Actual publisher title');
        assert.equal(cards[1].querySelector('.teaser').textContent, '');
        assert.equal(cards[1].querySelector('.teaser').hidden, true);
        assert.equal(cards[1].querySelector('.article-save-btn').disabled, true);
        assert.equal(cards[1].querySelector('.article-dismiss-btn').disabled, true);
        assert.equal(cards[1].querySelector('.btn-open-external').disabled, false);
        assert.equal(container.querySelector('.publisher-rankings-note'), null);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('ranking changes update the standalone view fingerprint', () => {
    const base = snapshot();
    const fingerprint = publisherRankingsFingerprint(base);
    assert.equal(fingerprint, publisherRankingsFingerprint(structuredClone(base)));
    for (const change of [
        groups => {
            groups[0].sourceId = 2;
        },
        groups => {
            groups[0].sourceName = 'New source name';
        },
        groups => {
            groups[0].rankingKey = 'most_commented';
        },
        groups => {
            groups[0].label = 'Top Headlines';
        },
        groups => {
            groups[0].capturedAt = '2026-10-31T20:05:00Z';
        },
        groups => {
            groups[0].items[0].id = 903;
        },
        groups => {
            groups[0].items[0].rank = 2;
        },
        groups => {
            groups[0].items[0].title = 'New title';
        },
        groups => {
            groups[0].items[0].canonicalUrl = 'https://www.golem.de/news/new.html';
        },
        groups => {
            groups[0].items[0].articleId = 8;
        },
        groups => {
            groups[0].items[0].article.content = 'Updated article';
        },
    ]) {
        const changed = structuredClone(base);
        change(changed);
        assert.notEqual(fingerprint, publisherRankingsFingerprint(changed));
    }
});

test('ComputerBase renders only its available most-read group with the matched RSS Feed card', () => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    try {
        const rankings = snapshot();
        Object.assign(rankings[0], { sourceId: 3, sourceName: 'ComputerBase' });
        Object.assign(rankings[0].items[0], {
            canonicalUrl: 'https://www.computerbase.de/news/pc-systeme/computerbase-fixture.12345/',
            article: {
                ...rankings[0].items[0].article,
                sourceName: 'ComputerBase RSS',
                title: 'ComputerBase RSS headline',
                teaser: 'ComputerBase RSS teaser.',
                url: 'https://www.computerbase.de/news/pc-systeme/computerbase-fixture.12345/',
            },
        });
        const container = document.querySelector('#publisher-rankings');
        const articles = new Map();
        renderPublisherRankings(container, rankings, articles, {
            status: { state: 'ready' },
            publisherName: 'ComputerBase',
        });
        assert.equal(container.querySelectorAll('.publisher-ranking-panel').length, 1);
        assert.equal(container.querySelector('.publisher-ranking-title').textContent, 'Most read');
        assert.equal(container.querySelector('[data-ranking-key="most_commented"]'), null);
        assert.equal(
            container.querySelector('.feed-card .article-title-button').textContent,
            'ComputerBase RSS headline'
        );
        assert.equal(container.querySelector('.feed-card .teaser').textContent, 'ComputerBase RSS teaser.');
        assert.equal(articles.get(7).sourceName, 'ComputerBase RSS');
        assert.doesNotMatch(container.textContent, /Most commented|Golem|WinFuture/);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('heise iX editorial Top-News keeps its distinct label and matched RSS Feed card', () => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    try {
        const rankings = snapshot();
        Object.assign(rankings[0], { sourceId: 5, sourceName: 'heise iX', rankingKey: 'top_news' });
        Object.assign(rankings[0].items[0], {
            canonicalUrl: 'https://www.heise.de/ix/news/heise-ix-fixture-12345.html',
            article: {
                ...rankings[0].items[0].article,
                sourceName: 'heise iX RSS',
                title: 'heise iX RSS headline',
                teaser: 'heise iX RSS teaser.',
                url: 'https://www.heise.de/ix/news/heise-ix-fixture-12345.html',
            },
        });
        const container = document.querySelector('#publisher-rankings');
        const articles = new Map();
        renderPublisherRankings(container, rankings, articles, {
            status: { state: 'ready' },
            publisherName: 'heise iX',
        });
        assert.equal(container.querySelectorAll('.publisher-ranking-panel').length, 1);
        assert.equal(container.querySelector('.publisher-ranking-title').textContent, 'Top-News');
        assert.equal(container.querySelector('[data-ranking-key="top_news"]')?.tagName, 'SECTION');
        assert.equal(
            container.querySelector('[data-ranking-key="most_read"], [data-ranking-key="most_commented"]'),
            null
        );
        assert.equal(container.querySelector('.feed-card .article-title-button').textContent, 'heise iX RSS headline');
        assert.equal(container.querySelector('.feed-card .teaser').textContent, 'heise iX RSS teaser.');
        assert.equal(articles.get(7).sourceName, 'heise iX RSS');
        assert.doesNotMatch(container.textContent, /Most read|Most commented|Golem|WinFuture/);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('t3n renders only its most-read selection with matched RSS metadata and Feed actions', () => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    try {
        const rankings = snapshot();
        Object.assign(rankings[0], { sourceId: 6, sourceName: 't3n' });
        Object.assign(rankings[0].items[0], {
            canonicalUrl: 'https://t3n.de/news/t3n-fixture-1234567/',
            article: {
                ...rankings[0].items[0].article,
                sourceName: 't3n RSS',
                title: 't3n RSS headline',
                teaser: 't3n RSS teaser.',
                url: 'https://t3n.de/news/t3n-fixture-1234567/',
            },
        });
        const container = document.querySelector('#publisher-rankings');
        const articles = new Map();
        renderPublisherRankings(container, rankings, articles, { status: { state: 'ready' }, publisherName: 't3n' });
        assert.equal(container.querySelectorAll('.publisher-ranking-panel').length, 1);
        assert.equal(container.querySelector('.publisher-ranking-title').textContent, 'Most read');
        assert.equal(
            container.querySelector('[data-ranking-key="most_commented"], [data-ranking-key="top_news"]'),
            null
        );
        assert.equal(container.querySelector('.feed-card .article-title-button').textContent, 't3n RSS headline');
        assert.equal(container.querySelector('.feed-card .teaser').textContent, 't3n RSS teaser.');
        assert.equal(container.querySelector('.feed-card .article-save-btn').disabled, false);
        assert.equal(container.querySelector('.feed-card .article-dismiss-btn').disabled, false);
        assert.equal(articles.get(7).sourceName, 't3n RSS');
        assert.doesNotMatch(container.textContent, /Most commented|Top-News|Golem|WinFuture|ComputerBase|heise iX/);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('publisher labels are bounded strings with safe defaults for existing ranking kinds', () => {
    const group = { ...snapshot()[0], rankingKey: 'top_news', label: ' Top\nHeadlines\t' };
    assert.equal(normalizePublisherRankings([group])[0].label, 'Top Headlines');
    assert.equal(normalizePublisherRankings([{ ...group, label: 'x'.repeat(100) }])[0].label, 'x'.repeat(80));
    for (const label of ['', ' \n ', null, { text: 'Other' }]) {
        assert.equal(normalizePublisherRankings([{ ...group, label }])[0].label, 'Top-News');
    }
    const mostRead = { ...group, rankingKey: 'most_read', label: ' Most\nPopular\t' };
    assert.equal(normalizePublisherRankings([mostRead])[0].label, 'Most Popular');
    assert.equal(normalizePublisherRankings([{ ...mostRead, label: 'x'.repeat(100) }])[0].label, 'x'.repeat(80));
    for (const label of ['', ' \n ', null, { text: 'Other' }]) {
        assert.equal(normalizePublisherRankings([{ ...mostRead, label }])[0].label, 'Most read');
    }
    assert.equal(normalizePublisherRankings([{ ...group, rankingKey: 'most_commented' }])[0].label, 'Most commented');
});

test('TechCrunch renders Top Headlines with its matched RSS Feed card and plain text label', () => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    try {
        const rankings = snapshot();
        Object.assign(rankings[0], {
            sourceId: 7,
            sourceName: 'TechCrunch',
            rankingKey: 'top_news',
            label: 'Top Headlines',
        });
        Object.assign(rankings[0].items[0], {
            canonicalUrl: 'https://techcrunch.com/2026/11/01/techcrunch-fixture/',
            article: {
                ...rankings[0].items[0].article,
                sourceName: 'TechCrunch RSS',
                title: 'TechCrunch RSS headline',
                teaser: 'TechCrunch RSS teaser.',
                url: 'https://techcrunch.com/2026/11/01/techcrunch-fixture/',
            },
        });
        const container = document.querySelector('#publisher-rankings');
        const articles = new Map();
        renderPublisherRankings(container, rankings, articles, {
            status: { state: 'ready' },
            publisherName: 'TechCrunch',
        });
        assert.equal(container.querySelectorAll('.publisher-ranking-panel').length, 1);
        assert.equal(container.querySelector('.publisher-ranking-title').textContent, 'Top Headlines');
        assert.equal(
            container.querySelector('[data-ranking-key="most_read"], [data-ranking-key="most_commented"]'),
            null
        );
        assert.equal(
            container.querySelector('.feed-card .article-title-button').textContent,
            'TechCrunch RSS headline'
        );
        assert.equal(container.querySelector('.feed-card .teaser').textContent, 'TechCrunch RSS teaser.');
        assert.equal(articles.get(7).sourceName, 'TechCrunch RSS');
        assert.doesNotMatch(
            container.textContent,
            /Most read|Most commented|Top-News|Golem|WinFuture|ComputerBase|heise iX|t3n/
        );
        rankings[0].label = '<img src=x onerror=alert(1)>';
        renderPublisherRankings(container, rankings, new Map(), {
            status: { state: 'ready' },
            publisherName: 'TechCrunch',
        });
        assert.equal(container.querySelector('.publisher-ranking-title').textContent, '<img src=x onerror=alert(1)>');
        assert.equal(container.querySelector('.publisher-ranking-title img'), null);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('Ars Technica renders its most-read RSS card with the original publisher position', () => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    try {
        const rankings = snapshot();
        Object.assign(rankings[0], { sourceId: 8, sourceName: 'Ars Technica' });
        Object.assign(rankings[0].items[0], {
            rank: 3,
            canonicalUrl: 'https://arstechnica.com/space/2026/10/ars-fixture/',
            article: {
                ...rankings[0].items[0].article,
                sourceName: 'Ars Technica RSS',
                title: 'Ars RSS headline',
                teaser: 'Ars stored RSS teaser.',
                url: 'https://arstechnica.com/space/2026/10/ars-fixture/',
            },
        });
        const container = document.querySelector('#publisher-rankings');
        const articles = new Map();
        renderPublisherRankings(container, rankings, articles, {
            status: { state: 'ready' },
            publisherName: 'Ars Technica',
        });
        assert.equal(container.querySelectorAll('.publisher-ranking-panel').length, 1);
        assert.equal(container.querySelector('.publisher-ranking-title').textContent, 'Most read');
        assert.equal(container.querySelector('.publisher-ranking-rank').textContent, '#3');
        assert.equal(container.querySelector('.publisher-ranking-list > li').value, 3);
        assert.equal(
            container.querySelector('[data-ranking-key="most_commented"], [data-ranking-key="top_news"]'),
            null
        );
        assert.equal(container.querySelector('.article-title-button').textContent, 'Ars RSS headline');
        assert.equal(container.querySelector('.teaser').textContent, 'Ars stored RSS teaser.');
        assert.equal(container.querySelector('.article-save-btn').disabled, false);
        assert.equal(container.querySelector('.article-dismiss-btn').disabled, false);
        assert.equal(articles.get(7).sourceName, 'Ars Technica RSS');
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('WIRED Most Popular remains visible in grouped and mixed RSS cards without parsing label HTML', () => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    try {
        const rankings = snapshot();
        Object.assign(rankings[0], { sourceId: 9, sourceName: 'WIRED', label: 'Most Popular' });
        Object.assign(rankings[0].items[0], {
            rank: 2,
            canonicalUrl: 'https://www.wired.com/story/wired-fixture/',
            article: {
                ...rankings[0].items[0].article,
                sourceName: 'WIRED RSS',
                title: 'WIRED RSS headline',
                teaser: 'WIRED stored RSS teaser.',
                url: 'https://www.wired.com/story/wired-fixture/',
            },
        });
        const container = document.querySelector('#publisher-rankings');
        renderPublisherRankings(container, rankings, new Map(), { status: { state: 'ready' }, publisherName: 'WIRED' });
        assert.equal(container.querySelector('.publisher-ranking-title').textContent, 'Most Popular');
        assert.equal(container.querySelector('.publisher-ranking-rank').textContent, '#2');
        assert.equal(container.querySelector('.article-title-button').textContent, 'WIRED RSS headline');
        assert.equal(container.querySelector('.teaser').textContent, 'WIRED stored RSS teaser.');
        const article = {
            ...rankings[0].items[0].article,
            canonicalUrl: rankings[0].items[0].canonicalUrl,
            rankings: [{ medium: 'wired', rankingKey: 'most_read', label: 'Most Popular', rank: 2 }],
        };
        renderTopArticles(container, [article], new Map(), {
            status: { state: 'ready' },
            media: [{ id: 'wired', name: 'WIRED' }],
        });
        assert.equal(container.querySelector('.publisher-ranking-provenance').textContent, 'WIRED · Most Popular #2');
        rankings[0].label = '<img src=x onerror=alert(1)>';
        renderPublisherRankings(container, rankings, new Map(), { status: { state: 'ready' }, publisherName: 'WIRED' });
        assert.equal(container.querySelector('.publisher-ranking-title').textContent, '<img src=x onerror=alert(1)>');
        assert.equal(container.querySelector('.publisher-ranking-title img'), null);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('The Verge Top Stories uses matched RSS cards in grouped and mixed views', () => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    try {
        const rankings = snapshot();
        Object.assign(rankings[0], {
            sourceId: 10,
            sourceName: 'The Verge',
            rankingKey: 'top_news',
            label: 'Top Stories',
        });
        Object.assign(rankings[0].items[0], {
            rank: 4,
            canonicalUrl: 'https://www.theverge.com/tech/123456/theverge-fixture',
            article: {
                ...rankings[0].items[0].article,
                feedId: 10,
                sourceName: 'The Verge RSS',
                title: 'The Verge RSS headline',
                teaser: 'The Verge stored RSS teaser.',
                url: 'https://www.theverge.com/tech/123456/theverge-fixture',
            },
        });
        const container = document.querySelector('#publisher-rankings');
        const articles = new Map();
        renderPublisherRankings(container, rankings, articles, {
            status: { state: 'ready' },
            publisherName: 'The Verge',
        });
        assert.equal(container.querySelectorAll('.publisher-ranking-panel').length, 1);
        assert.equal(container.querySelector('.publisher-ranking-title').textContent, 'Top Stories');
        assert.equal(container.querySelector('.publisher-ranking-rank').textContent, '#4');
        assert.equal(
            container.querySelector('[data-ranking-key="most_read"], [data-ranking-key="most_commented"]'),
            null
        );
        assert.equal(container.querySelector('.article-title-button').textContent, 'The Verge RSS headline');
        assert.equal(container.querySelector('.teaser').textContent, 'The Verge stored RSS teaser.');
        assert.equal(container.querySelector('.article-save-btn').disabled, false);
        assert.equal(container.querySelector('.article-dismiss-btn').disabled, false);
        assert.equal(articles.get(7).feedId, 10);
        const article = {
            ...rankings[0].items[0].article,
            canonicalUrl: rankings[0].items[0].canonicalUrl,
            rankings: [{ medium: 'theverge', rankingKey: 'top_news', label: 'Top Stories', rank: 4 }],
        };
        renderTopArticles(container, [article], new Map(), {
            status: { state: 'ready' },
            media: [{ id: 'theverge', name: 'The Verge' }],
        });
        assert.equal(
            container.querySelector('.publisher-ranking-provenance').textContent,
            'The Verge · Top Stories #4'
        );
        assert.doesNotMatch(container.textContent, /Most read|Most commented|Most Popular|Top-News|Top Headlines/);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('ranking status updates refresh even when captured articles remain unchanged', () => {
    const rankings = snapshot();
    const status = { state: 'refreshing', message: null, attemptedAt: '2026-11-01T07:00:00Z' };
    const fingerprint = publisherRankingsFingerprint(rankings, status);
    assert.equal(fingerprint, publisherRankingsFingerprint(rankings, { ...status }));
    for (const change of [
        { state: 'ready' },
        { state: 'error', message: 'Publisher rankings could not be refreshed.' },
        { attemptedAt: '2026-11-01T07:05:00Z' },
    ]) {
        assert.notEqual(fingerprint, publisherRankingsFingerprint(rankings, { ...status, ...change }));
    }
});

test('mixed articles deduplicate canonical URLs and preserve functional links and ranking provenance', () => {
    const article = {
        ...snapshot()[0].items[0].article,
        canonicalUrl: 'https://example.test/story?id=7#comments',
        rankings: [{ medium: 'techcrunch', rankingKey: 'top_news', label: 'Top Headlines', rank: 2 }],
    };
    const result = normalizeTopArticles([
        article,
        { ...article, id: 99, canonicalUrl: 'https://example.test/story?id=7#other' },
        { id: null, canonicalUrl: 'https://example.test/unknown', title: 'Publisher-only article' },
        { canonicalUrl: 'javascript:alert(1)' },
    ]);
    assert.equal(result.length, 2);
    assert.equal(result[0].id, 7);
    assert.equal(result[0].canonicalUrl, 'https://example.test/story?id=7');
    assert.equal(result[0].rankings[0].label, 'Top Headlines');
    assert.equal(result[1].id, null);
});

test('mixed Feed cards append without replacing unchanged rows and update saved RSS data in place', () => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    try {
        const items = Array.from({ length: 80 }, (_, index) => ({
            ...snapshot()[0].items[0].article,
            id: index + 1,
            saved: false,
            title: `RSS article ${index + 1}`,
            canonicalUrl: `https://example.test/story/${index + 1}`,
            rankings: [
                { medium: 'golem', rankingKey: 'most_read', rank: index + 1, capturedAt: '2026-11-01T00:00:00Z' },
            ],
        }));
        const container = document.querySelector('#publisher-rankings');
        const options = { status: { state: 'ready' }, media: [{ id: 'golem', name: 'Golem' }] };
        renderTopArticles(container, items.slice(0, 40), new Map(), options);
        const first = container.querySelector('.publisher-top-list > li');
        renderTopArticles(container, items, new Map(), options);
        assert.equal(container.querySelectorAll('.feed-card').length, 80);
        assert.equal(container.querySelector('.publisher-top-list > li'), first);
        assert.match(container.querySelector('.publisher-ranking-provenance').textContent, /Golem · Most read #1/);
        const articles = new Map();
        renderTopArticles(
            container,
            items.map(item => (item.id === 61 ? { ...item, saved: true } : item)),
            articles,
            options
        );
        assert.equal(container.querySelector('.publisher-top-list > li'), first);
        assert.equal(
            container.querySelector('[data-article-id="61"] .article-save-btn').classList.contains('is-saved'),
            true
        );
        assert.equal(articles.size, 80);
        assert.equal(container.querySelector('.publisher-ranking-panel'), null);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('compact mixed rankings retain table rows, ranking provenance, RSS actions and external-only articles when switching layouts', t => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    t.after(() => {
        globalThis.document = previousDocument;
    });
    const container = document.querySelector('#publisher-rankings');
    const article = snapshot()[0].items[0].article;
    const items = Array.from({ length: 80 }, (_, index) => ({
        ...article,
        id: index + 1,
        title: `Article ${index + 1}`,
        canonicalUrl: `https://example.test/article/${index + 1}`,
        rankings: [{ medium: 'wired', rankingKey: 'most_read', label: 'Most Popular', rank: index + 2 }],
    }));
    items.push({
        id: null,
        title: '<script>external</script>',
        canonicalUrl: 'https://example.test/external',
        sourceName: 'Publisher',
        rankings: [],
    });
    const options = { compact: true, status: { state: 'ready' }, media: [{ id: 'wired', name: 'WIRED' }] };
    const articles = new Map();
    renderTopArticles(container, items.slice(0, 40), articles, options);
    const first = container.querySelector('tbody > tr');
    assert.equal(container.querySelector('caption').textContent, 'Most read articles, newest first');
    assert.equal(container.querySelectorAll('th[scope="col"]').length, 4);
    assert.match(first.querySelector('.publisher-ranking-provenance').textContent, /WIRED · Most Popular #2/);
    renderTopArticles(container, items, articles, options);
    assert.equal(container.querySelector('tbody > tr'), first);
    assert.equal(container.querySelectorAll('tbody > tr').length, 81);
    assert.equal(container.querySelectorAll('table').length, 1);
    assert.equal(articles.size, 80);
    const external = container.querySelector('tbody > tr:last-child');
    assert.equal(external.querySelector('.article-title-button').textContent, '<script>external</script>');
    assert.equal(external.querySelector('script'), null);
    assert.equal(external.hasAttribute('data-article-id'), false);
    assert.equal(external.querySelector('time').textContent, '—');
    assert.equal(external.querySelector('time').hidden, false);
    assert.equal(external.querySelector('.article-save-btn').disabled, true);
    assert.equal(external.querySelector('.article-dismiss-btn').disabled, true);
    assert.equal(external.querySelector('.btn-open-external').disabled, false);
    renderTopArticles(
        container,
        items.map(item => (item.id === 61 ? { ...item, saved: false } : item)),
        articles,
        options
    );
    assert.equal(container.querySelector('tbody > tr'), first);
    assert.equal(
        container.querySelector('[data-article-id="61"] .article-save-btn').classList.contains('is-saved'),
        false
    );
    renderTopArticles(container, items, articles, { ...options, compact: false });
    assert.equal(container.querySelector('table'), null);
    assert.equal(container.querySelectorAll('.publisher-top-list > li').length, 81);
    renderTopArticles(container, items, articles, options);
    assert.equal(container.querySelectorAll('tbody > tr').length, 81);
    renderTopArticles(container, [], new Map(), { ...options, status: { state: 'loading' } });
    assert.equal(container.querySelector('.feed-table-container').hidden, true);
    assert.equal(container.querySelector('[role="status"]').textContent, 'Loading…');
});

test('compact publisher tables preserve original ranks, publisher labels, matched article actions and unknown dates', t => {
    const previousDocument = globalThis.document;
    const { document } = parseHTML(markup);
    globalThis.document = document;
    t.after(() => {
        globalThis.document = previousDocument;
    });
    const groups = snapshot();
    groups[0].rankingKey = 'top_news';
    groups[0].label = 'Top Stories';
    groups[0].items[0].rank = 4;
    groups[0].items.push({
        id: 902,
        rank: 7,
        canonicalUrl: 'https://example.test/editorial',
        title: 'Editorial selection',
    });
    const container = document.querySelector('#publisher-rankings');
    const articles = new Map();
    renderPublisherRankings(container, groups, articles, { compact: true, publisherName: 'The Verge' });
    assert.equal(container.querySelector('caption').textContent, 'The Verge · Top Stories, by publisher rank');
    assert.equal(container.querySelector('.publisher-ranking-title').textContent, 'Top Stories');
    assert.deepEqual(
        [...container.querySelectorAll('.publisher-ranking-rank')].map(rank => rank.textContent),
        ['#4', '#7']
    );
    assert.equal(container.querySelectorAll('tbody > tr').length, 2);
    assert.equal(container.querySelector('.teaser'), null);
    assert.equal(container.querySelector('[data-article-id="7"] .article-save-btn').disabled, false);
    assert.equal(articles.get(7).title, 'RSS article');
    assert.equal(container.querySelector('tbody > tr:last-child time').textContent, '—');
    renderPublisherRankings(container, groups, new Map(), { compact: false, publisherName: 'The Verge' });
    assert.equal(container.querySelector('table'), null);
    assert.deepEqual(
        [...container.querySelectorAll('ol > li')].map(row => row.value),
        [4, 7]
    );
});
