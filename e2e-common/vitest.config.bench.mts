import { createRequire } from 'node:module';
import path from 'path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

const require = createRequire(import.meta.url);
const { leaseE2eSlot } = require('./e2e-slot.js') as typeof import('./e2e-slot.js');

/** The run leases its e2e slot before Vitest starts any worker (see vitest.config.mts). */
await leaseE2eSlot();

export default defineConfig({
    test: {
        include: ['**/*.bench.ts'],
        /**
         * For local debugging of the e2e tests, we set a very long timeout value otherwise tests will
         * automatically fail for going over the 5 second default timeout.
         */
        testTimeout: process.env.E2E_DEBUG ? 1800 * 1000 : process.env.CI ? 30 * 1000 : 15 * 1000,
        // threads: false,
        // singleThread: true,
        // reporters: ['verbose'],
        typecheck: {
            tsconfig: path.join(import.meta.dirname, 'tsconfig.e2e.json'),
        },
        // In jobs-queue.e2e-spec.ts, we use `it.only()` for sqljs, so we need this
        // set to true to avoid failures in CI.
        allowOnly: true,
    },
    plugins: [
        // SWC required to support decorators used in test plugins
        // See https://github.com/vitest-dev/vitest/issues/708#issuecomment-1118628479
        // Vite plugin
        swc.vite({
            jsc: {
                transform: {
                    // See https://github.com/vendurehq/vendure/issues/2099
                    useDefineForClassFields: false,
                },
            },
        }),
    ],
});
