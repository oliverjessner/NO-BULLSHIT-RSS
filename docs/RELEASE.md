# NO-BULLSHIT-RSS release guide

Run these commands from the repository root on Apple Silicon macOS with Xcode Command Line Tools, [Node.js 26.11.1](../.node-version) and [Rust 1.94.0](../rust-toolchain.toml). Publishing also requires Git, authenticated `gh`, Homebrew and push access to both repositories.

## Version and changelog

Set a stable `X.Y.Z` in [package.json](../package.json). [Tauri](../src-tauri/tauri.conf.json) reads it directly. Start [changelog.md](changelog.md) with `# X.Y.Z` and nonempty notes. The first section supplies the tag message and GitHub release notes. The default tag is `vX.Y.Z`.

```sh
npm run sync:version
npm run check:versions
git diff
```

[Version sync](../scripts/sync-version.mjs) updates the npm lockfile, Cargo manifest and local application entry in the Cargo lockfile. Review those edits alongside the changelog.

## Checks and dry run

```sh
npm ci
npm run publish:dry-run
npm run test:publish
```

Then run the full checks on macOS.

```sh
npm run test:ui:install
npm run check
npm run build:check
```

The publisher does not run the full suite. `test:publish` covers release and cleanup behavior. `check` runs static checks, Node and Rust tests, Chromium and WebKit. `build:check` stages the runtime and compiles the desktop app without creating an installer.

The [local preview](../scripts/release-tools.mjs) checks versions and notes, then prints the default tag, DMG name and cask without building, uploading or cleaning. For a preflight that contacts GitHub, `bash publish.sh --dry-run` also checks the branch, remote, GitHub authentication, local tag and GitHub release, then shows the planned steps. It does not validate the tap checkout or build a DMG.

## Build and DMG

```sh
npm run build
```

This runs `dist:mac` locally. [Desktop preparation](../scripts/prepare-desktop.js) stages the Node sidecar, application sources and production dependencies. The [build script](../scripts/build-desktop.js) verifies the app signature, tests SQLite and Fetchary in the packaged runtime and compares the bundled CLI version with the package version. It expects one matching Tauri DMG and copies it to `dist/NO.BULLSHIT.RSS-X.Y.Z-arm64.dmg`. Check `dist` for stale files matching `*X.Y.Z*-arm64.dmg` because the publisher uploads every match.

## GitHub release and Homebrew

Check the intended branch and its `origin` remote. Keep a clean checkout of `oliverjessner/homebrew-tap` on its default branch at `../homebrew-tap`, or set `HOMEBREW_TAP_DIR`.

**Review what will become public.** [The publisher](../publish.sh) replaces `public/images/mockups/` using a [temporary snapshot](../scripts/lib/mockup-server.js) of existing data. Set `DB_PATH` to a database suitable for publication with saved Most read articles. Otherwise the desktop database takes precedence over the checkout database. Preview the images with `npm run screenshots` using the same environment. Inspect `git status --short` because publishing runs `git add -A`, including unrelated changes.

Run this command only for a live release. Keep `DB_PATH` set to the reviewed database for the entire run.

```sh
npm run publish
```

1. The script regenerates screenshots, commits staged changes if present and pushes the current branch **before building**.
2. It builds, checks for unstaged tracked changes, creates and pushes the annotated tag, creates the GitHub release and uploads matching ARM64 DMGs.
3. [Homebrew publication](../scripts/publish-brew.js) requires one matching DMG on the stable release. It downloads the asset, computes SHA-256, compares any GitHub digest, runs `brew style` and pushes changes to `Casks/no-bullshit-rss.rb` and the tap README.

## Recovery and cleanup

- **Build or upload failure.** Check the pushed branch, local and remote tags, GitHub release and assets before retrying. An existing local tag or GitHub release blocks a full rerun. Complete any missing release or upload against the verified tag.
- **Tap failure.** Once the DMG is published, preview with `npm run publish:brew -- --dry-run`. Run `npm run publish:resume` or `npm run publish:brew` to retry only Homebrew, including a pending cask push.
- **Cleanup warning.** The full publisher runs [cleanup](CLEANUP.md) only after both publications succeed. Both preview and removal need access to `ps` to detect running builds and sidecars. Preview with `npm run cleanup:dry-run`, then use `npm run cleanup` separately. App data and current DMGs stay in place. Older DMGs require a matching published GitHub digest before removal.
