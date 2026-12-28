import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { renderFeedArticles } from '../components/feed-articles.js';

const html = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
function fixture(t) {
    const previous = globalThis.document;
    const { document } = parseHTML(html);
    globalThis.document = document;
    t.after(() => {
        globalThis.document = previous;
    });
    return {
        container: document.querySelector('#articles-list'),
        options: {
            compact: true,
            cardTemplate: document.querySelector('#article-card-template'),
            rowTemplate: document.querySelector('#article-row-template'),
            tableTemplate: document.querySelector('#article-table-template'),
        },
    };
}
const article = (id, values = {}) => ({
    id,
    feedId: 7,
    title: `Article ${id}`,
    sourceName: 'Publisher',
    publishedAt: '2026-12-01T10:00:00Z',
    teaser: 'Card summary',
    ...values,
});

test('compact Feed uses semantic table rows and preserves safe metadata, filter controls and article actions', t => {
    const { container, options } = fixture(t);
    const title = '<img src=x onerror=alert(1)> & a headline';
    renderFeedArticles(
        container,
        [
            article(1, {
                title,
                bullshit: true,
                bullshitRules: ['Sponsored'],
                saved: true,
                topics: [{ slug: 'security', label: 'Security' }],
            }),
        ],
        { ...options, activeTopic: 'security' }
    );
    assert.ok(container.querySelector('table.feed-table.oj-table.oj-table-compact.oj-table-hover.oj-table-sticky'));
    assert.equal(container.querySelector('caption').textContent, 'Feed articles, newest first');
    assert.equal(container.querySelectorAll('th[scope="col"]').length, 4);
    assert.equal(container.closest('.articles-scroll[role="region"]').getAttribute('tabindex'), '0');
    assert.equal(container.querySelector('.feed-table-container').hasAttribute('tabindex'), false);
    const row = container.querySelector('tbody > tr');
    assert.equal(row.dataset.articleId, '1');
    assert.equal(row.querySelectorAll('td').length, 4);
    assert.equal(row.querySelector('.article-title-button').textContent, title);
    assert.equal(row.querySelector('.article-title-button img'), null);
    assert.equal(row.querySelector('.teaser'), null);
    assert.equal(row.querySelector('time').getAttribute('datetime'), '2026-12-01T10:00:00Z');
    assert.equal(row.querySelector('[data-action="filter-source"]').dataset.feedId, '7');
    assert.equal(row.querySelector('[data-action="filter-topic"]').getAttribute('aria-pressed'), 'true');
    assert.match(row.querySelector('.article-bullshit-chip').title, /Sponsored/);
    for (const action of ['save', 'dismiss', 'external']) {
        assert.equal(row.querySelector(`[data-action="${action}"]`).dataset.articleId, '1');
        assert.ok(row.querySelector(`[data-action="${action}"]`).getAttribute('aria-label').includes(title));
    }
    assert.ok(row.querySelector('.article-save-btn').classList.contains('is-saved'));
    assert.equal(row.querySelector('.article-save-btn').textContent, '');
});

test('appending Feed pages preserves existing table rows and switching layouts preserves all loaded articles', t => {
    const { container, options } = fixture(t);
    const articles = Array.from({ length: 100 }, (_, index) => article(index + 1));
    renderFeedArticles(container, articles.slice(0, 50), options);
    const original = container.querySelector('tbody > tr');
    renderFeedArticles(container, articles.slice(50), { ...options, append: true });
    assert.equal(container.querySelectorAll('table').length, 1);
    assert.equal(container.querySelectorAll('tbody > tr').length, 100);
    assert.equal(container.querySelector('tbody > tr'), original);
    renderFeedArticles(container, articles, { ...options, compact: false });
    assert.equal(container.querySelector('table'), null);
    assert.equal(container.querySelectorAll('article.feed-card').length, 100);
    assert.equal(container.querySelector('.teaser').textContent, 'Card summary');
    renderFeedArticles(container, articles, options);
    assert.equal(container.querySelectorAll('tbody > tr').length, 100);
    assert.equal(container.querySelector('tbody > tr:last-child').dataset.articleId, '100');
    renderFeedArticles(container, [], options);
    assert.equal(container.children.length, 0, 'Empty filters leave no stale table or headers');
});

test('compact Feed handles missing metadata and disables actions for invalid article identities', t => {
    const { container, options } = fixture(t);
    renderFeedArticles(container, [{ id: 'invalid' }], options);
    const row = container.querySelector('tbody > tr');
    assert.equal(row.querySelector('.article-title-button').textContent, 'Untitled');
    assert.equal(row.querySelector('time').textContent, '—');
    assert.equal(row.querySelector('.source-name').textContent, '—');
    assert.equal(row.querySelector('.feed-table-labels').children.length, 0);
    for (const action of ['save', 'dismiss', 'external', 'filter-source'])
        assert.ok(row.querySelector(`[data-action="${action}"]`).disabled);
});
