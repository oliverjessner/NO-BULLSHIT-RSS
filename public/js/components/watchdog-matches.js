import { articleStoryButton } from './story-actions.js';
import { t } from '../i18n.js';
import { createArticleTable } from './article-table.js';
import { formatDate, formatTriageTime } from '../utils/format.js';

const node = (tag, className, text) => {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
};

export function createWatchdogMatch(match, { compact = false } = {}) {
    const title = match.title || t('Untitled article');
    const card = node(
        compact ? 'tr' : 'article',
        compact ? 'watchdog-match watchdog-table-row feed-table-row' : 'watchdog-match oj-panel'
    );
    card.dataset.matchId = match.id;
    card.tabIndex = 0;
    card.setAttribute('aria-label', t('Open {{title}}', { title }));
    card.classList.toggle('is-unread', !match.readAt);
    const button = (label, action, className = 'oj-button oj-button-ghost', icon) => {
        const element = node('button', className);
        element.type = 'button';
        element.dataset.action = action;
        element.dataset.id = match.id;
        element.setAttribute('aria-label', `${label}: ${title}`);
        element.title = label;
        if (icon) {
            const image = node('i', `fa-solid ${icon}`);
            image.setAttribute('aria-hidden', 'true');
            element.append(image, node('span', 'oj-sr-only', label));
        } else element.textContent = label;
        return element;
    };
    const meta = node('div', 'watchdog-match-meta');
    meta.append(node('span', 'oj-tag', match.watchdogName));
    if (!compact) meta.append(node('span', 'oj-muted', match.feedName));
    const timestamp = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(match.matchedAt)
        ? `${match.matchedAt.replace(' ', 'T')}Z`
        : match.matchedAt;
    const date = node('time', 'oj-muted oj-mono', compact ? formatTriageTime(timestamp) : formatDate(timestamp));
    if (Number.isFinite(Date.parse(timestamp))) {
        date.dateTime = timestamp;
        date.title = formatDate(timestamp);
    }
    if (!compact) meta.append(date);
    if (match.historical) meta.append(node('span', 'oj-tag', t('Historical')));
    if (!match.readAt) meta.append(node('span', 'watchdog-unread-label', t('Unread')));
    const open = button(title, 'open', compact ? 'watchdog-match-title article-title-button' : 'watchdog-match-title');
    if (compact) open.replaceChildren(node('span', 'feed-table-title-text', title));
    const actions = node('div', compact ? 'feed-table-action-group' : 'watchdog-actions');
    const actionClass = compact ? 'oj-icon-button' : 'oj-button oj-button-ghost';
    if (match.articleId) actions.append(articleStoryButton(match.articleId, match.title));
    actions.append(
        button(
            match.readAt ? t('Mark unread') : t('Mark read'),
            'read',
            actionClass,
            compact ? (match.readAt ? 'fa-envelope' : 'fa-envelope-open') : null
        ),
        button(t('Add to list'), 'list', actionClass, compact ? 'fa-bookmark' : null),
        button(
            match.archivedAt ? t('Restore') : t('Archive'),
            'archive',
            actionClass,
            compact ? (match.archivedAt ? 'fa-rotate-left' : 'fa-box-archive') : null
        )
    );
    if (compact) {
        const heading = node('td', 'feed-table-title');
        heading.append(open, meta);
        const matched = node('td', 'feed-table-published');
        matched.append(date);
        const controls = node('td', 'feed-table-actions');
        controls.append(actions);
        const source = node('td', 'feed-table-source oj-muted', match.feedName || '—');
        source.title = match.feedName || '';
        card.append(heading, source, matched, controls);
    } else {
        const heading = node('h2', 'oj-heading-3');
        heading.append(open);
        card.append(
            meta,
            heading,
            node('p', 'watchdog-teaser oj-muted', match.teaser || match.content?.slice(0, 240) || ''),
            actions
        );
    }
    return card;
}

export function renderWatchdogMatches(container, matches, { compact = false } = {}) {
    container.classList.toggle('is-list', compact);
    let target = container;
    if (compact && matches.length) {
        const table = createArticleTable({
            label: t('Watchdog matches'),
            caption: t('Watchdog matches, newest match first'),
        });
        table.querySelector('.feed-table-published').textContent = t('Matched');
        container.replaceChildren(table);
        target = table.querySelector('tbody');
    }
    target.replaceChildren(...matches.map(match => createWatchdogMatch(match, { compact })));
}
