import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { createFetcharyErrorConsole } from '../views/fetchary-errors.js';

const entry = id => ({
    id,
    timestamp: '2026-12-03T13:00:00.000Z',
    operation: 'extractSelector',
    code: 'FetcharyFetchError',
    url: 'https://example.test/',
    message: `Failure ${id}`,
    phase: 'http',
    status: 403,
});
function fixture(read) {
    const { document } = parseHTML(
        '<html><body><pre id="output">Previous output</pre><span id="count"></span><p id="status"></p><button id="refresh">Refresh</button></body></html>'
    );
    const elements = Object.fromEntries(
        ['output', 'count', 'status', 'refresh'].map(id => [id, document.getElementById(id)])
    );
    Object.defineProperties(elements.output, {
        scrollHeight: { value: 1000, writable: true },
        clientHeight: { value: 200, writable: true },
        scrollTop: { value: 300, writable: true },
    });
    return { ...elements, console: createFetcharyErrorConsole({ ...elements, read }) };
}

test('error console retains at most 100 entries, renders untrusted text inertly and preserves a reader’s scroll position', async () => {
    const errors = Array.from({ length: 105 }, (_, index) => entry(index));
    errors[104].message = '<img src=x onerror="window.injection=1">\nforged terminal line';
    const f = fixture(async () => ({ errors, limit: 100 }));
    await f.console.setActive(true);
    assert.equal(f.count.textContent, '100 / 100 errors');
    assert.equal(f.output.textContent.includes('Failure 4\n'), false);
    assert.match(f.output.textContent, /Failure 5\n/);
    assert.match(f.output.textContent, /<img src=x onerror="window.injection=1"> forged terminal line/);
    assert.equal(f.output.querySelector('img'), null);
    assert.equal(f.output.scrollTop, 300);
    assert.equal(f.refresh.disabled, false);
    f.console.dispose();
});

test('inactive consoles do not request logs and failed refreshes preserve output and allow recovery', async () => {
    let calls = 0;
    const f = fixture(() => {
        calls++;
        if (calls === 1) throw new Error('Backend unavailable');
        return { errors: [], limit: 100 };
    });
    await f.console.refresh();
    assert.equal(calls, 0);
    await f.console.setActive(true);
    assert.match(f.status.textContent, /Backend unavailable/);
    assert.equal(f.output.textContent, 'Previous output');
    assert.equal(f.refresh.disabled, false);
    await f.console.refresh();
    assert.equal(calls, 2);
    assert.equal(f.status.textContent, '');
    assert.equal(f.output.textContent, 'No fetch errors in this app session.');
    assert.equal(f.count.textContent, '0 / 100 errors');
    f.console.dispose();
});

test('leaving the console aborts a pending request and ignores its late response', async () => {
    let finish, signal;
    const f = fixture(value => {
        signal = value;
        return new Promise(resolve => {
            finish = resolve;
        });
    });
    const pending = f.console.setActive(true);
    await Promise.resolve();
    await f.console.setActive(false);
    assert.equal(signal.aborted, true);
    finish({ errors: [entry(1)] });
    await pending;
    assert.equal(f.output.textContent, 'Previous output');
    assert.equal(f.refresh.disabled, false);
    f.console.dispose();
});

test('concurrent live updates coalesce into one follow-up request and disposal stops future requests', async () => {
    let finish,
        calls = 0;
    const f = fixture(() => {
        calls++;
        return calls === 1
            ? new Promise(resolve => {
                  finish = resolve;
              })
            : Promise.resolve({ errors: [entry(2)] });
    });
    const initial = f.console.setActive(true);
    await Promise.resolve();
    for (let index = 0; index < 20; index++) void f.console.refresh();
    assert.equal(calls, 1);
    finish({ errors: [entry(1)] });
    await initial;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 2);
    assert.match(f.output.textContent, /Failure 2$/);
    f.console.dispose();
    await f.console.refresh();
    f.refresh.click();
    assert.equal(calls, 2);
});
