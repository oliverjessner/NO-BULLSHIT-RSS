import { t } from '../i18n.js';
import { collectTopics, createSourceChip, createTopicChip } from './chips.js';
import { formatTriageTime } from '../utils/format.js';
import { normalizeIds } from '../utils/data.js';
import { button, more, span, secondary } from './story-ui.js';

export function createDigestCluster(cluster, template, articleMap, activeTopic = '') {
    const items = Array.isArray(cluster?.items) ? cluster.items : [];
    const representative = cluster?.representative || items[0] || {};
    const fragment = template.content.cloneNode(true);
    const root = fragment.querySelector('.digest-cluster');
    const sources = new Map();
    root.storyGroup = cluster;
    for (const item of items) {
        const name = String(item?.sourceName || t('Unknown source'));
        articleMap.set(Number(item.id), item);
        if (!sources.has(item.sourceId || name))
            sources.set(item.sourceId || name, {
                name,
                logo: item?.sourceLogoDataUrl || '',
                feedId: item?.feedId || null,
            });
    }
    fragment.querySelector('.digest-cluster-title').textContent =
        cluster?.clusterTitle || representative?.title || t('Untitled');
    const dates = items
        .filter(item => item.publicationKnown !== 0 && item.publicationKnown !== false)
        .map(item => new Date(item?.publishedAt))
        .filter(date => Number.isFinite(date.getTime()))
        .sort((a, b) => a - b);
    fragment.querySelector('.digest-cluster-count').textContent = [
        items.length + ' ' + t(items.length === 1 ? 'Article' : 'Articles'),
        sources.size + ' ' + t(sources.size === 1 ? 'Publisher' : 'Publishers'),
        span(dates[0]?.toISOString(), dates.at(-1)?.toISOString()),
    ].join(' · ');
    fragment.querySelector('.digest-cluster-date').textContent = dates.length
        ? t('First publication') +
          ' ' +
          formatTriageTime(dates[0].toISOString()) +
          ' · ' +
          t('Latest') +
          ' ' +
          formatTriageTime(dates.at(-1).toISOString())
        : t('Publication time unknown');

    const sourceRow = fragment.querySelector('.digest-cluster-sources');
    sourceRow.classList.toggle('is-single-source', sources.size === 1);
    for (const source of [...sources.values()].slice(0, 5)) sourceRow.appendChild(createSourceChip(source));
    if (sources.size > 5) {
        const extra = button('+' + (sources.size - 5), () => {
            for (const source of [...sources.values()].slice(5)) sourceRow.appendChild(createSourceChip(source));
            extra.remove();
        });
        sourceRow.append(extra);
    }
    const ids = normalizeIds(items.map(item => item?.id));
    const footer = document.createElement('div');
    footer.className = 'digest-cluster-footer';
    const topicRow = document.createElement('div');
    topicRow.className = 'digest-cluster-topics';
    for (const topic of collectTopics(items))
        topicRow.appendChild(createTopicChip(topic, { digest: true, activeSlug: activeTopic }));
    const actions = document.createElement('div');
    actions.className = 'digest-cluster-actions';
    const save = more();
    save.dataset.action = 'more';
    const open = button('Open story', null, secondary);
    open.dataset.action = 'story';
    const follow = button(
        cluster.storyId ? 'Following' : 'Follow story',
        null,
        undefined,
        cluster.storyId ? 'check' : 'plus'
    );
    follow.dataset.action = 'follow';
    if (items.length === 1 && representative.url) {
        const read = button('Open article', null, undefined, 'arrow-up-right-from-square');
        read.dataset.action = 'read';
        read.dataset.articleId = representative.id;
        actions.append(read);
    }
    const digested = document.createElement('button');
    digested.type = 'button';
    digested.className = 'btn ghost oj-button oj-button-ghost oj-button-compact digest-cluster-digest-btn';
    digested.textContent = t(' Mark as digested');
    digested.dataset.action = 'digest';
    const digestedIcon = document.createElement('i');
    digestedIcon.className = 'fa-solid fa-check';
    digestedIcon.setAttribute('aria-hidden', 'true');
    digested.prepend(digestedIcon);
    if (ids.length) {
        const serialized = ids.join(',');
        root.dataset.articleIds = serialized;
        save.dataset.articleIds = serialized;
        digested.dataset.articleIds = serialized;
    } else {
        save.disabled = true;
        digested.disabled = true;
    }
    actions.append(open, follow, digested, save);
    footer.append(topicRow, actions);
    root.appendChild(footer);
    return fragment;
}
