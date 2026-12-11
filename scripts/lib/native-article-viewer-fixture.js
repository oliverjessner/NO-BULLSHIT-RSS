// Injected only by the debug native-viewer-qa feature. This never mocks native IPC.
(async () => {
    const config = window.__NBS_NATIVE_QA_CONFIG;
    if (!config || window.__nbsNativeViewerQaRunning) return;
    window.__nbsNativeViewerQaRunning = true;
    const invoke = (command, args = {}) => window.__TAURI__.core.invoke(command, args);
    const records = [];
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
        const id = { main: 'article-viewer', digest: 'digest-article-viewer', rankings: 'rankings-article-viewer', analytics: 'analytics-article-viewer' }[view];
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
        const row = document.querySelector('#articles-list .feed-card[data-article-id]');
        require(row, 'Feed fixture has no first article');
        row.focus({ preventScroll: true });
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await waitFor(() => !document.getElementById('article-viewer').classList.contains('hide'), 'real Feed viewer opening');
        await waitFor(async () => {
            const geometry = await invoke('native_viewer_qa_inspect', { snapshot: false });
            return geometry.article && !geometry.article.hidden;
        }, 'actual native child view visibility');
        await waitFor(async () => (await (await fetch(`${config.fixtureOrigin}/paint-state`, { cache: 'no-store' })).json()).painted > 0, 'native article page painted');
    }
    try {
        await waitFor(() => window.__TAURI__?.core && document.querySelectorAll('#articles-list .feed-card[data-article-id]').length >= 50, 'isolated native Feed fixture');
        calibrate();
        await invoke('native_viewer_qa_resize', { width: 1440, height: 1000 });
        await pause(300);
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
        await click('.nav-link[data-view="digest"]');
        await pause(200);
        const { openArticle } = await import('/js/services/article-viewer.js');
        openArticle(1);
        await capture('digest', 'digest');
        await invoke('native_viewer_qa_resize', { width: 1440, height: 1000 });
        await click('.nav-link[data-view="main"]');
        await capture('returned-feed');
        await invoke('native_viewer_qa_finish', { report: { ok: true, runId: config.runId, records, userAgent: navigator.userAgent } });
    } catch (error) {
        await fetch(`${config.fixtureOrigin}/bootstrap-error`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ runId: config.runId, error: error?.stack || String(error), completedStages: records.map(record => record.label) }) }).catch(() => {});
        try {
            const native = await invoke('native_viewer_qa_inspect', { snapshot: true });
            records.push({ label: 'failure', native });
        } catch { /* Retain the original native QA failure. */ }
        await invoke('native_viewer_qa_finish', { report: { ok: false, runId: config.runId, error: error?.stack || String(error), records } }).catch(console.error);
    }
})();
