import { t } from '../i18n.js';
import { api } from '../api/client.js';

function formatEntry(entry) {
    const field = value =>
        String(value ?? '')
            .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
            .slice(0, 2048);
    const details = [entry.phase, entry.status ? `HTTP ${entry.status}` : ''].filter(Boolean).map(field).join(', ');
    return (
        `[${field(entry.timestamp)}] ${field(entry.operation)} · ${field(entry.code)}${details ? ` (${details})` : ''}\n` +
        `${entry.url ? `  ${field(entry.url)}\n` : ''}  ${field(entry.message)}`
    );
}

export function createFetcharyErrorConsole({ output, count, status, refresh, read = api.fetcharyErrors }) {
    let active = false,
        disposed = false,
        controller = null,
        pending = null,
        again = false;

    function render(payload) {
        const errors = Array.isArray(payload?.errors) ? payload.errors.slice(-100) : [];
        const nearEnd = output.scrollHeight - output.scrollTop - output.clientHeight < 32;
        const previousTop = output.scrollTop;
        output.textContent = errors.length
            ? errors.map(formatEntry).join('\n\n')
            : t('No fetch errors in this app session.');
        count.textContent = t('{{total}} / 100 errors', { total: errors.length });
        output.scrollTop = nearEnd ? output.scrollHeight : previousTop;
    }

    function update() {
        if (!active || disposed) return Promise.resolve();
        if (pending) {
            again = true;
            return pending;
        }
        controller = new AbortController();
        const request = controller;
        refresh.disabled = true;
        status.textContent = t('Loading…');
        pending = (async () => {
            try {
                const payload = await Promise.resolve().then(() => read(request.signal));
                if (!active || disposed || request.signal.aborted) return;
                render(payload);
                status.textContent = '';
            } catch (error) {
                if (!active || disposed || request.signal.aborted) return;
                status.textContent = t('Could not load logs: {{error}}', { error: error.message });
            } finally {
                pending = null;
                if (controller === request) controller = null;
                refresh.disabled = false;
                if (again && active && !disposed) {
                    again = false;
                    void update();
                }
            }
        })();
        return pending;
    }

    const onRefresh = () => {
        void update();
    };
    refresh.addEventListener('click', onRefresh);
    return {
        refresh: update,
        setActive(value) {
            if (active === Boolean(value)) return pending || Promise.resolve();
            active = Boolean(value);
            if (active) return update();
            again = false;
            controller?.abort();
            return Promise.resolve();
        },
        dispose() {
            disposed = true;
            active = false;
            controller?.abort();
            refresh.removeEventListener('click', onRefresh);
        },
    };
}
