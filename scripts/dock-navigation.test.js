import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const settle = () => new Promise(setImmediate);
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};

test('Dock navigation consumes startup requests and remains responsive after errors or disposal', async t => {
    const previous = { window: globalThis.window, native: globalThis.__TAURI__, errors: globalThis.__dockErrors };
    let take = async () => null;
    globalThis.window = new EventTarget();
    globalThis.__dockErrors = [];
    globalThis.__TAURI__ = { core: { invoke: async command => {
        assert.equal(command, 'dock_take_request');
        return take();
    } } };
    const url = new URL('../public/js/services/dock-navigation.js', import.meta.url);
    const toast = `data:text/javascript,${encodeURIComponent('export const toast = { error: message => globalThis.__dockErrors.push(message) };')}`;
    const source = (await readFile(url, 'utf8'))
        .replace("'../i18n.js'", JSON.stringify(new URL('../i18n.js', url).href))
        .replace("'./desktop.js'", JSON.stringify(new URL('./desktop.js', url).href))
        .replace("'../ui/toast.js'", JSON.stringify(toast));
    const { initDockNavigation } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
    const selected = () => window.dispatchEvent(new Event('nbs:dock-navigation'));
    try {
        await t.test('startup selection is consumed once and unknown destinations are ignored', async t => {
            let pending = 'analytics';
            take = async () => { const destination = pending; pending = null; return destination; };
            const calls = [];
            const cleanup = initDockNavigation(async name => { calls.push(name); });
            t.after(cleanup);
            await settle();
            assert.deepEqual(calls, ['analytics']);
            selected(); await settle();
            pending = 'invalid'; selected(); await settle();
            pending = 'settings'; selected(); await settle();
            assert.deepEqual(calls, ['analytics', 'settings']);
            cleanup();
        });
        await t.test('a newer Dock selection can open while the previous view is loading or failing', async t => {
            const activation = deferred();
            const requests = ['digest', 'settings'];
            take = async () => requests.shift() ?? null;
            const calls = [];
            const cleanup = initDockNavigation(async name => {
                calls.push(name);
                if (name === 'digest') await activation.promise;
            });
            t.after(cleanup);
            await settle();
            assert.deepEqual(calls, ['digest']);
            selected();
            await settle();
            assert.deepEqual(calls, ['digest', 'settings'], 'A slow view must not block the next Dock selection');
            activation.reject(new Error('Digest failed to load'));
            await settle();
            assert.deepEqual(calls, ['digest', 'settings']);
            assert.match(globalThis.__dockErrors.at(-1), /Digest failed to load/);
            cleanup();
        });
        await t.test('disposing while IPC is pending prevents a late route change', async t => {
            const request = deferred();
            let reads = 0;
            take = () => { reads++; return request.promise; };
            const calls = [];
            const cleanup = initDockNavigation(async name => { calls.push(name); });
            t.after(cleanup);
            await settle();
            cleanup();
            request.resolve('watchdog'); await settle();
            selected(); await settle();
            assert.deepEqual(calls, []);
            assert.equal(reads, 1);
        });
    } finally {
        globalThis.window = previous.window;
        globalThis.__TAURI__ = previous.native;
        globalThis.__dockErrors = previous.errors;
    }
});
