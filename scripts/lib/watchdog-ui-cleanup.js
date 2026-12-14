import { rm } from 'node:fs/promises';

async function bounded(operation, timeoutMs, label) {
    let timer;
    try {
        return await Promise.race([
            Promise.resolve().then(operation),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${label} did not finish within ${timeoutMs} ms`)), timeoutMs);
            }),
        ]);
    } finally { clearTimeout(timer); }
}

export async function boundedUiOperation(operation, { timeoutMs = 15_000, label = 'UI operation' } = {}) {
    return bounded(operation, timeoutMs, label);
}

export async function stopOwnedChild(child, { timeoutMs = 3000, log = console.log } = {}) {
    if (!child || child.exitCode != null || child.signalCode != null) return;
    let onClose;
    // Subscribe before EOF: the backend can exit immediately when stdin closes.
    const closed = new Promise(resolve => { onClose = resolve; child.once('close', onClose); });
    try {
        try { child.stdin?.end(); } catch (error) { log(`UI cleanup: backend stdin: ${error.message}`); }
        for (const signal of [null, 'SIGTERM', 'SIGKILL']) {
            if (signal) { log(`UI cleanup: backend fallback ${signal}`); child.kill(signal); }
            try {
                await bounded(() => closed, timeoutMs, `backend exit${signal ? ` after ${signal}` : ''}`);
                return;
            } catch (error) { if (signal === 'SIGKILL') throw error; }
        }
    } finally { child.removeListener('close', onClose); }
}

async function closeFixture(fixture, timeoutMs) {
    if (!fixture?.listening) return;
    await bounded(() => new Promise((resolve, reject) => {
        // Stop accepting connections before destroying the current HTTP clients.
        fixture.close(error => error ? reject(error) : resolve());
        fixture.closeAllConnections();
    }), timeoutMs, 'HTTP fixture close');
}

async function closeBrowser(browser, browserServer, timeoutMs, log) {
    const errors = [];
    try {
        if (browser) await bounded(() => browser.close(), timeoutMs, 'browser client close');
        if (browserServer) await bounded(() => browserServer.close(), timeoutMs, 'browser server close');
    } catch (error) {
        errors.push(error);
        if (browserServer) {
            log('UI cleanup: browser fallback kill (owned BrowserServer)');
            try { await bounded(() => browserServer.kill(), timeoutMs, 'browser server kill'); }
            catch (killError) {
                errors.push(killError);
                // Public BrowserServer.process() identifies only this fixture's process.
                try { await stopOwnedChild(browserServer.process(), { timeoutMs, log }); }
                catch (processError) { errors.push(processError); }
            }
        }
    }
    // A forced cleanup is still a failed scenario, even when resources are reaped.
    if (errors.length) throw new AggregateError(errors, 'Browser cleanup failed');
}

export async function cleanupWatchdogUi({
    backend, fixture, browser, browserServer, directory, originalError,
    timeoutMs = 5000, log = console.log, scenario = 'Watchdog UI',
} = {}) {
    const errors = [];
    // Closing the SSE backend first avoids stranding it behind WebKit shutdown.
    for (const [name, operation] of [
        ['backend', () => stopOwnedChild(backend, { timeoutMs, log })],
        ['HTTP fixture', () => closeFixture(fixture, timeoutMs)],
        ['browser', () => closeBrowser(browser, browserServer, timeoutMs, log)],
        ['temporary data', () => directory && rm(directory, { recursive: true, force: true })],
    ]) {
        log(`UI cleanup: ${name} start`);
        try { await operation(); log(`UI cleanup: ${name} complete`); }
        catch (error) { errors.push(error); log(`UI cleanup: ${name} failed: ${error.message}`); }
    }
    if (errors.length) {
        if (originalError) errors.unshift(originalError);
        throw new AggregateError(errors, `${scenario} cleanup failed`, { cause: originalError });
    }
}

// Both fixtures own the same backend/browser resources and teardown contract.
export { cleanupWatchdogUi as cleanupUiFixture };
