# Frontend architecture and performance

This document records the architecture introduced by the native ES-module refactor and the browser measurements taken against the same local database before and after the change.

## Architecture

The frontend uses HTML, CSS, native browser modules, and Tauri's system WebKit runtime, without a framework or frontend bundler. Shared UI comes from the pinned `oli-designsystem` 1.1.0 package. Express serves its installed distribution at `/vendor/oli-designsystem` in the browser and the packaged desktop app. Both `postinstall` and `npm run update:designsystem` verify the exact version and required assets through `npm run sync:design-system`.

The sidebar starts expanded and restores the saved choice on reload at every window size. Resizing into the narrow layout (35rem or less) switches to icons to keep the controls accessible. It stores its preference under `no-bullshit-rss.sidebar.collapsed`. The library owns the toggle, animation and tooltips. The app binds the existing links in both the main navigation and footer through `data-view`, keeps the logo linked to Feed and updates the Watchdog badge in place.

```text
public/app.js                 bootstrap, view orchestration, live-update routing
public/js/i18n.js, de.js      local i18next instance and German translations
public/js/api/client.js       the only HTTP API boundary
public/js/state/store.js      shared state and indexed reference data
public/js/views/              Feed, Digest, Stories and other view lifecycles
public/js/components/         article cards, digest clusters, and chips
public/js/services/           shared viewer, layout, and server-sent events
public/js/ui/                 design system, cached DOM, navigation, and app actions
public/js/utils/              DOM, formatting, and data helpers
```

Startup mounts OJ's `createAppSettings` once alongside shared services, Feed and Watchdog. It owns `oj-theme` and `oj-language`. The early theme script uses the same theme key. Its `onAbout` callback and the native menu share one dialog. The initial `language()` and `oj:languagechange` drive i18next, the document language, view rendering and native menus. Static English text and accessible labels in the original markup act as translation keys. Dynamic UI copy uses `t()` at render time. Feed data and form values stay outside the translation catalog.

Digest, Stories and Settings use dynamic imports and initialize on their first activation. Each view binds its events once and aborts requests that are no longer useful when appropriate.

`public/app.js` changed from 3,838 lines / 132,394 bytes to 152 lines / 5,370 bytes. All non-test frontend JavaScript is 1,422 lines / 85,985 bytes, a 35.1% source-size reduction from the former monolith.

## Reuse and boundaries

- `article-card.js`, `digest-cluster.js`, and `chips.js` build external RSS data with DOM nodes and `textContent`; no untrusted feed value is inserted through `innerHTML`.
- `article-viewer.js` is the one viewer controller used by Feed, Digest, Stories, Most read and Analytics.
- `desktop.js` adapts browser links, selection search and native article-viewer requests to Tauri. Viewer requests are serialized so delayed navigation cannot reopen a hidden panel. Resize, scroll, view switches and dialogs update the native child webview's visible bounds. Browser mode uses a sandboxed iframe.
- `src-tauri/src/backend.rs` owns the bundled Node child, waits for readiness from that exact process and retains Electron's existing database/rules directory. Child stdin provides crash cleanup; Tauri terminates the child when quitting. Native capabilities cover only the `main` webview at a loopback origin; navigation is restricted to the configured backend origin. Article webviews have no native permissions.
- `design-system.js` imports OJ's public browser API from the locally served package distribution. `app.js` initializes its tabs, dropdowns, tooltips and dialogs once and retains the cleanup handle.
- OJ owns shared control appearance, local fonts/icons, menu/tab keyboard behavior, native dialog focus and stacked toast announcements. `modal.js`, `toast.js` and `export-menu.js` retain list mutations, Undo callbacks and export/loading state. Notifications shown during a native dialog are mounted inside that dialog so they remain accessible.
- `select-dropdown.js` presents every selection field as an OJ dropdown with radio menu items. Hidden native selects retain values, options, disabled choices and form defaults; the adapter synchronizes their visible labels and checked states after data updates, programmatic selections and form resets. It also keeps keyboard-focused options visible in long menus.
- Settings deletions use OJ's asynchronous confirmation dialog. Feed and Digest shortcuts defer to open menus/dialogs and native controls.
- `dom.js` caches static document references once.
- `client.js` owns every endpoint, response check, query-string conversion, and request option. Views do not call `fetch()` directly.
- Data helpers centralize ID normalization, request/render fingerprints, safe HTTP(S) URLs, and search normalization. Formatting helpers centralize date and count presentation.

## Digest and Stories

[Digest cards](../public/js/components/digest-cluster.js) show a fixed summary, explicit actions and source and topic chips. Opening a group passes article IDs to a read-only preview. Follow creates or reopens the persistent collection.

The [Stories view](../public/js/views/stories.js) owns the overview, filters, selected tab and timeline order. It loads 50 rows at a time, groups days across page boundaries, aborts stale requests and restores the previous list depth, focus and scroll position on Back. The viewer uses the shared native bounds and browser iframe logic. Sidebar and Dock selections use the same view key.

[Story forms](../public/js/views/story-forms.js) reuse OJ dialogs, selects, confirmation and export controls. Personal text and feed content are inserted as text nodes. The existing SSE handler refreshes active data after writes. The Suggested tab recalculates its bounded groups after fetches. See [Stories](stories.md) for the browser scenarios.

## Performance measurements

Measurements were taken in Chromium against the same local application data. SSE is excluded from API request counts because it is a persistent connection.

| Measurement | Before | After | Change |
| --- | ---: | ---: | ---: |
| `app.js` source | 132,394 B | 5,370 B | -95.9% |
| Total frontend JS source | 132,394 B | 85,985 B | -35.1% |
| Initial API requests | 10 | 5 | -50.0% |
| Initial DOM nodes | 28,510 | 1,085 | -96.2% |
| Digest clusters rendered at startup | 926 | 0 | lazy |

The previous implementation rendered the hidden Digest during startup. The new Digest is loaded on demand and renders at most 60 clusters per batch through an `IntersectionObserver`. In a Week run containing 934 clusters and 1,061 source articles, the initial Digest DOM contained 60 clusters rather than all 934.

A trustworthy before/after time-to-visible number was not available from the original runtime, so no synthetic timing claim is made. The reductions above measure the actual startup work that dominated that path: half as many initial API calls and 96.2% fewer initial nodes.

Native modules add several small static-file requests on first load. This is an intentional tradeoff for direct ES modules without a build step; Digest, Stories and Settings code remains outside the initial static module graph.

## Runtime optimizations

- Delegated actions for Feed cards, Digest items, chips, and Settings lists.
- Cached static DOM references and batched `DocumentFragment` writes.
- Lazy initialization and dynamic imports for Digest, Stories and Settings.
- `AbortController` plus monotonically increasing request IDs prevent stale Feed and Digest responses from winning races.
- Search input is debounced by 200 ms.
- Feed append renders only new, de-duplicated IDs; entity lookup uses `Map` and `Set` indexes.
- Dismiss and digest actions update the relevant UI immediately where rollback is reliable; failures restore state and use the shared toast surface.
- Large Feed and Digest cards use `content-visibility: auto` with an intrinsic size fallback.
- View deactivation aborts obsolete work, while listeners are registered only once.
- The Digest range switch clears stale range content, exposes a range-specific loading state, disables the switch during the request, and rejects a response for a range other than the current selection.

## Verification

The Tauri 1.3.0 port was checked with 122 passing Node tests and two Rust tests.
The desktop tests cover serialized viewer navigation, symlinked CLI launchers,
startup readiness, port conflicts and parent-process cleanup. Native macOS smoke
checks used isolated data and covered the Feed, Settings and Digest views,
article navigation, 35%/50% widths, dialog visibility and restoration, denial of
native commands from article pages, a real JSON export and single-instance
activation without a second backend. Both the main page and articles are native
child webviews of one window; the browser server retains an iframe fallback.

The signed release bundle was started independently using fresh isolated data.
Its local backend, assets, packaged SQLite module and CLI were verified, including
backend cleanup after the parent exits. `dist:mac` now repeats signature, SQLite
and CLI-version checks after Tauri signs the app. The local DMG is ad-hoc signed;
Apple notarization and publication were not performed.

The OJ migration was verified separately with 84 passing Node tests, syntax checks for all 27 frontend modules and `git diff --check`. Browser checks used an isolated fixture database and covered search/filter clearing, Cards/Compact layout, settings tab Arrow/Home/End navigation, switch keyboard activation, native dialog Escape/focus restoration, dialog-local feedback, stacked Undo notifications, deletion Cancel/Confirm, Digest ranges and JSON export. Feed, Digest and Settings had no page overflow at 390px; menus were checked at narrow widths and after scrolling. All distributed fonts/icons/styles/modules returned HTTP 200. An isolated Electron 44.4.5 renderer loaded the local assets and Feed and opened a native dialog with focus inside it, without renderer errors.

The following measurements and checks describe the earlier ES-module refactor:

- Node test suite: 32 passing tests, including five focused frontend utility tests.
- Syntax checks pass for every frontend module.
- `git diff --check` passes.
- Browser regression paths covered Feed search/filter clearing, Cards/Compact layout, dark-theme startup, Load More de-duplication, keyboard focus, lazy Digest and Settings activation, modal/viewer behavior, and Digest source/topic navigation.
- Day-to-Week was verified with the Week button pressed and `Week · 934 stories · 1,061 sources` rendered.
- Electron launches with its local backend healthy at `/api/health`.

## Remaining technical debt

- The Month Digest can still be expensive because its backend payload and clustering work are large. Server-side pagination or a compact Digest projection would improve this more than further DOM tuning.
- Digest batch rendering bounds DOM creation but is not a full windowed virtual list; very long scrolling sessions can still accumulate nodes.
- Native ES modules favor maintainability over the minimum possible static request count. A production bundling step should only be considered after packaging/startup profiling demonstrates a meaningful benefit.
- Destructive mutation paths were covered by existing API tests and code review, but a future lightweight browser smoke suite with an isolated fixture database would make full CRUD regression testing repeatable.
