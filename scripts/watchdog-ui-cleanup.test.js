import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { boundedUiOperation, cleanupWatchdogUi, stopOwnedChild } from './lib/watchdog-ui-cleanup.js';

const silent = () => {};
const pending = () => new Promise(() => {});
function childFixture({ closeOnEof = true, closeOnSignal = 'SIGTERM' } = {}) {
    const child = new EventEmitter();
    child.exitCode = null; child.signalCode = null;
    const signals = [];
    const close = () => { child.exitCode = 0; child.emit('close'); };
    child.stdin = { end() { if (closeOnEof) close(); } };
    child.kill = signal => { signals.push(signal); if (signal === closeOnSignal) close(); };
    return { child, signals };
}

test('subscribes before EOF so synchronous backend closure cannot be missed', async () => {
    const { child, signals } = childFixture();
    await stopOwnedChild(child, { timeoutMs: 20, log: silent });
    assert.deepEqual(signals, []);
    assert.equal(child.listenerCount('close'), 0);
});

test('escalates only its owned backend from EOF to TERM and KILL when necessary', async () => {
    const { child, signals } = childFixture({ closeOnEof: false, closeOnSignal: 'SIGKILL' });
    await stopOwnedChild(child, { timeoutMs: 10, log: silent });
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
    assert.equal(child.listenerCount('close'), 0);
});

test('reaps a real child after its stdin closes', async () => {
    const child = spawn(process.execPath, ['-e', "process.stdin.resume();"], { stdio: ['pipe', 'ignore', 'ignore'] });
    await stopOwnedChild(child, { timeoutMs: 3000, log: silent });
    assert.equal(child.exitCode, 0);
});

test('tears down backend and HTTP connections before closing the browser', async () => {
    const events = [];
    const { child } = childFixture();
    child.stdin.end = () => { events.push('backend'); child.exitCode = 0; child.emit('close'); };
    let callback;
    const fixture = {
        listening: true,
        close(done) { events.push('HTTP close'); callback = done; },
        closeAllConnections() { events.push('HTTP connections'); callback(); },
    };
    await cleanupWatchdogUi({ backend: child, fixture,
        browser: { async close() { events.push('browser'); } },
        browserServer: { async close() { events.push('browser server'); } }, log: silent });
    assert.deepEqual(events, ['backend', 'HTTP close', 'HTTP connections', 'browser', 'browser server']);
});

test('browser close timeout kills only its owned server and still fails with original assertion preserved', async () => {
    let killed = 0;
    const originalError = new Error('original assertion failed');
    await assert.rejects(cleanupWatchdogUi({ originalError, timeoutMs: 10, log: silent,
        browser: { close: pending }, browserServer: { async kill() { killed++; } },
    }), error => {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.errors[0], originalError);
        assert.match(error.errors[1].errors[0].message, /browser client close did not finish/);
        return true;
    });
    assert.equal(killed, 1);
});

test('a stuck HTTP close fails without preventing browser cleanup', async () => {
    let browserClosed = false;
    await assert.rejects(cleanupWatchdogUi({ timeoutMs: 10, log: silent,
        fixture: { listening: true, close() {}, closeAllConnections() {} },
        browser: { async close() { browserClosed = true; } },
    }), /Watchdog UI cleanup failed/);
    assert.equal(browserClosed, true);
});

test('Node deadline rejects an unresponsive browser evaluation instead of waiting indefinitely', async () => {
    await assert.rejects(boundedUiOperation(pending, { timeoutMs: 10, label: 'fonts and frames' }),
        /fonts and frames did not finish within 10 ms/);
});
