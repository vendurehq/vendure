import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

import { sharedTestConfig } from '../../vitest.shared.mjs';

export default defineConfig({
    test: {
        ...sharedTestConfig,
        include: ['src/**/*.spec.ts'],
    },
    plugins: [
        // SWC is needed for the entity decorators.
        swc.vite(),
    ],
});
