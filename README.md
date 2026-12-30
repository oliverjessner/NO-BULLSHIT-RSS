<p align="center">
  <img src="public/assets/logo.svg" width="112" height="112" alt="NO BULLSHIT RSS logo" />
</p>

# NO BULLSHIT RSS

[![Dependabot Updates](https://github.com/oliverjessner/NO-BULLSHIT-RSS/actions/workflows/dependabot/dependabot-updates/badge.svg)](https://github.com/oliverjessner/NO-BULLSHIT-RSS/actions/workflows/dependabot/dependabot-updates) [![CI](https://github.com/oliverjessner/NO-BULLSHIT-RSS/actions/workflows/quality.yml/badge.svg)](https://github.com/oliverjessner/NO-BULLSHIT-RSS/actions/workflows/quality.yml)

NO BULLSHIT RSS is a free, open-source desktop RSS reader for macOS.
It brings your sources together and helps you find relevant stories in a busy news feed.
Your feeds, saved articles and reading lists stay on your Mac, without subscriptions or ads.

[Watch the 8-second promo video](assets/promo.mp4)

![Compact feed showing articles from multiple sources with search, filters and save controls](public/images/mockups/feed_compact.webp)

Start with 40 feeds and 13 active bullshit rules. Add your own sources in Settings or jump straight into a daily, weekly or monthly digest.

Under **Settings → General**, choose English or Deutsch, select System, Light or Dark, or open About. Changes apply immediately and are saved locally.
Choose **Web Version** there to open the local reader in your default browser.

## What it does

- Follow RSS and Atom feeds in compact or card layouts.
- Read articles in the built-in browser alongside your feed.
- Search articles and filter by source, topic or reading list.
- Group related coverage into daily, weekly and monthly digests.
- Follow a story across months and add notes, events and quotes to its timeline.
- Explore publisher rankings in Most read, mixing all supported media or choosing Golem, WinFuture, ComputerBase, heise iX, t3n, TechCrunch, Ars Technica, WIRED or The Verge.
- Automatically tag articles with your own topic keywords and filter unwanted coverage with bullshit rules.
- Track keyword matches in Watchdog, with optional macOS notifications.
- Save articles to reading lists and dismiss finished articles or stories.
- Open any of the seven main views from the macOS Dock menu, even with the window closed.
- Import article links and export results as Markdown, JSON, CSV or link lists.
- Explore your library, coverage trends and observed publisher ranking history in Analytics, or query stored articles, feeds and digests through the CLI.

## Install

Requires **macOS 13 (Ventura) or newer** on **Apple Silicon (M1 or newer)**.

### Homebrew

```sh
brew install --cask oliverjessner/tap/no-bullshit-rss
```

Homebrew installs the app and the `no-bullshit-rss` command.

### Download

1. Download the `.dmg` from the [latest release](https://github.com/oliverjessner/NO-BULLSHIT-RSS/releases/latest).
2. Open it and drag **NO BULLSHIT RSS** into **Applications**.
3. Launch the app and customize your sources under **Settings → RSS Feeds**.

## CLI

Query stored articles, feeds, topics, reading lists, digests and library statistics from your terminal.

```sh
no-bullshit-rss articles last 10 --url --title
```

This prints the URLs and titles of up to ten of the newest stored articles.
Use `articles top` to query saved most-read, most-commented and editorial selections.

```sh
no-bullshit-rss articles top
no-bullshit-rss articles top 100 --list
no-bullshit-rss articles top --medium t3n --json
no-bullshit-rss articles top 100 --url
no-bullshit-rss articles top --choose
no-bullshit-rss articles top 100 --choose --url
```

`articles top` returns up to 40 unique articles from all supported media by default, newest first. Supply a count for more results and `--medium` to choose a publisher. Choose one output format: `--list` for readable text, `--json` for JSON or `--url` for one URL per line. Add `--choose` to select an article interactively; `--choose --url` prints only the selected URL to stdout, with the chooser on stderr. These commands read saved rankings without fetching new data.

Use `articles search` to find titles or URLs, or `articles random` to pick a story from Feed, today's digest or Most read.
Use `no-bullshit-rss stories list` and `no-bullshit-rss stories timeline 1` to read saved research.
With the app running, `watchdog` lets you manage rules, mark matches as read, archive them and toggle notifications.

See the [CLI documentation](docs/CLI.md) for all commands, options and launcher setup for DMG users.

Run `no-bullshit-rss mcp` for read-only access to articles, feeds, digests, stories, rankings, topics, reading lists, statistics and Watchdog matches.
See the [MCP setup](docs/mcp.md) for configuration and tools.

## Manage your sources

Add, test, edit and remove RSS or Atom feeds under **Settings → RSS Feeds**.
Choose **fetch now** or let the app refresh feeds every five minutes while it runs.
**Settings → Logs** shows the last 100 feed icon and ranking errors from this session.

![RSS feed settings with the add-feed form, test button and list of saved sources](public/images/mockups/settings_rss_feeds.webp)

## Browse and save articles

Choose **Compact** or **Cards** separately for Feed, Most read and Watchdog.
Search titles, teasers and stored article text, or right-click selected text in the app to search the feed.

The native article viewer remembers your preferred width (35% or 50%) across Feed, Digest, Stories, Most read and Analytics.
Save articles to reading lists or dismiss them. **Undo** restores dismissed articles in Feed and Most read.

![Card layout showing article previews, topic labels and Save and Dismiss controls](public/images/mockups/feed_cards.webp)

In Feed, press `J` or `K` to move between articles, `Enter` to open, `S` to choose a reading list and `D` to dismiss.
Press `Esc` to close the viewer or clear active filters.

## Set your own topics and filters

Group keywords by strength (strong, medium or weak) to tag articles automatically. Edit and validate topic rules as JSON, then reclassify your library.
Find untagged articles with **Topic: None**.

Bullshit rules match text or regular expressions against titles, teasers, URLs or sources. Changing a rule automatically rechecks existing articles.
Digest excludes matches. In Feed, choose **Bullshit: Clean** to hide them or **Bullshit: Bullshit** to see only matches.

![Topic settings with keyword fields, saved topics and a control to reclassify existing articles](public/images/mockups/settings_topics.webp)

## Catch up with digests

Choose Day, Week or Month to group related articles into stories, sorted newest or oldest first.
Exclude individual feeds under **Settings → Bullshit Rules → Excluded RSS** without unsubscribing.

**Open story** previews the group without saving it. **Follow story** keeps it in Stories.
Use **More actions** to add the group to a reading list, or mark it as digested. Use **Mark visible as digested** for the whole view and **Undo** to bring stories back.

![Monthly digest grouping related articles into stories with source links and save controls](public/images/mockups/digest_month.webp)

## Follow a story

Choose **Stories → New Story** to start with a title, or use **Add to story** on a saved article.
Compare publication times in the timeline and open the article viewer alongside it.
Add notes, dated events and attributed quotes as your research develops.

By default, you review matches from incoming feeds. Choose **Manual** to curate every article or **Automatic** to include strong matches directly.
[Learn how Stories works](docs/stories.md), including how to merge collections and export with or without personal entries.

## Explore publisher rankings

Open **Most read** and choose **All media** for a combined feed of unique articles from saved publisher rankings, ordered by publication date. Scroll past the first 40 articles or choose **Load more** to continue. Once an entry matches an RSS article, you can save or dismiss it.

Choose **Golem**, **WinFuture**, **ComputerBase**, **heise iX**, **t3n**, **TechCrunch**, **Ars Technica**, **WIRED** or **The Verge** to see one publisher's current selection. Available lists include most-read, most-commented and editorial picks, depending on the publisher. See the [Most read compatibility guide](docs/most-read-compatibility.md) for supported media, selection types and access requirements.

Rankings refresh automatically every eight hours while the app runs, with the last attempt remembered across restarts. Choose **Refresh** for an immediate update; saved rankings remain available if an update fails. Regular RSS updates continue independently.

![Most read showing articles from multiple publishers, ranking labels and the medium selector](public/images/mockups/most_read.webp)

## Follow keyword alerts with Watchdog

Combine **Include any** and **Include all**, exclude terms or limit a rule to selected feeds. New rules can search past articles without sending alerts.
Pause rules, filter matches by read status or publication time, and archive finished items.

Enable macOS alerts under **Settings → Notifications**. [Watchdog](docs/watchdog.md) stays active after you close the window until you quit the app.

![Watchdog inbox with saved keyword rules, article matches, filters and archive controls](public/images/mockups/watchdog.webp)

## Explore Analytics

Open **Analytics** for **Overview**, **Trends**, **Publishers**, **Most Read** and **Topics**. Share a period, publisher and topic across tabs, and group charts by day, week or month. The default is the last 30 days; choose 7 days, 90 days or all time. The logo returns to Feed.

Charts use eight distinct series colors and connected observation points. Hover, touch or focus a point to inspect its date, series and value; use the arrow keys to explore observations.

**Overview** shows articles in the selected period, bullshit matches, active feeds, saved articles and ranked articles, with publication volume over time.

![Analytics Overview with five summary cards and an article-volume line chart](public/images/mockups/analytics_overview.webp)

<details>
<summary>Shared filters and chart values</summary>

![Analytics period, publisher, topic and chart-grouping filters](public/images/mockups/analytics_filters.webp)

</details>

**Trends** compares up to eight topics. Topic momentum shows changes against the preceding period, while Emerging topics highlights growth that meets clear minimum-volume thresholds.

![Topic trends with multiple colored series and topic selection controls](public/images/mockups/analytics_trends.webp)

<details>
<summary>Topic momentum and emerging coverage</summary>

![Current and previous topic counts, absolute changes and emerging topics](public/images/mockups/analytics_topic_momentum.webp)

</details>

**Publishers** compares article totals, output per day, bullshit-match rates and ranking coverage. Publisher names open their saved websites. Choose two publishers to compare volume, topics and captured ranking appearances; unsupported ranking types are marked as unavailable.

![Publisher comparison table with website links, article counts and ranking coverage](public/images/mockups/analytics_publishers.webp)

<details>
<summary>Compare two publishers</summary>

![Two publishers compared through publication-volume lines, topic counts and ranking appearances](public/images/mockups/analytics_publisher_comparison.webp)

</details>

**Most Read** summarizes ranked articles, first observations, articles reaching #1, captured snapshots and publishers with data. Sort and page through Top performers, inspect Climbers and Decliners, and explore Longest running, topic performance and publishers with ranking data.

![Most Read analytics summary and sortable Top performers table](public/images/mockups/analytics_most_read.webp)

<details>
<summary>Ranking history, movement and coverage</summary>

Choose **History** to open an article's ranking charts in a dialog. Five cards show its best and latest observed rank, first and last appearance, and observed span. Rank 1 stays at the top; absences from captured snapshots break the line. The observed span can include gaps.

![Ranking history dialog with five metrics and separate charts for each ranking type](public/images/mockups/analytics_ranking_history.webp)

![Climbers and Decliners comparing actual consecutive ranking snapshots](public/images/mockups/analytics_ranking_movement.webp)

![Longest-running articles, topic performance and publishers with stored ranking data](public/images/mockups/analytics_ranking_details.webp)

</details>

**Topics** lets you select a topic to inspect matching articles, coverage over time, momentum, co-occurring topics and ranking appearances. An article can belong to several topics.

![Topic analytics with article counts and coverage over time](public/images/mockups/analytics_topics.webp)

<details>
<summary>Inspect a topic</summary>

![Selected-topic metrics, momentum, co-occurrence and ranking appearances](public/images/mockups/analytics_topic_details.webp)

</details>

Open matched articles in the shared article viewer, follow the original link or save an article to a reading list.

<details>
<summary>Read and save from Analytics</summary>

![Analytics article viewer beside the ranking table](public/images/mockups/analytics_article_viewer.webp)

![Save dialog for adding a ranked article to a reading list](public/images/mockups/analytics_save_article.webp)

</details>

Analytics reads your stored library. Ranking positions are not pageview counts or direct audience measurements; editorial Top-News remain separate from most-read and most-commented lists.

See the [Analytics guide](docs/analytics.md) for metric definitions, comparison methods and data limitations.

## Import links and export results

Import up to 500 article URLs at a time by pasting links or loading a text file. The app skips duplicates. Linkary strips tracking parameters from feed and article URLs.
Local tools can send articles to an existing feed via `POST /api/webhook/articles`.

Export Feed, Digest, Most read or Watchdog results as Markdown, JSON, CSV or a link list.
Exports preserve active Feed and Watchdog filters. In Most read, export one publisher or **All media**.

## Who it is for

- Readers following news sites and blogs through RSS.
- Journalists and researchers tracking keywords across multiple sources.
- People collecting articles for later reading and exporting selected coverage.

## Development

The [architecture guide](docs/ARCHITECTURE.md) traces a feed refresh from the desktop UI to SQLite and explains how the CLI and MCP server access saved articles.

`npm run format:check:js` checks the entire frontend under `public/`, including HTML, CSS and JavaScript. Run `npm run format:js` to apply the same formatting locally.

If `npm run test:ui` fails, download `browser-evidence-<attempt>` from the [quality workflow](.github/workflows/quality.yml) run within seven days. It contains `diagnostics.txt` and a PNG named for the browser and scenario when the test page is available. Set `BROWSER_EVIDENCE_DIR` to capture failure screenshots locally.

After `npm ci`, run `npm run check:docs` to check local links and images in tracked Markdown files offline. Stage new files with `git add` and match the exact capitalization in Git. The check skips external URLs and heading anchors. It also skips the Rustdoc symbol `struct@Variant` in the bundled GLib README.

For changes limited to `README.md`, `AGENTS.md` or Markdown files directly under `docs/`, CI checks all local documentation links and runs Prettier on the changed files. The Quality Gate requires both checks to pass. Changes to `docs/changelog.md` (release notes), mixed changes, manual runs and unknown change sets trigger the full suite.

Edit [the app logo](public/assets/logo.svg) to update the sidebar, About panel, favicon and README. Run `npm run sync:icons` to regenerate the desktop icons in `src-tauri/icons/` and commit them with the SVG.

## Changelog

See the [changelog](docs/changelog.md) for release notes and changes.

The [release guide](docs/RELEASE.md) covers versioning, DMG builds, GitHub releases and Homebrew updates.

## License

MIT
