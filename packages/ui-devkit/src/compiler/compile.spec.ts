import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { compileUiExtensions } from './compile';

describe('compileUiExtensions()', () => {
    // #3672 — production builds use the Angular application builder's browser output directory
    it('returns the browser output directory for production builds', () => {
        const outputPath = path.join(process.cwd(), 'test-output');
        const app = compileUiExtensions({
            outputPath,
            extensions: [],
            command: 'npm',
        });

        if (!('path' in app)) {
            throw new Error('Expected a production app config');
        }
        expect(app.path).toBe(path.join(outputPath, 'dist', 'browser'));
    });
});
