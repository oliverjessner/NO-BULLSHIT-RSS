# NO-BULLSHIT-RSS architecture

The browser UI and the Tauri desktop app use the same local Node.js server running Express. The backend owns feed retrieval, scheduling and SQLite writes. Tauri manages the local server process and native macOS features.

## Frontend and backend

[Express](../backend/server.js) serves the files in `public/`, the installed `oli-designsystem` assets and the HTTP API from one origin. [The frontend entry point](../public/app.js) connects browser ES modules to shared state and loads views such as Digest, Stories and Analytics on demand. See the [frontend architecture](frontend-architecture.md) for view lifecycles and rendering.

A manual refresh starts in Settings and ends with a live update to the reader.

1. [Settings](../public/js/views/settings.js) calls `api.runFetch()`. The [API client](../public/js/api/client.js) posts to `/api/fetch/run`. The server rejects a second concurrent manual request with HTTP 409.
2. The manual handler and the [scheduler](../backend/services/scheduler.js) call [`updateAllFeeds()`](../backend/services/fetcher.js). When a scheduled run overlaps a manual one, they share the in-progress fetch. A failed feed is logged and processing continues with the next feed.
3. [Article ingestion](../backend/services/article-ingest.js) identifies each item by feed and external ID. For new or changed articles it commits the article and its digest periods together, then runs topic classification and filtering rules. The fetcher matches queued articles against active stories, processes Watchdog matches, reconciles publisher rankings and regenerates affected digests.
4. The [event client](../public/js/services/events.js) receives `fetch.completed` over the `/api/events` server-sent event stream. The frontend marks affected views for refresh and reloads articles immediately if Feed is active. The event can report a run-level error. Individual feed failures appear in the log even if the run succeeds.

## Desktop lifecycle

[The Rust launcher](../src-tauri/src/backend.rs) starts a Node child running `backend/server.js` on `127.0.0.1`, using port 1377 unless `RSS_PORT` overrides it. Node initializes the database before listening. [Tauri](../src-tauri/src/main.rs) opens the main webview only after receiving `NBS_DESKTOP_READY` from that child's stdout. An unrelated process listening on the port cannot satisfy this check.

Closing the last window on macOS leaves the scheduler running. Reopening the window reuses the backend. On quit, Rust terminates and waits for the child. If the shell crashes, Node detects the closed stdin pipe and exits.

## Data and migrations

The desktop app retains the former Electron directory at `~/Library/Application Support/NO-BULLSHIT-RSS/` on macOS. The launcher sets paths there for `data-v2.db`, `topics.rules.json` and `server.log`. Set `RSS_DATA_DIR` to relocate all three. A standalone server started from the checkout defaults to the repository's `data-v2.db` unless `DB_PATH` is set.

[Database initialization](../scripts/init-db.js) calls [`initSchema()`](../backend/database/datenbank.js), which enables WAL and applies pending [SQL migrations](../migrations) in filename order. Each migration and its entry in `schema_migrations` commit together. Add a new numbered file for schema changes because the runner skips recorded filenames. The [migration tests](../backend/database/migrations.test.js) check ordering and preservation of existing articles and rankings. Startup also recovers interrupted digest generation and rebuilds dirty periods.

## Persistent stories

[Migration 0010](../migrations/0010_stories.sql) adds four tables. Each `stories` row has an independent ID and matching settings. The ordered `story_items` table holds article snapshots, decisions, seen times and personal entries. A unique story and article key prevents duplicate assignments. Deleting a feed clears the live reference while keeping the snapshot. `story_origins` associates original Follow selections with stories, independently of regenerating a Digest.

Ingestion records publication provenance and queues changed articles in `story_ingest` in the same transaction. The [Stories service](../backend/services/stories.js) consumes indexed batches of 200 using shared Digest fingerprints. A failed batch rolls back and remains pending. The [Stories API](../backend/routes/stories.js) validates mutations. A merge copies entries, resolves conflicts and archives its source atomically. The service publishes `stories.updated` after committing changes.

The [reader](../backend/services/story-reader.js) takes a database connection from its caller. The API, CLI and MCP share paged queries and the same privacy defaults. See [Stories](stories.md) for matching criteria, data retention and measurements.

## CLI and MCP

[CLI](CLI.md) reads use [read-only SQLite connections](../cli/lib/read-only-database.js) and work with the app closed. [Database discovery](../cli/lib/database-path.js) checks an explicit `DB_PATH` first and fails if that file is missing. Otherwise it prefers a checkout database found from the working directory over the default desktop database.

[Watchdog and Stories changes](../cli/lib/watchdog-api.js) go through the running app's loopback API so validation and UI events still apply. Set `NBS_API_URL` to target a custom port. Changing `DB_PATH` does not redirect writes.

The [MCP server](mcp.md) runs over stdio. Its [tool definitions](../cli/mcp-tools.js) map validated arguments to specific CLI reads. They cannot trigger migrations, refresh feeds or modify Watchdogs or stories.

## Design decisions

The main webview stays on the backend origin. Publisher pages open in a separate article webview without [native permissions](../src-tauri/capabilities/desktop.json). In browser mode, the [article viewer](../public/js/services/article-viewer.js) uses a sandboxed iframe. This keeps external pages separate from the reader's desktop controls.
