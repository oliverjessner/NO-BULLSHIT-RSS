import * as db from '../database/datenbank.js';
import { check, getStory, page, pageOptions, positive, settings } from './story-reader.js';
import { clusterDigestArticles, createDigestFingerprint, strongDigestMatch } from '../routes/digest.js';
import { cleanHttpUrl } from '../utils/url.js';
import { publish } from './events.js';

const now = () => new Date().toISOString();
const json = JSON.stringify;
function text(s, max, required = false) {
    check(typeof s === 'string' && s.length <= max && (!required || s.trim()));
    return s.trim();
}
function ids(input) {
    check(Array.isArray(input) && input.length <= 50000);
    return [...new Set(input.map(positive))];
}
function options(input) {
    function tags(values) {
        check(Array.isArray(values) && values.length <= 200);
        return json([...new Set(values.map(v => text(v, 200, true)))]);
    }
    const { title, description = '', keywords = [], topics = [], feedIds = [], mode = 'suggested' } = input;
    check(['suggested', 'manual', 'automatic'].includes(mode));
    return [text(title, 1000, true), text(description, 10000), mode, tags(keywords), tags(topics), json(ids(feedIds))];
}

const columns = `a.id, a.title, a.teaser, a.url, a.feedId, f.sourceId, s.name sourceName,
    s.logo IS NOT NULL hasLogo, a.publishedAt, a.createdAt firstSeenAt, a.digestFingerprintJson,
    coalesce(g.published, a.publishedAt<>a.createdAt AND a.publishedAt<>a.fetchedAt AND f.feedUrl NOT LIKE 'nbs-import:%') publicationKnown,
    (SELECT json_group_array(t.slug) FROM article_topics m JOIN topics t ON t.id=m.topicId WHERE m.articleId=a.id) topics`;
const from = `articles a JOIN feeds f ON f.id=a.feedId JOIN sources s ON s.id=f.sourceId
    LEFT JOIN story_ingest g ON g.articleId=a.id`;
function normalize(row) {
    return {
        ...row,
        url: cleanHttpUrl(row.url),
        topics: JSON.parse(row.topics),
        publicationKnown: Boolean(row.publicationKnown),
        publishedAt: row.publicationKnown ? row.publishedAt : null,
        at: row.publicationKnown ? row.publishedAt : row.firstSeenAt,
    };
}

export async function searchLibrary(opts) {
    const paging = pageOptions(opts);
    const q = text(opts.q ?? '', 500);
    const rows = await db.all(
        `SELECT a.id,a.title,a.url,s.name sourceName,a.publishedAt FROM ${from}
        WHERE instr(lower(coalesce(a.title,'')||' '||coalesce(a.url,'')),lower(?))>0
        ORDER BY a.publishedAt DESC,a.id DESC LIMIT ? OFFSET ?`,
        [q, paging.limit + 1, paging.offset]
    );
    return page(rows, paging);
}

async function library(articleIds) {
    const rows = await db.all(`SELECT ${columns} FROM ${from} WHERE a.id IN (SELECT value FROM json_each(?))`, [
        json(articleIds),
    ]);
    check(rows.length === articleIds.length, 'Article not found', 404);
    return rows.map(normalize);
}

// Batch writes keep large Digest follows and fetches independent of SQLite's variable limit.
async function insertLinks(links, manual, stamp = now()) {
    const inserted = [];
    for (let i = 0; i < links.length; i += 200) {
        const batch = await db.all(
            `INSERT INTO story_items(storyId,kind,articleKey,articleId,state,manual,at,addedAt,seenAt,payload,reasons)
            SELECT value->>'storyId','article',value->>'$.article.id',value->>'$.article.id',value->>'state',?,
                value->>'$.article.at',?,?,value->'article',value->'reasons' FROM json_each(?) WHERE true
            ON CONFLICT(storyId,articleKey) DO ${
                manual
                    ? `UPDATE SET state='included',manual=1,
            addedAt=CASE WHEN story_items.state='included' THEN story_items.addedAt ELSE excluded.addedAt END,
            seenAt=excluded.seenAt, reasons='[]'`
                    : 'NOTHING'
            } RETURNING storyId`,
            [Number(manual), stamp, manual ? stamp : null, json(links.slice(i, i + 200))]
        );
        inserted.push(...batch.map(row => row.storyId));
    }
    return inserted;
}
const manualLinks = (storyId, articles) =>
    insertLinks(
        articles.map(article => ({ storyId, article, state: 'included', reasons: [] })),
        true
    );

async function change(fn) {
    const result = await db.transaction(fn);
    publish('stories.updated', { id: result.id });
    return result;
}

export async function followedMap(articleIds) {
    const rows = await db.all(
        `SELECT i.articleKey,min(i.storyId) id FROM story_origins i JOIN stories s ON s.id=i.storyId
        WHERE s.mergedAt IS NULL AND i.articleKey IN (SELECT value FROM json_each(?)) GROUP BY i.articleKey`,
        [json(articleIds)]
    );
    return new Map(rows.map(x => [x.articleKey, x.id]));
}

export function createStory(input) {
    return change(async () => {
        const keys = ids(input.articleIds ?? []);
        if (input.follow === true && keys.length) {
            const map = await followedMap(keys);
            if (map.size) return getStory(db, map.values().next().value);
        }
        const articles = await library(keys);
        const stamp = now();
        const topics = input.topics ?? [...new Set(articles.flatMap(a => a.topics))];
        const { lastID } = await db.run(
            `INSERT INTO stories(title,description,mode,keywords,topics,feedIds,createdAt,updatedAt)
            VALUES(?,?,?,?,?,?,?,?)`,
            [...options({ ...input, topics }), stamp, stamp]
        );
        await manualLinks(lastID, articles);
        if (input.follow === true)
            await db.run('INSERT INTO story_origins(articleKey,storyId) SELECT value,? FROM json_each(?)', [
                lastID,
                json(keys),
            ]);
        return getStory(db, lastID);
    });
}

async function writable(id) {
    const story = await getStory(db, id);
    check(!story.archivedAt, 'Story is archived', 409);
    return story;
}
export async function previewMerge(id, target) {
    check(positive(id) !== positive(target));
    await writable(id);
    await writable(target);
    return db.get(
        `SELECT count(*) FILTER(WHERE a.state='included' AND a.kind='article' AND b.state IS NOT 'included') articles,
        count(*) FILTER(WHERE a.state='included' AND b.state='included') duplicates,
        count(*) FILTER(WHERE a.kind='note') notes, count(*) FILTER(WHERE a.kind='event') events,
        count(*) FILTER(WHERE a.kind='quote') quotes, count(*) FILTER(WHERE a.state='pending') pending
        FROM story_items a LEFT JOIN story_items b ON b.storyId=? AND b.articleKey=a.articleKey WHERE a.storyId=?`,
        [target, id]
    );
}

async function merge(id, target, stamp) {
    await previewMerge(id, target);
    // Retain a readable source archive. Explicit membership wins over rejection,
    // rejection wins over an unreviewed suggestion, and manual wins ties.
    await db.run(
        `INSERT INTO story_items(storyId,kind,articleKey,articleId,state,manual,at,addedAt,seenAt,payload,reasons)
        SELECT ?,kind,articleKey,articleId,state,manual,at,addedAt,seenAt,payload,reasons FROM story_items WHERE storyId=?
        ON CONFLICT(storyId,articleKey) DO UPDATE SET state=excluded.state,manual=excluded.manual,at=excluded.at,
            addedAt=excluded.addedAt,seenAt=excluded.seenAt,payload=excluded.payload,reasons=excluded.reasons
        WHERE (excluded.state='included' AND (story_items.state!='included' OR excluded.manual>story_items.manual))
            OR (excluded.state='rejected' AND story_items.state='pending')`,
        [target, id]
    );
    await db.run(
        'INSERT OR IGNORE INTO story_origins(articleKey,storyId) SELECT articleKey,? FROM story_origins WHERE storyId=?',
        [target, id]
    );
    await db.run('UPDATE stories SET archivedAt=?,mergedAt=?,mergedInto=?,updatedAt=? WHERE id=?', [
        stamp,
        stamp,
        target,
        stamp,
        id,
    ]);
}

async function entry(id, data, stamp) {
    const { kind, title = '', url = '', at } = data;
    check(['note', 'event', 'quote'].includes(kind));
    check(typeof at === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(at) && Number.isFinite(Date.parse(at)));
    const payload = json({ title: text(title, 500, true), text: text(data.text, 20000, true), url: cleanHttpUrl(url) });
    check(!url || cleanHttpUrl(url), 'Invalid URL');
    const date = new Date(at).toISOString();
    if (data.entryId !== undefined) {
        const result = await db.run(`UPDATE story_items SET at=?,payload=? WHERE id=? AND storyId=? AND kind=?`, [
            date,
            payload,
            positive(data.entryId),
            id,
            kind,
        ]);
        check(result.changes, 'Entry not found', 404);
    } else
        await db.run(`INSERT INTO story_items(storyId,kind,state,at,addedAt,payload) VALUES(?,?,'included',?,?,?)`, [
            id,
            kind,
            date,
            stamp,
            payload,
        ]);
}

export function mutateStory(id, action, data = {}) {
    return change(async () => {
        id = positive(id);
        const story = await getStory(db, id);
        const stamp = now();
        if (action === 'delete') {
            await db.run('DELETE FROM stories WHERE id=?', [id]);
            return { id, deleted: true };
        }
        if (action === 'restore') {
            check(story.archivedAt && !story.mergedAt, 'Merged stories cannot be restored', 409);
            await db.run('UPDATE stories SET archivedAt=NULL WHERE id=?', [id]);
        } else {
            check(!story.archivedAt, 'Story is archived', 409);
            switch (action) {
                case 'archive':
                    await db.run('UPDATE stories SET archivedAt=? WHERE id=?', [stamp, id]);
                    break;
                case 'update':
                    await db.run(
                        'UPDATE stories SET title=?,description=?,mode=?,keywords=?,topics=?,feedIds=? WHERE id=?',
                        [...options({ ...story, ...data }), id]
                    );
                    break;
                case 'add': {
                    const keys = ids(data.articleIds);
                    check(keys.length);
                    await manualLinks(id, await library(keys));
                    break;
                }
                case 'entry':
                    await entry(id, data, stamp);
                    break;
                case 'delete-entry':
                    check(
                        (
                            await db.run("DELETE FROM story_items WHERE storyId=? AND id=? AND kind!='article'", [
                                id,
                                positive(data.entryId),
                            ])
                        ).changes
                    );
                    break;
                case 'seen':
                    await db.run(
                        "UPDATE story_items SET seenAt=? WHERE storyId=? AND kind='article' AND state='included' AND seenAt IS NULL",
                        [stamp, id]
                    );
                    return getStory(db, id);
                case 'merge': {
                    const target = positive(data.target);
                    await merge(id, target, stamp);
                    id = target;
                    break;
                }
                case 'accept':
                case 'dismiss':
                case 'remove': {
                    const all = data.all === true && action !== 'remove';
                    const accept = action === 'accept';
                    await db.run(
                        `UPDATE story_items SET state=?,manual=1,addedAt=?,seenAt=?
                    WHERE storyId=? AND kind='article' AND state=? ${all ? '' : 'AND articleKey=?'}`,
                        [
                            accept ? 'included' : 'rejected',
                            stamp,
                            stamp,
                            id,
                            action === 'remove' ? 'included' : 'pending',
                            ...(all ? [] : [positive(data.articleId)]),
                        ]
                    );
                    break;
                }
                default:
                    check(false);
            }
        }
        await db.run('UPDATE stories SET updatedAt=? WHERE id=?', [stamp, id]);
        return getStory(db, id);
    });
}

export async function annotateDigest(clusters) {
    const keys = clusters.flatMap(c => c.items.map(x => x.id));
    if (!keys.length) return;
    const followed = await followedMap(keys);
    const rows = await db.all(
        `SELECT a.id,a.createdAt firstSeenAt,f.sourceId,
        coalesce(g.published,a.publishedAt<>a.createdAt AND a.publishedAt<>a.fetchedAt AND f.feedUrl NOT LIKE 'nbs-import:%') publicationKnown
        FROM articles a JOIN feeds f ON a.feedId=f.id LEFT JOIN story_ingest g ON g.articleId=a.id
        WHERE a.id IN (SELECT value FROM json_each(?))`,
        [json(keys)]
    );
    const meta = new Map(rows.map(x => [x.id, x]));
    for (const cluster of clusters) {
        for (const x of cluster.items) Object.assign(x, meta.get(x.id));
        cluster.storyId = cluster.items.map(x => followed.get(x.id)).find(Boolean);
    }
}

// One bounded, cross-period pool, clustered by the existing Digest implementation.
export async function suggestedStories(opts) {
    const paging = pageOptions(opts);
    const q = text(opts.q ?? '', 500).toLowerCase(),
        topic = text(opts.topic ?? '', 200);
    const rows = await db.all(`SELECT ${columns} FROM ${from}
        WHERE NOT EXISTS(SELECT 1 FROM article_bullshit_matches WHERE articleId=a.id)
        AND NOT EXISTS(SELECT 1 FROM digest_excluded_feeds WHERE feedId=a.feedId)
        ORDER BY a.publishedAt DESC,a.id DESC LIMIT 1500`);
    const followed = await followedMap(rows.map(x => x.id));
    const groups = clusterDigestArticles(rows.map(normalize)).filter(
        c =>
            c.items.length > 1 &&
            !c.items.some(a => followed.has(a.id)) &&
            c.clusterTitle.toLowerCase().includes(q) &&
            (!topic || c.items.some(a => a.topics.includes(topic)))
    );
    if (opts.sort === 'articles') groups.sort((a, b) => b.items.length - a.items.length);
    return page(
        groups
            .map(c => ({
                title: c.clusterTitle,
                articleIds: c.items.map(x => x.id),
                sources: [
                    ...new Map(
                        c.items.map(a => [
                            a.sourceId,
                            { name: a.sourceName, logo: a.hasLogo ? '/api/feeds/' + a.feedId + '/logo' : null },
                        ])
                    ).values(),
                ],
                articleCount: c.items.length,
                firstAt: c.items.filter(x => x.publicationKnown).at(-1)?.at,
                lastAt: c.items.find(x => x.publicationKnown)?.at,
                topics: [...new Set(c.items.flatMap(x => x.topics))],
                updatedAt: c.items[0].at,
                createdAt: c.items.at(-1).at,
            }))
            .sort((a, b) => (opts.sort === 'created' ? b.createdAt.localeCompare(a.createdAt) : 0)),
        paging
    );
}

export async function previewArticles(values) {
    const rows = await library(ids(values));
    for (const row of rows) delete row.digestFingerprintJson;
    return rows.map(({ id, ...a }) => ({
        ...a,
        id,
        articleId: id,
        articleKey: id,
        kind: 'article',
        sourceLogoDataUrl: a.hasLogo ? `/api/feeds/${a.feedId}/logo` : null,
    }));
}

function reasonsFor(story, article, fingerprint) {
    if (story.feedIds.length && !story.feedIds.includes(article.feedId)) return null;
    const body = (article.title + ' ' + (article.teaser || '')).toLowerCase();
    const keywords = [...new Set(story.keywords.map(k => k.toLowerCase()))].filter(k => body.includes(k));
    const topical = story.topics.some(t => article.topics.includes(t));
    const similar = strongDigestMatch(fingerprint, story.headline);
    const related = story.seeds.some(seed => strongDigestMatch(fingerprint, seed));
    if (!keywords.length && !similar && !related) return null;
    return {
        reasons: [
            ...keywords.map(k => 'keyword: ' + k),
            ...(similar ? ['Similar headline'] : []),
            ...(related ? ['Related article'] : []),
            ...(topical ? ['Matching topic'] : []),
            ...(story.feedIds.length ? ['Matching source'] : []),
        ],
        strong: similar || related || keywords.length >= 2 || (keywords.length > 0 && topical),
    };
}

async function matchBatch() {
    const rows = await db.all('SELECT articleId FROM story_ingest WHERE pending=1 LIMIT 200');
    if (!rows.length) return null;
    const keys = rows.map(x => x.articleId);
    const stories = (await db.all("SELECT * FROM stories WHERE archivedAt IS NULL AND mode!='manual'")).map(settings);
    const index = new Map(stories.map(s => [s.id, { ...s, headline: createDigestFingerprint(s), seeds: [] }]));
    if (index.size) {
        const seeds = await db.all(`SELECT i.storyId,i.payload FROM stories s CROSS JOIN story_items i
            WHERE s.archivedAt IS NULL AND s.mode!='manual' AND i.id IN
            (SELECT id FROM story_items WHERE storyId=s.id AND state='included' AND kind='article'
                ORDER BY manual DESC,addedAt DESC,id DESC LIMIT 8)`);
        for (const seed of seeds) index.get(seed.storyId).seeds.push(createDigestFingerprint(JSON.parse(seed.payload)));
    }
    const links = [];
    for (const a of index.size ? await library(keys) : []) {
        const fingerprint = createDigestFingerprint(a);
        for (const story of index.values()) {
            const hit = reasonsFor(story, a, fingerprint);
            if (hit)
                links.push({
                    storyId: story.id,
                    article: a,
                    reasons: hit.reasons,
                    state: story.mode === 'automatic' && hit.strong ? 'included' : 'pending',
                });
        }
    }
    const stamp = now();
    const changed = await insertLinks(links, false, stamp);
    if (changed.length)
        await db.run('UPDATE stories SET updatedAt=? WHERE id IN (SELECT value FROM json_each(?))', [
            stamp,
            json([...new Set(changed)]),
        ]);
    await db.run('UPDATE story_ingest SET pending=0 WHERE articleId IN (SELECT value FROM json_each(?))', [json(keys)]);
    return changed.length;
}

export async function matchPendingArticles() {
    let total = 0;
    for (;;) {
        const count = await db.transaction(matchBatch);
        if (count === null) break;
        total += count;
    }
    if (total) publish('stories.updated', {});
    return total;
}
