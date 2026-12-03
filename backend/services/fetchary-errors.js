import { publish } from './events.js';

export const FETCHARY_ERROR_LIMIT = 100;
const MAX_URL_LENGTH = 2_048;
const MAX_MESSAGE_LENGTH = 1_000;

function property(value, key) {
    try { return value?.[key]; }
    catch { return undefined; }
}

function safeUrl(value) {
    if (typeof value !== 'string') return null;
    try {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol)) return null;
        url.username = '';
        url.password = '';
        url.search = '';
        url.hash = '';
        return url.href.slice(0, MAX_URL_LENGTH);
    } catch { return null; }
}

function safeText(value, limit) {
    if (typeof value !== 'string') return '';
    // Drop headers and secrets before flattening lines. Keep neither stacks nor
    // causes, which can include transport configuration and request headers.
    return value.slice(0, 16_384)
        .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+/gi, url => safeUrl(url) || '[redacted URL]')
        .replace(/\b(?:authorization|proxy-authorization|cookie|set-cookie)\s*[:=][^\r\n]*/gi, '[redacted header]')
        .replace(/\b(password|passwd|secret|token|access[_-]?token|api[_-]?key|session(?:id)?)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[redacted]')
        .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
        .replace(/\s+/g, ' ').trim().slice(0, limit);
}

function addRankingContext(entry, error, context) {
    const medium = safeText(property(context, 'medium'), 64) || 'all';
    const sourceId = property(context, 'sourceId');
    entry.medium = medium;
    entry.sourceId = Number.isSafeInteger(sourceId) && sourceId > 0 ? sourceId : null;
    entry.phase ||= safeText(property(context, 'phase'), 64) || null;
    const parts = [entry.message];
    const seen = new Set([error]);
    for (let cause = property(error, 'cause'), depth = 1; cause && depth < 3 && !seen.has(cause); cause = property(cause, 'cause'), depth += 1) {
        seen.add(cause);
        const message = safeText(property(cause, 'message'), 300) || safeText(cause, 300);
        const details = [safeText(property(cause, 'code'), 128), safeText(property(cause, 'phase'), 64)].filter(Boolean).join(', ');
        if (message || details) parts.push(`Cause${details ? ` (${details})` : ''}: ${message}`);
    }
    entry.message = safeText(`[${medium}${entry.sourceId ? ` / source ${entry.sourceId}` : ''}] ${parts.join(' | ')}`, MAX_MESSAGE_LENGTH);
}

export function createFetcharyErrorStore({ notify = publish } = {}) {
    const errors = [];
    const recordedErrors = new WeakMap();
    let nextId = 1;

    function errorKey(error) {
        return error !== null && ['object', 'function'].includes(typeof error) ? error : null;
    }

    function notifyUpdate(entry) {
        try { notify('fetchary.errors.updated', { id: entry.id, count: errors.length }); }
        catch { /* A disconnected event listener must not affect extraction. */ }
    }

    function read() {
        return { errors: errors.map(error => ({ ...error })), limit: FETCHARY_ERROR_LIMIT };
    }

    function record(operation, url, error, context = null) {
        const status = property(error, 'status');
        const entry = {
            id: nextId++,
            timestamp: new Date().toISOString(),
            operation: ['extractFavicon', 'extractSelector', 'refreshRankings'].includes(operation) ? operation : 'extract',
            url: safeUrl(url),
            code: safeText(property(error, 'code'), 128) || safeText(property(error, 'name'), 128) || 'FETCHARY_ERROR',
            message: safeText(property(error, 'message'), MAX_MESSAGE_LENGTH)
                || safeText(error, MAX_MESSAGE_LENGTH) || 'Fetchary extraction failed.',
            phase: safeText(property(error, 'phase'), 64) || null,
            status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
        };
        if (context) addRankingContext(entry, error, context);
        errors.push(entry);
        if (errors.length > FETCHARY_ERROR_LIMIT) errors.shift();
        const key = errorKey(error);
        if (key) recordedErrors.set(key, entry.id);
        notifyUpdate(entry);
        return { ...entry };
    }

    function recordRankingFailure(error, context = {}) {
        try {
            const key = errorKey(error);
            const id = key && recordedErrors.get(key);
            const existing = errors.find(entry => entry.id === id && entry.operation === 'extractSelector' && !Object.hasOwn(entry, 'medium'));
            if (existing) {
                // Finalize this raw failure once. Reused errors in later refreshes
                // or for another source must create their own diagnostic entry.
                addRankingContext(existing, error, context);
                notifyUpdate(existing);
                return { ...existing };
            }
            return record('refreshRankings', property(context, 'url'), error, context);
        } catch { return null; }
    }

    async function capture(operation, url, callback) {
        try { return await callback(); }
        catch (error) {
            try { record(operation, url, error); }
            catch { /* Diagnostics must preserve the original extraction failure. */ }
            throw error;
        }
    }

    return { read, record, capture, recordRankingFailure };
}

// Session-only diagnostics: the buffer is never written to the database or disk.
const store = createFetcharyErrorStore();
export const getFetcharyErrors = () => store.read();
export const recordFetcharyError = (operation, url, error) => store.record(operation, url, error);
export const captureFetcharyFailure = (operation, url, callback) => store.capture(operation, url, callback);
export const recordRankingRefreshFailure = (error, context) => store.recordRankingFailure(error, context);
