import { createArticleCard } from './article-card.js';
import { createArticleTable } from './article-table.js';

export function renderFeedArticles(
    container,
    articles,
    { compact, append = false, cardTemplate, rowTemplate, tableTemplate, activeTopic = '' }
) {
    let target = container;
    if (compact) {
        target = append ? container.querySelector('tbody') : null;
        if (!target && articles.length) {
            container.replaceChildren(createArticleTable({ template: tableTemplate, sticky: true }));
            target = container.querySelector('tbody');
        }
        if (!target) {
            container.replaceChildren();
            return;
        }
    }
    const fragment = document.createDocumentFragment();
    for (const article of articles)
        fragment.appendChild(createArticleCard(article, compact ? rowTemplate : cardTemplate, activeTopic));
    if (append) target.appendChild(fragment);
    else target.replaceChildren(fragment);
}
