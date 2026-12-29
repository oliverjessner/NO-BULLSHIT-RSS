# Stories

A Digest groups articles for a day, week or month. A story keeps its own ID, decisions and timeline across those periods. Rebuilding the Digest or marking a group as digested leaves the saved research intact.

## Start a collection

- In Digest, choose **Open story** to preview a timeline. **Follow story** saves the headline, topics and all articles in that group. A group that overlaps an original Follow selection links back to the existing story, even in another period. Review later additions in the story.
- In **Stories → Suggested**, open or follow a group of related articles. This view runs the existing Digest clustering once over the newest 1,500 eligible articles. It applies the Digest feed exclusions and content filters, skips singletons and omits groups already followed. Older items remain available through local article search.
- Choose **Add to story** on a saved article in Feed, Most read, Watchdog or the viewer. Select an active story or choose **Create new story**.
- Choose **New Story** to start with just a title. Add an optional description, comma-separated keywords, topics and RSS feeds. Edit these later using the pencil or **Settings**.

Search the overview by title, filter by topic or sort by activity, creation date or article count. **Active** opens in descending activity order. **Archived** includes merged sources.

## Read the timeline

Open a headline to read alongside the timeline. Expand **Details** for the teaser, first local capture and assignment time. **Back** returns to the previous list. **Load more** extends the current page. Switch **Oldest first** to reverse the timeline.

Choose **Articles** to compare publishers, headlines, publication times and the time since the first known report in a table. Saved stories also show which articles are new. Open a headline in the viewer or use the row menu to manage the article. Notes, events and quotes stay in the timeline.

- The timeline groups entries by local calendar day. Stored instants use UTC. Coverage and elapsed times start at the earliest known publication among the included articles. Earlier coverage outside the collection may exist.
- For a missing or invalid publication time, the timeline labels the first local capture and excludes it from publication metrics. Repeated fetches can change `fetchedAt`. First capture uses `createdAt`. On older data, publication provenance is inferred conservatively from equality with capture or fetch time and from the import feed. That inference can be imprecise.
- **Add entry** can search the library for multiple articles or import a URL with the existing importer. Notes have a title and text. Events and quotes can include a source link. Enter a person or organization for a quote. Pick the local time of the entry independently of when you add it. Use its menu to edit or delete it.
- **Mark all as seen** clears the story's new article count independently of Feed and Watchdog.

## Match incoming coverage

The regular RSS refresh processes new and changed items. A feed selection restricts matching to those feeds. Leave it empty for all sources. Changing settings affects future processing. Use **Existing article** to add historical material.

| Mode | What happens |
| --- | --- |
| Manual | Add articles yourself. |
| Suggested (default) | Review each candidate under the story's **Suggestions** tab. |
| Automatic | Add strong matches as new articles and queue weaker candidates for review. Select this mode explicitly. |

A candidate needs a keyword in the headline or teaser (case-insensitive substring), a similar story headline or a related included article. A topic or feed alone is insufficient. A strong match needs one of the following.

- A matching canonical URL or strict Digest fingerprint match against the story title or up to eight included articles, prioritizing manual and recent additions. The default strict thresholds are 0.76 SimHash similarity, 0.25 token overlap and one shared title anchor. Digest settings control them. This comparison has no period cutoff.
- Two distinct matching keywords, or a keyword and a selected topic.

Short or ambiguous keywords can produce false positives. Different wording can hide a connection. Inspect the displayed reasons, then accept or dismiss individual suggestions or the entire queue. Dismissed and removed article IDs stay excluded from future runs for this story. You can explicitly add them again from the library.

## Merge, archive and delete

From the source story, choose **Merge stories**, select an active target and review the counts before confirming. The target keeps its title, settings and identity. The merge copies personal entries and combines article decisions in one transaction. Included articles take priority over rejections, rejections over pending suggestions and manual assignments over automatic ones. An article appears at most once in the target.

The source remains readable and exportable as a merged archive. Only ordinary archives can be restored. Archived stories receive no new matches. Deleting a story removes its own entries and decisions. Removing an article affects only its membership in that story. If the underlying feed disappears, the story retains a snapshot of the headline, publisher, URL, teaser and times. The live page and logo may no longer be available.

## Privacy and export

Stories live in the app's local SQLite database. Matching uses local data without an external model, telemetry or sync. Opening a publisher page and importing URLs use the existing reader and import behavior.

**Export** saves Markdown or JSON. Include personal entries only when you want to share notes, events and quotes. Check the title, description and settings before sharing metadata. **Copy all sources** copies only the publisher, article title and cleaned HTTP(S) link. **Copy all URLs** copies unique cleaned links. Both omit personal entries.

Use [CLI commands](CLI.md#stories) such as `no-bullshit-rss stories timeline 1` or [MCP tools](mcp.md) such as `get_story_timeline` with `{"id":1}`. Both read locally with the app closed and require explicit opt-in for personal entries. CLI writes go to the running app. MCP only reads.

## Verification and performance

Run `node scripts/benchmark-stories.js` for an isolated temporary database with 100,000 synthetic articles, 100 active stories and 5,000 initial links in one story. One local run on macOS ARM64 with Node 26.15.0 measured the following service calls. Timings exclude fixture setup, network and browser rendering and vary with hardware, content and matching rules.

| Operation | Elapsed |
| --- | ---: |
| Link 5,000 articles | 88.9 ms |
| Match 100 incoming articles against 100 stories | 12.1 ms |
| Repeat with no changes | 0.2 ms |
| Read 100 summaries | 20.2 ms |
| Read 50 timeline entries at offset 4,900 | 13.4 ms |

`node --test backend/services/stories.test.js` exercises persistence and decisions. `npm run test:ui` includes the isolated Stories scenario in Chromium and WebKit. Run `node scripts/test-app-shell-ui.js --stories` or append `--webkit` for individual screenshots of the Digest, overview, timeline and viewer.
