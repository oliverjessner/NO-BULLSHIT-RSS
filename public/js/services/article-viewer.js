import { t } from '../i18n.js';
import { dom } from '../ui/dom.js';
import { store } from '../state/store.js';
import { STORAGE_KEYS } from '../config.js';
import { hide, setPressed, show, text } from '../utils/dom.js';
import { normalizeArticleUrl } from '../utils/format.js';
import { createViewerSync, invokeDesktop, isDesktop, openBrowser } from './desktop.js';

const viewerState = { open: false, url: null, articleId: null, title: t('Article viewer'), message: '' };
const viewerContexts = { main: dom.viewer.feed, digest: dom.viewer.digest, rankings: dom.viewer.rankings, analytics: dom.viewer.analytics };
let lastNativePayload;
let nativeViewportRevision = 0;
const syncNative = createViewerSync(async payload => {
    const key = JSON.stringify([nativeViewportRevision, payload]);
    if (key === lastNativePayload) return;
    await invokeDesktop('sync_article_viewer', payload);
    lastNativePayload = key;
});
let layoutScheduled = false;
let feedSplit = false;
let feedActive = store.ui.activeView === 'main';
let feedPosition = 0;
let feedScrollTransfer = null;

function prepareFeedSplit() {
    const active = store.ui.activeView === 'main';
    const split = active && viewerState.open && Boolean(window.matchMedia?.('(min-width: 72rem)').matches);
    if (split !== feedSplit) {
        feedSplit = split;
        feedScrollTransfer = active ? { split, top: feedPosition } : null;
    }
    feedActive = active;
}

function restoreFeedScroll() {
    const transfer = feedScrollTransfer;
    feedScrollTransfer = null;
    if (!transfer || store.ui.activeView !== 'main' || !dom.feed.scroll) return;
    if (transfer.split) {
        window.scrollTo(0, 0);
        dom.feed.scroll.scrollTop = transfer.top;
        if (transfer.articleId != null) {
            dom.feed.list.querySelector(`[data-article-id="${transfer.articleId}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        }
        feedPosition = dom.feed.scroll.scrollTop;
    } else {
        window.scrollTo(0, transfer.top);
        feedPosition = window.scrollY;
    }
}

function sizeViewer(context) {
    if (!viewerState.open || !viewerState.url || !context || context.panel.classList.contains('hide')) return;
    if (context === viewerContexts.main && feedSplit) {
        context.frame.style.removeProperty('block-size');
        return;
    }
    const panel = context.panel.getBoundingClientRect();
    const frame = context.frame.getBoundingClientRect();
    if (!panel.width || !frame.width) return;
    const primary = context.layout.firstElementChild.getBoundingClientRect();
    const style = getComputedStyle(context.panel);
    const padding = parseFloat(style.paddingBottom) || 0;
    const bottom = padding + (parseFloat(style.borderBottomWidth) || 0);
    let trailing = 0;
    for (let ancestor = context.layout; ancestor; ancestor = ancestor.parentElement) {
        const outer = getComputedStyle(ancestor);
        trailing += (parseFloat(outer.paddingBottom) || 0) + (parseFloat(outer.borderBottomWidth) || 0)
            + (parseFloat(outer.marginBottom) || 0);
    }
    const split = panel.left >= primary.right;
    // A stacked viewer follows the article list. Keep it reachable in page flow
    // until it is scrolled into view, rather than collapsing its offscreen frame.
    const header = document.querySelector('.app-header')?.getBoundingClientRect().height || 0;
    const top = split ? Math.max(0, frame.top) : header + padding + frame.top - panel.top;
    // Reserve ancestor spacing too, so a viewer taller than its article list
    // cannot create extra page scrolling that would grow the viewer again.
    const height = `${Math.max(0, Math.floor(window.innerHeight - top - bottom - Math.max(padding, trailing)))}px`;
    if (context.frame.style.blockSize !== height) context.frame.style.blockSize = height;
}

function scheduleViewerLayout() {
    prepareFeedSplit();
    if (layoutScheduled) return;
    layoutScheduled = true;
    // WebKit can suspend rAF in the main view when a child webview overlaps it.
    // Size the frame before synchronizing its native bounds in the same task.
    queueMicrotask(() => {
        layoutScheduled = false;
        restoreFeedScroll();
        const context = viewerContexts[store.ui.activeView];
        sizeViewer(context);
        if (!isDesktop) return;
        if (!context) { void syncNative({ url: null, bounds: null }); return; }
        const rect = context.frame.getBoundingClientRect();
        const visible = viewerState.open && viewerState.url
            && !document.querySelector('dialog[open]') && !context.panel.classList.contains('hide');
        const x = Math.max(0, rect.left), y = Math.max(0, rect.top);
        const width = Math.min(window.innerWidth, rect.right) - x;
        const height = Math.min(window.innerHeight, rect.bottom) - y;
        void syncNative(visible && width > 0 && height > 0
            ? { url: viewerState.url, bounds: { x, y, width, height } }
            : { url: null, bounds: null });
    });
}

function articleById(id) {
    const normalized = Number(id);
    const active = store.ui.activeView === 'main' ? store.feed : store[store.ui.activeView];
    return active?.articlesById?.get(normalized) || store.feed.articlesById.get(normalized)
        || store.digest.articlesById.get(normalized) || store.rankings.articlesById.get(normalized) || null;
}

function setActiveCards() {
    for (const card of document.querySelectorAll('[data-article-id].feed-card, [data-article-id].digest-item-card')) {
        const inActiveView = card.closest(`#view-${store.ui.activeView}`);
        card.classList.toggle('is-active', viewerState.open && Boolean(inActiveView) && Number(card.dataset.articleId) === viewerState.articleId);
    }
}

export function renderViewer() {
    if (feedActive && store.ui.activeView === 'main') {
        feedPosition = feedSplit ? dom.feed.scroll?.scrollTop || 0 : window.scrollY || document.documentElement.scrollTop || 0;
    }
    prepareFeedSplit();
    for (const [view, context] of Object.entries(viewerContexts)) {
        if (!context?.layout || !context.panel || !context.frame) continue;
        const visible = viewerState.open && store.ui.activeView === view;
        context.layout.dataset.viewerWidth = store.ui.viewerWidth;
        context.layout.classList.toggle('is-viewer-open', visible);
        text(context.title, viewerState.title);
        if (!visible) {
            hide(context.panel); hide(context.frame); hide(context.message);
            context.frame.removeAttribute('src'); context.frame.removeAttribute('data-loaded-url');
            context.frame.style.removeProperty('block-size');
            continue;
        }
        show(context.panel);
        if (viewerState.url) {
            if (context.frame.dataset.loadedUrl !== viewerState.url) {
                if (!isDesktop) context.frame.src = viewerState.url;
                context.frame.dataset.loadedUrl = viewerState.url;
            }
            hide(context.message); show(context.frame);
        } else {
            context.frame.removeAttribute('src'); context.frame.removeAttribute('data-loaded-url');
            context.frame.style.removeProperty('block-size');
            hide(context.frame); text(context.message, viewerState.message || t('No article selected.')); show(context.message);
        }
    }
    setPressed(dom.viewer.widthOptions, option => option.dataset.viewerWidth === store.ui.viewerWidth);
    setActiveCards();
    scheduleViewerLayout();
}

export function openArticle(id) {
    const article = articleById(id);
    if (!article) return;
    const enteringFeed = !viewerState.open && store.ui.activeView === 'main';
    viewerState.open = true;
    viewerState.articleId = Number(article.id);
    viewerState.url = normalizeArticleUrl(article.url);
    viewerState.title = String(article.title || t('Untitled'));
    viewerState.message = viewerState.url ? '' : t('This article has no valid URL for the in-app viewer.');
    renderViewer();
    // Narrower split rows can move the selected article beyond its old page
    // position. Reveal it once when opening, preserving later Feed browsing.
    if (enteringFeed && feedScrollTransfer?.split) feedScrollTransfer.articleId = viewerState.articleId;
}

export function openExternal(id, fallbackUrl = '') {
    const article = articleById(id);
    const url = normalizeArticleUrl(article?.url || fallbackUrl);
    if (url) { void openBrowser(url).catch(console.error); return; }
    viewerState.open = true; viewerState.articleId = Number(article?.id) || null; viewerState.url = null;
    viewerState.title = article?.title || t('Untitled'); viewerState.message = t('This article has no valid URL to open externally.');
    renderViewer();
}

export function closeViewer() {
    Object.assign(viewerState, { open: false, url: null, articleId: null, title: t('Article viewer'), message: '' });
    renderViewer();
}

export function isViewerOpen() { return viewerState.open; }

export function initArticleViewer() {
    if (isDesktop) {
        document.documentElement.classList.add('is-desktop');
        for (const context of Object.values(viewerContexts)) {
            if (!context?.frame) continue;
            context.frame.removeAttribute('src');
            context.frame.style.pointerEvents = 'none';
            context.frame.style.visibility = 'hidden';
        }
    }
    const resize = new ResizeObserver(scheduleViewerLayout);
    resize.observe(document.body);
    for (const context of Object.values(viewerContexts)) {
        if (!context?.layout || !context.panel) continue;
        resize.observe(context.layout);
        resize.observe(context.layout.parentElement);
        resize.observe(context.panel.firstElementChild);
    }
    // Ignore our frame style writes so sizing does not trigger itself.
    new MutationObserver(scheduleViewerLayout).observe(document.body, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'class', 'hidden'],
    });
    window.addEventListener('resize', () => {
        // The native safe area can change even when CSS client bounds do not.
        nativeViewportRevision += 1;
        scheduleViewerLayout();
    });
    dom.feed.scroll?.addEventListener('scroll', () => {
        if (feedSplit) feedPosition = dom.feed.scroll.scrollTop;
    }, { passive: true });
    window.addEventListener('scroll', () => {
        if (!feedSplit && store.ui.activeView === 'main') feedPosition = window.scrollY;
    }, { passive: true });
    document.addEventListener('scroll', scheduleViewerLayout, true);
    Object.values(viewerContexts).forEach(context => context.hide?.addEventListener('click', closeViewer));
    dom.viewer.widthOptions.forEach(option => option.addEventListener('click', () => {
        const width = ['35', '50'].includes(option.dataset.viewerWidth) ? option.dataset.viewerWidth : '50';
        store.ui.viewerWidth = width;
        localStorage.setItem(STORAGE_KEYS.viewerWidth, width);
        renderViewer();
    }));
    renderViewer();
}
