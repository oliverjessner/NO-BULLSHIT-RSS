import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import express from 'express';
import { createFetcharyErrorsRouter } from './fetchary-errors.js';
import { createFetcharyErrorStore } from '../services/fetchary-errors.js';

async function fixture(t, { remoteAddress } = {}) {
    const store = createFetcharyErrorStore({ notify() {} });
    const app = express();
    if (remoteAddress) app.use((req, _res, next) => {
        Object.defineProperty(req.socket, 'remoteAddress', { value: remoteAddress });
        next();
    });
    let reads = 0;
    app.use('/api/fetchary', createFetcharyErrorsRouter({ read: () => { reads += 1; return store.read(); } }));
    const server = createServer(app);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    return { store, reads: () => reads, url: `http://127.0.0.1:${server.address().port}/api/fetchary/errors` };
}

test('reads an empty session and the latest 100 errors without caching or mutating the store', async t => {
    const f = await fixture(t);
    const empty = await fetch(f.url);
    assert.equal(empty.status, 200);
    assert.equal(empty.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await empty.json(), { errors: [], limit: 100 });
    for (let index = 0; index < 105; index += 1) f.store.record('extractSelector', 'https://example.test/', new Error(`Failure ${index}`));
    const payload = await (await fetch(`${f.url}?limit=100000`)).json();
    assert.equal(payload.limit, 100);
    assert.equal(payload.errors.length, 100);
    assert.equal(payload.errors[0].id, 6);
    assert.equal(payload.errors.at(-1).id, 105);
    assert.deepEqual(payload, await (await fetch(f.url)).json());
    assert.equal((await fetch(f.url, { method: 'DELETE' })).status, 404);
    assert.equal((await fetch(f.url, { method: 'POST' })).status, 404);
    assert.equal(f.store.read().errors.length, 100);
});

test('rejects nonlocal API access before reading diagnostics', async t => {
    const f = await fixture(t, { remoteAddress: '203.0.113.8' });
    const response = await fetch(f.url);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'Local API access only' });
    assert.equal(f.reads(), 0);
});
