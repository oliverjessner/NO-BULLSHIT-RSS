import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../cli/main.js';
import { callReadOnlyTool } from '../../cli/mcp-tools.js';
import { openReadOnlyDatabase } from '../../cli/lib/read-only-database.js';
import { storyList, getStory, storyPage, exportStory } from './story-reader.js';

const temp = await mkdtemp(join(tmpdir(), 'rss-stories-'));
process.env.DB_PATH = join(temp, 'test.sqlite');
process.env.TOPIC_RULES_FILE_PATH = join(temp, 'topics.json');
const db = await import('../database/datenbank.js');
const {
    createStory,
    mutateStory,
    previewMerge,
    matchPendingArticles,
    annotateDigest,
    suggestedStories,
    searchLibrary,
} = await import('./stories.js');
const { normalizeIncomingArticle } = await import('./article-ingest.js');
await db.initSchema();
test.after(async () => {
    await db.closeDatabase();
    await rm(temp, { recursive: true, force: true });
});
await db.exec(`INSERT INTO sources VALUES(1,'News','https://news.test','https://news.test',NULL,NULL,'x','x');
    INSERT INTO feeds(id,sourceId,feedUrl,createdAt,updatedAt) VALUES(1,1,'https://news.test/rss','x','x');
    INSERT INTO articles(feedId,externalId,title,url,contentHash,publishedAt,fetchedAt,createdAt,updatedAt)
    SELECT 1,value,'Orion Artemis lunar mission','https://news.test/'||value||'?utm_source=x','a',
    '2026-01-02T03:04:00.000Z','2026-02-01T10:00:00.000Z','2026-01-03T10:00:00.000Z','x' FROM json_each('[1,2,3,4,5,6]');
    INSERT INTO story_ingest(articleId,published,pending) SELECT id,id!=2,0 FROM articles;`);
const push = async (...keys) => {
    await db.run('UPDATE story_ingest SET pending=1 WHERE articleId IN (SELECT value FROM json_each(?))', [
        JSON.stringify(keys),
    ]);
    await matchPendingArticles();
};
test('publication provenance, duplicate follows, pagination and digest independence', async () => {
    for (const publishedAt of [null, 'nonsense', '2026-02-01T00:00:00Z'])
        assert.equal(
            normalizeIncomingArticle({ feedId: 1, id: 1, publishedAt }).publicationKnown,
            publishedAt?.startsWith('2026') ?? false
        );
    assert.equal((await suggestedStories({})).items.length, 1);
    const group = { title: 'Artemis', articleIds: [1, 2, 1], follow: true };
    const manual = await createStory({ title: 'Different investigation', articleIds: [1] });
    const [a, b] = await Promise.all([createStory(group), createStory(group)]);
    assert.notEqual(manual.id, a.id);
    assert.equal(a.id, b.id);
    assert.equal(a.articleCount, 2);
    assert.equal(a.publishers, 1);
    assert.equal((await suggestedStories({})).items.length, 0);
    const clusters = [{ items: [{ id: 2 }] }];
    await annotateDigest(clusters);
    assert.equal(clusters[0].storyId, a.id);
    assert.equal(clusters[0].items[0].publicationKnown, 0);
    assert.equal((await searchLibrary({ q: 'lunar', limit: 1 })).hasMore, true);
    const page = await storyPage(db, a.id, 'articles', { reverse: true, limit: 1 });
    assert.equal(page.items[0].at, '2026-01-03T10:00:00.000Z');
    assert.equal(page.hasMore, true);
    const { ensureCurrentDigestPeriods, generateDirtyDigestPeriods } = await import('./digest-store.js');
    await ensureCurrentDigestPeriods();
    await generateDirtyDigestPeriods();
    assert.equal((await getStory(db, a.id)).articleCount, 2);
});
test('incremental matching, explicit decisions, archive and source constraints', async () => {
    const stories = [];
    for (const mode of ['manual', 'suggested', 'automatic'])
        stories.push(await createStory({ title: 'Moon', mode, keywords: ['Artemis', 'Orion'] }));
    const excluded = await createStory({ title: 'Moon', keywords: ['Orion'], feedIds: [2] });
    const similar = await createStory({ title: 'Orion Artemis lunar mission', mode: 'automatic' });
    const general = await createStory({ title: 'Other', topics: ['news'], mode: 'automatic' });
    await db.exec(`INSERT INTO topics VALUES(9001,'news','News','{}','x',1,'x','x');
        INSERT INTO article_topics(articleId,topicId,score,classificationVersion,createdAt) VALUES(3,9001,1,'x','x')`);
    await push(3, 4);
    assert.equal((await getStory(db, similar.id)).articleCount, 2);
    for (const x of [excluded, general, stories[0]]) {
        const s = await getStory(db, x.id);
        assert.equal(s.pending + s.articleCount, 0);
    }
    const [, { id }, auto] = stories;
    assert.equal((await getStory(db, id)).pending, 2);
    assert.equal((await getStory(db, auto.id)).newCount, 2);
    assert.equal((await mutateStory(auto.id, 'seen')).newCount, 0);
    await mutateStory(id, 'dismiss', { articleId: 3 });
    await mutateStory(id, 'accept', { all: true });
    await mutateStory(auto.id, 'remove', { articleId: 4 });
    await push(3, 4);
    assert.equal((await getStory(db, id)).pending, 0);
    assert.equal((await getStory(db, auto.id)).articleCount, 1);
    assert.equal((await mutateStory(auto.id, 'add', { articleIds: [4] })).articleCount, 2);
    await mutateStory(id, 'archive');
    await push(5);
    assert.equal((await mutateStory(id, 'restore')).pending, 0);
    await push(6);
    assert.equal((await mutateStory(id, 'dismiss', { all: true })).pending, 0);
    assert.equal(await matchPendingArticles(), 0);
});
test('ingestion tracks stories across months and keeps local capture stable without a publication date', async () => {
    const { ingestArticle } = await import('./article-ingest.js');
    await db.run(
        "INSERT INTO feeds(id,sourceId,feedUrl,createdAt,updatedAt) VALUES(9,1,'https://news.test/new','x','x')"
    );
    const input = {
        feedId: 9,
        externalId: 'original',
        title: 'Alpine neutrino observatory construction begins',
        fetchedAt: '2026-01-02T03:04:00.000Z',
    };
    const first = await ingestArticle(input);
    await matchPendingArticles();
    const { id } = await createStory({ title: 'Observatory', articleIds: [first.id], mode: 'manual' });
    const edited = await mutateStory(id, 'update', {
        title: 'Scientific facilities',
        description: 'Long-term project',
        mode: 'automatic',
        feedIds: [9],
    });
    assert.equal(edited.title, 'Scientific facilities');
    assert.equal(edited.description, 'Long-term project');
    await assert.rejects(mutateStory(id, 'update', { mode: 'unexpected' }));
    await assert.rejects(mutateStory(id, 'add', { articleIds: [-1] }));
    await assert.rejects(
        mutateStory(id, 'entry', { kind: 'note', title: 'Title', text: 'words', at: '2026-02-01T10:00:00' })
    );
    const later = { ...input, fetchedAt: '2026-08-03T11:00:00.000Z' };
    assert.equal((await ingestArticle(later)).changed, false);
    assert.equal(await matchPendingArticles(), 0);
    const second = await ingestArticle({ ...later, externalId: 'another', publishedAt: '2026-08-03T11:15:00+02:00' });
    await matchPendingArticles();
    const page = await storyPage(db, id, 'articles');
    assert.equal(page.items.length, 2);
    assert.equal(page.items[0].at, input.fetchedAt);
    assert.equal(page.items[0].publishedAt, null);
    assert.equal(page.items[1].articleId, second.id);
    assert.ok(page.items[1].reasons.includes('Related article'));
    assert.equal(page.story.firstAt, '2026-08-03T09:15:00.000Z');
    await mutateStory(id, 'delete');
    assert.ok(await db.get('SELECT id FROM articles WHERE id=?', [second.id]));
    await db.run('DELETE FROM feeds WHERE id=9');
});

test('merge is atomic, preserves entries and leaves other stories alone', async () => {
    const { id } = await createStory({ title: 'Source', articleIds: [1, 2] });
    const target = (await createStory({ title: 'Target', articleIds: [2] })).id;
    for (const kind of ['note', 'event', 'quote'])
        await mutateStory(id, 'entry', { kind, title: 'Me', text: 'private words', at: '2026-03-01T12:00:00+02:00' });
    assert.deepEqual(await previewMerge(id, target), {
        articles: 1,
        duplicates: 1,
        notes: 1,
        events: 1,
        quotes: 1,
        pending: 0,
    });
    await db.exec(
        "CREATE TRIGGER fail_merge BEFORE UPDATE OF mergedAt ON stories BEGIN SELECT RAISE(ABORT,'rollback'); END"
    );
    await assert.rejects(mutateStory(id, 'merge', { target }), /rollback/);
    assert.equal((await storyPage(db, target, 'timeline', { personal: true })).items.length, 1);
    await db.exec('DROP TRIGGER fail_merge');
    const result = await mutateStory(id, 'merge', { target });
    assert.equal(result.articleCount, 2);
    assert.equal((await getStory(db, id)).mergedInto, target);
    await assert.rejects(mutateStory(id, 'restore'));
    await mutateStory(id, 'delete');
    const entries = (await storyPage(db, target, 'timeline', { personal: true })).items;
    assert.equal(entries.length, 5);
    assert.equal(entries.at(-1).at, '2026-03-01T10:00:00.000Z');
    const quote = entries.at(-1);
    await mutateStory(target, 'entry', { ...quote, entryId: quote.id, text: 'Changed' });
    assert.match(await exportStory(db, target, { format: 'markdown', personal: true }), /Changed/);
    await mutateStory(target, 'delete-entry', { entryId: quote.id });
    assert.equal((await exportStory(db, target, { personal: true })).timeline.length, 4);
    for (const format of ['markdown', 'json', 'sources', 'urls'])
        assert.doesNotMatch(JSON.stringify(await exportStory(db, target, { format })), /private words|utm_source/);
    assert.equal((await storyList(db, { q: 'Target' })).items.length, 1);
    const conn = await openReadOnlyDatabase(process.env.DB_PATH);
    try {
        assert.equal((await getStory(conn, target)).articleCount, 2);
    } finally {
        await conn.close();
    }
    const call = (name, args) => callReadOnlyTool(name, args);
    const before = await db.get('SELECT total_changes() n');
    const visible = await call('get_story_timeline', { id: target });
    assert.equal(visible.structuredContent.result.items.length, 2);
    assert.equal(
        (await call('get_story_timeline', { id: target, personal: true })).structuredContent.result.items.length,
        4
    );
    await assert.rejects(call('get_story_articles', { id: target, personal: true }));
    await assert.rejects(call('list_stories', { limit: 251 }));
    assert.deepEqual(await db.get('SELECT total_changes() n'), before);
    let output = '';
    const stdout = {
        write: s => {
            output += s;
        },
    };
    assert.equal(await runCli(['stories', 'export', String(target), '--markdown'], { stdout }), 0);
    assert.doesNotMatch(output, /private words/);
    let request;
    assert.equal(
        await runCli(['stories', 'add', String(target), '3'], {
            stdout,
            fetchApi: async (url, options) => {
                request = [url.pathname, JSON.parse(options.body)];
                return Response.json({});
            },
        }),
        0
    );
    assert.deepEqual(request, ['/api/stories/' + target + '/add', { articleIds: [3] }]);
    assert.equal((await db.get('SELECT count(*) n FROM articles')).n, 6);
    await db.run('DELETE FROM feeds WHERE id=1');
    const saved = await storyPage(db, target, 'articles');
    assert.equal(saved.items[0].articleId, null);
    assert.equal(saved.items[0].title, 'Orion Artemis lunar mission');
    assert.deepEqual(await db.all('PRAGMA foreign_key_check'), []);
});
