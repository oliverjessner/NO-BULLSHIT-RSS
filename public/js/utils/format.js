import { locale, t } from '../i18n.js';
const formats = new Map();
function dates() {
    const key = locale();
    if (!formats.has(key))
        formats.set(key, {
            dateTime: new Intl.DateTimeFormat(key, { dateStyle: 'medium', timeStyle: 'short' }),
            shortDate: new Intl.DateTimeFormat(key, { month: 'short', day: 'numeric' }),
        });
    return formats.get(key);
}
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

export function formatDate(value) {
    const timestamp = Date.parse(value);
    return value && Number.isFinite(timestamp) ? dates().dateTime.format(timestamp) : '—';
}

export function formatTriageTime(value, referenceDate = new Date()) {
    const date = new Date(value);
    if (!value || !Number.isFinite(date.getTime())) return '—';
    const time = clock.format(date);
    const today = new Date(referenceDate);
    const articleDay = new Date(date);
    today.setHours(0, 0, 0, 0);
    articleDay.setHours(0, 0, 0, 0);
    const days = Math.round((today.getTime() - articleDay.getTime()) / 86400000);
    if (days === 0) return time;
    if (days === 1) return t('Yesterday · {{time}}', { time });
    return `${dates().shortDate.format(date)} · ${time}`;
}

export function normalizeArticleUrl(value) {
    try {
        const url = new URL(String(value || '').trim());
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
    } catch {
        return null;
    }
}
