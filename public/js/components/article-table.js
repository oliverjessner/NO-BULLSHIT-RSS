import { t } from '../i18n.js';
export function createArticleTable({
    template = document.getElementById('article-table-template'),
    label = t('Feed articles'),
    caption = t('Feed articles, newest first'),
    sticky = false,
} = {}) {
    const region = template.content.firstElementChild.cloneNode(true);
    if (sticky) {
        // The surrounding results region owns both scroll axes and the tab stop.
        region.removeAttribute('tabindex');
        region.removeAttribute('role');
        region.removeAttribute('aria-label');
        region.querySelector('table').classList.add('oj-table-sticky');
    } else region.setAttribute('aria-label', label);
    region.querySelector('caption').textContent = caption;
    return region;
}

export function handleArticleTableKeydown(event) {
    if (
        !event.target.matches('.feed-table-container, .reader-scroll') ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        !['ArrowLeft', 'ArrowRight'].includes(event.key)
    )
        return;
    event.preventDefault();
    event.target.scrollBy({ left: event.key === 'ArrowRight' ? 100 : -100, behavior: 'instant' });
}
