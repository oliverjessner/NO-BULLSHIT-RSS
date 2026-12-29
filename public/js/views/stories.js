import { t, locale } from '../i18n.js';
import { api } from '../api/client.js';
import { store } from '../state/store.js';
import { initOJ } from '../ui/design-system.js';
import { initSelectDropdowns } from '../ui/select-dropdown.js';
import { navigate } from '../ui/navigation.js';
import { openListModal } from '../ui/modal.js';
import { openArticle, openExternal, closeViewer } from '../services/article-viewer.js';
import { openBrowser } from '../services/desktop.js';
import { formatDate, formatTriageTime } from '../utils/format.js';
import {
    node,
    button,
    line,
    more,
    span,
    select,
    choices,
    confirm,
    primary,
    secondary,
    report,
} from '../components/story-ui.js';
import {
    editStory,
    addEntry,
    editEntry,
    chooseStory,
    mergeStories,
    exportStory,
    exportDialog,
    icons,
} from './story-forms.js';

const header = document.getElementById('stories-header');
const body = document.getElementById('stories-body');
const scroll = document.getElementById('stories-scroll');
const state = (store.stories = {
    articlesById: new Map(),
    status: 'active',
    sort: 'activity',
    topic: '',
    q: '',
    section: 'timeline',
    reverse: false,
});
let current = null,
    previous = null,
    controllerRequest,
    previewRequest,
    refreshRequest,
    cleanup = () => {},
    timer;
let depth = 0,
    lastDay = '',
    panel;
const active = () => store.ui.activeView === 'stories';
const titleOf = s => s.title || t('Untitled');
const topicName = slug => store.reference.topicsBySlug.get(slug)?.label || slug;
const isEditable = s => s.id && !s.archivedAt;
function metrics(s) {
    const row = line();
    row.classList.add('story-metrics');
    for (const [label, value] of [
        [s.articleCount === 1 ? 'Article' : 'Articles', s.articleCount],
        [s.publishers === 1 ? 'Publisher' : 'Publishers', s.publishers],
        ['Timespan', span(s.firstAt, s.lastAt)],
        [s.newCount === 1 ? 'New article' : 'New articles', s.newCount || 0],
        [s.pending === 1 ? 'Pending suggestion' : 'Pending suggestions', s.pending || 0],
    ]) {
        const part = node('span', 'oj-muted');
        part.append(node('b', '', value), ' ' + t(label));
        row.append(part);
    }
    return row;
}
function tags(s) {
    const row = line();
    for (const src of s.sources.slice(0, 5)) {
        const chip = node('span', 'story-source');
        if (src.logo) {
            const logo = node('img', 'digest-source-logo');
            logo.alt = '';
            logo.src = src.logo;
            chip.append(logo);
        }
        chip.append(src.name);
        row.append(chip);
    }
    if (s.publishers > 5) row.append('+' + (s.publishers - 5));
    for (const key of s.topics) row.append(node('span', 'oj-tag', topicName(key)));
    return row;
}

function card(s) {
    s.publishers ??= s.sources.length;
    const el = node('article', 'oj-panel story-card');
    const title = button('', () => enter(s), 'story-title');
    title.textContent = titleOf(s);
    const top = line(title);
    if (!s.id) top.append(button('Follow story', () => follow(s), secondary, 'plus'));
    if (s.mergedAt) top.append(node('span', 'oj-tag', t('Merged')));
    el.append(top);
    if (s.description) el.append(node('p', 'story-description', s.description));
    const time = [
        s.firstAt ? formatTriageTime(s.firstAt) + ' – ' + formatTriageTime(s.lastAt) : t('Publication time unknown'),
        t('Last activity') + ' ' + formatTriageTime(s.updatedAt),
    ];
    el.append(metrics(s), node('p', 'oj-muted story-caption', time.join(' · ')), tags(s));
    return el;
}

function controls() {
    const heading = line(
        node('h1', 'oj-heading-2', 'Stories'),
        button('New Story', () => editStory({}, enter), primary, 'plus')
    );
    heading.classList.add('story-heading');
    const search = node('input', 'oj-input');
    search.type = 'search';
    search.value = state.q;
    search.placeholder = t('Search stories');
    search.setAttribute('aria-label', search.placeholder);
    search.oninput = () => {
        state.q = search.value;
        controllerRequest?.abort();
        clearTimeout(timer);
        timer = setTimeout(() => load(), 200);
    };
    const topic = select(
        'topic',
        [['', t('All topics')], ...store.reference.topics.map(o => [o.slug, o.label])],
        state.topic,
        'Topics',
        v => {
            state.topic = v;
            void load();
        }
    );
    const sort = select(
        'sort',
        [
            ['activity', t('Last activity')],
            ['created', t('Date created')],
            ['articles', t('Article count')],
        ],
        state.sort,
        'Sort',
        v => {
            state.sort = v;
            void load();
        }
    );
    const filters = line(search, topic, sort);
    filters.classList.add('story-filters');
    header.append(heading, filters);
}

async function write(action, data = {}) {
    const s = current;
    const result = await api.storyWrite('/' + s.id + '/' + action, data);
    if (s !== current && s.id !== current?.id) return;
    if (action === 'delete') return back();
    if (action === 'merge') state.section = 'timeline';
    current = result;
    if (active())
        await rebuild(
            action === 'merge' ? 0 : scroll.scrollTop,
            action === 'merge' ? 1 : Math.max(1, Math.ceil(depth / 50))
        );
}

function manage(s) {
    const edit = isEditable(s);
    choices('More actions', [
        edit && ['Edit story', () => editStory(s, updated), 'pen'],
        edit && ['Merge stories', () => mergeStories(s, write), 'layer-group'],
        ['Copy all sources', () => exportStory(s, 'sources'), 'copy'],
        ['Copy all URLs', () => exportStory(s, 'urls'), 'link'],
        edit && ['Archive story', () => write('archive'), 'box-archive'],
        s.archivedAt && !s.mergedAt && ['Restore story', () => write('restore'), 'rotate-left'],
        [
            'Delete story',
            async () => {
                if (
                    await confirm(
                        'Delete story',
                        t('Delete this story and its personal entries? Articles stay in your library.')
                    )
                )
                    await write('delete');
            },
            'trash',
        ],
    ]);
}

function detailHeader(s) {
    const row = line(
        button('Back', back, undefined, 'arrow-left'),
        node(
            'span',
            'oj-tag',
            t(s.mergedAt ? 'Merged' : s.archivedAt ? 'Archived' : s.id || s.storyId ? 'Following' : 'Preview')
        )
    );
    row.classList.add('story-detail-actions');
    if (!s.id) row.append(button(s.storyId ? 'Following' : 'Follow story', () => follow(s), primary, 'plus'));
    if (isEditable(s)) row.append(button('Add entry', () => addEntry(write), primary, 'plus'));
    if (s.id)
        row.append(
            button('Export', () => exportDialog(s), 'oj-button oj-button-secondary', 'download'),
            more(() => manage(s))
        );
    const h = node('h1', 'oj-heading-2', titleOf(s));
    if (isEditable(s)) {
        const edit = button('', () => editStory(s, updated), 'oj-icon-button', 'pen');
        edit.title = t('Edit story');
        edit.setAttribute('aria-label', edit.title);
        h.append(' ', edit);
    }
    header.append(row, h);
    if (s.description) header.append(node('p', 'story-text', s.description));
    header.append(metrics(s));
}

function actions(s) {
    const row = line();
    if (state.section === 'timeline' || state.section === 'articles') {
        const sort = button(
            state.reverse ? 'Newest first' : 'Oldest first',
            () => {
                state.reverse = !state.reverse;
                return load();
            },
            secondary,
            'arrow-down-wide-short'
        );
        row.append(sort);
        if (isEditable(s) && s.newCount) row.append(button('Mark all as seen', () => write('seen')));
    }
    if (state.section === 'suggestions' && isEditable(s) && s.pending) {
        row.append(
            button('Accept all', () => write('accept', { all: true }), secondary),
            button('Dismiss all', async () => {
                if (await confirm('Dismiss all', t('Dismiss every pending suggestion?')))
                    await write('dismiss', { all: true });
            })
        );
    }
    return row;
}

function createArticleTable(story) {
    const region = node('div', 'oj-table-container story-article-table');
    const table = node('table', 'oj-table oj-table-compact oj-table-hover oj-table-sticky');
    table.append(node('caption', 'oj-sr-only', t('Articles') + ' · ' + titleOf(story)));
    const headerRow = table.createTHead().insertRow();
    const columns = [
        ['Publisher', 'publisher'],
        ['Title', 'title'],
        ['Published', 'date'],
        ['Since first report', 'elapsed'],
    ];
    if (story.id) columns.push(['Status', 'status']);
    columns.push(['Actions', 'actions']);
    for (const [label, key] of columns) {
        const th = node('th', 'story-col-' + key);
        th.scope = 'col';
        if (key === 'date') th.setAttribute('aria-sort', state.reverse ? 'descending' : 'ascending');
        th.append(node('span', key === 'actions' ? 'oj-sr-only' : '', t(label)));
        headerRow.append(th);
    }
    table.createTBody();
    region.append(table);
    return region;
}

function articleTableRow(x, s, { id, publisher, open, info, tools, first, difference }) {
    const row = node('tr');
    row.dataset.articleId = id;
    const cell = (key, ...content) => {
        const td = node('td', 'story-col-' + key);
        td.append(...content);
        row.append(td);
    };
    const time = node('time', '', formatDate(x.at));
    time.dateTime = x.at;
    const elapsed = first ? t('First') : difference || '—';
    const status = s.id ? t(x.seenAt === null ? 'New' : 'Seen') : '';
    const metadata = [publisher.textContent, status].filter(Boolean).join(' · ');
    cell('publisher', publisher);
    cell('title', node('span', 'story-compact-meta oj-muted', metadata), open, info);
    if (x.publicationKnown) cell('date', time, node('span', 'story-compact-meta oj-muted', elapsed));
    else cell('date', node('span', 'story-capture oj-muted', t('First captured · publication unknown')), time);
    cell('elapsed', node('span', first ? 'oj-tag' : 'oj-mono', elapsed));
    if (s.id) cell('status', node('span', x.seenAt === null ? 'oj-tag' : 'oj-muted', status));
    cell('actions', tools);
    return row;
}

function articleRow(x, s) {
    const id = x.articleId || -x.articleKey;
    store.stories.articlesById.set(id, { ...x, id });
    const meta = state.section === 'articles' ? node('span', 'story-source') : line();
    if (x.sourceLogoDataUrl) {
        const logo = node('img', 'digest-source-logo');
        logo.alt = '';
        logo.src = x.sourceLogoDataUrl;
        meta.append(logo);
    }
    meta.append(node('strong', '', x.sourceName || t('Unknown source')));
    const first = x.at === s.firstAt && Boolean(x.publicationKnown);
    const difference = x.publicationKnown && s.firstAt && x.at > s.firstAt ? '+' + span(s.firstAt, x.at) : '';
    const open = button('', () => openArticle(id), 'story-title');
    open.textContent = titleOf(x);
    const info = node('details', 'story-info');
    info.append(node('summary', 'oj-muted', t('Details')));
    if (x.teaser) info.append(node('p', '', x.teaser));
    info.append(node('p', 'oj-muted', t('First captured') + ' ' + formatDate(x.firstSeenAt)));
    if (x.addedAt)
        info.append(
            node('p', 'oj-muted', t(x.state === 'pending' ? 'Suggested' : 'Added') + ' ' + formatDate(x.addedAt))
        );
    const tools = line(
        more(() =>
            choices('More actions', [
                x.url && ['Open externally', () => openExternal(id), 'arrow-up-right-from-square'],
                x.articleId && ['Add to list', () => openListModal(x.articleId), 'bookmark'],
                x.articleId && ['Add to story', () => addToStory(x.articleId, x.title), 'timeline'],
                isEditable(s) &&
                    x.state === 'included' && [
                        'Remove article',
                        async () => {
                            if (
                                await confirm(
                                    'Remove article',
                                    t('Remove from this story? The article stays in your library.')
                                )
                            )
                                await write('remove', { articleId: x.articleKey });
                        },
                        'trash',
                    ],
            ])
        )
    );
    if (state.section === 'articles') {
        return articleTableRow(x, s, { id, publisher: meta, open, info, tools, first, difference });
    }
    const wrapper = node('article', 'story-entry');
    wrapper.dataset.articleId = id;
    const when = !x.publicationKnown
        ? 'First captured · publication unknown'
        : first
          ? 'Earliest known publication'
          : 'Published';
    meta.append(node('span', first ? 'oj-tag' : 'oj-muted', t(when)), difference);
    if (x.seenAt === null && x.state === 'included') meta.append(node('span', 'oj-tag', t('New')));
    const main = node('div', 'story-content');
    main.append(meta, open, info);
    if (x.state === 'pending') {
        main.append(
            node(
                'p',
                'oj-muted',
                x.reasons
                    .map(reason =>
                        reason.startsWith('keyword: ') ? t('Matching keywords') + ' · ' + reason.slice(9) : t(reason)
                    )
                    .join(' · ')
            )
        );
        if (isEditable(s))
            main.append(
                line(
                    ...['accept', 'dismiss'].map(a => button(a, () => write(a, { articleId: x.articleKey }), secondary))
                )
            );
    }
    wrapper.append(main, tools);
    return wrapper;
}

function entryRow(x, s) {
    const row = node('article', 'story-entry');
    const content = node('div', 'story-content');
    content.append(
        line(
            node('i', 'fa-solid fa-' + icons[x.kind]),
            node('strong', '', t(x.kind)),
            node('span', 'oj-muted', t('Manual time'))
        ),
        node('h3', 'oj-heading-3', x.title),
        node(x.kind === 'quote' ? 'blockquote' : 'p', 'story-text', x.text)
    );
    if (x.url) content.append(button('Source URL', () => openBrowser(x.url), undefined, 'link'));
    if (x.addedAt) content.append(node('span', 'oj-muted story-caption', t('Added') + ' ' + formatDate(x.addedAt)));
    row.append(content);
    if (isEditable(s))
        row.append(
            more(() =>
                choices('More actions', [
                    ['Edit entry', () => editEntry(x, write), 'pen'],
                    [
                        'Delete entry',
                        async () => {
                            if (await confirm('Delete entry', x.title)) await write('delete-entry', { entryId: x.id });
                        },
                        'trash',
                    ],
                ])
            )
        );
    return row;
}

function appendRows(target, rows) {
    const fragment = document.createDocumentFragment();
    if (current && state.section === 'articles') {
        if (!rows.length) return;
        if (!depth) target.append(createArticleTable(current));
        for (const x of rows) fragment.append(articleRow(x, current));
        target.querySelector('tbody').append(fragment);
        return;
    }
    const date = new Intl.DateTimeFormat(locale(), { dateStyle: 'long' });
    const time = new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    for (const x of rows) {
        if (!current) {
            fragment.append(card(x));
            continue;
        }
        const d = new Date(x.at);
        const day = date.format(d);
        if (lastDay !== day) fragment.append(node('h2', 'story-day oj-heading-3', day));
        lastDay = day;
        const row = node('div', 'story-moment');
        const clock = node('time', 'oj-mono', time.format(d));
        clock.dateTime = x.at;
        row.append(clock, x.kind === 'article' ? articleRow(x, current) : entryRow(x, current));
        fragment.append(row);
    }
    target.append(fragment);
}

function settings(s) {
    const details = node('div', 'story-settings');
    for (const [label, value] of [
        ['Matching mode', t(s.mode)],
        ['Keywords', s.keywords.join(', ')],
        ['Topics', s.topics.map(topicName).join(', ')],
        [
            'RSS feeds',
            s.feedIds.map(id => store.reference.feedsById.get(id)?.name || '#' + id).join(', ') || t('All sources'),
        ],
        ['Date created', formatDate(s.createdAt)],
    ]) {
        details.append(line(node('strong', '', t(label)), node('span', 'oj-muted', value || '—')));
    }
    details.append(
        line(
            isEditable(s) && button('Edit story', () => editStory(s, updated), secondary),
            isEditable(s) && button('Merge stories', () => mergeStories(s, write), secondary),
            button('More actions', () => manage(s), secondary)
        )
    );
    return details;
}

function empty() {
    return t(
        current
            ? state.section === 'suggestions'
                ? 'No suggestions waiting for review.'
                : state.section === 'articles'
                  ? 'No articles in this story yet.'
                  : 'Add an article, note, event or quote to begin.'
            : state.q || state.topic
              ? 'No stories match these filters.'
              : state.status === 'archived'
                ? 'Archived stories will appear here.'
                : state.status === 'suggested'
                  ? 'No new groups of related articles yet.'
                  : 'Create a story or follow a group in Digest.'
    );
}
async function load(append = false, top = 0, pages = 1) {
    controllerRequest?.abort();
    const req = (controllerRequest = new AbortController());
    const { signal } = req;
    const target = panel;
    if (!target || !active()) return;
    if (!append) {
        depth = 0;
        lastDay = '';
        store.stories.articlesById.clear();
        target.replaceChildren();
        if (current) target.append(actions(current));
    }
    if (current && state.section === 'settings') {
        target.append(settings(current));
        return;
    }
    const loading = node('p', 'oj-status', t('Loading…'));
    target.append(loading);
    try {
        let moreRows = false;
        for (let i = 0; i < pages; i++) {
            const params = { offset: depth, limit: 50 };
            let result;
            if (!current) {
                const { status, topic, q, sort } = state;
                result = await api.stories(
                    status === 'suggested' ? '/suggested' : '',
                    { status, topic, q, sort, ...params },
                    signal
                );
            } else if (current.id) {
                result = await api.stories(
                    '/' + current.id + '/' + state.section,
                    { ...params, reverse: state.reverse, personal: state.section === 'timeline' },
                    signal
                );
            } else {
                const items = current.items;
                result = {
                    items: (state.reverse ? [...items].reverse() : items).slice(depth, depth + 50),
                    hasMore: items.length > depth + 50,
                };
            }
            if (signal.aborted) return;
            target.querySelector('.story-more')?.remove();
            appendRows(target, result.items);
            depth += result.items.length;
            moreRows = result.hasMore;
            if (!moreRows) break;
        }
        if (!depth) target.append(node('p', 'state oj-status', empty()));
        if (moreRows) target.append(button('Load more', () => load(true), 'story-more ' + secondary));
        loading.remove();
        if (!append) scroll.scrollTop = top;
    } catch (error) {
        report(error);
    } finally {
        loading.remove();
    }
}

async function rebuild(top = 0, pages = 1) {
    if (!active()) return;
    cleanup();
    header.replaceChildren();
    body.replaceChildren();
    if (current) detailHeader(current);
    else controls();
    const tabs = node('div', 'oj-tabs');
    tabs.dataset.ojTabs = '';
    const list = node('div', 'oj-tab-list');
    list.role = 'tablist';
    list.setAttribute('aria-label', 'Stories');
    tabs.append(list);
    body.append(tabs);
    const options = current
        ? current.id
            ? ['timeline', 'articles', 'suggestions', 'settings']
            : ['timeline', 'articles']
        : ['active', 'suggested', 'archived'];
    const key = current ? 'section' : 'status';
    for (const option of options) {
        const selected = state[key] === option;
        const tab = button(
            option === 'suggested' ? 'Suggested' : option[0].toUpperCase() + option.slice(1),
            null,
            'oj-tab' + (selected ? ' is-active' : '')
        );
        tab.role = 'tab';
        tab.id = 'story-tab-' + option;
        tab.dataset.section = option;
        tab.setAttribute('aria-selected', String(selected));
        tab.setAttribute('aria-controls', 'story-panel-' + option);
        const content = node('section', 'oj-tab-panel story-panel');
        content.role = 'tabpanel';
        content.id = 'story-panel-' + option;
        content.setAttribute('aria-labelledby', tab.id);
        content.hidden = !selected;
        list.append(tab);
        tabs.append(content);
        if (selected) panel = content;
    }
    tabs.addEventListener('oj:change', event => {
        const option = event.detail?.tab?.dataset.section;
        if (!option || state[key] === option) return;
        state[key] = option;
        panel.replaceChildren();
        panel = document.getElementById('story-panel-' + option);
        closeViewer();
        void load();
    });
    const restore = initSelectDropdowns(header),
        drop = initOJ(header),
        dispose = initOJ(body);
    cleanup = () => {
        dispose();
        drop();
        restore();
    };
    await load(false, top, pages);
}

async function updated(s) {
    current = s;
    await rebuild();
}
function remember() {
    const from = store.ui.activeView;
    previous = {
        from,
        top: (from === 'digest' ? document.querySelector('.digest-scroll') : scroll).scrollTop,
        pages: Math.ceil(depth / 50) || 1,
        focus: document.activeElement,
        article: document.activeElement?.closest('.digest-cluster')?.dataset.articleIds,
    };
}
async function enter(s) {
    previewRequest?.abort();
    refreshRequest?.abort();
    const from = store.ui.activeView;
    if (!current || !active()) remember();
    closeViewer();
    clearTimeout(timer);
    state.reverse = false;
    state.section = 'timeline';
    if (!s.id) {
        const { signal } = (previewRequest = new AbortController());
        const rows = await api.storyWrite('/preview', { articleIds: s.articleIds }, signal);
        if (signal.aborted || store.ui.activeView !== from) return;
        rows.sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id);
        const known = rows.filter(x => x.publicationKnown);
        s = {
            ...s,
            items: rows,
            firstAt: known[0]?.at,
            lastAt: known.at(-1)?.at,
            articleCount: rows.length,
            publishers: new Set(rows.map(x => x.sourceId)).size,
        };
    }
    current = s;
    if (!active()) await navigate('stories');
    else await rebuild();
    header.querySelector('button')?.focus({ preventScroll: true });
}

async function follow(s) {
    const result = s.storyId
        ? await api.stories('/' + s.storyId)
        : await api.storyWrite('', { title: s.title, articleIds: s.articleIds, follow: true });
    await enter(result);
}
async function back() {
    previewRequest?.abort();
    refreshRequest?.abort();
    const before = previous;
    closeViewer();
    current = null;
    previous = null;
    if (before?.from && before.from !== 'stories') {
        await navigate(before.from);
        if (before.from === 'digest') {
            const { restoreDigest } = await import('./digest.js');
            restoreDigest(before);
        } else before.focus?.focus({ preventScroll: true });
        return;
    }
    await rebuild(before?.top || 0, before?.pages || 1);
    const titles = [...body.querySelectorAll('.story-title')];
    (
        titles.find(b => b.textContent === before?.focus?.textContent) ||
        titles[0] ||
        header.querySelector('button')
    )?.focus({ preventScroll: true });
    if (before) scroll.scrollTop = before.top;
}

export async function digestAction(group, action) {
    const s = { title: group.clusterTitle, articleIds: group.items.map(x => x.id), storyId: group.storyId };
    try {
        if (action === 'more')
            choices('More actions', [
                ['Add to list', () => openListModal(s.articleIds), 'bookmark'],
                ['Open externally', () => openExternal(s.articleIds[0]), 'arrow-up-right-from-square'],
            ]);
        else if (action === 'follow') await follow(s);
        else await enter(s);
    } catch (err) {
        report(err);
    }
}
export async function addToStory(id, title) {
    if (!(id > 0)) return;
    try {
        if (!title) title = (await api.storyWrite('/preview', { articleIds: [id] }))[0].title;
        chooseStory(id, title, enter);
    } catch (err) {
        report(err);
    }
}

async function refresh() {
    if (!active()) return;
    if (current && !current.id) return;
    if (!current) return load(false, scroll.scrollTop, Math.max(1, Math.ceil(depth / 50)));
    refreshRequest?.abort();
    const { signal } = (refreshRequest = new AbortController());
    const id = current.id;
    try {
        if (id) {
            const fresh = await api.stories('/' + id, {}, signal);
            if (signal.aborted || !active() || current?.id !== id) return;
            if (
                fresh.updatedAt === current.updatedAt &&
                fresh.newCount === current.newCount &&
                fresh.pending === current.pending
            )
                return;
            current = fresh;
        }
        await rebuild(scroll.scrollTop, Math.max(1, Math.ceil(depth / 50)));
    } catch (error) {
        if (signal.aborted || !active() || current?.id !== id) return;
        if (error.status === 404) await back();
        else report(error);
    }
}
export const controller = {
    activate: () => rebuild(),
    fetched: () => {
        if (!current && state.status === 'suggested') void refresh();
    },
    deactivate() {
        previewRequest?.abort();
        refreshRequest?.abort();
        controllerRequest?.abort();
        clearTimeout(timer);
        store.stories.articlesById.clear();
        current = null;
        previous = null;
        cleanup();
        cleanup = () => {};
    },
    refresh,
    translate: () => {
        if (active()) void rebuild(scroll.scrollTop);
    },
};
document.addEventListener('keydown', event => {
    if (
        active() &&
        event.key === 'Escape' &&
        !document.querySelector('dialog[open],[aria-expanded="true"][data-oj-dropdown-trigger]')
    )
        closeViewer();
});
