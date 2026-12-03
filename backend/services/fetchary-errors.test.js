import assert from 'node:assert/strict';
import test from 'node:test';
import { extractSelector } from 'fetchary';
import { createFetcharyErrorStore, getFetcharyErrors } from './fetchary-errors.js';
import { fetchGolemRankings, GOLEM_RANKINGS_URL } from './golem-rankings.js';

const latestId = () => getFetcharyErrors().errors.at(-1)?.id || 0;
const newErrors = after => getFetcharyErrors().errors.filter(error => error.id > after);

test('keeps only the latest 100 failures in chronological order and returns detached records', () => {
    const notifications = [];
    const store = createFetcharyErrorStore({ notify: (...args) => notifications.push(args) });
    assert.deepEqual(store.read(), { errors: [], limit: 100 });
    for (let index = 1; index <= 105; index += 1) {
        store.record('extractSelector', 'https://example.test/news', new Error(`Failure ${index}`));
    }
    const payload = store.read();
    assert.equal(payload.limit, 100);
    assert.equal(payload.errors.length, 100);
    assert.equal(payload.errors[0].id, 6);
    assert.equal(payload.errors.at(-1).id, 105);
    assert.equal(payload.errors[0].message, 'Failure 6');
    assert.equal(payload.errors.at(-1).message, 'Failure 105');
    assert.ok(payload.errors.every(error => Number.isFinite(Date.parse(error.timestamp))));
    assert.deepEqual(notifications.at(-1), ['fetchary.errors.updated', { id: 105, count: 100 }]);

    payload.errors[0].message = 'Caller mutation';
    payload.errors.length = 0;
    assert.equal(store.read().errors.length, 100);
    assert.equal(store.read().errors[0].message, 'Failure 6');
    const returned = store.record('extractFavicon', 'https://example.test/', new Error('Logo failed'));
    returned.message = 'Another caller mutation';
    assert.equal(store.read().errors.at(-1).message, 'Logo failed');
});

test('retains useful typed fields while dropping sensitive URL parts, headers, stack and cause', () => {
    const store = createFetcharyErrorStore({ notify() {} });
    const error = Object.assign(new Error('Failed https://alice:password-secret@example.test/news?token=query-secret#fragment-secret\nAuthorization: Bearer header-secret\nCookie: session=cookie-secret\npassword=assignment-secret'), {
        code: 'HTTP_ERROR', phase: 'response', status: 403,
        cause: new Error('cause-secret'), headers: { authorization: 'raw-header-secret' },
    });
    const entry = store.record('extractSelector', 'https://alice:password-secret@example.test/news?token=query-secret#fragment-secret', error);
    assert.equal(entry.url, 'https://example.test/news');
    assert.equal(entry.code, 'HTTP_ERROR');
    assert.equal(entry.phase, 'response');
    assert.equal(entry.status, 403);
    assert.match(entry.message, /Failed https:\/\/example\.test\/news/);
    assert.match(entry.message, /\[redacted header\]/);
    assert.match(entry.message, /password=\[redacted\]/);
    assert.deepEqual(Object.keys(entry).sort(), ['id', 'timestamp', 'operation', 'url', 'code', 'message', 'phase', 'status'].sort());
    const serialized = JSON.stringify(store.read());
    for (const secret of ['alice', 'password-secret', 'query-secret', 'fragment-secret', 'header-secret', 'cookie-secret', 'assignment-secret', 'cause-secret', 'raw-header-secret']) {
        assert.ok(!serialized.includes(secret), secret);
    }
});

test('bounds stored strings and removes control characters and unsafe URL schemes', () => {
    const store = createFetcharyErrorStore({ notify() {} });
    const entry = store.record('extractFavicon', `https://example.test/${'p'.repeat(10_000)}`, {
        code: 'C'.repeat(1_000), phase: 'P'.repeat(1_000), status: 999,
        message: `first\u001b[31m\n${'x'.repeat(30_000)}`,
    });
    assert.equal(entry.url.length, 2_048);
    assert.equal(entry.message.length, 1_000);
    assert.equal(entry.code.length, 128);
    assert.equal(entry.phase.length, 64);
    assert.equal(entry.status, null);
    assert.doesNotMatch(entry.message, /[\u0000-\u001f\u007f-\u009f]/);
    for (const url of ['invalid', 'file:///private/secret', 'data:text/plain,secret']) {
        assert.equal(store.record('extractSelector', url, null).url, null);
    }
});

test('successes remain unchanged and failure logging preserves the exact thrown value despite faulty listeners or getters', async () => {
    const store = createFetcharyErrorStore({ notify() { throw new Error('Event listener failed'); } });
    const result = { data: ['unchanged'] };
    assert.equal(await store.capture('extractSelector', 'https://example.test/', () => result), result);
    assert.equal(store.read().errors.length, 0);
    const failure = new Error('Original capture failure');
    await assert.rejects(store.capture('extractSelector', 'https://example.test/', async () => { throw failure; }), error => error === failure);
    assert.equal(store.read().errors[0].message, failure.message);

    const hostile = Object.defineProperties({}, {
        message: { get() { throw new Error('Unsafe getter'); } },
        code: { get() { throw new Error('Unsafe getter'); } },
        status: { get() { throw new Error('Unsafe getter'); } },
    });
    await assert.rejects(store.capture('extractSelector', 'https://example.test/', () => { throw hostile; }), error => error === hostile);
    assert.equal(store.read().errors.at(-1).message, 'Fetchary extraction failed.');
    assert.equal(store.read().errors.at(-1).code, 'FETCHARY_ERROR');
});

test('all publisher services capture rejected selector calls without replacing their original errors', async () => {
    const services = [
        ['golem', 'fetchGolemRankings'], ['winfuture', 'fetchWinFutureRankings'],
        ['computerbase', 'fetchComputerBaseRankings'], ['heise-ix', 'fetchHeiseIxRankings'],
        ['t3n', 'fetchT3nRankings'], ['techcrunch', 'fetchTechCrunchRankings'],
        ['arstechnica', 'fetchArsTechnicaRankings'], ['wired', 'fetchWiredRankings'],
        ['theverge', 'fetchTheVergeRankings'],
    ];
    for (const [name, functionName] of services) {
        const service = (await import(`./${name}-rankings.js`))[functionName];
        const failure = Object.assign(new Error(`${name} transport failed`), { code: 'HTTP_ERROR', status: 503, phase: 'request' });
        const before = latestId();
        await assert.rejects(service({ extract: async () => { throw failure; } }), error => error === failure);
        const entries = newErrors(before);
        assert.equal(entries.length, 1, name);
        assert.equal(entries[0].operation, 'extractSelector');
        assert.equal(entries[0].code, 'HTTP_ERROR');
        assert.equal(entries[0].status, 503);
        assert.equal(entries[0].message, failure.message);
    }
});

test('records an actual typed Fetchary HTTP rejection and preserves its status', async () => {
    const before = latestId();
    await assert.rejects(fetchGolemRankings({ extract: (url, options) => extractSelector(url, {
        ...options,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        fetch: async () => new Response('Unavailable', { status: 403 }),
    }) }), error => error.name === 'FetcharyFetchError' && error.status === 403);
    const [entry] = newErrors(before);
    assert.equal(newErrors(before).length, 1);
    assert.equal(entry.url, GOLEM_RANKINGS_URL);
    assert.equal(entry.code, 'FetcharyFetchError');
    assert.equal(entry.status, 403);
});

test('retains both rejected HTTP and browser fallback attempts and rethrows the browser error', async () => {
    const httpFailure = Object.assign(new Error('Initial capture failed'), { code: 'GOLEM_RANKINGS_MISSING' });
    const browserFailure = Object.assign(new Error('Browser capture failed'), { code: 'BROWSER_ERROR', phase: 'resource' });
    const before = latestId();
    await assert.rejects(fetchGolemRankings({
        configureBrowser() {},
        extract: async (_url, options) => { throw options.mode === 'http' ? httpFailure : browserFailure; },
    }), error => error === browserFailure);
    assert.deepEqual(newErrors(before).map(error => error.message), [httpFailure.message, browserFailure.message]);
});

test('does not log parser or optional browser configuration failures as Fetchary rejections', async () => {
    const before = latestId();
    await assert.rejects(fetchGolemRankings({
        extract: async () => ({ status: 200, finalUrl: GOLEM_RANKINGS_URL, capturedAt: new Date().toISOString(), data: { values: [] } }),
        configureBrowser() { throw new Error('Browser configuration failed'); },
    }), /Browser configuration failed/);
    assert.deepEqual(newErrors(before), []);
});
