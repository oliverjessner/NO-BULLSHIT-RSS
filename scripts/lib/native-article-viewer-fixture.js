// Injected only by the debug native-viewer-qa feature. This never mocks native IPC.
(async () => {
    const config = window.__NBS_NATIVE_QA_CONFIG;
    if (!config || window.__nbsNativeViewerQaRunning) return;
    window.__nbsNativeViewerQaRunning = true;
    const invoke = (command, args = {}) => window.__TAURI__.core.invoke(command, args);
    const checkpointKey = `nbs.native-viewer-qa.continuation.${config.runId}`;
    const checkpoint = JSON.parse(localStorage.getItem(checkpointKey) || 'null');
    const resumed = checkpoint?.runId === config.runId && checkpoint.phase === 'dock-window-recreated';
    const records = resumed ? checkpoint.records : [];
    const dockMenus = resumed ? checkpoint.dockMenus : [];
    let invalidDockRejected = resumed ? checkpoint.invalidDockRejected : false;
    const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
    const require = (condition, message) => { if (!condition) throw new Error(message); };
    async function waitFor(check, label) {
        const deadline = Date.now() + (config.timeoutMs || 20_000);
        while (Date.now() < deadline) {
            if (await check()) return;
            await pause(50);
        }
        throw new Error(`Timed out: ${label}`);
    }
    function rect(node) {
        const r = node.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    }
    function calibrate() {
        for (const [name, color, position] of [
            ['origin', '#ff4000', { left: '0px', top: '0px' }],
            ['horizontal', '#00ff40', { right: '0px', top: '0px' }],
            ['vertical', '#4000ff', { left: '0px', bottom: '0px' }],
        ]) {
            let marker = document.getElementById(`native-qa-${name}`);
            if (!marker) {
                marker = document.createElement('div');
                marker.id = `native-qa-${name}`;
                marker.setAttribute('aria-hidden', 'true');
                document.body.append(marker);
            }
            Object.assign(marker.style, { all: 'initial', display: 'block', position: 'fixed', width: '12px', height: '12px', zIndex: '2147483647', pointerEvents: 'none', background: color, ...position });
        }
    }
    function measure(view = 'main') {
        const id = { main: 'article-viewer', digest: 'digest-article-viewer', stories: 'stories-article-viewer', rankings: 'rankings-article-viewer', analytics: 'analytics-article-viewer' }[view];
        const panel = document.getElementById(id);
        const frame = document.getElementById(`${id}-frame`);
        const style = getComputedStyle(panel);
        const scroll = document.querySelector('#view-main .articles-scroll');
        return {
            view, viewport: { width: innerWidth, height: innerHeight, devicePixelRatio }, scroll: { document: scrollY, feed: scroll.scrollTop },
            panel: rect(panel), header: rect(panel.querySelector('.article-viewer-header')), frame: rect(frame),
            border: Object.fromEntries(['Left', 'Right', 'Bottom'].map(side => [side.toLowerCase(), parseFloat(style[`border${side}Width`]) || 0])),
            calibration: Object.fromEntries(['origin', 'horizontal', 'vertical'].map(name => [name, rect(document.getElementById(`native-qa-${name}`))])),
            title: document.getElementById(`${id}-title`).textContent,
        };
    }
    async function capture(label, view = 'main', visible = true) {
        // Main-view rAF may be suspended behind a sibling WKWebView.
        await pause(250);
        const dom = measure(view);
        await fetch(`${config.fixtureOrigin}/stage`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ runId: config.runId, label, visible, dom }) });
        const native = await invoke('native_viewer_qa_inspect', { snapshot: true });
        require(native.screenshotPath || native.snapshot?.path, `${label}: native bitmap unavailable: ${native.snapshotError || 'no snapshot path'}`);
        const record = { label, visible, dom, native };
        records.push(record);
        if (visible) {
            require(native.article && !native.article.hidden, `${label}: actual native article view is hidden`);
            require(native.articleInContent && native.articleInMain, `${label}: actual native article geometry is missing`);
        } else {
            require(!native.article || native.article.hidden, `${label}: actual native article view remained visible`);
        }
        return record;
    }
    async function click(selector) {
        const node = document.querySelector(selector);
        require(node, `Missing QA control ${selector}`);
        node.click();
        await pause(150);
    }
    async function openFirst() {
        const previous = await invoke('native_viewer_qa_inspect', { snapshot: false });
        const paintedBefore = (await (await fetch(`${config.fixtureOrigin}/paint-state`, { cache: 'no-store' })).json()).painted;
        const row = document.querySelector('#articles-list .feed-card[data-article-id]');
        require(row, 'Feed fixture has no first article');
        row.focus({ preventScroll: true });
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await waitFor(() => !document.getElementById('article-viewer').classList.contains('hide'), 'real Feed viewer opening');
        await waitFor(async () => {
            const geometry = await invoke('native_viewer_qa_inspect', { snapshot: false });
            return geometry.article && !geometry.article.hidden;
        }, 'actual native child view visibility');
        await waitFor(async () => (await (await fetch(`${config.fixtureOrigin}/paint-state`, { cache: 'no-store' })).json()).painted > (previous.article ? 0 : paintedBefore), 'native article page painted');
    }

    const views = ['main', 'digest', 'stories', 'rankings', 'watchdog', 'analytics', 'settings'];
    async function active(view) {
        await waitFor(() => document.getElementById(`view-${view}`).classList.contains('is-active'), `navigation to ${view}`);
    }
    async function closed(label) {
        const { isViewerOpen } = await import('/js/services/article-viewer.js');
        require(!isViewerOpen(), `${label}: menu transition retained the article viewer state`);
        require([...document.querySelectorAll('.article-viewer')].every(node => node.classList.contains('hide')), `${label}: a shared article panel stayed open`);
        require([...document.querySelectorAll('.article-viewer-frame')].every(node => !node.hasAttribute('src') && !node.hasAttribute('data-loaded-url')), `${label}: closed article frames retained their URLs`);
        await waitFor(async () => {
            const native = await invoke('native_viewer_qa_inspect', { snapshot: false });
            return !native.article || native.article.hidden;
        }, `${label}: actual native article hides`);
        return capture(label, 'main', false);
    }
    async function sidebar(view) {
        await click(`.nav-link[data-view="${view}"]`);
        await active(view);
    }
    async function expectWatchdogCount(count) {
        const label = count > 99 ? '99+' : String(count);
        const title = count ? `Watchdog (${count})` : 'Watchdog';
        await waitFor(async () => {
            const menu = await invoke('native_viewer_qa_dock_menu');
            const badge = document.getElementById('watchdog-nav-badge');
            return menu.badge === (count ? label : '') && menu.items.find(item => item.view === 'watchdog')?.title === title
                && badge.hidden === (count === 0) && badge.textContent === label;
        }, `Watchdog sidebar, Dock badge and menu for ${count} unread matches`);
    }
    async function dock(view, windowAction) {
        const args = { ...(view ? { view } : {}), ...(windowAction ? { windowAction } : {}) };
        const menu = await invoke('native_viewer_qa_dock_menu', args);
        require(JSON.stringify(menu.items.map(item => item.view)) === JSON.stringify(views), 'Actual Dock menu does not expose all seven routes in order');
        require(JSON.stringify(menu.titles) === JSON.stringify(['Feed', 'Digest', 'Stories', 'Most read', 'Watchdog', 'Analytics', 'Settings']), 'Actual Dock menu labels changed');
        require(menu.delegatePreserved && menu.items.every(item => item.enabled && item.hasTarget && item.hasAction), 'Actual Dock menu delegate or native targets are missing');
        if (view) {
            require(menu.performed && menu.selected === view, `Actual Dock menu failed to perform ${view}`);
            await active(view);
        }
        dockMenus.push({ requestedView: view || null, windowAction: windowAction || null, ...menu });
        return menu;
    }
    async function finish() {
        localStorage.removeItem(checkpointKey);
        await invoke('native_viewer_qa_finish', { report: { ok: true, runId: config.runId, records, dockMenus, invalidDockRejected, closedWindowResumed: resumed, userAgent: navigator.userAgent } });
    }

    try {
        await waitFor(() => window.__TAURI__?.core && document.querySelectorAll('#articles-list .feed-card[data-article-id]').length >= 50, 'isolated native Feed fixture');
        calibrate();
        await invoke('native_viewer_qa_resize', { width: 1440, height: 1000 });
        await pause(300);
        if (resumed) {
            await active('analytics');
            await closed('dock-window-recreated');
            await dock();
            const { openArticle } = await import('/js/services/article-viewer.js');
            openArticle(1);
            await capture('dock-recreated-analytics-open', 'analytics');
            await dock('main');
            await closed('dock-recreated-return-feed');
            await openFirst();
            await capture('dock-recreated-feed-open');
            await finish();
            return;
        }
        if (document.getElementById('feed-layout-switch').checked) await click('#feed-layout-switch');
        await waitFor(() => document.querySelectorAll('#articles-list tbody > tr').length >= 50, 'compact native Feed');
        await openFirst();
        await capture('compact-50');
        await click('#article-viewer [data-viewer-width="35"]');
        await capture('compact-35');
        const scroll = document.querySelector('#view-main .articles-scroll');
        scroll.scrollBy({ top: 1000, behavior: 'instant' });
        await pause(200);
        require(scroll.scrollTop > 480 && scrollY === 0, 'Native fixture Feed did not scroll independently');
        await capture('compact-35-feed-scrolled');
        await click('#article-viewer [data-viewer-width="50"]');
        await capture('compact-50-feed-scrolled');
        await invoke('native_viewer_qa_resize', { width: 1280, height: 720 });
        await capture('compact-short');
        await click('#feed-layout-switch');
        await waitFor(() => document.querySelector('#articles-list article.feed-card'), 'native Cards layout');
        await capture('cards-short');
        await click('#article-viewer-hide');
        await capture('hidden', 'main', false);
        scroll.scrollTop = 0;
        window.scrollTo(0, 0);
        await openFirst();
        await capture('reopened-cards');
        await click('#articles-list .feed-card .article-save-btn');
        await waitFor(() => document.getElementById('modal-backdrop').open, 'actual save dialog');
        await capture('save-dialog', 'main', false);
        await click('#modal-cancel');
        await capture('after-save-dialog');
        const { navigate } = await import('/js/ui/navigation.js');
        const { openArticle, isViewerOpen } = await import('/js/services/article-viewer.js');
        await sidebar('main');
        for (const invalid of ['not-a-view', 'constructor', 'toString', '__proto__']) await navigate(invalid);
        require(isViewerOpen(), 'Same-view and invalid sidebar navigation closed the viewer');
        await capture('sidebar-same-invalid');
        for (const destination of views.slice(1)) {
            await openFirst();
            await sidebar(destination);
            await closed(`sidebar-${destination}`);
            await sidebar('main');
            await closed(`sidebar-return-${destination}`);
            if (['digest', 'stories', 'rankings', 'analytics'].includes(destination)) {
                await sidebar(destination);
                openArticle(1);
                await capture(`explicit-${destination}`, destination);
                await sidebar('main');
                await closed(`explicit-return-${destination}`);
            }
        }
        await invoke('native_viewer_qa_resize', { width: 1440, height: 1000 });
        const { api } = await import('/js/api/client.js');
        const one = await api.createWatchdog({ name: 'Dock single', includeAny: ['accessible, private and repairable'], includeHistory: true });
        await expectWatchdogCount(1);
        await invoke('set_app_language', { language: 'de' });
        await expectWatchdogCount(1);
        const germanMenu = await invoke('native_viewer_qa_dock_menu', {});
        require(JSON.stringify(germanMenu.titles) === JSON.stringify(['Feed', 'Überblick', 'Stories', 'Meistgelesen', 'Watchdog (1)', 'Analysen', 'Einstellungen']), 'Actual Dock menu did not switch to German');
        await invoke('set_app_language', { language: 'en' });
        const many = await api.createWatchdog({ name: 'Dock many', includeAny: ['Isolated Feed browser fixture'], includeHistory: true });
        require(many.historicalCount > 99, 'Dock fixture needs more than 99 matches');
        await expectWatchdogCount(many.historicalCount + 1);
        await api.deleteWatchdog(many.watchdog.id);
        await expectWatchdogCount(1);
        await api.deleteWatchdog(one.watchdog.id);
        await expectWatchdogCount(0);
        await dock();
        await openFirst();
        await dock('main');
        for (const invalid of ['not-a-view', 'constructor', 'toString', '__proto__']) {
            let rejected = false;
            try { await invoke('native_viewer_qa_dock_menu', { view: invalid }); }
            catch { rejected = true; }
            require(rejected && isViewerOpen(), `Invalid Dock request ${invalid} did not retain the article`);
        }
        invalidDockRejected = true;
        require(isViewerOpen(), 'Same-view Dock request did not retain the article');
        await capture('dock-same-invalid');
        for (const destination of views.slice(1)) {
            await openFirst();
            await dock(destination);
            await closed(`dock-${destination}`);
            if (destination === 'analytics') {
                openArticle(1);
                await capture('dock-analytics-explicit', 'analytics');
            }
            await dock('main');
            await closed(`dock-return-${destination}`);
        }
        for (const [windowAction, destination] of [['hide', 'settings'], ['minimize', 'analytics']]) {
            await openFirst();
            await dock(destination, windowAction);
            const restored = await closed(`dock-restored-${windowAction}`);
            require(restored.native.window.visible && restored.native.window.miniaturized === false, `Dock did not restore the ${windowAction} window`);
            const restoredMenu = await dock();
            require(!restoredMenu.appHidden && restoredMenu.windowVisible && restoredMenu.windowMinimized === false, `Dock left the application hidden or minimized after ${windowAction}`);
            await dock('main');
            await closed(`dock-restored-return-${windowAction}`);
        }
        await openFirst();
        // Closing the native window destroys this realm. Its replacement resumes
        // only the final phase, retaining the already collected real snapshots.
        localStorage.setItem(checkpointKey, JSON.stringify({ runId: config.runId, phase: 'dock-window-recreated', records, dockMenus, invalidDockRejected }));
        void invoke('native_viewer_qa_dock_menu', { view: 'analytics', windowAction: 'close' }).catch(error => {
            void fetch(`${config.fixtureOrigin}/bootstrap-error`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ runId: config.runId, error: `Dock close handoff: ${error}`, completedStages: records.map(record => record.label) }) });
        });
        return;

    } catch (error) {
        const detail = `${error?.message || String(error)}\n${error?.stack || ''}`;
        await fetch(`${config.fixtureOrigin}/bootstrap-error`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ runId: config.runId, error: detail, completedStages: records.map(record => record.label) }) }).catch(() => {});
        try {
            const native = await invoke('native_viewer_qa_inspect', { snapshot: true });
            records.push({ label: 'failure', native });
        } catch { /* Retain the original native QA failure. */ }
        await invoke('native_viewer_qa_finish', { report: { ok: false, runId: config.runId, error: detail, records, dockMenus, invalidDockRejected, closedWindowResumed: resumed } }).catch(console.error);
    }
})();
