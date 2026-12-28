import { defineConfig, devices } from '@playwright/test';
import { connect } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { VENDURE_PORT, VITE_PORT } from './constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Per Dashboard port, so that runs of several slots in one checkout do not share a session or a build
const authFile = path.join(__dirname, `.auth/admin-${VITE_PORT}.json`);
const appDir = `e2e/.dist/${VITE_PORT}`;

function isListening(host: string) {
    return new Promise<boolean>(resolve => {
        const socket = connect(VITE_PORT, host)
            .on('connect', () => {
                socket.end();
                resolve(true);
            })
            .on('error', () => resolve(false));
    });
}

// A local run reuses a server that already listens on the Dashboard port (see `webServer`). The check
// runs here because Playwright starts the web server before global setup. Workers load this file too,
// when the server is always up, so only the main process checks.
if (
    !process.env.CI &&
    process.env.TEST_WORKER_INDEX === undefined &&
    ((await isListening('127.0.0.1')) || (await isListening('::1')))
) {
    console.log(
        `Reusing the server on http://localhost:${VITE_PORT}: the tests run against that server's build, not a build of this worktree.`,
    );
}

export default defineConfig({
    build: {
        // In this monorepo, workspace packages (e.g. @vendure/core) are symlinked
        // so their real paths fall outside node_modules. Without this, Playwright's
        // Babel transform re-processes compiled JS and breaks CJS module init order.
        external: ['**/packages/core/**', '**/packages/common/**', '**/packages/testing/**'],
    },
    testDir: './tests',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    workers: process.env.CI ? 4 : undefined,
    reporter: process.env.CI ? [['github'], ['list']] : 'html',
    globalSetup: './global-setup.ts',
    globalTeardown: './global-teardown.ts',
    use: {
        baseURL: `http://localhost:${VITE_PORT}`,
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
    },
    projects: [
        {
            name: 'setup',
            testMatch: /auth\.setup\.ts/,
        },
        {
            name: 'second-store',
            testMatch: /second-store\.setup\.ts/,
            dependencies: ['setup'],
        },
        {
            name: 'chromium',
            use: {
                ...devices['Desktop Chrome'],
                storageState: authFile,
            },
            dependencies: ['second-store'],
        },
        {
            // Layout shift specs (`e2e/layout-stability`): run with `bun run e2e:pw -- layout-stability`.
            name: 'layout-stability',
            testDir: './layout-stability',
            // The sweep and the two baselines are surveys that never fail: run them on request only.
            testIgnore: [
                ...(process.env.LAYOUT_SWEEP ? [] : ['**/list-sweep.spec.ts']),
                ...(process.env.NAVIGATION_SAMPLES ? [] : ['**/navigation-baseline.spec.ts']),
                ...(process.env.VARIANT_TABLE_SAMPLES ? [] : ['**/variant-table-baseline.spec.ts']),
            ],
            use: {
                ...devices['Desktop Chrome'],
                storageState: authFile,
                contextOptions: { reducedMotion: 'reduce' },
                actionTimeout: 15_000,
            },
            dependencies: ['second-store'],
        },
    ],
    webServer: {
        // Tests the pre-built bundle, as projects that install the package get it. The app is
        // built outside `dist`, so that the build does not empty `dist/bundle` and the app is
        // never published with the package.
        command: `npm run build:lib && npx vite build --outDir ${appDir} && npx vite preview --outDir ${appDir} --port ${VITE_PORT}`,
        port: VITE_PORT,
        cwd: path.join(__dirname, '..'),
        // The port comes from the e2e slot of the run, so a server on it may belong to the run of
        // another checkout. Only a server on a port set by hand is reused.
        reuseExistingServer: !process.env.CI && !!process.env.VITE_TEST_PORT,
        env: {
            VITE_ADMIN_API_PORT: String(VENDURE_PORT),
            VITE_ADMIN_API_HOST: 'http://localhost',
            VITE_DASHBOARD_BUNDLE: 'true',
            VENDURE_CONFIG_PATH: path.join(__dirname, 'fixtures/e2e-vendure-config.ts'),
        },
        timeout: 120_000,
    },
});
