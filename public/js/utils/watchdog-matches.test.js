import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { renderWatchdogMatches } from '../components/watchdog-matches.js';

const html = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
function fixture(t) {
    const previous = globalThis.document;
    const { document } = parseHTML(html);
    globalThis.document = document;
    t.after(() => {
        globalThis.document = previous;
    });
    return document.querySelector('#watchdog-matches');
}
const match = (id, values = {}) => ({
    id,
    articleId: id + 100,
    title: `Article ${id}`,
    watchdogName: 'Research',
    feedName: 'Publisher',
    matchedAt: '2026-12-07 10:00:00',
    teaser: 'Stored summary',
    historical: true,
    readAt: null,
    archivedAt: null,
    ...values,
});

test('Watchdog table keeps match IDs, safe titles, metadata and state-specific actions', t => {
    const container = fixture(t);
    const title = '<img src=x onerror=alert(1)> & research';
    renderWatchdogMatches(
        container,
        [match(7, { title }), match(8, { readAt: '2026-12-07', archivedAt: '2026-12-07' })],
        { compact: true }
    );
    assert.equal(container.querySelector('caption').textContent, 'Watchdog matches, newest match first');
    assert.equal(container.querySelector('.feed-table-published').textContent, 'Matched');
    assert.equal(container.querySelectorAll('th[scope="col"]').length, 4);
    const row = container.querySelector('tbody > tr');
    assert.equal(row.dataset.matchId, '7');
    assert.equal(row.querySelector('.watchdog-match-title').textContent, title);
    assert.equal(row.querySelector('img'), null);
    assert.equal(row.querySelector('time').getAttribute('datetime'), '2026-12-07T10:00:00Z');
    assert.equal(row.classList.contains('is-unread'), true);
    assert.match(row.querySelector('.watchdog-match-meta').textContent, /ResearchHistoricalUnread/);
    assert.equal(row.querySelector('.watchdog-teaser'), null);
    for (const action of ['open', 'read', 'list', 'archive']) {
        assert.equal(
            row.querySelector(`[data-action="${action}"]`).dataset.id,
            '7',
            'Actions use match IDs, not article IDs'
        );
        assert.ok(row.querySelector(`[data-action="${action}"]`).getAttribute('aria-label').includes(title));
    }
    assert.equal(row.querySelector('[data-action="read"]').textContent, 'Mark read');
    const archived = container.querySelector('tbody > tr:last-child');
    assert.equal(archived.querySelector('[data-action="read"]').textContent, 'Mark unread');
    assert.equal(archived.querySelector('[data-action="archive"]').textContent, 'Restore');
    assert.equal(archived.classList.contains('is-unread'), false);
});

test('Watchdog layout switching retains all loaded match identities and clears empty tables', t => {
    const container = fixture(t);
    const matches = Array.from({ length: 175 }, (_, index) => match(index + 1));
    renderWatchdogMatches(container, matches, { compact: true });
    assert.equal(container.querySelectorAll('tbody > tr').length, 175);
    renderWatchdogMatches(container, matches, { compact: false });
    assert.equal(container.querySelector('table'), null);
    assert.equal(container.querySelectorAll('article.watchdog-match').length, 175);
    assert.equal(container.querySelector('.watchdog-teaser').textContent, 'Stored summary');
    renderWatchdogMatches(container, matches, { compact: true });
    assert.deepEqual(
        [...container.querySelectorAll('.watchdog-match')].map(row => Number(row.dataset.matchId)),
        matches.map(item => item.id)
    );
    renderWatchdogMatches(container, [match(1, { matchedAt: null, feedName: '' })], { compact: true });
    assert.equal(container.querySelector('time').textContent, '—');
    assert.equal(container.querySelector('.feed-table-source').textContent, 'Source');
    assert.equal(container.querySelector('td.feed-table-source').textContent, '—');
    renderWatchdogMatches(container, [], { compact: true });
    assert.equal(container.children.length, 0);
});
