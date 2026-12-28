# NO BULLSHIT RSS CLI

The `no-bullshit-rss` CLI reads data already stored by NO BULLSHIT RSS through a read-only SQLite connection. Watchdog and Stories management commands send explicit changes to the running app's local API. The CLI never starts the server, runs migrations, or fetches RSS feeds.

## DMG installation

The macOS DMG includes the CLI and its runtime inside the app bundle. After dragging `NO BULLSHIT RSS.app` to Applications, link the bundled launcher once:

```bash
sudo mkdir -p /usr/local/bin
sudo ln -sfn "/Applications/NO BULLSHIT RSS.app/Contents/Resources/bin/no-bullshit-rss" /usr/local/bin/no-bullshit-rss
```

The command is then available in a new terminal without installing Node.js or running `npm link`:

```bash
no-bullshit-rss --help
no-bullshit-rss --version
```

## Development setup

Run the CLI directly from the repository or create a local npm link:

```bash
node ./cli/no-bullshit-rss.js --help
npm link
```

After `npm link`, the `no-bullshit-rss` command is available in your shell.

## Statistics

Show the library summary retained alongside the app's Analytics section:

```bash
no-bullshit-rss stats
```

This prints the total article count, the top 10 feeds and topics by article count,
and the number of distinct articles matched by bullshit rules. Counts include
all stored articles, including dismissed articles. Each bullshit article is counted once.

For scripts, return the same data as JSON:

```bash
no-bullshit-rss stats --json
```

## Top articles

`articles most-read` is an alias for `articles top`, with the same count, publisher
filter, output formats and interactive selection:

```bash
no-bullshit-rss articles most-read 40 --medium golem --json
```

Read the newest 40 unique articles from all saved publisher selections:

```bash
no-bullshit-rss articles top
no-bullshit-rss articles top --list
```

The list combines most-read, most-commented and editorial selections across stored
capture history. Each canonical article URL appears once. Articles with stored RSS
data use their publication date for ordering; unmatched links use their capture
time. The original publisher labels, ranks and capture times remain attached to
each article, so editorial **Top-News** and **Top Headlines** retain their meaning.

Request a different count or filter by publisher:

```bash
no-bullshit-rss articles top 100
no-bullshit-rss articles top 1000 --medium golem
no-bullshit-rss articles top --medium techcrunch --list
```

The count must be a positive integer and defaults to 40. It limits unique articles,
not ranking rows. Supported media are `all` (the default), `golem`, `winfuture`,
`computerbase`, `heise-ix`, `t3n`, `techcrunch`, `arstechnica`, `wired` and `theverge`. A medium filter includes every
kind of saved selection supported by that publisher.

Default output and `--list` print a readable text list with source, title, URL,
publication or capture time, teaser and publisher selection details. For scripts,
`--json` prints an article array with the same data, including matched RSS IDs,
topics and saved state. Unmatched publisher links have a null article ID.

```bash
no-bullshit-rss articles top 100 --json
no-bullshit-rss articles top --medium heise-ix --json
```

Print only article URLs, one per line, with `--url`; no matches produce no stdout:

```bash
no-bullshit-rss articles top 100 --url
no-bullshit-rss articles top --medium t3n --url
```

Choose one article interactively with the arrow keys or `j`/`k`, then Enter:

```bash
no-bullshit-rss articles top --choose
no-bullshit-rss articles top 100 --choose --json
no-bullshit-rss articles top 100 --choose --url
```

The chooser uses the terminal input and writes its interface to stderr. Stdout
contains only the selected article: one JSON object with `--json`, or one text
entry by default or with `--list`. With `--url`, stdout contains only the selected
URL followed by a newline. Escape, `q` or Ctrl+C cancels. `--choose` requires an
interactive terminal. `--list`, `--json` and `--url` are mutually exclusive.

These commands only read the existing database. They do not fetch articles,
refresh publisher selections or change article state. Use Refresh in the app to
capture new selections.

## Latest articles

Print one URL per line:

```bash
no-bullshit-rss articles last 10 --url
```

Print one title per line. `--titles` is an alias for `--title`:

```bash
no-bullshit-rss articles last 10 --title
no-bullshit-rss articles last 10 --titles
```

Print the URL and title separated by a tab:

```bash
no-bullshit-rss articles last 10 --url --title
```

Without a projection flag, the command returns compact JSON:

```bash
no-bullshit-rss articles last 10
```

Interactively choose one of the newest articles with the arrow keys or `j`/`k`, then confirm with Enter:

```bash
no-bullshit-rss articles last 10 --choose --url
no-bullshit-rss articles last 10 --choose --title
no-bullshit-rss articles last 10 --choose --url --title
```

The selector is rendered on stderr and only the selected result is written to stdout. `Esc`, `q`, or `Ctrl+C` cancels the selection. Without `--url` or `--title`, the selected article is returned as one compact JSON object.

Articles are ordered by `publishedAt DESC, id DESC`.

Filter the newest articles by an assigned topic:

```bash
no-bullshit-rss articles last 10 --topic ki
no-bullshit-rss articles last 10 --topic ki --url --title
no-bullshit-rss articles last 10 --topic ki --choose --url
```

Use the topic's `slug` from `no-bullshit-rss topics`. Matching ignores case and
surrounding whitespace. The filter is applied before the result count, so this
returns up to 10 of the newest articles assigned to `ki`. An unknown topic or a
topic without assigned articles returns an empty result. The filter uses stored
topic assignments and does not reclassify articles.

Show the newest articles without any assigned topic:

```bash
no-bullshit-rss articles last 10 --no-topic
no-bullshit-rss articles last 10 --no-topic --url --title
no-bullshit-rss articles last 10 --no-topic --choose --url
```

Like `--topic`, this filter is applied before the result count. `--topic` and
`--no-topic` cannot be combined. In the app, choose **Topic: None** in the topic
filter to show articles without an assigned topic.

## Random article

Return one randomly selected article from the newest 50 stored Feed articles as a compact JSON object:

```bash
no-bullshit-rss articles random
```

The existing projection flags can be used to print only the URL, title, or both:

```bash
no-bullshit-rss articles random --url
no-bullshit-rss articles random --title
no-bullshit-rss articles random --url --title
```

Choose a source with one of these flags:

```bash
no-bullshit-rss articles random --feed --url
no-bullshit-rss articles random --digest --url
no-bullshit-rss articles random --top --url
```

`--feed` is the default and uses stored articles, like `articles last`.
`--digest` uses all articles in today's visible, stored daily digest clusters,
including articles beyond each cluster's representative. It respects excluded
feeds, Bullshit rules, and completed or dismissed clusters.
`--top` uses the saved **Most read** selections, like `articles top`, including
most-read, most-commented and editorial lists and publisher links without a
matching RSS article.

For every source, the CLI first selects the newest 50 articles, then
picks one with equal probability. With fewer than 50 articles, it chooses from
all available articles. Feed and Digest use publication time, then article ID.
Most read keeps the ordering of `articles top`, falling back to capture time
when no RSS publication time is available. Source filtering happens before this
limit. Only one source flag may be used. An empty source returns an error without
falling back to Feed; the CLI never fetches rankings or generates a digest.

## Search articles

Search the newest stored articles whose title contains text. Matching is case-insensitive:

```bash
no-bullshit-rss articles search 10 --title "nvidia"
```

Search the newest stored articles whose URL contains text:

```bash
no-bullshit-rss articles search 10 --url "nvidia"
```

The number is the maximum result count. Results use the same compact JSON format and ordering as `articles last`.

## Stored RSS feeds

Return all stored feeds with their names, feed URLs, and website URLs as JSON:

```bash
no-bullshit-rss rss
```

Print only the RSS feed URLs, one per line:

```bash
no-bullshit-rss rss --rss-url
```

Show the number of stored RSS feeds (also visible in **Settings → RSS Feeds**):

```bash
no-bullshit-rss rss --amount
```

This prints a plain integer, including `0` for an empty library. Imported-link
sources are excluded, just as in the settings feed list. `--amount` and
`--rss-url` cannot be combined.

## Topics and lists

Return all stored topic definitions:

```bash
no-bullshit-rss topics
```

Return all lists, including the number of stored articles in each list:

```bash
no-bullshit-rss lists
```

Return all articles from a list. List-name matching is case-insensitive:

```bash
no-bullshit-rss lists --list "nvidia"
```

## Digests

Digest commands reuse the same date ranges, filtering, and clustering as the app:

```bash
no-bullshit-rss articles digest 10 --daily
no-bullshit-rss articles digest 10 --weekly
no-bullshit-rss articles digest 10 --monthly
```

If no range is provided, the daily digest is used. The result is a JSON array containing up to the requested number of story clusters.

## Stories

Read [saved stories](stories.md) with the app closed after the app has applied migration 0010.

```bash
no-bullshit-rss stories list
no-bullshit-rss stories list --archived
no-bullshit-rss stories get 1
no-bullshit-rss stories timeline 1 --limit 50 --offset 0
no-bullshit-rss stories articles 1
no-bullshit-rss stories suggestions 1
no-bullshit-rss stories export 1 --markdown
no-bullshit-rss stories export 1 --json --personal
```

List, timeline, articles and suggestions return `items`, `hasMore`, `limit` (default 50, maximum 250) and `offset` (0 to 10,000,000). Advance the offset by the page size. Detail pages also return `story`. JSON export contains `story`, `timeline` and `sources`. Timeline and export exclude notes, events and quotes unless you pass `--personal`. Titles, descriptions and settings are ordinary metadata. If a read exceeds 16 MiB, use smaller pages.

Write through the running app with the same loopback and `NBS_API_URL` rules as Watchdog. Replace example IDs with your own.

```bash
no-bullshit-rss stories create --data '{"title":"Lunar mission","keywords":["Artemis"],"mode":"suggested"}'
no-bullshit-rss stories update 1 --data '{"description":"Launch coverage","mode":"manual"}'
no-bullshit-rss stories add 1 42 73
no-bullshit-rss stories archive 1
no-bullshit-rss stories restore 1
```

Create requires a title and accepts initial `articleIds`. Create and update accept a description, `keywords`, topic slugs in `topics`, numeric `feedIds` and a mode of `manual`, `suggested` (default) or `automatic`. Omit fields on update to keep them unchanged.

## Watchdog

Read rules, a single rule, stored matches, a single match or notification settings:

```bash
no-bullshit-rss watchdog
no-bullshit-rss watchdog show 1
no-bullshit-rss watchdog matches --watchdog 1 --status unread --range 7d --limit 50
no-bullshit-rss watchdog matches --archived
no-bullshit-rss watchdog match 42
no-bullshit-rss watchdog notifications
```

`watchdogs` is an alias for `watchdog`. All results are JSON. Matches default to
the unarchived inbox, all read states and all dates, newest match ID first.
`--archived` selects archived matches instead. Ranges are `24h`, `7d`, `month`,
`year` and `all`, using the app's date filters. `--limit` accepts 1–250 (default 50).
When `hasMore` is true, pass the last returned match ID as `--before` for the
next page. Keep the same `--as-of <Unix milliseconds>` when paging a time range.
Reading never marks a match read, archives it, sends notifications, or runs a
Watchdog scan. A database without Watchdog tables requires the app's migration.

Manage Watchdogs through the running app:

```bash
no-bullshit-rss watchdog create --data '{"name":"GPU news","includeAny":["Nvidia","AMD"],"includeHistory":false}'
no-bullshit-rss watchdog update 1 --data '{"enabled":false}'
no-bullshit-rss watchdog update 1 --data '{"includeAll":["GPU"],"exclude":["sponsored"],"feedIds":[2,3]}'
no-bullshit-rss watchdog set-match 42 --data '{"read":true}'
no-bullshit-rss watchdog set-match 42 --data '{"archived":true}'
no-bullshit-rss watchdog notifications on
no-bullshit-rss watchdog notifications off
no-bullshit-rss watchdog delete 1
```

The API validates the same rule fields as the app. Creating with
`includeHistory: true` explicitly scans existing articles; editing or enabling a
rule affects future articles. Deleting a rule deletes its matches as in the app.
`set-match` accepts `read` and/or `archived` booleans, including `false` to undo
the state. The API defaults to `http://127.0.0.1:1377`; set `NBS_API_URL` to the
running instance's loopback origin if it uses another port. For example:

```bash
NBS_API_URL=http://127.0.0.1:1499 no-bullshit-rss watchdog update 1 --data '{"enabled":true}'
```

Writes target that running instance, while reads use `DB_PATH` or discovery.
When using several instances, configure both explicitly for the same library.

## Read-only MCP

Run `no-bullshit-rss mcp` from an MCP client's stdio server configuration to
expose the reading commands as tools. Watchdog and Stories management commands are excluded.
See [MCP setup and tools](mcp.md).

## Database discovery

The CLI resolves the existing database in this order:

1. An existing file specified by `DB_PATH`.
2. `data-v2.db` in the current NO-BULLSHIT-RSS repository.
3. The installed desktop app's `NO-BULLSHIT-RSS/data-v2.db` user-data directory on macOS, Windows, or Linux. The Tauri app preserves the directory used by Electron.

If no existing database is found, the CLI exits with an error. It never creates an empty database.

## Shell usage

Successful results are written to stdout. Errors are written to stderr, so piping and redirection remain clean:

```bash
no-bullshit-rss articles last 10 --url --title | grep Nvidia
no-bullshit-rss articles last 10 --url > urls.txt
```
