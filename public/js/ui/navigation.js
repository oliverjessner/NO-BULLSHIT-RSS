import { dom } from './dom.js';
import { store } from '../state/store.js';
import { closeViewer, renderViewer } from '../services/article-viewer.js';

let activateView = async () => {};
let scrollScheduled = false;

export function isViewActive(name) { return store.ui.activeView === name; }

export async function navigate(name) {
    if (!Object.hasOwn(dom.views, name) || !dom.views[name]) return;
    if (store.ui.activeView !== name) closeViewer();
    store.ui.activeView = name;
    dom.navLinks.forEach(link => {
        const active = link.dataset.view === name;
        link.classList.toggle('is-active', active);
        if (active) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
    Object.entries(dom.views).forEach(([key, view]) => {
        view.classList.toggle('is-active', key === name);
        view.hidden = key !== name;
    });
    window.scrollTo(0, 0);
    updateStickyUi();
    renderViewer();
    await activateView(name);
}

function updateStickyUi() {
    const top = window.scrollY || document.documentElement.scrollTop || 0;
    dom.settings.tabsWrap?.classList.toggle('is-scrolled', store.ui.activeView === 'settings' && top > 2);
    dom.digest.header?.classList.toggle('is-scrolled', store.ui.activeView === 'digest' && top > 2);
    dom.rankings.header?.classList.toggle('is-scrolled', store.ui.activeView === 'rankings' && top > 2);
    const feedTop = Math.max(top, dom.feed.scroll?.scrollTop || 0);
    dom.feed.backToTop?.classList.toggle('hide', !(store.ui.activeView === 'main' && feedTop > 480));
}

export function initNavigation(onActivate) {
    activateView = onActivate;
    dom.home?.addEventListener('click', event => {
        event.preventDefault();
        void navigate('main').catch(error => console.error('Could not open Feed:', error));
    });
    dom.nav?.addEventListener('click', event => {
        const link = event.target.closest('.nav-link[data-view]');
        if (link) {
            event.preventDefault();
            void navigate(link.dataset.view).catch(error => {
                console.error(`Could not activate ${link.dataset.view} view:`, error);
            });
        }
    });
    const scheduleStickyUi = () => {
        if (scrollScheduled) return;
        scrollScheduled = true;
        queueMicrotask(() => { scrollScheduled = false; updateStickyUi(); });
    };
    window.addEventListener('scroll', scheduleStickyUi, { passive: true });
    dom.feed.scroll?.addEventListener('scroll', scheduleStickyUi, { passive: true });
    updateStickyUi();
}
