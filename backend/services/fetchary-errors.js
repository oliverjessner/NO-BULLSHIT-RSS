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

export function createFetcharyErrorStore({ notify = publish } = {}) {
    const errors = [];
    let nextId = 1;

    function read() {
        return { errors: errors.map(error => ({ ...error })), limit: FETCHARY_ERROR_LIMIT };
    }

    function record(operation, url, error) {
        const status = property(error, 'status');
        const entry = {
            id: nextId++,
            timestamp: new Date().toISOString(),
            operation: ['extractFavicon', 'extractSelector'].includes(operation) ? operation : 'extract',
            url: safeUrl(url),
            code: safeText(property(error, 'code'), 128) || safeText(property(error, 'name'), 128) || 'FETCHARY_ERROR',
            message: safeText(property(error, 'message'), MAX_MESSAGE_LENGTH)
                || safeText(error, MAX_MESSAGE_LENGTH) || 'Fetchary extraction failed.',
            phase: safeText(property(error, 'phase'), 64) || null,
            status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
        };
        errors.push(entry);
        if (errors.length > FETCHARY_ERROR_LIMIT) errors.shift();
        try { notify('fetchary.errors.updated', { id: entry.id, count: errors.length }); }
        catch { /* A disconnected event listener must not affect extraction. */ }
        return { ...entry };
    }

    async function capture(operation, url, callback) {
        try { return await callback(); }
        catch (error) {
            try { record(operation, url, error); }
            catch { /* Diagnostics must preserve the original extraction failure. */ }
            throw error;
        }
    }

    return { read, record, capture };
}

// Session-only diagnostics: the buffer is never written to the database or disk.
const store = createFetcharyErrorStore();
export const getFetcharyErrors = () => store.read();
export const recordFetcharyError = (operation, url, error) => store.record(operation, url, error);
export const captureFetcharyFailure = (operation, url, callback) => store.capture(operation, url, callback);
