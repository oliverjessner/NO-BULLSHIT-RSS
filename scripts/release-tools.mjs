import { readFileSync } from 'node:fs';
import { checkVersions } from './dev-checks.mjs';

const repository = 'oliverjessner/NO-BULLSHIT-RSS';
function releasePlan() {
    const version = checkVersions();
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a stable version.');
    const notes = readFileSync(new URL('../docs/changelog.md', import.meta.url), 'utf8')
        .trim()
        .split(/^# /m);
    if (notes[1]?.split(/\s/)[0] !== version || !notes[1].slice(version.length).trim())
        throw new Error('Check the latest changelog entry.');
    const tag = 'v' + version;
    const file = `NO.BULLSHIT.RSS-${version}-arm64.dmg`;
    return { version, tag, file };
}
if (import.meta.main) {
    const [mode, ...extra] = process.argv.slice(2);
    if (extra.length || !['--dry-run'].includes(mode)) throw new Error('Unexpected release option.');
    const plan = releasePlan();
    if (mode === '--dry-run')
        console.log(
            'Local preview only:',
            repository,
            plan.tag,
            plan.file,
            'Homebrew: no-bullshit-rss. No build, upload or cleanup.'
        );
}
