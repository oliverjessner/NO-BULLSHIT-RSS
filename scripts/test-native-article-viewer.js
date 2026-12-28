// Actual macOS child-WKWebView QA, with its own build identity and isolated data.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createSocket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = fileURLToPath(new URL('../', import.meta.url));
const identifier = 'com.oliverjessner.no-bullshit-rss.native-qa';
const argv = process.argv.slice(2);
function option(name, fallback) {
    const index = argv.indexOf(name);
    if (index < 0) return fallback;
    if (!argv[index + 1] || argv[index + 1].startsWith('--')) throw new Error(`${name} requires a value`);
    return argv[index + 1];
}
if (argv.includes('--help')) {
    console.log('Usage: node scripts/test-native-article-viewer.js [--binary <native-viewer-qa binary or QA.app>] [--output <empty directory>] [--timeout <seconds>]\nBy default, prepare the desktop runtime and build the opt-in debug QA feature in .desktop-cache/native-viewer-qa-target with its own bundle identifier. --binary reuses a separately built QA binary. --timeout limits the app scenario, excluding build time. The installed reader, production debug binary and user database are never launched or used.');
    process.exit(0);
}
if (process.platform !== 'darwin') throw new Error('Actual native viewer QA requires macOS.');
const binaryInput = option('--binary');
const output = option('--output') ? path.resolve(option('--output')) : await mkdtemp(path.join(os.tmpdir(), 'rss-native-viewer-qa-'));
await mkdir(output, { recursive: true });
if ((await readdir(output)).length) throw new Error('Choose an empty native QA output directory.');
const timeout = Number(option('--timeout', '180')) * 1000;
if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('--timeout must be positive seconds.');
const runId = randomUUID();
const dataDirectory = path.join(output, 'data');
await mkdir(dataDirectory);
const log = createWriteStream(path.join(output, 'native-app.log'));
let native, server;
const article = `<!doctype html><html><head><meta charset="utf-8"><title>Actual native viewer boundary fixture</title><style>
html,body{margin:0;min-height:100%;background:#ff00ff;color:#000;font:16px sans-serif}body{min-height:6000px}h1,p{margin:24px}aside{position:fixed;left:15%;right:15%;height:4px;pointer-events:none}.top{top:8px;background:#00ffff}.bottom{bottom:8px;background:#ffff00}.ruler{position:fixed;left:50%;top:20px;bottom:20px;border-left:2px dashed #000;pointer-events:none}
</style></head><body><aside class="top"></aside><aside class="bottom"></aside><div class="ruler"></div><h1>Actual native article</h1><p>Magenta marks the real WKWebView surface; cyan and yellow identify its top and bottom.</p><script>addEventListener('load',()=>setTimeout(()=>fetch('/painted',{method:'POST'}),200));</script></body></html>`;


async function saveBrowserDiagnostic(request, response, kind) {
    if (request.method !== 'POST') { response.writeHead(405); response.end(); return; }
    let body = '';
    for await (const chunk of request) {
        body += chunk;
        if (body.length > 64 * 1024) { response.writeHead(413); response.end(); return; }
    }
    const record = JSON.parse(body);
    if (record.runId !== runId || (kind === 'stage' && !/^[a-z0-9-]{1,64}$/.test(record.label || ''))) {
        response.writeHead(400); response.end('Invalid private QA diagnostic'); return;
    }
    const name = kind === 'stage' ? `dom-${record.label}.json` : 'bootstrap-error.json';
    await writeFile(path.join(output, name), `${JSON.stringify(record, null, 2)}\n`);
    response.writeHead(204); response.end();
}

async function freePort() {
    const socket = createSocket(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
    const port = socket.address().port; await new Promise(resolve => socket.close(resolve)); return port;
}

async function prepareQaBinary() {
    if (binaryInput) return binaryInput;
    const targetDirectory = path.join(root, '.desktop-cache', 'native-viewer-qa-target');
    const configuration = {
        identifier, productName: 'RSS Native QA',
        app: { security: { capabilities: ['desktop', {
            identifier: 'native-viewer-qa', description: 'Opt-in isolated native regression fixture only.',
            local: true, remote: { urls: ['http://127.0.0.1:*/*'] }, webviews: ['main'],
            permissions: ['allow-native-viewer-qa-inspect', 'allow-native-viewer-qa-resize', 'allow-native-viewer-qa-finish', 'allow-native-viewer-qa-dock-menu'],
        }] } },
    };
    console.log(`Preparing an isolated native QA build in ${targetDirectory}`);
    execFileSync('npm', ['run', 'desktop:prepare'], { cwd: root, stdio: 'inherit' });
    execFileSync('cargo', ['build', '--locked', '--manifest-path', path.join(root, 'src-tauri', 'Cargo.toml'), '--features', 'native-viewer-qa'], {
        cwd: root, env: { ...process.env, CARGO_TARGET_DIR: targetDirectory, TAURI_CONFIG: JSON.stringify(configuration) }, stdio: 'inherit',
    });
    return path.join(targetDirectory, 'debug', 'no-bullshit-rss');
}

async function verifyQaBinary(filename) {
    const bytes = await readFile(filename);
    assert.ok(bytes.includes(Buffer.from(identifier))
        && bytes.includes(Buffer.from('Native QA requires its isolated identifier, data directory and output directory')),
    'Refuse to launch a binary without the compiled isolated native QA identity and feature guard');
}

async function applicationBinary(input) {
    const source = await realpath(path.resolve(input));
    const bundleIndex = source.indexOf('.app/');
    if (source.endsWith('.app') || bundleIndex >= 0) {
        const bundle = source.endsWith('.app') ? source : source.slice(0, bundleIndex + 4);
        const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(bundle, 'Contents', 'Info.plist')], { encoding: 'utf8' }));
        assert.equal(info.CFBundleIdentifier, identifier, 'Refuse to launch a non-QA app bundle');
        const executable = path.join(bundle, 'Contents', 'MacOS', info.CFBundleExecutable);
        await verifyQaBinary(executable);
        return executable;
    }
    await verifyQaBinary(source);
    const bundle = path.join(output, 'RSS Native QA.app');
    const macos = path.join(bundle, 'Contents', 'MacOS');
    await mkdir(macos, { recursive: true });
    const executable = path.join(macos, 'rss-native-qa');
    await copyFile(source, executable); await chmod(executable, 0o755);
    await writeFile(path.join(bundle, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundleExecutable</key><string>rss-native-qa</string><key>CFBundleName</key><string>RSS Native QA</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>NSHighResolutionCapable</key><true/><key>NSPrincipalClass</key><string>NSApplication</string><key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict></dict></plist>`);
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: ['ignore', 'pipe', 'pipe'] });
    return executable;
}
function boundsAccumulator() { return { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity, count: 0 }; }
function addPixel(box, x, y) {
    box.left = Math.min(box.left, x); box.top = Math.min(box.top, y);
    box.right = Math.max(box.right, x + 1); box.bottom = Math.max(box.bottom, y + 1); box.count++;
}
async function pixelBounds(filename) {
    const { data, info } = await sharp(filename).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const boxes = Object.fromEntries(['origin', 'horizontal', 'vertical', 'article'].map(name => [name, boundsAccumulator()]));
    for (let y = 0, offset = 0; y < info.height; y++) for (let x = 0; x < info.width; x++, offset += 4) {
        if (data[offset + 3] < 220) continue;
        const r = data[offset], g = data[offset + 1], b = data[offset + 2];
        if (r > 225 && g < 30 && b > 225) addPixel(boxes.article, x, y);
        else if (r > 225 && Math.abs(g - 64) < 25 && b < 30) addPixel(boxes.origin, x, y);
        else if (r < 30 && g > 225 && Math.abs(b - 64) < 25) addPixel(boxes.horizontal, x, y);
        else if (Math.abs(r - 64) < 25 && g < 30 && b > 225) addPixel(boxes.vertical, x, y);
    }
    return { boxes, width: info.width, height: info.height };
}
function close(actual, expected, label, tolerance = 1.1) {
    assert.ok(Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(actual - expected) <= tolerance, `${label}: actual ${actual}, expected ${expected} (tolerance ${tolerance})`);
}
function rectEdges(rect) { return { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height }; }
async function verifyRecord(record) {
    const filename = record.native.screenshotPath || record.native.snapshot?.path;
    assert.ok(filename, `${record.label}: missing actual native content bitmap`);
    const canonical = await realpath(filename);
    assert.ok(canonical.startsWith(`${await realpath(output)}${path.sep}`), 'Native snapshots must stay within the private QA output directory');
    const pixels = await pixelBounds(canonical);
    if (!record.visible) {
        assert.ok(!record.native.article || record.native.article.hidden, `${record.label}: actual native view should be hidden`);
        assert.ok(pixels.boxes.article.count < 10, `${record.label}: hidden native article still paints magenta in the actual content-view bitmap`);
        return { label: record.label, visible: false, screenshotPath: canonical, coloredArticlePixels: pixels.boxes.article.count };
    }
    const dom = record.dom;
    for (const name of ['origin', 'horizontal', 'vertical']) assert.ok(pixels.boxes[name].count > 20, `${record.label}: actual content bitmap is missing the ${name} main-DOM calibration marker; do not substitute a browser/mock screenshot`);
    assert.ok(pixels.boxes.article.count > 500, `${record.label}: actual content bitmap is missing the magenta native WKWebView; the capture may omit remote compositor layers`);
    const origin = pixels.boxes.origin, horizontal = pixels.boxes.horizontal, vertical = pixels.boxes.vertical;
    const scaleX = (horizontal.left - origin.left) / (dom.calibration.horizontal.x - dom.calibration.origin.x);
    const scaleY = (vertical.top - origin.top) / (dom.calibration.vertical.y - dom.calibration.origin.y);
    assert.ok(scaleX >= 0.5 && scaleX <= 4 && scaleY >= 0.5 && scaleY <= 4, `${record.label}: invalid independently calibrated screenshot scale`);
    const x0 = origin.left - dom.calibration.origin.x * scaleX;
    const y0 = origin.top - dom.calibration.origin.y * scaleY;
    const actual = { left: (pixels.boxes.article.left - x0) / scaleX, top: (pixels.boxes.article.top - y0) / scaleY, right: (pixels.boxes.article.right - x0) / scaleX, bottom: (pixels.boxes.article.bottom - y0) / scaleY };
    const expected = rectEdges(dom.frame);
    const evidence = { label: record.label, screenshotPath: canonical, scale: { x: scaleX, y: scaleY }, domOriginPixels: { x: x0, y: y0 }, actualArticle: actual, expectedArticle: expected, nativeArticleInMain: record.native.articleInMain, nativeArticleInContent: record.native.articleInContent };
    await writeFile(path.join(output, `${record.label}-pixels.json`), `${JSON.stringify(evidence, null, 2)}\n`);
    close(dom.frame.x, dom.panel.x + dom.border.left, `${record.label}: DOM left panel edge`);
    close(dom.frame.x + dom.frame.width, dom.panel.x + dom.panel.width - dom.border.right, `${record.label}: DOM right panel edge`);
    close(dom.frame.y, dom.header.y + dom.header.height, `${record.label}: DOM header bottom`);
    close(dom.frame.y + dom.frame.height, dom.panel.y + dom.panel.height - dom.border.bottom, `${record.label}: DOM bottom panel edge`);
    for (const side of ['left', 'top', 'right', 'bottom']) close(actual[side], expected[side], `${record.label}: actual native pixels ${side}`);
    const snapshot = record.native.snapshot;
    assert.ok(snapshot && snapshot.scaleX > 0 && snapshot.scaleY > 0, `${record.label}: native snapshot metadata missing`);
    const nativeEdges = rectEdges(record.native.articleInContent);
    close(nativeEdges.left * snapshot.scaleX, pixels.boxes.article.left, `${record.label}: actual Cocoa/pixel left`, 2.2);
    close(nativeEdges.top * snapshot.scaleY, pixels.boxes.article.top, `${record.label}: actual Cocoa/pixel top`, 2.2);
    close(nativeEdges.right * snapshot.scaleX, pixels.boxes.article.right, `${record.label}: actual Cocoa/pixel right`, 2.2);
    close(nativeEdges.bottom * snapshot.scaleY, pixels.boxes.article.bottom, `${record.label}: actual Cocoa/pixel bottom`, 2.2);
    return evidence;
}

try {
    const preparedBinary = await prepareQaBinary();
    let painted = 0;
    server = createServer((request, response) => {
        response.setHeader('Access-Control-Allow-Origin', '*');
        response.setHeader('Cache-Control', 'no-store');
        const url = new URL(request.url, 'http://127.0.0.1');
        if (url.pathname === '/painted') { painted++; response.writeHead(204); response.end(); }
        else if (url.pathname === '/paint-state') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ painted })); }
        else if (url.pathname === '/stage' || url.pathname === '/bootstrap-error') {
            void saveBrowserDiagnostic(request, response, url.pathname.slice(1)).catch(error => { log.write(`[QA diagnostic] ${error.message}\n`); if (!response.headersSent) response.writeHead(500); response.end('Diagnostic write failed'); });
        }
        else if (url.pathname.startsWith('/article/')) { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(article); }
        else if (url.pathname.endsWith('.xml')) { response.setHeader('Content-Type', 'application/rss+xml'); response.end('<rss version="2.0"><channel><title>Native QA fixture</title></channel></rss>'); }
        else { response.writeHead(404); response.end('Fixture resource not found'); }
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const fixtureOrigin = `http://127.0.0.1:${server.address().port}`;
    const seed = `const db = await import('./backend/database/datenbank.js'); const { seedFeedLayoutFixture } = await import('./scripts/feed-layout-ui-fixture.js'); await seedFeedLayoutFixture(db); await db.run('UPDATE articles SET url = ? || id, canonicalUrl = ? || id', [process.env.NATIVE_QA_ARTICLE_BASE, process.env.NATIVE_QA_ARTICLE_BASE]); await db.run('UPDATE sources SET websiteUrl = ? || id, canonicalWebsiteUrl = ? || id', [process.env.NATIVE_QA_SOURCE_BASE, process.env.NATIVE_QA_SOURCE_BASE]); await db.run('UPDATE feeds SET feedUrl = ? || id || ?',[process.env.NATIVE_QA_FEED_BASE,'.xml']); await db.closeDatabase();`;
    execFileSync(process.execPath, ['--input-type=module', '-e', seed], { cwd: root, env: { ...process.env, DB_PATH: path.join(dataDirectory, 'data-v2.db'), TOPIC_RULES_FILE_PATH: path.join(dataDirectory, 'topics.rules.json'), NATIVE_QA_ARTICLE_BASE: `${fixtureOrigin}/article/`, NATIVE_QA_SOURCE_BASE: `${fixtureOrigin}/source/`, NATIVE_QA_FEED_BASE: `${fixtureOrigin}/feed/` }, stdio: ['ignore', 'pipe', 'pipe'] });
    const executable = await applicationBinary(preparedBinary);
    const port = await freePort();
    const config = { runId, fixtureOrigin, timeoutMs: 20_000 };
    native = spawn(executable, [], { cwd: root, env: { ...process.env, RSS_DATA_DIR: dataDirectory, RSS_PORT: String(port), DISABLE_SCHEDULER: '1', RSS_NATIVE_QA_OUTPUT_DIR: output, RSS_NATIVE_QA_CONFIG: JSON.stringify(config) }, stdio: ['ignore', 'pipe', 'pipe'] });
    native.stdout.pipe(log, { end: false }); native.stderr.pipe(log, { end: false });
    console.log(`Native QA launched isolated pid=${native.pid}; artifacts: ${output}`);
    let timer;
    const exited = await Promise.race([
        once(native, 'exit').then(([code, signal]) => ({ code, signal })),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Native QA did not finish before its deadline; verify feature/bootstrap injection and native-app.log')), timeout); }),
    ]).finally(() => clearTimeout(timer));
    const report = JSON.parse(await readFile(path.join(output, 'report.json'), 'utf8'));
    assert.equal(report.runId, runId, 'Native report belongs to this isolated run');
    const checks = [], failures = [];
    for (const record of report.records || []) {
        try { checks.push(await verifyRecord(record)); }
        catch (error) { failures.push({ label: record.label, error: error.message }); }
    }
    if (!report.ok) failures.push({ label: 'native-bootstrap', error: report.error || 'Native bootstrap reported failure' });
    if (exited.code !== 0) failures.push({ label: 'native-process', error: `Native app exited with code=${exited.code}, signal=${exited.signal}` });
    const byLabel = new Map((report.records || []).map(record => [record.label, record]));
    const requiredVisible = ['compact-50', 'compact-35', 'compact-35-feed-scrolled', 'compact-50-feed-scrolled', 'compact-short', 'cards-short', 'reopened-cards', 'after-save-dialog', 'sidebar-same-invalid', 'explicit-digest', 'explicit-stories', 'explicit-rankings', 'explicit-analytics', 'dock-same-invalid', 'dock-analytics-explicit', 'dock-recreated-analytics-open', 'dock-recreated-feed-open'];
    const requiredHidden = ['hidden', 'save-dialog', 'dock-restored-hide', 'dock-restored-minimize', 'dock-window-recreated', 'dock-recreated-return-feed'];
    for (const view of ['digest', 'stories', 'rankings', 'watchdog', 'analytics', 'settings']) requiredHidden.push(`sidebar-${view}`, `sidebar-return-${view}`, `dock-${view}`, `dock-return-${view}`);
    for (const view of ['digest', 'stories', 'rankings', 'analytics']) requiredHidden.push(`explicit-return-${view}`);
    for (const label of requiredVisible) if (byLabel.get(label)?.visible !== true) failures.push({ label: 'coverage', error: `Missing visible native stage ${label}` });
    for (const label of requiredHidden) if (byLabel.get(label)?.visible !== false) failures.push({ label: 'coverage', error: `Missing closed native stage ${label}` });
    if (byLabel.size !== (report.records || []).length) failures.push({ label: 'coverage', error: 'Native fixture repeated stage labels unexpectedly' });
    if (!report.closedWindowResumed || !report.invalidDockRejected || !(report.dockMenus || []).length) failures.push({ label: 'coverage', error: 'Native Dock invalid-request/menu/recreated-window checks did not complete' });
    const result = { ok: failures.length === 0, runId, output, process: exited, checks, failures };
    await writeFile(path.join(output, 'native-qa-result.json'), `${JSON.stringify(result, null, 2)}\n`);
    assert.equal(failures.length, 0, `Actual native viewer QA failed: ${JSON.stringify(failures)}. Artifacts: ${output}`);
    console.log(`Actual native viewer QA passed: ${checks.length} composited native snapshots, calibrated article edges, actual Cocoa geometry, width/scroll/resize/layout/Hide/dialog, navigation closure and actual Dock menu/window recreation interactions. Artifacts: ${output}`);
} catch (error) {
    if (!await stat(path.join(output, 'native-qa-result.json')).catch(() => null)) {
        await writeFile(path.join(output, 'native-qa-result.json'), `${JSON.stringify({ ok: false, runId, output, error: error?.stack || String(error) }, null, 2)}\n`);
    }
    console.error(`Actual native QA artifacts: ${output}`);
    throw error;
} finally {
    if (native && native.exitCode === null && native.signalCode === null) {
        const exited = once(native, 'exit'); native.kill('SIGTERM');
        const stopped = await Promise.race([exited.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 3000))]);
        if (!stopped) { native.kill('SIGKILL'); await exited; }
    }
    if (server) await new Promise(resolve => server.close(resolve));
    log.end();
}
