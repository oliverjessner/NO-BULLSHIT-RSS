// Synthetic records for the isolated compact Feed browser checks only.
export async function seedFeedLayoutFixture(db) {
    const { DEFAULT_FEEDS_MARKER } = await import('./default-feeds.js');
    const { DEFAULT_BULLSHIT_RULES_MARKER } = await import('./default-bullshit-rules.js');
    const { ensureTopicDefinitionsInitialized } = await import('../backend/services/topics.js');
    await db.initSchema();
    for (const marker of [DEFAULT_FEEDS_MARKER, DEFAULT_BULLSHIT_RULES_MARKER]) await db.run("INSERT INTO app_metadata (key,value,updatedAt) VALUES (?, '1', datetime('now'))", [marker]);
    await ensureTopicDefinitionsInitialized();
    const now = Date.now();
    const at = minutes => new Date(now - minutes * 60_000).toISOString();
    const headlines = [
        'New browser privacy controls give users more choice',
        'Why local language models are changing software development',
        'Security researchers examine the next generation of passkeys',
        'Open source maintainers prepare the next Linux release',
        'A closer look at the repairability of modern laptops',
    ];
    await db.transaction(async () => {
        for (const [id, name] of [[1, 'Technology Review'], [2, 'Security Weekly'], [3, 'Independent publisher with an exceptionally long name']]) {
            const website = `https://publisher-${id}.example/`;
            await db.run('INSERT INTO sources (id,name,websiteUrl,canonicalWebsiteUrl,createdAt,updatedAt) VALUES (?,?,?,?,?,?)', [id, name, website, website, at(5000), at(0)]);
            await db.run('INSERT INTO feeds (id,sourceId,name,feedUrl,createdAt,updatedAt) VALUES (?,?,?,?,?,?)', [id, id, name, `${website}feed.xml`, at(5000), at(0)]);
        }
        for (const [id, slug, label] of [[901, 'feed-technology', 'Technology'], [902, 'feed-security', 'Security']]) {
            await db.run("INSERT INTO topics (id,slug,label,configJson,ruleHash,ruleVersion,createdAt,updatedAt) VALUES (?,?,?,?,'fixture',1,?,?)", [id, slug, label, JSON.stringify({ label, strong: [label.toLowerCase()] }), at(5000), at(0)]);
        }
        for (let id = 1; id <= 126; id += 1) {
            const title = id === 1 ? 'A detailed look at how independent developers are building accessible, private and repairable technology for everyone — with local tools, open standards and long-term support' : `${headlines[id % headlines.length]} · ${id}`;
            const url = `https://publisher-${id % 3 + 1}.example/articles/${id}`;
            const published = at(id < 75 ? id : 2880 + id);
            await db.run(`INSERT INTO articles (id,feedId,externalId,title,teaser,content,url,canonicalUrl,contentHash,publishedAt,fetchedAt,createdAt,updatedAt,classificationStatus)
                VALUES (?,?,?,?,?,'Isolated Feed browser fixture.',?,?,'fixture',?,?,?,?,'ready')`,
            [id, id % 3 + 1, `feed-${id}`, title, 'A deterministic summary used only in the isolated Feed browser test.', url, url, published, at(0), published, at(0)]);
            if (id % 4) await db.run("INSERT INTO article_topics (articleId,topicId,score,classificationVersion,createdAt) VALUES (?,?,10,'fixture',?)", [id, id % 3 ? 901 : 902, at(0)]);
        }
        await db.run("INSERT INTO lists (id,name,createdAt,updatedAt) VALUES (1,'Reading list',?,?)", [at(5000), at(0)]);
        await db.run('INSERT INTO list_items (listId,articleId,createdAt) VALUES (1,2,?)', [at(0)]);
        await db.run("INSERT INTO bullshit_rules (id,name,enabled,field,operator,value,createdAt,updatedAt) VALUES (901,'Sponsored fixture',1,'title','contains','Sponsored',?,?)", [at(5000), at(0)]);
        await db.run('INSERT INTO article_bullshit_matches (articleId,ruleId,matchedAt) VALUES (6,901,?)', [at(0)]);
    });
}
