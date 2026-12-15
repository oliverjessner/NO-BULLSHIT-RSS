import { access, readFile } from 'node:fs/promises';
// Express serves this installation directly. There is no second copy to update.
const pkg = new URL('../node_modules/oj-designsystem/', import.meta.url);
const { version } = JSON.parse(await readFile(new URL('package.json', pkg)));
const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url)));
if (lock.packages['node_modules/oj-designsystem'].version !== version)
    throw new Error('Run npm ci to restore the locked design system.');
for (const file of ['index.js', 'styles.css', 'theme-init.js']) await access(new URL('dist/' + file, pkg));
console.log('Serving oj-designsystem', version);
