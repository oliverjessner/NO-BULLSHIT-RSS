import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const dependencyDirectory = path.join(path.dirname(require.resolve('@vscode/sqlite3/package.json')), 'deps');
const extractScript = path.join(dependencyDirectory, 'extract.js');

async function extractionDirectory(t) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'rss-sqlite-archive-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const output = path.join(directory, 'build output');
    await mkdir(output);
    return { directory, output };
}

function extractArchive(archive, output) {
    // Run the dependency's exact standalone node-gyp action. Tar 8's async API
    // must finish before this child exits, including when extraction fails.
    const result = spawnSync(process.execPath, [extractScript, archive, output], {
        cwd: dependencyDirectory,
        encoding: 'utf8',
        timeout: 20_000,
        killSignal: 'SIGKILL',
        env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' },
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.signal, null, result.stderr);
    return result;
}

test('SQLite source-build extraction completes with the installed tar dependency and preserves its archive', { timeout: 30_000 }, async t => {
    const { output } = await extractionDirectory(t);
    const archives = (await readdir(dependencyDirectory)).filter(name => /^sqlite-autoconf-\d+\.tar\.gz$/.test(name));
    assert.equal(archives.length, 1, 'Expected one bundled SQLite source archive');
    const archive = path.join(dependencyDirectory, archives[0]);
    const digest = async () => createHash('sha256').update(await readFile(archive)).digest('hex');
    const originalDigest = await digest();
    const result = extractArchive(archive, output);
    assert.equal(result.status, 0, result.stderr);

    const source = path.join(output, archives[0].replace(/\.tar\.gz$/, ''));
    const implementation = await readFile(path.join(source, 'sqlite3.c'), 'utf8');
    const header = await readFile(path.join(source, 'sqlite3.h'), 'utf8');
    assert.ok(implementation.length > 1_000_000, 'Expected the complete SQLite amalgamation');
    assert.match(implementation, /sqlite3_prepare_v2/);
    assert.match(header, /#define SQLITE_VERSION\s+"3\.\d+\.\d+"/);
    assert.match(header, /SQLITE_API int sqlite3_open\(/);
    assert.equal(await digest(), originalDigest);
});

test('SQLite source-build extraction exits unsuccessfully for a corrupt archive', { timeout: 30_000 }, async t => {
    const { directory, output } = await extractionDirectory(t);
    const archive = path.join(directory, 'corrupt.tar.gz');
    await writeFile(archive, 'This is not a tar archive.');
    const result = extractArchive(archive, output);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /TAR_BAD_ARCHIVE|Unrecognized archive format/i);
    assert.deepEqual(await readdir(output), []);
});

test('SQLite source-build extraction exits unsuccessfully for a missing archive', { timeout: 30_000 }, async t => {
    const { directory, output } = await extractionDirectory(t);
    const result = extractArchive(path.join(directory, 'missing.tar.gz'), output);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ENOENT/);
    assert.deepEqual(await readdir(output), []);
});
