import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const required =
    'postinstall dev dev:web start tauri build build:check cli mcp sync:version sync:design-system update:designsystem sync:icons lint lint:js lint:rust format format:js format:rust format:check format:check:js format:check:rust check:versions check:docs check:syntax check:js check:static check:fast check test test:unit test:rust test:ui test:ui:install test:publish screenshots screenshots:list screenshots:install cleanup cleanup:dry-run clean publish publish:dry-run publish:resume publish:brew'.split(
        ' '
    );

test('the template commands are present and local entry points resolve', () => {
    for (const key of required) {
        const command = pkg.scripts[key];
        assert.ok(command?.trim(), key);
        for (const [, file] of command.matchAll(/(?:^|&& )(?:bash|sh|node) ([a-z0-9_./-]+\.(?:m?js|sh))\b/gi))
            assert.ok(existsSync(join(root, file)), file);
        for (const [, alias] of command.matchAll(/npm run ([\w:-]+)/g)) assert.ok(pkg.scripts[alias], alias);
    }
    assert.equal(pkg.scripts.postinstall, 'npm run sync:design-system');
    assert.equal(pkg.scripts['cleanup:dry-run'], pkg.scripts.cleanup + ' --dry-run');
    assert.equal(pkg.scripts.clean, pkg.scripts.cleanup);
    assert.equal(pkg.scripts.test, 'npm run test:unit && npm run test:rust');
    assert.equal(
        pkg.scripts['check:js'],
        'npm run check:versions && npm run check:syntax && npm run lint:js && npm run format:check:js'
    );
    assert.equal(
        pkg.scripts['check:static'],
        'npm run check:versions && npm run check:docs && npm run check:syntax && npm run lint && npm run format:check'
    );
    assert.equal(pkg.scripts.check, 'npm run check:static && npm test && npm run test:ui');
});

test('Prettier checks and writes the same files including the entire frontend', () => {
    const check = pkg.scripts['format:check:js'];
    assert.match(check, /(?:^| )public(?: |$)/);
    assert.equal(pkg.scripts['format:js'], check.replace('--check', '--write'));
});

test('update:designsystem installs the exact dependency version and syncs the assets', () => {
    const version = pkg.dependencies['oli-designsystem'];
    assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.equal(
        pkg.scripts['update:designsystem'],
        `npm install oli-designsystem@${version} --save-exact && npm run sync:design-system`
    );
});

test('screenshot listing and local release preview need no browser, network or publisher', () => {
    const options = { cwd: root, encoding: 'utf8', timeout: 15000, env: { ...process.env, PATH: '' } };
    const list = execFileSync(process.execPath, pkg.scripts['screenshots:list'].split(' ').slice(1), options)
        .trim()
        .split('\n');
    assert.ok(list.length > 1);
    assert.equal(new Set(list).size, list.length);
    for (const entry of list) assert.match(entry, /^[\w-]+ [\w./-]+\.(png|webp)$/);
    const plan = execFileSync(process.execPath, ['scripts/release-tools.mjs', '--dry-run'], options);
    assert.ok(plan.includes('v' + pkg.version));
    assert.match(plan, /\.dmg/);
    const bad = spawnSync(process.execPath, ['scripts/release-tools.mjs', '--dry-run', '--resume'], options);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /Unexpected release option/);
});

test('URL reachability retains its result after timer cleanup', async t => {
    const { checkUrlReachable } = await import('../backend/utils/validation.js');
    for (const ok of [true, false]) {
        const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({ ok }));
        try {
            assert.equal(await checkUrlReachable('https://example.invalid'), ok);
        } finally {
            fetchMock.mock.restore();
        }
    }
});
