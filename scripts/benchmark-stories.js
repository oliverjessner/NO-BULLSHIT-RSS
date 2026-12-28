import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'stories-bench-'));
process.env.DB_PATH = join(dir, 'synthetic.sqlite');
const db = await import('../backend/database/datenbank.js');
const { matchPendingArticles, mutateStory } = await import('../backend/services/stories.js');
const { storyList, storyPage } = await import('../backend/services/story-reader.js');
async function measure(label, fn) {
    const t = performance.now();
    const result = await fn();
    console.log(label, Math.round((performance.now() - t) * 10) / 10, 'ms');
    return result;
}
try {
    await db.initSchema();
    await db.exec(`INSERT INTO sources VALUES(1,'News','https://news.test','https://news.test',NULL,NULL,'x','x');
        INSERT INTO feeds(id,sourceId,feedUrl,createdAt,updatedAt) VALUES(1,1,'https://news.test/rss','x','x');
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100000)
        INSERT INTO articles(feedId,externalId,title,contentHash,publishedAt,fetchedAt,createdAt,updatedAt)
        SELECT 1,i,CASE WHEN i<=5000 THEN 'Botanical garden archive' ELSE printf('Project-%03d launch %d',i%100,i) END,i,datetime(1700000000+i,'unixepoch'),'x','x','x' FROM n;
        INSERT INTO stories(title,keywords,createdAt,updatedAt)
        SELECT 'Research '||id,json_array(printf('Project-%03d',id-1)),'x','x' FROM articles WHERE id<=100;
        INSERT INTO story_ingest(articleId,published) SELECT id,1 FROM articles WHERE id>99900;`);
    await measure('5000 links', () =>
        mutateStory(1, 'add', { articleIds: Array.from({ length: 5000 }, (_, i) => i + 1) })
    );
    assert.equal(await measure('100 incoming x 100 stories', matchPendingArticles), 100);
    assert.equal(await measure('unchanged refresh', matchPendingArticles), 0);
    assert.equal((await measure('100 summaries', () => storyList(db, { limit: 100 }))).items.length, 100);
    assert.equal(
        (await measure('timeline offset 4900', () => storyPage(db, 1, 'timeline', { offset: 4900 }))).items.length,
        50
    );
} finally {
    await db.closeDatabase();
    await rm(dir, { recursive: true, force: true });
}
