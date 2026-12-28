// Deliberately connection-free. CLI/MCP supply their own read-only connection.
import { cleanHttpUrl } from '../utils/url.js';

export function check(condition, message = 'Invalid story request', status = 400) {
    if (!condition) throw Object.assign(new Error(message), { status });
}

export function positive(value) {
    check(
        ['string', 'number'].includes(typeof value) &&
            /^[1-9]\d*$/.test(String(value)) &&
            Number.isSafeInteger(Number(value))
    );
    return Number(value);
}

export function pageOptions({ limit = 50, offset = 0 }) {
    check(positive(limit) <= 250 && /^(0|[1-9]\d*)$/.test(String(offset)) && Number(offset) <= 10000000);
    return { limit: Number(limit), offset: Number(offset) };
}

export function page(rows, { limit, offset }) {
    return { items: rows.slice(0, limit), hasMore: rows.length > limit, offset, limit };
}

export function settings(row) {
    return {
        ...row,
        keywords: JSON.parse(row.keywords),
        topics: JSON.parse(row.topics),
        feedIds: JSON.parse(row.feedIds),
    };
}

export async function storyList(db, opts = {}) {
    const { sort = 'activity', q = '', topic = '', status = 'active', id } = opts;
    const order = { activity: 's.updatedAt', created: 's.createdAt', articles: 'articleCount' };
    check(Object.hasOwn(order, sort) && ['active', 'archived'].includes(status));
    check(typeof q === 'string' && q.length <= 500 && typeof topic === 'string' && topic.length <= 200);
    const paging = pageOptions(opts);
    const rows = await db.all(
        `SELECT s.*,
        count(i.id) FILTER(WHERE i.state='included') articleCount,
        count(DISTINCT i.payload->>'sourceId') FILTER(WHERE i.state='included') publishers,
        count(i.id) FILTER(WHERE i.state='pending') pending,
        count(i.id) FILTER(WHERE i.state='included' AND i.seenAt IS NULL) newCount,
        min(i.at) FILTER(WHERE i.state='included' AND i.payload->>'publicationKnown') firstAt,
        max(i.at) FILTER(WHERE i.state='included' AND i.payload->>'publicationKnown') lastAt,
        min(i.at) FILTER(WHERE i.state='included') startAt,
        max(i.at) FILTER(WHERE i.state='included') endAt
        FROM stories s LEFT JOIN story_items i ON s.id=i.storyId AND i.kind='article' AND i.state!='rejected'
        WHERE ${id ? 's.id=?' : 's.archivedAt IS ' + (status === 'active' ? '' : 'NOT ') + 'NULL'}
        AND instr(lower(s.title),lower(?))>0 AND (?='' OR EXISTS(SELECT 1 FROM json_each(s.topics) WHERE value=?))
        GROUP BY s.id ORDER BY ${order[sort]} DESC, s.id DESC LIMIT ? OFFSET ?`,
        [...(id ? [positive(id)] : []), q, topic, topic, paging.limit + 1, paging.offset]
    );
    const result = page(
        rows.map(row => ({ ...settings(row), sources: [] })),
        paging
    );
    const map = new Map(result.items.map(story => [story.id, story]));
    if (map.size) {
        const sources = await db.all(
            `SELECT storyId, payload->>'sourceId' sourceId, payload->>'sourceName' name,
            max(CASE WHEN articleId IS NOT NULL THEN payload->>'feedId' END) feedId,
            max(payload->>'hasLogo') hasLogo FROM story_items
            WHERE storyId IN (SELECT value FROM json_each(?)) AND kind='article' AND state='included'
            GROUP BY storyId,sourceId ORDER BY min(at)`,
            [JSON.stringify([...map.keys()])]
        );
        for (const row of sources) {
            const list = map.get(row.storyId).sources;
            if (list.length < 6) list.push({ name: row.name, feedId: row.feedId, logo: logo(row) });
        }
    }
    return result;
}

function logo(row) {
    return row.hasLogo && row.feedId ? `/api/feeds/${row.feedId}/logo` : null;
}

export async function getStory(db, id) {
    const result = (await storyList(db, { id: positive(id) })).items[0];
    check(result, 'Story not found', 404);
    return result;
}

export function unpack(row) {
    const { payload, reasons, articleKey, ...fields } = row;
    const data = JSON.parse(payload);
    delete data.digestFingerprintJson;
    return {
        ...data,
        ...fields,
        articleKey,
        reasons: JSON.parse(reasons),
        sourceLogoDataUrl: fields.articleId ? logo(data) : null,
    };
}

function itemQuery(section, personal, reverse) {
    check(['articles', 'suggestions', 'timeline'].includes(section));
    const direction = reverse ? 'DESC' : 'ASC';
    return `SELECT * FROM story_items WHERE storyId=? AND state='${section === 'suggestions' ? 'pending' : 'included'}'
        ${personal && section === 'timeline' ? '' : "AND kind='article'"} ORDER BY at ${direction}, id ${direction}`;
}

export async function storyPage(db, id, section, options = {}) {
    const paging = pageOptions(options);
    const story = await getStory(db, id);
    const sql = itemQuery(section, options.personal === true, options.reverse === true);
    const rows = await db.all(sql + ' LIMIT ? OFFSET ?', [story.id, paging.limit + 1, paging.offset]);
    return { story, ...page(rows.map(unpack), paging) };
}

const line = s =>
    String(s || '')
        .replace(/\s+/g, ' ')
        .trim();
const escape = s => line(s).replace(/[\\@<>[\]#*_\x60|]/g, '\\$&');
export async function exportStory(db, id, { format = 'json', personal = false } = {}) {
    check(['markdown', 'json', 'sources', 'urls'].includes(format));
    const story = await getStory(db, id);
    const timeline = (
        await db.all(itemQuery('timeline', personal === true && ['markdown', 'json'].includes(format), false), [
            story.id,
        ])
    ).map(unpack);
    const sources = timeline
        .filter(x => x.kind === 'article' && cleanHttpUrl(x.url))
        .map(x => ({ medium: line(x.sourceName), title: line(x.title), url: cleanHttpUrl(x.url) }));
    if (format === 'json') return { story, timeline, sources };
    if (format === 'urls') return [...new Set(sources.map(x => x.url))].join('\n');
    if (format === 'sources') return sources.map(x => [x.medium, x.title, x.url].join(' · ')).join('\n');
    const lines = [
        '# ' + escape(story.title),
        '',
        escape(story.description),
        '',
        'Created ' + story.createdAt,
        `Coverage: ${story.firstAt || 'unknown'} – ${story.lastAt || 'unknown'}`,
        `${story.articleCount} articles · ${story.publishers} publishers`,
        '',
        '## Timeline',
        '',
    ];
    for (const x of timeline) {
        const label = x.kind === 'article' ? (x.publicationKnown ? 'published' : 'first captured') : x.kind;
        lines.push(
            '- ' +
                [
                    x.at,
                    label,
                    escape(x.sourceName || x.title),
                    escape(x.kind === 'article' ? x.title : x.text),
                    cleanHttpUrl(x.url),
                ]
                    .filter(Boolean)
                    .join(' · ')
        );
    }
    lines.push(
        '',
        '## Sources',
        '',
        ...sources.map(x => '- ' + escape(x.medium) + ' · ' + escape(x.title) + ' · ' + x.url),
        ''
    );
    return lines.join('\n');
}
