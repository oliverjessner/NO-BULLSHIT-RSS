CREATE TABLE stories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL CHECK(length(trim(title)) > 0),
    description TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'suggested' CHECK(mode IN ('manual','suggested','automatic')),
    keywords TEXT NOT NULL DEFAULT '[]',
    topics TEXT NOT NULL DEFAULT '[]',
    feedIds TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    archivedAt TEXT,
    mergedInto INTEGER REFERENCES stories(id) ON DELETE SET NULL,
    mergedAt TEXT
);
CREATE INDEX idx_story_activity ON stories(archivedAt, updatedAt DESC);

-- Keep a stable key and a snapshot when deleting a feed nulls the live reference.
CREATE TABLE story_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    storyId INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('article','note','event','quote')),
    articleKey INTEGER,
    articleId INTEGER REFERENCES articles(id) ON DELETE SET NULL,
    state TEXT NOT NULL CHECK(state IN ('included','pending','rejected')),
    manual INTEGER NOT NULL DEFAULT 1,
    at TEXT NOT NULL,
    addedAt TEXT NOT NULL,
    seenAt TEXT,
    payload TEXT NOT NULL,
    reasons TEXT NOT NULL DEFAULT '[]',
    CHECK((kind='article' AND articleKey IS NOT NULL) OR
          (kind!='article' AND articleKey IS NULL AND articleId IS NULL AND state='included')),
    UNIQUE(storyId, articleKey)
);
CREATE INDEX idx_story_time ON story_items(storyId,state,at,id);
CREATE INDEX idx_story_article_time ON story_items(storyId,state,kind,at,id);
CREATE INDEX idx_story_live ON story_items(articleId);
CREATE INDEX idx_story_key ON story_items(articleKey,state);
CREATE INDEX idx_story_seeds ON story_items(storyId,manual DESC,addedAt DESC,id DESC) WHERE kind='article' AND state='included';

-- Digest generations are disposable. Remember the original article keys even
-- after a user removes a link, without claiming unrelated manual collections.
CREATE TABLE story_origins (
    articleKey INTEGER NOT NULL,
    storyId INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    PRIMARY KEY (articleKey,storyId)
) WITHOUT ROWID;
CREATE INDEX idx_story_origins_story ON story_origins(storyId);

CREATE TABLE story_ingest (
    articleId INTEGER PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
    published INTEGER NOT NULL CHECK(published IN (0,1)),
    pending INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_story_pending ON story_ingest(articleId) WHERE pending=1;
