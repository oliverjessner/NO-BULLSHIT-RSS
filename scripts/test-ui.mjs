import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const evidenceDir = process.env.BROWSER_EVIDENCE_DIR;
const scenarios = [
    ['app-shell', 'test-app-shell-ui.js'],
    ['themes', 'test-app-shell-ui.js', '--themes'],
    ['about', 'test-app-shell-ui.js', '--about'],
    ['stories', 'test-app-shell-ui.js', '--stories'],
    ['analytics', 'test-analytics-ui.js'],
    ['watchdog-cards', 'test-watchdog-ui.js'],
    ['watchdog-compact', 'test-watchdog-ui.js', '--compact'],
    ['rankings-cards', 'test-rankings-ui.js'],
    ['rankings-compact', 'test-rankings-ui.js', '--compact'],
    ['feed-layout', 'test-feed-layout-ui.js'],
    ['fetchary-errors', 'test-fetchary-errors-ui.js'],
    ['article-viewer', 'test-article-viewer-ui.js'],
];

// Fail before fixtures start if an engine or its system dependencies are missing.
for (const engine of [chromium, webkit]) {
    try {
        const browser = await engine.launch();
        await browser.close();
    } catch (error) {
        console.error(
            `${engine.name()} is required. Run npm run test:ui:install (on Linux: npx playwright install --with-deps chromium webkit).`
        );
        console.error(error.message);
        process.exit(1);
    }
}

// Keep scenarios in separate processes: themes/About each require a fresh profile.
for (const engine of ['chromium', 'webkit']) {
    for (const [name, script, ...args] of scenarios) {
        console.log(`\nUI: ${engine}/${name}`);
        // Only failure screenshots belong in the CI artifact. Keep routine QA images in temp.
        const env = evidenceDir
            ? { ...process.env, BROWSER_FAILURE_SCREENSHOT: join(evidenceDir, `${engine}-${name}.png`) }
            : process.env;
        const result = spawnSync(
            process.execPath,
            [`scripts/${script}`, ...args, ...(engine === 'webkit' ? ['--webkit'] : [])],
            { cwd: root, stdio: 'inherit', env }
        );
        if (result.error) throw result.error;
        if (result.status !== 0) {
            console.error(`UI failed: ${engine}/${name}${result.signal ? ` (${result.signal})` : ''}`);
            process.exit(result.status || 1);
        }
    }
}
console.log(`UI passed: ${scenarios.length * 2} scenarios across Chromium and WebKit.`);
