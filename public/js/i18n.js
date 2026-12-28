import de from './de.js';

// Browser modules are served directly by the local Express runtime. Node tests use the same package.
const { createInstance } = await import(import.meta.url.startsWith('file:') ? 'i18next' : '/vendor/i18next.js');
const i18n = createInstance();
const en = Object.fromEntries(Object.keys(de).map(key => [key, key]));
Object.assign(en, {
    articlesExported_one: 'Exported {{total}} article.',
    articlesExported_other: 'Exported {{total}} articles.',
    storiesExported_one: 'Exported {{total}} story.',
    storiesExported_other: 'Exported {{total}} stories.',
    matchesRead_one: 'Marked {{total}} match as read.',
    matchesRead_other: 'Marked {{total}} matches as read.',
    importing_one: 'Importing {{total}} article…',
    importing_other: 'Importing {{total}} articles…',
    sources_one: '{{total}} source',
    sources_other: '{{total}} sources',
    validTopics_one: 'Valid ({{total}} topic)',
    validTopics_other: 'Valid ({{total}} topics)',
    loadFailure_one: 'Could not load {{total}} reference data source.',
    loadFailure_other: 'Could not load {{total}} reference data sources.',
});
await i18n.init({
    lng: 'en',
    fallbackLng: 'en',
    supportedLngs: ['en', 'de'],
    resources: { en: { translation: en }, de: { translation: de } },
    keySeparator: false,
    nsSeparator: false,
    // Render only into text nodes and plain attributes. Never interpret feed data as markup.
    interpolation: { escapeValue: false },
    showSupportNotice: false,
});

export const t = (key, values) => i18n.t(key, values);
export const language = () => i18n.language;
export const locale = () => (language() === 'de' ? 'de-DE' : 'en-US');
export const countText = (key, count) => t(key, { count, total: count.toLocaleString(locale()) });

// Only look up known literal messages. Diagnostics from publishers must stay literal.
export function localizeMessage(message) {
    return typeof message === 'string' && Object.hasOwn(de, message) && !message.includes('{{') ? t(message) : message;
}

export function setLanguage(value) {
    // All resources are in memory, so changeLanguage applies synchronously.
    void i18n.changeLanguage(value === 'de' ? 'de' : 'en');
}

// Capture only the original app markup, before any user data or library controls are mounted.
// Updating the existing text nodes preserves focused controls, icons, form values and listeners.
export function bindMarkup(root) {
    const bindings = [];
    function collect(node) {
        if (node.nodeType === 3) {
            const original = node.nodeValue;
            const key = original.trim().replace(/\s+/gu, ' ');
            if (Object.hasOwn(de, key))
                bindings.push(() => {
                    node.nodeValue = original.replace(original.trim(), () => t(key));
                });
            return;
        }
        for (const attr of ['aria-label', 'title', 'placeholder', 'alt', 'data-oj-tooltip']) {
            const key = node.getAttribute?.(attr);
            if (key && Object.hasOwn(de, key)) bindings.push(() => node.setAttribute(attr, t(key)));
        }
        for (const child of (node.tagName === 'TEMPLATE' ? node.content : node).childNodes) collect(child);
    }
    collect(root);
    return () => bindings.forEach(update => update());
}
