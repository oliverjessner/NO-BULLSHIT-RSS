import { t } from '../i18n.js';
export function createArticleTable({ template = document.getElementById('article-table-template'), label = t('Feed articles'), caption = t('Feed articles, newest first') } = {}) {
    const region = template.content.firstElementChild.cloneNode(true);
    region.setAttribute('aria-label', label);
    region.querySelector('caption').textContent = caption;
    return region;
}

export function handleArticleTableKeydown(event) {
    if (!event.target.matches('.feed-table-container') || event.metaKey || event.ctrlKey || event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    event.target.scrollBy({ left: event.key === 'ArrowRight' ? 100 : -100, behavior: 'instant' });
}
