import { parseArgs } from 'node:util';
import { cleanupBuildCache, formatCleanupReport } from './cleanup-build-cache.js';

// Keep the original cache CLI preview-only by default for existing callers.
export async function runCleanup(args, cleanup = cleanupBuildCache) {
    const { values } = parseArgs({ args, options: {
        'dry-run': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) {
        return 'Usage: npm run cleanup -- [--dry-run]\n\nRemove generated Tauri, runtime and test files. Keep app bundles and current or unverified DMGs. Older release DMGs require a matching published GitHub SHA-256 digest (gh required).\n--dry-run previews paths and sizes without deleting files.';
    }
    return formatCleanupReport(await cleanup({ dryRun: values['dry-run'] === true }));
}

if (import.meta.main) {
    try {
        console.log(await runCleanup(process.argv.slice(2)));
    } catch (error) {
        console.error(`Cleanup: ${error.message}`);
        process.exitCode = 1;
    }
}
