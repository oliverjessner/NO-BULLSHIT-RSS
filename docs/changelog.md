# 4.0.1

- Updated the yellow RSS icon in the app and Dock.

# 4.0.0

- Last update of the year 2026! Trying to achieve some parity across PineFetch, NO-BULLSHIT-RSS, BulkPixel, and Pitchary.
- Keep headings and filters in place while scrolling through Feed, Digest and Most read. The compact Feed and All media tables also keep their column headings visible.
- Synchronize the application version across npm, Cargo and both lockfiles.

# 2.3.2

- Replace the header and More menu with a collapsible sidebar from `oli-designsystem` 1.1.0. The sidebar remembers its width mode and keeps the Watchdog unread count visible in both modes.

# 2.3.1

- new logo
- badge for watch dog

# 2.3.0

- Add shared OJ settings with System, Light and Dark themes, the About dialog and instant English/German switching across the reader and macOS menus.

# 2.2.1

- Open Feed, Digest, Most read, Watchdog, Analytics and Settings from the macOS Dock menu.
- Align the native macOS article browser with the visible viewport so it no longer covers the viewer controls or leaves a gap at the bottom.
- Integrate the article browser edge to edge below the viewer header, without an inner border or padding.
- Keep the Feed article browser stationary below the toolbar while the article list scrolls independently.
- Keep the integrated article viewer within the available window height, including Feed Compact, when scrolling, resizing or changing the viewer width.

# 2.2.0

- Use the shared OJ About modal with one frame, uniform buttons and library-owned layout and focus behavior.
- Replace the native About panel with the shared OJ About modal, using Tauri app metadata, the active theme and app-handled external links from both the menu and Settings.
- Add the shared OJ Light/Dark theme system and Appearance toggle with saved preferences, pre-paint initialization and theme-aware views, forms, dialogs and charts.
- Replace the local app header with the standard OJ AppHeader, preserving navigation, active views and Watchdog status with responsive overflow.
- Place the Most read Compact/Cards switch to the left of the publisher selector.
- Remove the unread-match summary from the Watchdog header while retaining the navigation badge.
- Replace the Compact/Cards sliders in Feed, Most read and Watchdog with native OJ Designsystem switches.
- Match the Most read header to Feed with a shared heading style, visible-result count, top-level actions and separate publisher and layout controls.
- Add a persistent Compact/Cards slider to Watchdog with scannable match tables and direct read, list and archive actions.
- Place the Most read layout slider on its own left-aligned row below the publisher and refresh controls.
- Expose saved Most read articles through the read-only MCP tool `get_most_read` and the CLI command `articles most-read`.
- Add a Compact/Cards slider to Most read with scannable tables for All media and individual publishers.
- Replace the compact Feed layout with a scannable OJ Designsystem table showing article titles, sources, publication times and quick actions.

# 2.1.4

- Update Fetchary from 3.0.0 to 3.0.1 with upstream cookie-propagation and error-redaction fixes.
- Keep the caller's Node/npm toolchain for release builds and reject Node versions below 26 before publishing starts.
- Generate release screenshots with an owned temporary server and a database snapshot, independent of the installed app's lifetime and desktop stdin watchdog.
- Update Cookie to 0.18.3 for operating-system-generated private-cookie nonces.
- Update Sharp to 0.35.6 and libvips to 1.3.5, including image-processing memory and metadata fixes.
- Update the Tauri desktop runtime to 2.12.7.
- Update the native `cc` build helper to 1.12.0 and its MSVC discovery dependency.
- Update the Tauri CLI to 2.13.0.
- Update Fetchary to 3.0.0, Playwright to 1.65.2 and compatible transitive npm dependencies; preserve the existing capture profile for logos and rankings and synchronize the app version at 2.1.3.
- Defer and coalesce chart resize rendering to avoid ResizeObserver loops in WebKit, and correct the Analytics browser checks for exact metric labels and native modal focus.
- Override SQLite's transitive `tar` dependency with 8.1.0 to fix archive traversal, parser and resource-exhaustion vulnerabilities reported by Dependabot.
- Show favicon extraction and complete Most read refresh errors in the live, terminal-style Settings → Logs panel, including publisher context and sanitized cause details. Retain only the latest 100 bounded entries in memory for the current app session, including failures before a successful browser fallback.

# 2.1.2

- updated deps
- Use the published Linkary 0.2.0 npm package instead of a pinned GitHub archive for URL cleaning.

# 2.1.0

- Add a Feed-style export menu to Most read for Markdown, JSON, CSV and link lists.
- Replace the Statistics dialog with Analytics for library metrics, coverage trends, publisher comparisons and observed ranking history.

# 2.0.2

- Add `articles random --feed`, `--digest` and `--top` to choose from stored Feed articles, today's daily digest or saved Most read selections, with URL and title output.
- Limit every random selection to the newest 50 articles in its source, or all available articles when fewer exist.

# 2.0.1

- Add URL-only output to `articles top --url`, including interactive selection with `--choose`.
- Add a Most read product screenshot to the README and automatic release mockups.

# 2.0.0

- Add a separate Most read view for Golem, WinFuture, ComputerBase, heise iX, t3n, TechCrunch, Ars Technica, WIRED and The Verge, showing each publisher's supported most-read, most-commented or editorial lists with their original labels. See the [compatibility guide](most-read-compatibility.md) for coverage and access requirements.
- Combine saved ranking history in an All media feed, with duplicate articles removed and the newest RSS publications first. Show 40 articles initially and load more while scrolling or through Load more.
- Display rankings with Feed-style RSS cards, previews, reading-list actions and dismiss/Undo controls. Refresh automatically accepts Golem's cookie consent when possible.
- Unify ranking queries under `no-bullshit-rss articles top [count]`, with optional `--medium`, readable `--list`, `--json` and interactive `--choose` output.
- Refresh all publisher rankings every eight hours, remember attempts across restarts and preserve saved history after failed updates. Match newly fetched RSS articles to saved rankings without another publisher capture.
- Share RSS decoding and validation across Settings and scheduled imports, including clear publisher access errors. Seed 40 default feeds and 13 Bullshit rules without overwriting existing preferences or restoring deleted feeds.
- Clean saved and displayed feed, website and article URLs with Linkary, removing tracking parameters and fragments while retaining functional query parameters and recognizing legacy import URLs.
- Deliver Watchdog notifications through macOS UserNotifications with foreground banners, delivery errors, tap routing and permission recovery in Settings.
- Remove regenerable Tauri and desktop build caches after the release and Homebrew update succeed, preserving release artifacts and application data.

# 1.6.0

- icons for menu buttons
- Show the number of saved RSS feeds in Settings and through `rss --amount`, excluding imported-link sources.
- Add Watchdog CLI commands to read and filter rules and matches, create, update and delete rules, change read/archive state, and manage notification preferences through the running app.
- Add `no-bullshit-rss mcp` with 15 read-only tools for saved articles, feeds, digests, statistics, topics, lists and Watchdogs.
- Isolate read queries from the app's writable database connection so CLI reads and MCP access remain read-only.
- Configure weekly Dependabot updates for npm and Cargo dependencies.
- Backport the GLib `VariantStrIter` security fix (GHSA-wrw7-89jp-8q8g) while retaining compatibility with Tauri's GTK3 dependencies.

# 1.5.0

- Add Watchdog: create, edit, pause and delete individual keyword rules with include-any, include-all, exclusions and optional feed restrictions.
- Keep an idempotent local match inbox with historical lookup, read/archive state, filters, unread badges and SSE updates.
- Add opt-in native macOS notifications through the Node/Tauri bridge, grouped per watchdog with click-through to the matching article, including when the main window is closed.
- Keep historical matches and first feed imports silent, isolate notification errors from RSS fetching, and serialize SQLite access across concurrent API and scheduler transactions.
- Fix Watchdog notification permission calls from Tauri's local development origin, retain native error messages, and explain when notifications require the bundled macOS app.
- Keep Watchdog filters and selection in place while scrolling the article inbox independently, including keyboard scrolling.
- Move Watchdog notification preferences to Settings → Notifications; add Feed-compatible Markdown/JSON/CSV/link exports, publication-time filters, and full-card mouse/keyboard activation.
- Preserve loaded Watchdog pages, pagination cursors and scroll position when changing read/archive state or receiving live updates; add articles to lists through the existing list dialog.
- Rename the Settings feed tab to RSS Feeds.
- Include the Watchdog view in the regular six-image screenshot generation and README.
- Fix feed logo discovery with Fetchary 2.0.4 for redirected webpages, manifests and icons while preserving download size limits and timeouts.

# 1.4.0

- Filter the newest CLI articles by topic with `articles last <count> --topic <slug>`.
- Show articles without an assigned topic using `--no-topic` in the CLI or **Topic: None** in the UI.
- Apply CLI topic filters before the result limit and combine them with `--url`, `--title`, and `--choose`.
- Keep the no-topic filter when loading more articles and exporting the feed, including filter metadata in JSON and Markdown.

# 1.3.3

- new logo

# 1.3.2

- move https://github.com/oliverjessner/fetchary/ to extract the favicon
- small cosmetics in the settings
- click on the bullshit logo to see the stats

# 1.3.0

- tauri

# 1.1.4

- smaller ui fixes
- automatic screenshots
- publish the Homebrew cask and bundled CLI with each release

# 1.1.2

- moving to https://github.com/oliverjessner/oj-designsystem

# 1.1.1

- update all deps
- addding --version as flag and showing the version in --help
- move to pinefetch design system
- removed the light mode
- publish macOS Apple Silicon builds only
- cleaning up all stuff

# 1.1.0

- Export feed with active search criteria and export digest
- Bullshit filter
- import button

# 1.0.2

- search in cli `no-bullshit-rss articles search 10 --title "nvidia"`
- random in cli `no-bullshit-rss articles random`
- security issues fixed with [ItWorksBut](https://github.com/oliverjessner/ItWorksBut)

# 1.0.1

- improvements on the cli adding rss, topics, lists
- bug fixes

# 1.0.0

- UX overhaul
- Adding CLI
- Topic improvement
- complete Database overhaul
- updated many deps
- improve CSS, JS, backend perf

# 0.5.1

- fixed vibe coding problems with https://github.com/oliverjessner/ItWorksBut

# 0.5.0

- ui overhaul, more hierarchy depth

# 0.4.0

Features:

- in-app viewer (browser) for the articles

# 0.3.0

Features:

- Daily Digest for week and month

Minor Fixes

- Quality managament for all parts of the app
- aria labels
- sorted, cleaned up, millionen of ai slop lines
- focus management in modal
- massive perf improvement on large databases
- SQLite clean up

# 0.2.0

Features:

- Topics: define your own topics and let NO-BULLSHIT-RSS classify matching articles automatically.
- Filter articles by topic in the Dashboard.
- Lists can now be deleted.
- Daily Digest now supports adding articles to lists.
- Added a clear button in the Dashboard (also available via `Esc`).
- Daily Digest now supports blocked words and excluded sources.

Minor fixes:

- Removed the remaining German text from a modal.
- Improved button styling for clearer destructive/save actions.

# 0.1.0

Features:

- Daily Digest: a dedicated view that clusters related articles.
- Daily Digest clustering is now fuzzier, with stronger matching logic and guardrails.
- Highlight any text, right-click, and search for it instantly.
- Added dark mode.
- Settings now show how many articles are stored in the database.

Minor fixes:

- Switched UI text to English and improved naming consistency (dark mode contrast still needs accessibility improvements).
- Multiple UX/UI improvements.
- Removed legacy low-quality code paths.
- Added hover animations.
- Added a "Buy me a coffee" button in the About window.
- Refactored smaller code areas for better maintainability.
- Updated outdated dependencies.

ToDo:

- Verify Windows compatibility with real-world user feedback.
- Add an automated test suite.
- Collect broader test feedback beyond local development.
