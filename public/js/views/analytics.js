import { language, t } from '../i18n.js';
import { api } from '../api/client.js';
import { createAnalyticsChart, disposeAnalyticsCharts } from '../components/analytics-chart.js';
import {
    analyticsElement as el,
    createAnalyticsEmpty,
    createAnalyticsMetrics,
    createAnalyticsPanel,
} from '../components/analytics-metric.js';
import { createAnalyticsTable } from '../components/analytics-table.js';
import { openArticle, openExternal } from '../services/article-viewer.js';
import { store } from '../state/store.js';
import { closeDialog, createMultiselect, initOJ, openDialog } from '../ui/design-system.js';
import { openListModal } from '../ui/modal.js';
import { initSelectDropdowns, setSelectValue } from '../ui/select-dropdown.js';
import {
    analyticsChange,
    analyticsGrowth,
    analyticsNumber as number,
    analyticsPercent as percent,
    analyticsRequestKey,
    analyticsSpan,
} from '../utils/analytics.js';
import { isAbortError } from '../utils/data.js';
import { formatDate, normalizeArticleUrl } from '../utils/format.js';

const sections = ['overview', 'trends', 'publishers', 'most-read', 'topics'];
const rankingLabels = { most_read: 'Most read', most_commented: 'Most commented', top_news: 'Top news · editorial' };
const RANKING_PAGE_SIZE = 40;
const HISTORY_PAGE_SIZE = 1000;
const panelCleanups = new Map();
let initialized = false;
let requestController = null;
let requestId = 0;
let historyController = null;
let historyRequestId = 0;
let metadataController = null;
let metadata = null;
let metadataPromise = null;
let metadataError = false;
const historyCache = new Map();

function state() {
    const analytics = (store.analytics ||= {});
    if (!sections.includes(analytics.section)) analytics.section = 'overview';
    analytics.filters ||= {
        period: '30d',
        publisher: '',
        topic: '',
        group: 'day',
        basis: 'publishedAt',
        rankingKey: 'all',
    };
    analytics.filters.rankingKey = 'all';
    analytics.cache ||= new Map();
    analytics.articlesById ||= new Map();
    analytics.topicSelections ||= [];
    analytics.compare ||= ['', ''];
    analytics.rankingSort ||= { key: 'bestRank', direction: 'asc' };
    analytics.rankingOffset ||= 0;
    analytics.historyOffset ||= 0;
    return analytics;
}

const root = () => document.getElementById('view-analytics');
const panel = () => document.getElementById(`analytics-${state().section}`);
const active = () => store.ui.activeView === 'analytics';
const rows = value => (Array.isArray(value) ? value : []);
const rankLabel = key =>
    Object.hasOwn(rankingLabels, key) ? t(rankingLabels[key]) : String(key || t('Unknown ranking type'));
const rankValue = value => (value === null || value === undefined ? t('Absent') : `#${number(value)}`);
const countColumn = (key, label = key) => ({ key, label, numeric: true, render: row => number(row[key]) });
const percentColumn = (key, label, ratio = false) => ({
    key,
    label,
    numeric: true,
    render: row => percent(row[key], { ratio }),
});
const dateColumn = (key, label) => ({ key, label, render: row => formatDate(row[key]) });

function button(label, callback, className = 'oj-button oj-button-ghost oj-button-compact') {
    const node = el('button', className, label);
    node.type = 'button';
    node.addEventListener('click', callback);
    return node;
}

function paramsFor(section = state().section) {
    const current = state();
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(current.filters)) {
        if (value !== '' && value !== undefined && value !== null && (key !== 'rankingKey' || section === 'most-read'))
            params.set(key, value);
    }
    if (section === 'trends' && current.topicSelections.length) params.set('topics', current.topicSelections.join(','));
    if (section === 'publishers' && current.compare.every(Boolean)) params.set('compare', current.compare.join(','));
    if (section === 'most-read') {
        params.set('sort', current.rankingSort.key);
        params.set('direction', current.rankingSort.direction);
        params.set('limit', String(RANKING_PAGE_SIZE));
        params.set('offset', String(current.rankingOffset));
    }
    return params;
}

function clearHistoryRequest() {
    historyController?.abort();
    historyController = null;
    ++historyRequestId;
}

function resetHistory() {
    clearHistoryRequest();
    state().selectedHistory = null;
    state().historyOffset = 0;
    const holder = document.getElementById('analytics-history');
    if (holder) disposeAnalyticsCharts(holder);
    holder?.replaceChildren();
    holder?.setAttribute('aria-busy', 'false');
}

function closeHistoryDialog() {
    resetHistory();
    const dialog = document.getElementById('analytics-history-dialog');
    if (dialog?.open) closeDialog(dialog);
}

function openHistory(row, trigger) {
    const dialog = document.getElementById('analytics-history-dialog');
    if (!dialog) return;
    state().selectedHistory = { sourceId: row.sourceId, url: row.canonicalUrl, title: row.title };
    state().historyOffset = 0;
    openDialog(dialog, { trigger });
    void loadHistory();
}

function changeFilters(patch) {
    Object.assign(state().filters, patch);
    state().rankingOffset = 0;
    state().historyOffset = 0;
    state().selectedHistory = null;
    clearHistoryRequest();
    syncFilterControls();
    void loadCurrent();
}

function setOptions(select, options, fallbackLabel) {
    const previous = select.value || state().filters[select.id.replace('analytics-', '')] || '';
    const nodes = options.map(option => {
        const node = document.createElement('option');
        node.value = String(option.value);
        node.textContent = option.label;
        return node;
    });
    if (previous && !options.some(option => String(option.value) === previous)) {
        const option = document.createElement('option');
        option.value = previous;
        option.textContent = `${fallbackLabel}: ${previous}`;
        nodes.push(option);
    }
    select.replaceChildren(...nodes);
    setSelectValue(select, previous);
}

function syncFilterControls() {
    for (const key of ['period', 'publisher', 'topic', 'group']) {
        const select = document.getElementById(`analytics-${key}`);
        if (select) setSelectValue(select, state().filters[key] || (key === 'period' ? '30d' : ''));
    }
}

async function loadMetadata(force = false) {
    if (metadata && !force) return metadata;
    if (metadataPromise) return metadataPromise;
    const controller = new AbortController();
    metadataController = controller;
    const promise = (async () => {
        try {
            const data = await api.analyticsFilters(controller.signal);
            if (controller.signal.aborted) return null;
            metadata = data;
            metadataError = false;
            const publisher = document.getElementById('analytics-publisher'),
                topic = document.getElementById('analytics-topic');
            setOptions(
                publisher,
                [
                    { value: '', label: t('All publishers') },
                    ...rows(data.publishers).map(item => ({ value: item.id, label: item.name })),
                ],
                t('Publisher')
            );
            setOptions(
                topic,
                [
                    { value: '', label: t('All topics') },
                    ...rows(data.topics).map(item => ({ value: item.slug, label: item.label })),
                ],
                t('Topic')
            );
            syncFilterControls();
            return data;
        } catch (error) {
            if (!isAbortError(error)) {
                metadataError = true;
                const status = document.getElementById('analytics-status');
                status.textContent = t('Filter choices could not be loaded. Refresh Analytics to retry.');
            }
            return null;
        } finally {
            if (metadataController === controller) metadataController = null;
            if (metadataPromise === promise) metadataPromise = null;
        }
    })();
    metadataPromise = promise;
    return promise;
}

function selectControl(id, label, options, value, onChange) {
    const field = el('div', 'oj-field');
    const text = el('label', 'oj-label', label);
    text.htmlFor = id;
    const select = document.createElement('select');
    select.id = id;
    select.setAttribute('data-oj-select-dropdown', '');
    options.forEach(item => {
        const option = document.createElement('option');
        option.value = String(item.value);
        option.textContent = item.label;
        option.selected = String(item.value) === String(value);
        select.append(option);
    });
    // Let the shared dropdown close and return focus before replacing its panel.
    select.addEventListener('change', () => queueMicrotask(() => onChange(select.value)));
    field.append(text, select);
    return field;
}

function tablePanel(title, data, columns, options = {}) {
    const section = createAnalyticsPanel(title, options.description || '');
    section.append(createAnalyticsTable({ title, rows: rows(data), columns, ...options }));
    return section;
}

function chartPanel(title, points, description = '') {
    const section = createAnalyticsPanel(title);
    section.append(
        createAnalyticsChart({ title, series: [{ label: t('Articles'), points: rows(points) }], description })
    );
    return section;
}

function metadataNotes(data) {
    const container = el('div', 'analytics-metadata');
    const coverage = data.metadata?.coverage || data.coverage;
    const notes = [];
    if (coverage && typeof coverage === 'object')
        for (const [key, value] of Object.entries(coverage)) {
            const groups = Array.isArray(value) ? value : [value];
            for (const group of groups)
                if (group?.truncated)
                    notes.push(
                        t('{{group}}: {{shown}} of {{total}} results shown', {
                            group: group.slug || key,
                            shown: number(group.returned),
                            total: number(group.total),
                        })
                    );
        }
    if (notes.length)
        container.append(
            el(
                'p',
                'analytics-coverage oj-helper',
                t('{{notes}}. Tables sort the loaded results. Narrow the filters to inspect smaller groups.', {
                    notes: notes.join(' · '),
                })
            )
        );
    return container;
}

function momentumTable(data, title = t('Topic momentum'), description = '') {
    return tablePanel(
        title,
        data,
        [
            { key: 'label', label: t('Topic') },
            countColumn('previous', t('Previous')),
            countColumn('current', t('Current')),
            { key: 'change', label: t('Change'), numeric: true, render: row => analyticsChange(row.change) },
            {
                key: 'percentChange',
                label: t('Growth'),
                numeric: true,
                render: row => analyticsGrowth(row.percentChange, row.previous, row.current),
            },
        ],
        {
            description,
            empty: t(
                'No comparable topic counts are available. All time has no immediately preceding period; choose 7, 30 or 90 days.'
            ),
        }
    );
}

function renderOverview(data, target) {
    const k = data.kpis || {};
    target.append(
        createAnalyticsMetrics([
            { label: t('Articles in period'), value: k.periodArticles },
            { label: t('Bullshit matches'), value: k.bullshitArticles, note: t('Distinct matched articles in period') },
            { label: t('Active feeds'), value: k.activeFeeds },
            { label: t('Saved articles'), value: k.savedArticles },
            {
                label: t('Ranked articles'),
                value: k.rankedArticles,
                note: t('Distinct local articles with ranking appearances'),
            },
        ]),
        chartPanel(
            t('Articles over time'),
            data.volume,
            t(
                state().filters.basis === 'fetchedAt'
                    ? 'Fetched article dates, grouped by {{group}}.'
                    : 'Published article dates, grouped by {{group}}.',
                { group: t(state().filters.group) }
            )
        )
    );
}

function renderTrends(data, target, cleanups) {
    const topicPanel = createAnalyticsPanel(
        t('Topic trends'),
        t(
            'Choose up to 8 topics. With no selection, the leading topics are shown. The shared publisher and topic filters also apply.'
        )
    );
    const choices = rows(metadata?.topics).map(item => ({ value: item.slug, label: item.label }));
    const multiselect = createMultiselect({
        labels: {
            placeholder: t('Select options'),
            search: t('Search options'),
            searchPlaceholder: t('Find an option'),
            reset: t('Reset selection'),
            empty: t('No options available.'),
            noResults: t('No options found.'),
        },
        formatSelection: selected =>
            selected.length > 1
                ? t('{{total}} selected', { total: selected.length })
                : selected[0]?.label || t('Select options'),
        label: t('Topics to compare'),
        options: choices,
        value: state().topicDraft || state().topicSelections,
        description: t('Select up to 8 topics, then apply the selection.'),
    });
    multiselect.node.addEventListener('oj:change', event => {
        if (event.target !== multiselect.node) return;
        const value = rows(event.detail?.value).slice(0, 8);
        if (event.detail.value.length > 8) multiselect.setValue(value);
        state().topicDraft = value;
    });
    const apply = button(
        t('Apply topics'),
        () => {
            state().topicSelections = [...(state().topicDraft || state().topicSelections)];
            void loadCurrent().then(() => {
                if (active() && state().section === 'trends')
                    document.getElementById('analytics-apply-topics')?.focus({ preventScroll: true });
            });
        },
        'oj-button oj-button-secondary'
    );
    apply.id = 'analytics-apply-topics';
    const controls = el('div', 'analytics-controls');
    controls.append(multiselect.node, apply);
    topicPanel.append(controls);
    cleanups.push(() => multiselect.dispose());
    topicPanel.append(
        createAnalyticsChart({
            title: t('Topic coverage over time'),
            series: rows(data.topicSeries).map(item => ({ label: item.label, points: rows(item.points) })),
            description: t('Distinct article counts per topic; articles can contribute to several series.'),
            showCaption: false,
        })
    );
    const emerging = data.metadata?.momentum?.emerging;
    const emergingDescription = emerging
        ? t(
              'At least {{minimum}} current articles, at least {{increase}} more than the previous period, and at least {{ratio}}× the previous count. A zero baseline still requires the minimum volume; no percentage is invented.',
              {
                  minimum: number(emerging.minimumCurrent),
                  increase: number(emerging.minimumAbsoluteGrowth),
                  ratio: number(emerging.minimumRatio),
              }
          )
        : t(
              'Deterministic growth requires at least 5 current articles, an absolute increase of at least 5 and at least twice the previous count. Zero baselines have no percentage.'
          );
    target.append(
        topicPanel,
        momentumTable(
            data.momentum,
            t('Topic momentum'),
            t(
                'Current selected period compared with the immediately preceding period of equal duration. A zero baseline is labeled as new, with no percentage.'
            )
        ),
        momentumTable(data.emerging, t('Emerging topics'), emergingDescription)
    );
}

function publisherColumns() {
    return [
        {
            key: 'name',
            label: t('Publisher'),
            render: row => {
                const url = normalizeArticleUrl(row.websiteUrl);
                if (!url) return row.name;
                const link = el('a', 'oj-link', row.name);
                link.href = url;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                link.addEventListener('click', event => {
                    event.preventDefault();
                    openExternal(null, url);
                });
                return link;
            },
        },
        countColumn('totalArticles', t('Total articles')),
        countColumn('periodArticles', t('In period')),
        countColumn('averagePerDay', t('Articles/day')),
        countColumn('bullshitArticles', t('Bullshit matches')),
        percentColumn('bullshitRate', t('Match rate')),
        {
            key: 'rankedArticles',
            label: t('Ranked articles'),
            numeric: true,
            render: row => (row.rankingSupported ? number(row.rankedArticles) : t('Not supported')),
        },
        {
            key: 'rankingKeys',
            label: t('Ranking coverage'),
            sortable: false,
            render: row =>
                row.rankingSupported
                    ? rows(row.rankingKeys).map(rankLabel).join(', ') || t('Available')
                    : t('No collector'),
        },
    ];
}

function renderPublishers(data, target) {
    target.append(
        tablePanel(t('Publishers'), data.publishers, publisherColumns(), {
            description: t(
                'Publishers combine their feeds. Counts use distinct local article URL identities to avoid counting the same URL across feeds; unsupported ranking collection is shown as unavailable.'
            ),
        })
    );
    const comparisonPanel = createAnalyticsPanel(
        t('Compare publishers'),
        t(
            'Choose two publishers. The shared time and topic filters apply; the shared publisher filter is replaced by this pair.'
        )
    );
    const options = [
        { value: '', label: t('Choose publisher') },
        ...rows(metadata?.publishers).map(item => ({ value: item.id, label: item.name })),
    ];
    const controls = el('div', 'analytics-controls');
    [0, 1].forEach(index =>
        controls.append(
            selectControl(
                `analytics-compare-${index}`,
                t('Publisher {{index}}', { index: index + 1 }),
                options,
                state().compare[index],
                value => {
                    state().compare[index] = value;
                    if (state().compare[0] && state().compare[0] === state().compare[1]) {
                        state().compare[1 - index] = '';
                        void loadCurrent();
                        return;
                    }
                    void loadCurrent();
                }
            )
        )
    );
    comparisonPanel.append(controls);
    const comparison = rows(data.comparison);
    if (comparison.length === 2) {
        const results = el('div', 'analytics-comparison-results');
        comparisonPanel.append(results);
        results.append(
            createAnalyticsChart({
                title: t('Publisher publication volume'),
                series: comparison.map(item => ({ label: item.name, points: rows(item.volume) })),
            })
        );
        results.append(
            createAnalyticsMetrics(
                comparison.flatMap(item => [
                    { label: t('{{name}} · match rate', { name: item.name }), display: percent(item.bullshitRate) },
                    {
                        label: t('{{name}} · ranked articles', { name: item.name }),
                        value: item.rankedArticles,
                        display: item.rankingSupported ? number(item.rankedArticles) : t('Unavailable'),
                        note: item.rankingSupported
                            ? rows(item.rankingKeys).map(rankLabel).join(' · ')
                            : t('Publisher has no ranking collector'),
                    },
                ])
            )
        );
        const topicMap = new Map();
        comparison.forEach((item, index) =>
            rows(item.topics).forEach(topic => {
                if (!topicMap.has(topic.slug))
                    topicMap.set(topic.slug, { label: topic.label, count0: 0, count1: 0, share0: null, share1: null });
                Object.assign(topicMap.get(topic.slug), {
                    [`count${index}`]: topic.count,
                    [`share${index}`]: topic.share,
                });
            })
        );
        results.append(
            createAnalyticsTable({
                title: t('Publisher topic distribution'),
                rows: [...topicMap.values()],
                columns: [
                    { key: 'label', label: t('Topic') },
                    ...comparison.flatMap((item, index) => [
                        countColumn(`count${index}`, t('{{name}} articles', { name: item.name })),
                        percentColumn(`share${index}`, t('{{name}} share', { name: item.name })),
                    ]),
                ],
            })
        );
        const rankingRows = Object.keys(rankingLabels).map(rankingKey => {
            const row = { rankingKey };
            comparison.forEach((item, index) => {
                const observed = rows(item.rankingAppearances).find(ranking => ranking.rankingKey === rankingKey);
                const available = Boolean(item.rankingSupported && rows(item.rankingKeys).includes(rankingKey));
                row[`articles${index}`] = available ? (observed?.articles ?? 0) : null;
                row[`appearances${index}`] = available ? (observed?.appearances ?? 0) : null;
            });
            return row;
        });
        const rankings = el('section', 'analytics-comparison-rankings');
        const heading = el('div', 'analytics-comparison-heading');
        heading.append(
            el('h3', 'oj-heading-3', t('Observed ranking appearances')),
            el(
                'p',
                'oj-helper',
                t(
                    'Snapshot appearances count actual stored captures and remain separate by type. Unsupported collectors or ranking types are unavailable. No collection history can establish a publisher’s total readership.'
                )
            )
        );
        rankings.append(
            heading,
            createAnalyticsTable({
                title: t('Publisher ranking appearance comparison'),
                rows: rankingRows,
                columns: [
                    { key: 'rankingKey', label: t('Ranking type'), render: row => rankLabel(row.rankingKey) },
                    ...comparison.flatMap((item, index) => [
                        {
                            key: `articles${index}`,
                            label: t('{{name}} ranked articles', { name: item.name }),
                            numeric: true,
                            render: row =>
                                row[`articles${index}`] === null ? t('Unavailable') : number(row[`articles${index}`]),
                        },
                        {
                            key: `appearances${index}`,
                            label: t('{{name}} appearances', { name: item.name }),
                            numeric: true,
                            render: row =>
                                row[`appearances${index}`] === null
                                    ? t('Unavailable')
                                    : number(row[`appearances${index}`]),
                        },
                    ]),
                ],
            })
        );
        results.append(rankings);
    } else
        comparisonPanel.append(
            createAnalyticsEmpty(
                t(
                    'Choose two different publishers to compare publication volume, topics, match rates and observed ranking appearances.'
                ),
                t('Select a publisher pair')
            )
        );
    target.append(comparisonPanel);
}

function registerArticle(row) {
    const id = Number(row.articleId);
    if (Number.isSafeInteger(id) && id > 0)
        state().articlesById.set(id, {
            ...(row.article || {}),
            id,
            title: row.title || t('Untitled'),
            url: row.canonicalUrl,
            sourceName: row.sourceName,
        });
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function articleCell(row, { history = true, showActions = true, onOpen } = {}) {
    const node = el('div', 'analytics-article');
    const id = registerArticle(row),
        url = normalizeArticleUrl(row.canonicalUrl);
    const title = button(
        row.title || row.canonicalUrl || t('Untitled article'),
        () => {
            onOpen?.();
            if (id) openArticle(id);
            else openExternal(null, url);
        },
        'analytics-article-title'
    );
    title.disabled = !id && !url;
    node.append(title);
    if (!showActions) return node;
    const actions = el('div', 'analytics-row-actions');
    if (url) actions.append(button(t('Open original'), () => openExternal(id, url)));
    if (id)
        actions.append(
            button(t('Save'), () => {
                void openListModal([id]);
            })
        );
    if (history && url) {
        const trigger = button(t('History'), () => openHistory(row, trigger));
        trigger.setAttribute('aria-haspopup', 'dialog');
        trigger.setAttribute('aria-controls', 'analytics-history-dialog');
        actions.append(trigger);
    }
    node.append(actions);
    return node;
}

function rankedColumns({ span = false } = {}) {
    return [
        { key: 'title', label: t('Article'), render: row => articleCell(row) },
        { key: 'sourceName', label: t('Publisher') },
        { key: 'rankingKey', label: t('Ranking type'), render: row => rankLabel(row.rankingKey) },
        { key: 'bestRank', label: t('Best rank'), numeric: true, render: row => rankValue(row.bestRank) },
        {
            key: 'latestRank',
            label: t('Latest observed rank'),
            numeric: true,
            render: row => rankValue(row.latestRank),
        },
        dateColumn('firstCaptured', t('First observed')),
        dateColumn('lastCaptured', t('Last observed')),
        countColumn('snapshotAppearances', t('Snapshot appearances')),
        ...(span
            ? [{ key: 'observedSpanMs', label: t('Observed span'), render: row => analyticsSpan(row.observedSpanMs) }]
            : []),
    ];
}

function paginationControls(pagination, onPage, { size = RANKING_PAGE_SIZE, label = t('ranked articles') } = {}) {
    const container = el('div', 'analytics-pagination');
    const offset = Number(pagination?.offset || 0),
        total = Number(pagination?.total || 0),
        limit = Number(pagination?.limit || size);
    container.append(
        el(
            'p',
            'oj-helper',
            `${number(total)} ${label}${total ? t(' · results {{first}}–{{last}}', { first: number(offset + 1), last: number(Math.min(offset + limit, total)) }) : ''}`
        )
    );
    if (offset > 0 || pagination?.hasMore) {
        const previous = button(t('Previous page'), () => onPage(Math.max(0, offset - limit)));
        previous.disabled = offset <= 0;
        const next = button(t('Next page'), () => onPage(offset + limit));
        next.disabled = !pagination?.hasMore;
        container.append(previous, next);
    }
    return container;
}

function movementPanel(title, items, description, total) {
    const columns = [
        { key: 'title', label: t('Article'), render: row => articleCell(row) },
        { key: 'sourceName', label: t('Publisher') },
        { key: 'rankingKey', label: t('Ranking type'), render: row => rankLabel(row.rankingKey) },
        { key: 'previousRank', label: t('Previous rank'), numeric: true, render: row => rankValue(row.previousRank) },
        { key: 'currentRank', label: t('Current rank'), numeric: true, render: row => rankValue(row.currentRank) },
        { key: 'change', label: t('Positions gained'), numeric: true, render: row => analyticsChange(row.change) },
        dateColumn('previousCapturedAt', t('Previous snapshot')),
        dateColumn('capturedAt', t('Current snapshot')),
    ];
    return tablePanel(title, items, columns, {
        description,
        total,
        empty: t('No {{title}} between the last two actual snapshots of each publisher and ranking type.', {
            title: language() === 'de' ? title : title.toLowerCase(),
        }),
        initialSort: { key: 'change', direction: 'desc' },
    });
}

function renderMostRead(data, target) {
    const note = el(
        'p',
        'oj-helper',
        t(
            'Ranking positions are observed publisher selections, not pageview or audience counts. Top news is an editorial selection. Most read, Most commented and Top news remain separate throughout.'
        )
    );
    const k = data.metrics || {};
    target.append(
        note,
        createAnalyticsMetrics([
            { label: t('Unique ranked articles'), value: k.uniqueRankedArticles },
            { label: t('New ranking entries'), value: k.newEntries, note: t('First ever observed in this period') },
            { label: t('Articles reaching #1'), value: k.numberOneArticles },
            { label: t('Captured snapshots'), value: k.snapshots },
            { label: t('Publishers with data'), value: k.publishers },
        ])
    );
    const performers = createAnalyticsPanel(
        t('Top performers'),
        t(
            'Best and latest observed positions are within the selected capture period. Latest observed rank is the last recorded appearance; it does not imply the article is still listed.'
        )
    );
    performers.append(
        createAnalyticsTable({
            title: t('Top performers'),
            rows: rows(data.topPerformers),
            columns: rankedColumns(),
            initialSort: state().rankingSort,
            onSort: sort => {
                state().rankingSort = sort;
                state().rankingOffset = 0;
                void loadCurrent();
            },
            empty: t(
                'No publisher ranking history matches these filters. Ranking history becomes available after supported publishers have been captured.'
            ),
        })
    );
    performers.append(
        paginationControls(data.pagination, offset => {
            state().rankingOffset = offset;
            void loadCurrent();
        })
    );
    target.append(performers);
    const movement = data.movements || {};
    target.append(
        movementPanel(
            t('Climbers'),
            movement.climbers,
            t(
                'Improvement between the latest actual consecutive snapshots of the same publisher and ranking type. Positive change means positions gained.'
            ),
            movement.counts?.climbers
        ),
        movementPanel(
            t('Decliners'),
            movement.decliners,
            t('Negative change means positions lost between the same actual snapshot pair.'),
            movement.counts?.decliners
        )
    );
    if (rows(movement.unavailable).length)
        target.append(
            tablePanel(
                t('Movement unavailable'),
                movement.unavailable,
                [
                    { key: 'sourceName', label: t('Publisher') },
                    { key: 'rankingKey', label: t('Ranking type'), render: row => rankLabel(row.rankingKey) },
                    {
                        key: 'reason',
                        label: t('Reason'),
                        sortable: false,
                        render: row => row.reason || t('No earlier snapshot to compare.'),
                    },
                ],
                { description: t('A previous snapshot is required before a position change can be calculated.') }
            )
        );
    target.append(
        tablePanel(t('Longest running'), data.longestRunning, rankedColumns({ span: true }), {
            description: t(
                'Ordered by distinct snapshot appearances. First-to-last observed span may include collection gaps or absences; it is not uninterrupted time in the rankings.'
            ),
            initialSort: { key: 'snapshotAppearances', direction: 'desc' },
        }),
        tablePanel(
            t('Topic performance in rankings'),
            data.topicPerformance,
            [
                { key: 'label', label: t('Topic') },
                { key: 'rankingKey', label: t('Ranking type'), render: row => rankLabel(row.rankingKey) },
                countColumn('rankedArticles', t('Distinct ranked articles')),
                countColumn('appearances', t('Ranking appearances')),
                countColumn('eligibleArticles', t('Eligible local articles')),
                percentColumn('share', t('Eligible articles ranked'), true),
                countColumn('coveredPublishers', t('Covered publishers')),
            ],
            {
                description: t(
                    'Rates use only local articles from publishers with comparable ranking coverage and article dates in this period. Older or unmatched ranked URLs can add appearances without entering the eligible denominator. Editorial selections remain separate.'
                ),
            }
        ),
        tablePanel(t('Publishers with ranking data'), data.publishers, [
            { key: 'name', label: t('Publisher') },
            countColumn('snapshots', t('Snapshots')),
            countColumn('uniqueArticles', t('Unique articles')),
            {
                key: 'rankingKeys',
                label: t('Ranking types'),
                sortable: false,
                render: row => rows(row.rankingKeys).map(rankLabel).join(', '),
            },
        ])
    );
}

function historyParams() {
    const params = paramsFor('most-read');
    params.delete('sort');
    params.delete('direction');
    params.delete('limit');
    params.set('sourceId', state().selectedHistory.sourceId);
    params.set('url', state().selectedHistory.url);
    params.set('historyLimit', String(HISTORY_PAGE_SIZE));
    params.set('offset', String(state().historyOffset));
    return params;
}

function renderHistory(data, target) {
    disposeAnalyticsCharts(target);
    target.replaceChildren();
    const article = data.article || {};
    target.append(articleCell(article, { history: false, showActions: false, onOpen: closeHistoryDialog }));
    const series = rows(data.series);
    if (!series.length) {
        target.append(
            createAnalyticsEmpty(t('No captured snapshots match this article and the selected ranking filters.'))
        );
        return;
    }
    for (const item of series) {
        const statistics = item.statistics || {};
        const group = el('section', 'analytics-history');
        group.append(
            el('h3', 'oj-heading-3', rankLabel(item.rankingKey)),
            createAnalyticsMetrics([
                { label: t('Best rank'), display: rankValue(statistics.bestRank) },
                { label: t('Latest observed rank'), display: rankValue(statistics.latestRank) },
                { label: t('First appearance'), display: formatDate(statistics.firstCaptured) },
                { label: t('Last appearance'), display: formatDate(statistics.lastCaptured) },
                {
                    label: t('Observed span'),
                    display: analyticsSpan(statistics.observedSpanMs),
                    note: t('First to last appearance; may include gaps'),
                },
            ]),
            createAnalyticsChart({
                title: `${article.title || t('Article')} · ${rankLabel(item.rankingKey)}`,
                rank: true,
                series: [{ label: rankLabel(item.rankingKey), points: rows(item.points) }],
                empty: t(
                    'No appearances of this ranking type in this snapshot page. Period statistics above still cover the full selection.'
                ),
                description: t(
                    'Only actual captured snapshots appear. Null observations break the line. Uncollected intervals contain no invented measurements; connected points only indicate observed order.'
                ),
            })
        );
        target.append(group);
    }
    target.append(
        paginationControls(
            data.pagination,
            offset => {
                state().historyOffset = offset;
                void loadHistory();
            },
            { size: HISTORY_PAGE_SIZE, label: t('captured ranking snapshots · newest page first') }
        ),
        metadataNotes(data)
    );
}

async function loadHistory() {
    const holder = document.getElementById('analytics-history');
    if (
        !holder ||
        !document.getElementById('analytics-history-dialog')?.open ||
        !state().selectedHistory ||
        !active() ||
        state().section !== 'most-read'
    )
        return;
    if (holder.contains(document.activeElement))
        document.getElementById('analytics-history-close')?.focus({ preventScroll: true });
    clearHistoryRequest();
    const controller = new AbortController();
    historyController = controller;
    const id = ++historyRequestId,
        params = historyParams(),
        key = analyticsRequestKey('history', params);
    if (historyCache.has(key)) {
        renderHistory(historyCache.get(key), holder);
        holder.setAttribute('aria-busy', 'false');
        historyController = null;
        return;
    }
    disposeAnalyticsCharts(holder);
    holder.replaceChildren(el('p', 'oj-status', t('Loading captured ranking history…')));
    holder.setAttribute('aria-busy', 'true');
    try {
        const data = await api.analyticsHistory(params, controller.signal);
        if (
            id !== historyRequestId ||
            controller.signal.aborted ||
            !active() ||
            state().section !== 'most-read' ||
            !document.getElementById('analytics-history-dialog')?.open ||
            holder !== document.getElementById('analytics-history')
        )
            return;
        if (historyCache.size >= 20) historyCache.delete(historyCache.keys().next().value);
        historyCache.set(key, data);
        renderHistory(data, holder);
    } catch (error) {
        if (isAbortError(error) || id !== historyRequestId || !active()) return;
        disposeAnalyticsCharts(holder);
        holder.replaceChildren(
            el(
                'p',
                'oj-status oj-status-danger',
                t('Ranking history could not be loaded: {{error}}', { error: error.message })
            ),
            button(t('Retry history'), () => {
                void loadHistory();
            })
        );
    } finally {
        if (historyController === controller) historyController = null;
        if (id === historyRequestId) holder.setAttribute('aria-busy', 'false');
    }
}

function renderTopics(data, target) {
    if (state().filters.topic) {
        const matching = rows(data.topics).find(topic => topic.slug === state().filters.topic);
        target.append(
            createAnalyticsMetrics([
                {
                    label: t('Matching articles in period'),
                    value: data.kpis?.totalArticles ?? matching?.count ?? 0,
                    note:
                        matching?.label ||
                        metadata?.topics?.find(topic => topic.slug === state().filters.topic)?.label ||
                        state().filters.topic,
                },
                {
                    label: t('Matching ranked articles'),
                    value: data.kpis?.rankedArticles,
                    note: t('Distinct local articles across included ranking types'),
                },
            ])
        );
    }
    target.append(
        tablePanel(
            t('Top topics'),
            data.topics,
            [
                {
                    key: 'label',
                    label: t('Topic'),
                    render: row => button(row.label, () => changeFilters({ topic: row.slug }), 'oj-tag'),
                },
                countColumn('count', t('Distinct articles')),
                percentColumn('share', t('Share')),
            ],
            {
                description: t(
                    'Select a topic to inspect its history and ranking appearances. Several topics can apply to one article; shares overlap.'
                ),
            }
        ),
        chartPanel(t('Topic coverage over time'), data.volume),
        momentumTable(data.momentum),
        tablePanel(
            t('Topic co-occurrence'),
            data.cooccurrence,
            [
                { key: 'leftLabel', label: t('Topic') },
                { key: 'rightLabel', label: t('With topic') },
                countColumn('count', t('Articles containing both')),
            ],
            {
                description: t(
                    'Each pair counts distinct local articles containing both existing topic mappings. Classification is not rerun.'
                ),
            }
        ),
        tablePanel(
            t('Ranking appearances for matching articles'),
            data.rankings,
            [
                { key: 'rankingKey', label: t('Ranking type'), render: row => rankLabel(row.rankingKey) },
                countColumn('count', t('Distinct ranked articles')),
                countColumn('appearances', t('Snapshot appearances')),
            ],
            {
                description: t(
                    'Observed positions are not readership measurements. Top news represents editorial selection.'
                ),
            }
        )
    );
}

const renderers = {
    overview: renderOverview,
    trends: renderTrends,
    publishers: renderPublishers,
    'most-read': renderMostRead,
    topics: renderTopics,
};

function renderCurrent(data) {
    const current = state().section,
        target = panel();
    panelCleanups.get(current)?.();
    const cleanups = [];
    target.replaceChildren();
    renderers[current](data, target, cleanups);
    if (current !== 'overview') target.append(metadataNotes(data));
    const cleanupSelects = initSelectDropdowns(target),
        cleanupOJ = initOJ(target);
    panelCleanups.set(current, () => {
        disposeAnalyticsCharts(target);
        cleanups.reverse().forEach(cleanup => cleanup());
        cleanupOJ();
        cleanupSelects();
    });
}

async function loadCurrent({ force = false } = {}) {
    if (!active() || !root()) return;
    const current = state().section,
        params = paramsFor(current),
        key = analyticsRequestKey(current, params);
    requestController?.abort();
    requestController = null;
    ++requestId;
    closeHistoryDialog();
    const status = document.getElementById('analytics-status');
    const target = panel();
    const focusId = target.contains(document.activeElement) ? document.activeElement?.id : null;
    const restoreFocus = () => {
        if (focusId && active() && state().section === current)
            document.getElementById(focusId)?.focus({ preventScroll: true });
    };
    const settledStatus = () =>
        metadataError ? t('Filter choices could not be loaded. Refresh Analytics to retry.') : '';
    if (!force && state().cache.has(key)) {
        renderCurrent(state().cache.get(key));
        restoreFocus();
        status.textContent = settledStatus();
        target.setAttribute('aria-busy', 'false');
        document.getElementById('analytics-refresh').disabled = false;
        return;
    }
    const controller = new AbortController();
    requestController = controller;
    const id = requestId;
    status.textContent = t('Loading Analytics…');
    target.setAttribute('aria-busy', 'true');
    panelCleanups.get(current)?.();
    panelCleanups.delete(current);
    target.replaceChildren(el('p', 'oj-status', t('Reading stored analytics…')));
    const refresh = document.getElementById('analytics-refresh');
    refresh.disabled = true;
    try {
        await loadMetadata();
        if (controller.signal.aborted || id !== requestId) return;
        const data = await api.analytics(current, params, controller.signal);
        if (
            id !== requestId ||
            controller.signal.aborted ||
            !active() ||
            state().section !== current ||
            key !== analyticsRequestKey(current, paramsFor(current))
        )
            return;
        if (!data || typeof data !== 'object') throw new Error(t('Invalid analytics response'));
        if (state().cache.size >= 36) state().cache.delete(state().cache.keys().next().value);
        state().cache.set(key, data);
        state().needsRefresh = false;
        renderCurrent(data);
        restoreFocus();
        status.textContent = settledStatus();
    } catch (error) {
        if (isAbortError(error) || id !== requestId || !active()) return;
        status.textContent = t('Analytics could not be loaded.');
        panelCleanups.get(current)?.();
        panelCleanups.delete(current);
        disposeAnalyticsCharts(target);
        target.replaceChildren(
            el('p', 'oj-status oj-status-danger', t('Could not read analytics: {{error}}', { error: error.message })),
            button(t('Retry'), () => {
                void loadCurrent({ force: true });
            })
        );
    } finally {
        if (requestController === controller) requestController = null;
        if (id === requestId) {
            target.setAttribute('aria-busy', 'false');
            refresh.disabled = false;
        }
    }
}

function initialize() {
    if (initialized || !root()) return;
    initialized = true;
    state();
    document.getElementById('analytics-history-close').addEventListener('click', closeHistoryDialog);
    document.getElementById('analytics-history-dialog').addEventListener('close', event => {
        if (!event.currentTarget.open) resetHistory();
    });
    for (const key of ['period', 'publisher', 'topic', 'group'])
        document
            .getElementById(`analytics-${key}`)
            .addEventListener('change', event => changeFilters({ [key]: event.target.value }));
    document.getElementById('analytics-refresh').addEventListener('click', () => {
        markAnalyticsDirty();
        void loadMetadata(true).then(() => loadCurrent({ force: true }));
    });
    root().addEventListener('oj:change', event => {
        const section = event.detail?.tab?.dataset.analyticsSection;
        if (!sections.includes(section) || section === state().section) return;
        state().section = section;
        void loadCurrent();
    });
    syncFilterControls();
}

export function translateAnalytics() {
    if (!initialized) return;
    if (metadata) {
        document.querySelector('#analytics-publisher option[value=""]').textContent = t('All publishers');
        document.querySelector('#analytics-topic option[value=""]').textContent = t('All topics');
    }
    // Cached data stays language-independent. Each tab renders on activation.
    const data = state().cache.get(analyticsRequestKey(state().section, paramsFor()));
    if (data) renderCurrent(data);
}

export function activateAnalytics() {
    initialize();
    if (!root()) return;
    const current = state();
    if (current.needsRefresh) current.cache.clear();
    const tab = document.getElementById(`analytics-${current.section}-tab`);
    if (tab?.getAttribute('aria-selected') !== 'true') tab.click();
    void loadCurrent();
}

export function deactivateAnalytics() {
    requestController?.abort();
    requestController = null;
    ++requestId;
    closeHistoryDialog();
    metadataController?.abort();
    metadataController = null;
    metadataPromise = null;
    const refresh = document.getElementById('analytics-refresh');
    if (refresh) refresh.disabled = false;
    root()
        ?.querySelectorAll('.oj-multiselect [aria-expanded="true"]')
        .forEach(trigger => trigger.click());
}

export function markAnalyticsDirty() {
    const current = state();
    current.needsRefresh = true;
    current.cache.clear();
    historyCache.clear();
    metadata = null;
}
