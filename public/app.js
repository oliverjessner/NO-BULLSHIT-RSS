import { bindMarkup, countText, language, setLanguage, t } from './js/i18n.js';
import { api } from './js/api/client.js';
import { getAppMetadata, initDesktop, invokeDesktop } from './js/services/desktop.js';
import { initDockNavigation } from './js/services/dock-navigation.js';
import { initArticleViewer } from './js/services/article-viewer.js';
import { closeEvents, initEvents } from './js/services/events.js';
import { initLayout } from './js/services/layout.js';
import { setFeeds, setLists, setTopics, store } from './js/state/store.js';
import { dom } from './js/ui/dom.js';
import { initModal } from './js/ui/modal.js';
import { initAbout } from './js/ui/about.js';
import { initNavigation, navigate } from './js/ui/navigation.js';
import { createAppSettings, initOJ, initSidebars, setSidebarCollapsed } from './js/ui/design-system.js';
import { initSelectDropdowns, syncSelectDropdown } from './js/ui/select-dropdown.js';
import { toast } from './js/ui/toast.js';
import {
    activateFeed,
    deactivateFeed,
    initFeed,
    loadArticles,
    markFeedDirty,
    refreshFeedReferences,
    translateFeed,
    renderFeedLayout,
    searchFromSelection,
} from './js/views/feed.js';
import { initFeedImport } from './js/views/feed-import.js';
import {
    initWatchdog,
    translateWatchdog,
    activateWatchdog,
    deactivateWatchdog,
    refreshWatchdogs,
    consumeWatchdogTarget,
} from './js/views/watchdog.js';

const controllers = new Map([
    ['main', { translate: translateFeed, activate: activateFeed, deactivate: deactivateFeed }],
    ['watchdog', { translate: translateWatchdog, activate: activateWatchdog, deactivate: deactivateWatchdog }],
]);
let activeController = 'main';
let settingsModule = null;
let activationId = 0;
let cleanupDesignSystem = () => {};
let cleanupDockNavigation = () => {};

async function loadReferences() {
    const results = await Promise.allSettled([api.feeds(), api.lists(), api.topics()]);
    setFeeds(results[0].status === 'fulfilled' ? results[0].value : []);
    setLists(results[1].status === 'fulfilled' ? results[1].value : []);
    setTopics(results[2].status === 'fulfilled' ? results[2].value?.topics : []);
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length) toast.error(countText('loadFailure', failures.length));
}

async function refreshReferences(kind) {
    if (kind === 'feeds') setFeeds(await api.feeds());
    if (kind === 'lists') setLists(await api.lists());
    if (kind === 'topics') setTopics((await api.topics())?.topics);
    refreshFeedReferences();
    settingsModule?.refreshSettingsReferences();
}

async function ensureController(name) {
    if (controllers.has(name)) return controllers.get(name);
    if (name === 'stories') {
        const { controller } = await import('./js/views/stories.js');
        controllers.set(name, controller);
        return controller;
    }
    if (name === 'analytics') {
        const module = await import('./js/views/analytics.js');
        const controller = {
            translate: module.translateAnalytics,
            activate: module.activateAnalytics,
            deactivate: module.deactivateAnalytics,
            dirty: module.markAnalyticsDirty,
            refresh: module.activateAnalytics,
        };
        controllers.set(name, controller);
        return controller;
    }
    if (name === 'digest') {
        const module = await import('./js/views/digest.js');
        const controller = {
            translate: module.translateDigest,
            activate: module.activateDigest,
            deactivate: module.deactivateDigest,
            dirty: module.markDigestDirty,
            refresh: () => module.loadDigest({ force: true, silent: true }),
        };
        controllers.set(name, controller);
        return controller;
    }
    if (name === 'rankings') {
        const module = await import('./js/views/rankings.js');
        const controller = {
            translate: module.translateRankings,
            activate: module.activateRankings,
            deactivate: module.deactivateRankings,
            dirty: module.markRankingsDirty,
            refresh: () => module.loadRankings({ force: true, silent: true }),
        };
        controllers.set(name, controller);
        return controller;
    }
    if (name === 'settings') {
        settingsModule = await import('./js/views/settings.js');
        const options = {
            onReferencesChanged: async () => refreshFeedReferences(),
            onFeedChanged: async () => {
                markFeedDirty();
                if (store.ui.activeView === 'main') await loadArticles({ force: true, showLoading: false });
            },
            onDigestChanged: markDigestDirty,
        };
        const controller = {
            translate: settingsModule.translateSettings,
            activate: () => settingsModule.activateSettings(options),
            deactivate: settingsModule.deactivateSettings,
        };
        controllers.set(name, controller);
        return controller;
    }
    return controllers.get('main');
}

async function activate(name) {
    const requestId = ++activationId;
    if (activeController !== name) controllers.get(activeController)?.deactivate?.();
    const controller = await ensureController(name);
    if (requestId !== activationId || store.ui.activeView !== name) {
        controller?.deactivate?.();
        return;
    }
    activeController = name;
    await controller.activate?.();
}

function markDigestDirty() {
    store.digest.needsRefresh = true;
    controllers.get('digest')?.dirty?.();
    if (store.ui.activeView === 'digest') void controllers.get('digest')?.refresh?.();
}

function markRankingsDirty() {
    store.rankings.needsRefresh = true;
    controllers.get('rankings')?.dirty?.();
    if (store.ui.activeView === 'rankings') void controllers.get('rankings')?.refresh?.();
}

function markAnalyticsDirty() {
    store.analytics.needsRefresh = true;
    controllers.get('analytics')?.dirty?.();
    if (store.ui.activeView === 'analytics') void controllers.get('analytics')?.refresh?.();
}

function setupLiveUpdates() {
    initEvents({
        storiesUpdated: () => {
            controllers.get('stories')?.refresh();
            markDigestDirty();
        },
        fetcharyErrorsUpdated: () => {
            void settingsModule?.refreshFetcharyErrors();
        },
        watchdogsUpdated: event => {
            void refreshWatchdogs(event);
            if (store.ui.activeView === 'settings')
                void settingsModule
                    ?.refreshWatchdogNotifications({ checkPermission: false })
                    .catch(error => toast.error(error.message));
        },
        fetchCompleted: () => {
            controllers.get('stories')?.fetched?.();
            markAnalyticsDirty();
            markFeedDirty();
            markDigestDirty();
            markRankingsDirty();
            if (store.ui.activeView === 'main') void loadArticles({ force: true, showLoading: false });
            void settingsModule?.refreshSettingsMeta();
        },
        rankingsUpdated: () => {
            markRankingsDirty();
            markAnalyticsDirty();
        },
        feedsUpdated: () => {
            markAnalyticsDirty();
            void refreshReferences('feeds');
            markFeedDirty();
            markDigestDirty();
            markRankingsDirty();
            if (store.ui.activeView === 'main') void loadArticles({ force: true, showLoading: false });
        },
        listsUpdated: () => void refreshReferences('lists'),
        listItemsUpdated: () => {
            markAnalyticsDirty();
            markFeedDirty();
            markRankingsDirty();
            if (store.ui.activeView === 'main') void loadArticles({ force: true, showLoading: false });
        },
        topicsUpdated: () => {
            markAnalyticsDirty();
            void refreshReferences('topics');
            void settingsModule?.reloadTopicRules();
        },
        digestSettingsUpdated: () => {
            markDigestDirty();
            markRankingsDirty();
            void settingsModule?.reloadDigestSettings();
        },
        bullshitRulesUpdated: () => {
            markAnalyticsDirty();
            markFeedDirty();
            markDigestDirty();
            markRankingsDirty();
            void settingsModule?.reloadBullshitRules();
        },
        articlesUpdated: () => {
            markAnalyticsDirty();
            markRankingsDirty();
            if (store.digest.pendingMutationEvents > 0) {
                store.digest.pendingMutationEvents -= 1;
                return;
            }
            markDigestDirty();
        },
    });
}

async function init() {
    initDesktop();
    const cleanupSidebar = initSidebars(dom.nav);
    const narrow = matchMedia('(max-width: 35rem)');
    const onResize = event => {
        if (event.matches) setSidebarCollapsed(dom.nav, true);
    };
    narrow.addEventListener('change', onResize);
    const translateMarkup = bindMarkup(document.body);
    const metadata = await getAppMetadata().catch(() => ({ appName: 'NO BULLSHIT RSS' }));
    const identity = { ...metadata, logo: '/images/logo/logo.png' };
    const about = initAbout(identity);
    const settings = createAppSettings({ ...identity, onAbout: about.open });
    document.getElementById('app-settings').append(settings.node);
    function applyLanguage(value) {
        setLanguage(value);
        document.documentElement.lang = language();
        translateMarkup();
        void invokeDesktop('set_app_language', { language: language() }).catch(console.error);
    }
    applyLanguage(settings.language());
    function changeLanguage(event) {
        applyLanguage(event.detail.language);
        controllers.forEach(controller => controller.translate?.());
        document.querySelectorAll('select[data-oj-select-dropdown]').forEach(syncSelectDropdown);
    }
    settings.node.addEventListener('oj:languagechange', changeLanguage);
    const cleanupSelectDropdowns = initSelectDropdowns();
    const cleanupOJ = initOJ();
    cleanupDesignSystem = () => {
        settings.node.removeEventListener('oj:languagechange', changeLanguage);
        about.dispose();
        cleanupOJ();
        narrow.removeEventListener('change', onResize);
        cleanupSidebar();
        cleanupSelectDropdowns();
        settings.dispose();
        settings.node.remove();
    };
    initLayout({ onChange: renderFeedLayout });
    initArticleViewer();
    initNavigation(activate);
    // Keep navigation links inactive until startup metadata and click handlers are ready.
    dom.nav.inert = false;
    initModal({
        onSaved: async () => {
            markAnalyticsDirty();
            markFeedDirty();
            markRankingsDirty();
            if (store.ui.activeView === 'main') await loadArticles({ force: true, showLoading: false });
        },
    });
    initFeedImport({
        onImported: async () => {
            markAnalyticsDirty();
            await refreshReferences('feeds');
            markFeedDirty();
            markDigestDirty();
            if (store.ui.activeView === 'main') await loadArticles({ force: true, showLoading: false });
        },
    });
    await loadReferences();
    await initFeed();
    await initWatchdog();
    setupLiveUpdates();
    await consumeWatchdogTarget();
    window.__nbsSearchSelection = searchFromSelection;
    cleanupDockNavigation = initDockNavigation(navigate);
}

function cleanup() {
    cleanupDockNavigation();
    cleanupDesignSystem();
    closeEvents();
    controllers.forEach(controller => controller.deactivate?.());
}

window.addEventListener('beforeunload', cleanup);
window.addEventListener('pagehide', cleanup);

init().catch(error => {
    console.error('Frontend initialization failed:', error);
    const state = document.getElementById('articles-state');
    if (state) state.textContent = t('Error: {{error}}', { error: error.message });
});
