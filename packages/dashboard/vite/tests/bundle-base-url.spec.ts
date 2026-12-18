import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import { buildShippedBundle } from './utils/build-shipped-bundle.js';

// Dashboard package root, this file lives at <root>/vite/tests/.
const packageRoot = join(__dirname, '..', '..');
const bundleDir = join(packageRoot, 'dist/bundle');

/**
 * `main.tsx` passes `import.meta.env.BASE_URL` to `deriveBaseUrl()` as the fallback for the router
 * `basepath`. A project that serves the dashboard under a base path (`base: '/dashboard'`) bundles
 * `dist/bundle/main.js` again, and Vite puts the project's base in at that point. If the library
 * build already replaced the expression with a string, the project's base never arrives and every
 * route under the base shows "Not Found".
 */
describe('bundle base URL', () => {
    let code: string;

    beforeAll(async () => {
        // With RUN_BUNDLE_AUDIT=true, bundle-audit.global-setup.ts has already built it.
        if (process.env.RUN_BUNDLE_AUDIT !== 'true') {
            await buildShippedBundle(packageRoot);
        }
        // The call can be in `main.js` or in a chunk, so read all of the bundle's JavaScript.
        const files = [
            ...(await readdir(bundleDir)).filter(f => f.endsWith('.js')),
            ...(await readdir(join(bundleDir, 'chunks'))).map(f => `chunks/${f}`),
        ];
        code = (await Promise.all(files.map(f => readFile(join(bundleDir, f), 'utf-8')))).join('\n');
    }, 180_000);

    it('does not call deriveBaseUrl() with a string literal as the fallback base', () => {
        // Guards against a vacuous pass: the call must exist for the check below to mean anything.
        expect(code).toMatch(/\bderiveBaseUrl\(/);

        // The first argument may contain one level of parentheses. The last argument must not be a
        // quoted string. The function declaration has parameter names, so it never matches.
        const stringLiteralFallback = /\bderiveBaseUrl\((?:[^()]|\([^()]*\))*,\s*(["'`])[^"'`]*\1\s*\)/.exec(
            code,
        );
        expect(stringLiteralFallback?.[0]).toBeUndefined();
    });
});
