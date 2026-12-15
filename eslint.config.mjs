import js from '@eslint/js';
import globals from 'globals';
import { defineConfig, globalIgnores } from 'eslint/config';

// Apply the recommended correctness rules to all project JavaScript. The
// applications also use control-byte filters, optional catches and object rest.
export default defineConfig([
    globalIgnores([
        '**/vendor/**',
        '**/target/**',
        '**/gen/**',
        '**/resources/**',
        '**/runtime/**',
        '**/dist/**',
        '**/coverage/**',
        'artifacts/**',
        '.desktop-cache/**',
        '.url-import-cache/**',
        'test-results/**',
        'playwright-report/**',
        'src-tauri/binaries/**',
    ]),
    {
        files: ['**/*.{js,mjs,cjs}'],
        extends: [js.configs.recommended],
        languageOptions: { globals: { ...globals.node, ...globals.browser, ...globals.webextensions } },
        rules: {
            'no-control-regex': 'off',
            'no-empty': ['error', { allowEmptyCatch: true }],
            'no-unused-vars': ['error', { args: 'none', ignoreRestSiblings: true, caughtErrors: 'none' }],
            'preserve-caught-error': 'off',
        },
    },
]);
