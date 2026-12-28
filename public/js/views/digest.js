import { countText, language, locale, t } from '../i18n.js';
import { api } from '../api/client.js';
import { createDigestCluster } from '../components/digest-cluster.js';
import { CONFIG, STORAGE_KEYS } from '../config.js';
import { closeViewer, isViewerOpen, openArticle, openExternal } from '../services/article-viewer.js';
import { store } from '../state/store.js';
import { dom } from '../ui/dom.js';
import { bindExportMenu } from '../ui/export-menu.js';
import { openListModal } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { isAbortError, normalizeIds } from '../utils/data.js';
import { clear, hide, setPressed, show, text } from '../utils/dom.js';
import { createDigestExport, downloadExport } from '../utils/export.js';
import { applySourceFilter, applyTopicFilter } from './feed.js';

let initialized = false;
let renderQueue = [];
let sentinel = null;
let observer = null;

const rangeLabel = range => (range === 'month' ? t('Month') : range === 'week' ? t('Week') : t('Day'));
const emptyLabel = range =>
    range === 'month'
        ? t('No articles have been saved for this month yet.')
        : range === 'week'
          ? t('No articles have been saved for this week yet.')
          : t('No articles have been saved for today yet.');
const clusterTime = cluster => {
    const value = new Date(cluster?.representative?.publishedAt || cluster?.items?.[0]?.publishedAt).getTime();
    return Number.isFinite(value) ? value : 0;
};

function sortedClusters(payload) {
    const direction = store.ui.digestSort === 'asc' ? 1 : -1;
    return [...(payload?.clusters || [])].sort((a, b) => direction * (clusterTime(a) - clusterTime(b)));
}

function fingerprint(payload) {
    return [
        payload?.variant,
        payload?.totalArticles,
        payload?.totalClusters,
        ...(payload?.clusters || []).map(
            cluster =>
                `${cluster.storyId}:${cluster?.representative?.id}:${cluster?.clusterCount}:${cluster?.representative?.publishedAt}`
        ),
    ].join('|');
}

function updateControls() {
    setPressed(dom.digest.rangeOptions, item => item.dataset.digestRange === store.ui.digestRange);
    setPressed(dom.digest.sortOptions, item => item.dataset.digestSort === store.ui.digestSort);
    const ids = normalizeIds(
        (store.digest.payload?.clusters || []).flatMap(cluster => (cluster.items || []).map(item => item.id))
    );
    dom.digest.markAll.disabled = ids.length === 0;
    text(
        dom.digest.markAll,
        ids.length ? t('Mark visible as digested ({{total}})', { total: ids.length }) : t('Mark visible as digested')
    );
}

function setRangeLoading(loading) {
    dom.digest.rangeOptions.forEach(option => {
        option.disabled = Boolean(loading);
    });
    dom.digest.range.setAttribute('aria-disabled', String(Boolean(loading)));
    dom.digest.range.setAttribute('aria-busy', String(Boolean(loading)));
}

function renderSubtitle(payload) {
    const status =
        payload?.status === 'building' || payload?.stale
            ? t(' · Rebuilding')
            : payload?.status === 'closed'
              ? t(' · Closed')
              : '';
    text(
        dom.digest.subtitle,
        t('{{range}} · {{stories}} stories · {{sources}} sources{{status}}', {
            range: rangeLabel(payload?.variant || store.ui.digestRange),
            stories: Number(payload?.totalClusters || 0).toLocaleString(locale()),
            sources: Number(payload?.totalArticles || 0).toLocaleString(locale()),
            status,
        })
    );
}

function ensureSentinel() {
    if (!sentinel) {
        sentinel = document.createElement('div');
        sentinel.className = 'digest-render-sentinel';
        sentinel.setAttribute('aria-hidden', 'true');
        if ('IntersectionObserver' in window) {
            observer = new IntersectionObserver(
                entries => {
                    if (entries.some(entry => entry.isIntersecting)) renderNextBatch();
                },
                { root: dom.digest.scroll, rootMargin: '600px 0px' }
            );
            observer.observe(sentinel);
        }
    }
    return sentinel;
}

function renderNextBatch() {
    if (store.digest.renderedCount >= renderQueue.length) {
        sentinel?.remove();
        return;
    }
    const end = Math.min(renderQueue.length, store.digest.renderedCount + CONFIG.DIGEST_RENDER_BATCH_SIZE);
    const fragment = document.createDocumentFragment();
    for (let index = store.digest.renderedCount; index < end; index += 1)
        fragment.appendChild(
            createDigestCluster(
                renderQueue[index],
                dom.digest.template,
                store.digest.articlesById,
                dom.feed.topicFilter.value
            )
        );
    store.digest.renderedCount = end;
    if (sentinel?.isConnected) dom.digest.list.insertBefore(fragment, sentinel);
    else dom.digest.list.appendChild(fragment);
    if (end < renderQueue.length) dom.digest.list.appendChild(ensureSentinel());
    else sentinel?.remove();
}

function render(payload, { force = false } = {}) {
    const nextFingerprint = fingerprint(payload);
    if (!force && nextFingerprint === store.digest.fingerprint) return;
    store.digest.fingerprint = nextFingerprint;
    store.digest.articlesById = new Map();
    store.digest.renderedCount = 0;
    renderQueue = sortedClusters(payload);
    clear(dom.digest.list);
    renderSubtitle(payload);
    updateControls();
    if (!renderQueue.length) {
        text(dom.digest.state, emptyLabel(payload?.variant || store.ui.digestRange));
        show(dom.digest.state);
        return;
    }
    text(dom.digest.state, '');
    hide(dom.digest.state);
    renderNextBatch();
}

export async function loadDigest({ force = false, silent = false } = {}) {
    const requestedRange = store.ui.digestRange;
    if (!force && !store.digest.needsRefresh && store.digest.payload?.variant === requestedRange) return;
    store.digest.requestController?.abort();
    const controller = new AbortController();
    const requestId = ++store.digest.requestId;
    store.digest.requestController = controller;
    const isRangeSwitch = store.digest.payload && store.digest.payload.variant !== requestedRange;
    if (!silent && (!store.digest.payload || isRangeSwitch)) {
        dom.digest.scroll.scrollTop = 0;
        clear(dom.digest.list);
        text(
            dom.digest.state,
            t('Loading {{range}}…', {
                range: language() === 'de' ? rangeLabel(requestedRange) : rangeLabel(requestedRange).toLowerCase(),
            })
        );
        text(dom.digest.subtitle, t('{{range}} · Loading…', { range: rangeLabel(requestedRange) }));
        show(dom.digest.state);
    }
    if (isRangeSwitch) setRangeLoading(true);
    try {
        const payload = await api.digest(requestedRange, controller.signal);
        if (requestId !== store.digest.requestId || store.ui.digestRange !== requestedRange) return;
        const responseRange = payload?.variant || requestedRange;
        if (responseRange !== requestedRange)
            throw new Error(`Expected ${requestedRange} digest, received ${responseRange}`);
        store.digest.payload = { ...payload, variant: responseRange };
        store.digest.needsRefresh = false;
        render(store.digest.payload, { force });
    } catch (error) {
        if (isAbortError(error) || requestId !== store.digest.requestId) return;
        text(dom.digest.state, t('Error: {{error}}', { error: error.message }));
        show(dom.digest.state);
        text(dom.digest.subtitle, t('Failed to load digest.'));
    } finally {
        if (store.digest.requestController === controller) store.digest.requestController = null;
        if (requestId === store.digest.requestId) setRangeLoading(false);
    }
}

async function markDigested(ids, button, { removeCluster = false } = {}) {
    const normalized = normalizeIds(ids);
    if (!normalized.length) return;
    const mutationRange = store.ui.digestRange;
    const previous = button ? [...button.childNodes].map(node => node.cloneNode(true)) : [];
    if (button) {
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        button.textContent = t('Marking…');
    }
    try {
        store.digest.pendingMutationEvents += 1;
        await api.markDigested(normalized, mutationRange);
        if (removeCluster) {
            const set = new Set(normalized);
            store.digest.payload.clusters = store.digest.payload.clusters.filter(
                cluster => !(cluster.items || []).some(item => set.has(Number(item.id)))
            );
            store.digest.payload.totalClusters = store.digest.payload.clusters.length;
            store.digest.payload.totalArticles = store.digest.payload.clusters.reduce(
                (sum, cluster) => sum + (cluster.items || []).length,
                0
            );
            render(store.digest.payload, { force: true });
        } else {
            store.digest.needsRefresh = true;
            await loadDigest({ force: true });
        }
        toast.success(
            normalized.length === 1
                ? t('Story marked as digested')
                : t('{{total}} sources marked as digested', { total: normalized.length }),
            {
                actionLabel: t('Undo'),
                onAction: async () => {
                    await api.restoreDigested(normalized, mutationRange);
                    store.digest.needsRefresh = true;
                    await loadDigest({ force: true });
                },
            }
        );
    } catch (error) {
        store.digest.pendingMutationEvents = Math.max(0, store.digest.pendingMutationEvents - 1);
        if (button) {
            button.disabled = false;
            button.replaceChildren(...previous);
        }
        toast.error(t('Digested failed: {{error}}', { error: error.message }));
    } finally {
        button?.removeAttribute('aria-busy');
    }
}

async function exportDigest(format) {
    try {
        if (!store.digest.payload || store.digest.payload.variant !== store.ui.digestRange) {
            await loadDigest({ force: true });
        }
        const payload = store.digest.payload;
        if (!payload || payload.variant !== store.ui.digestRange)
            throw new Error(t('The selected digest is not available.'));
        const clusters = sortedClusters(payload);
        const artifact = createDigestExport(format, { variant: payload.variant, clusters });
        if (!(await downloadExport(artifact))) return;
        toast.success(countText('storiesExported', clusters.length));
    } catch (error) {
        toast.error(t('Export failed: {{error}}', { error: error.message }));
    }
}

function bindEvents() {
    bindExportMenu({
        root: dom.digest.exportMenu,
        trigger: dom.digest.exportTrigger,
        popover: dom.digest.exportPopover,
        onSelect: exportDigest,
    });
    dom.digest.range.addEventListener('click', async event => {
        const option = event.target.closest('[data-digest-range]');
        if (!option || option.dataset.digestRange === store.ui.digestRange) return;
        store.ui.digestRange = option.dataset.digestRange;
        localStorage.setItem(STORAGE_KEYS.digestRange, store.ui.digestRange);
        updateControls();
        store.digest.needsRefresh = true;
        await loadDigest({ force: true });
    });
    dom.digest.sort.addEventListener('click', event => {
        const option = event.target.closest('[data-digest-sort]');
        if (!option || option.dataset.digestSort === store.ui.digestSort) return;
        dom.digest.scroll.scrollTop = 0;
        store.ui.digestSort = option.dataset.digestSort;
        localStorage.setItem(STORAGE_KEYS.digestSort, store.ui.digestSort);
        updateControls();
        if (store.digest.payload) render(store.digest.payload, { force: true });
    });
    dom.digest.markAll.addEventListener('click', () => {
        const trigger = dom.digest.bulkMenu?.querySelector('[data-oj-dropdown-trigger]');
        if (trigger?.getAttribute('aria-expanded') === 'true') trigger.click();
        const ids = (store.digest.payload?.clusters || []).flatMap(cluster =>
            (cluster.items || []).map(item => item.id)
        );
        void markDigested(ids, dom.digest.markAll);
    });
    dom.digest.list.addEventListener('click', async event => {
        const action = event.target.closest('[data-action]');
        if (!action) return;
        const group = action.closest('.digest-cluster')?.storyGroup;
        if (group && ['story', 'follow', 'more'].includes(action.dataset.action)) {
            const { digestAction } = await import('./stories.js');
            await digestAction(group, action.dataset.action);
            return;
        }
        const card = action;
        event.preventDefault();
        event.stopPropagation();
        if (action.dataset.action === 'filter-source') await applySourceFilter(action.dataset);
        else if (action.dataset.action === 'filter-topic')
            await applyTopicFilter(action.dataset.topicSlug, { switchView: true });
        else if (action.dataset.action === 'external') openExternal(action.dataset.articleId, action.dataset.itemUrl);
        else if (action.dataset.action === 'read' && card?.dataset.articleId) openArticle(card.dataset.articleId);
        else if (action.dataset.action === 'read' && card?.dataset.itemUrl)
            window.open(card.dataset.itemUrl, '_blank', 'noopener,noreferrer');
        else if (action.dataset.action === 'save')
            await openListModal(normalizeIds(String(action.dataset.articleIds || '').split(',')));
        else if (action.dataset.action === 'digest')
            await markDigested(String(action.dataset.articleIds || '').split(','), action, { removeCluster: true });
    });
    window.addEventListener('keydown', event => {
        if (
            event.defaultPrevented ||
            document.querySelector('dialog[open], [data-oj-dropdown-trigger][aria-expanded="true"]')
        )
            return;
        if (event.key === 'Escape' && store.ui.activeView === 'digest' && isViewerOpen()) {
            event.preventDefault();
            closeViewer();
        }
    });
}

export async function initDigest() {
    if (initialized) return;
    initialized = true;
    store.digest.initialized = true;
    bindEvents();
    updateControls();
    await loadDigest({ force: true });
}
export function translateDigest() {
    if (store.digest.payload) render(store.digest.payload, { force: true });
    else updateControls();
}

export async function activateDigest() {
    if (!initialized) await initDigest();
    else if (store.digest.needsRefresh) await loadDigest({ silent: true });
}
export function restoreDigest({ top, article, focus }) {
    const index = renderQueue.findIndex(group => group.items.map(x => x.id).join(',') === article);
    while (store.digest.renderedCount <= index) renderNextBatch();
    dom.digest.scroll.scrollTop = top;
    const target = dom.digest.list.querySelectorAll('.digest-cluster')[index];
    (target?.querySelector('[data-action="' + (focus?.dataset.action || 'story') + '"]') || focus)?.focus({
        preventScroll: true,
    });
}
export function deactivateDigest() {
    store.digest.requestController?.abort();
}
export function markDigestDirty() {
    store.digest.needsRefresh = true;
}
