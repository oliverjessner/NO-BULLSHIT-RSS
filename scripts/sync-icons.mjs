import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = fileURLToPath(new URL('../', import.meta.url));
const stage = await mkdtemp(join(tmpdir(), 'tauri-icons-'));
try {
    const png = join(stage, 'source.png');
    await sharp(join(root, 'public/images/logo/logo_app.png')).resize(1024, 1024).png().toFile(png);
    execFileSync(
        process.execPath,
        [join(root, 'node_modules/@tauri-apps/cli/tauri.js'), 'icon', png, '--output', stage],
        { cwd: root, stdio: 'pipe' }
    );
    const destination = join(root, 'src-tauri/icons');
    await mkdir(destination, { recursive: true });
    for (const name of ['icon.icns', 'icon.png']) await copyFile(join(stage, name), join(destination, name));
} finally {
    await rm(stage, { recursive: true, force: true });
}
