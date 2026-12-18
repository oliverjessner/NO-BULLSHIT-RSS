import { access, readFile } from 'node:fs/promises';
// Express serves this installation directly. There is no second copy to update.
const pkg = new URL('../node_modules/oli-designsystem/', import.meta.url);
const { version } = JSON.parse(await readFile(new URL('package.json', pkg)));
const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url)));
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));
if (
    manifest.dependencies['oli-designsystem'] !== version ||
    lock.packages['node_modules/oli-designsystem'].version !== version
)
    throw new Error('Run npm ci to restore the locked design system.');
for (const file of ['index.js', 'styles.css', 'theme-init.js']) await access(new URL('dist/' + file, pkg));
console.log('Serving oli-designsystem', version);
