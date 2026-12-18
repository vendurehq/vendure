import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import {
    createWatcherBuildDetector,
    createWatcherReadiness,
    resolvePackageBin,
    resolveWatcherReadinessTimeoutMs,
    RestartableProcess,
    RestartReadinessCoordinator,
} from './dev-workflow-utils.mjs';

test('moves lifecycle away from ready until every restarted process is ready again', async () => {
    const updates = [];
    const coordinator = new RestartReadinessCoordinator({
        updateStatus: update => updates.push(update),
        now: () => 'ready-again',
    });
    const serverToken = coordinator.begin('server');
    const dashboardToken = coordinator.begin('dashboard');

    await coordinator.complete('server', serverToken, async () => undefined);
    assert.equal(updates.at(-1).status, 'starting');

    await coordinator.complete('dashboard', dashboardToken, async () => undefined);
    assert.deepEqual(updates.at(-1), { status: 'ready', readyAt: 'ready-again' });
});

test('ignores readiness from an obsolete restart of the same process', async () => {
    const updates = [];
    const coordinator = new RestartReadinessCoordinator({
        updateStatus: update => updates.push(update),
    });
    const obsoleteToken = coordinator.begin('server');
    const currentToken = coordinator.begin('server');

    assert.equal(await coordinator.complete('server', obsoleteToken, async () => undefined), false);
    assert.equal(updates.at(-1).status, 'starting');
    assert.equal(await coordinator.complete('server', currentToken, async () => undefined), true);
    assert.equal(updates.at(-1).status, 'ready');
});

test('restartable process reports restarting before replacing its child', async () => {
    const events = [];
    let closeChild;
    const process = new RestartableProcess({
        label: 'server',
        restartDebounceMs: 0,
        spawnProcess: onClose => {
            closeChild = onClose;
            return {
                exitCode: null,
                signalCode: null,
                kill(signal) {
                    events.push(`kill:${signal}`);
                },
            };
        },
        onUnexpectedExit: () => events.push('unexpected-exit'),
        onRestarting: () => {
            events.push('starting');
            return 42;
        },
        onRestarted: (_label, token) => events.push(`ready:${token}`),
    });

    process.start();
    process.restart();
    await new Promise(resolve => setTimeout(resolve, 10));
    closeChild(0, 'SIGTERM');
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(events, ['starting', 'kill:SIGTERM', 'ready:42']);
});

/**
 * Children whose `exit` and `close` are separate steps, as in Node: `exitCode` is set on exit, and
 * `close` follows once every process holding the child's stdout and stderr has gone.
 */
function createRestartableHarness(t) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const children = [];
    const events = [];
    let token = 0;
    let shouldRestart = true;
    const restartable = new RestartableProcess({
        label: 'server',
        restartDebounceMs: 200,
        spawnProcess(onClose) {
            const child = {
                exitCode: null,
                signalCode: null,
                kills: [],
                kill(signal) {
                    this.kills.push(signal);
                    return true;
                },
                exit(code, signal = null) {
                    this.exitCode = signal ? null : code;
                    this.signalCode = signal;
                },
                close: (code, signal = null) => onClose(code, signal),
            };
            children.push(child);
            return child;
        },
        onUnexpectedExit: (_label, code, signal) => events.push(`unexpected-exit:${code}:${signal}`),
        shouldRestart: () => shouldRestart,
        onRestarting: () => {
            events.push(`restarting:${++token}`);
            return token;
        },
        onRestarted: (_label, restartToken) => events.push(`restarted:${restartToken}`),
    });
    return {
        children,
        events,
        restartable,
        async requestRestart() {
            restartable.restart();
            t.mock.timers.tick(200);
            await Promise.resolve();
        },
        shutDown(signal) {
            shouldRestart = false;
            restartable.stop(signal);
        },
    };
}

// OSS-2008 — `portless run` exits as soon as it has signalled its app, so the child's `exit` comes
// well before its `close`. A rebuild in between must not start a replacement next to the old app,
// which still holds its Portless route and the CLI's project state file.
test('a restart between exit and close of the old child starts one replacement after close', async t => {
    const harness = createRestartableHarness(t);
    harness.restartable.start();
    await harness.requestRestart();
    const [first] = harness.children;
    first.exit(null, 'SIGTERM');

    await harness.requestRestart();
    assert.equal(harness.children.length, 1, 'no replacement may start before the old child closes');

    first.close(null, 'SIGTERM');
    await Promise.resolve();
    assert.equal(harness.children.length, 2);
    assert.deepEqual(first.kills, ['SIGTERM']);
    assert.deepEqual(harness.events, ['restarting:1', 'restarting:2', 'restarted:2']);

    // A replacement that fails, for example because another checkout owns the route, is reported.
    const [, replacement] = harness.children;
    replacement.exit(1);
    replacement.close(1);
    assert.equal(harness.children.length, 2);
    assert.equal(harness.events.at(-1), 'unexpected-exit:1:null');
});

test('repeated restarts signal the old child once and the latest token wins', async t => {
    const harness = createRestartableHarness(t);
    harness.restartable.start();
    for (let i = 0; i < 3; i++) {
        await harness.requestRestart();
    }
    const [first] = harness.children;
    // One signal only: `vendure dev` handles SIGTERM once, and a second one ends it ungracefully.
    assert.deepEqual(first.kills, ['SIGTERM']);

    first.exit(null, 'SIGTERM');
    first.close(null, 'SIGTERM');
    await Promise.resolve();
    assert.equal(harness.children.length, 2);
    assert.deepEqual(harness.events, ['restarting:1', 'restarting:2', 'restarting:3', 'restarted:3']);
});

test('each child is handled on its first close only, and only while it is current', async t => {
    const harness = createRestartableHarness(t);
    harness.restartable.start();
    await harness.requestRestart();
    const [first] = harness.children;
    first.exit(null, 'SIGTERM');
    first.close(null, 'SIGTERM');
    // A second callback for the same child, as `spawnPrefixed` gives on a spawn `error` and `close`.
    first.close(1);
    await Promise.resolve();
    assert.equal(harness.children.length, 2);

    const [, replacement] = harness.children;
    replacement.close(1);
    replacement.close(-2);
    assert.deepEqual(harness.events, ['restarting:1', 'restarted:1', 'unexpected-exit:1:null']);
});

test('a child that exits on its own is reported even when a restart arrives before its close', async t => {
    const harness = createRestartableHarness(t);
    harness.restartable.start();
    const [first] = harness.children;
    first.exit(1);
    await harness.requestRestart();
    first.close(1);

    assert.equal(harness.children.length, 1);
    assert.deepEqual(first.kills, []);
    assert.deepEqual(harness.events, ['unexpected-exit:1:null']);
});

test('stopping before a pending restart fires uses the stop signal and starts nothing', async t => {
    const harness = createRestartableHarness(t);
    harness.restartable.start();
    harness.restartable.restart();
    harness.shutDown('SIGINT');
    t.mock.timers.tick(200);
    const [first] = harness.children;
    first.exit(null, 'SIGINT');
    first.close(null, 'SIGINT');

    assert.deepEqual(first.kills, ['SIGINT']);
    assert.equal(harness.children.length, 1);
    assert.deepEqual(harness.events, ['unexpected-exit:null:SIGINT']);
});

test('stopping while a restart waits for the old child sends no second signal and starts nothing', async t => {
    const harness = createRestartableHarness(t);
    harness.restartable.start();
    await harness.requestRestart();
    const [first] = harness.children;
    harness.shutDown('SIGTERM');
    first.exit(null, 'SIGTERM');
    harness.shutDown('SIGTERM');
    first.close(null, 'SIGTERM');
    await Promise.resolve();

    assert.deepEqual(first.kills, ['SIGTERM']);
    assert.equal(harness.children.length, 1);
    assert.deepEqual(harness.events, ['restarting:1', 'unexpected-exit:null:SIGTERM']);
});

test('watcher build detector separates initial readiness from rebuilds', () => {
    const events = [];
    const handleLine = createWatcherBuildDetector({
        onInitialBuild: () => events.push('initial'),
        onSuccessfulRebuild: () => events.push('rebuild'),
    });

    handleLine('Starting compilation in watch mode...');
    handleLine('Found 0 errors. Watching for file changes.');
    handleLine('Found 0 errors. Watching for file changes.');

    assert.deepEqual(events, ['initial', 'rebuild']);
});

test('watcher readiness fails clearly when the success signal never arrives', async () => {
    let triggerTimeout;
    const readiness = createWatcherReadiness({
        label: 'core',
        onSuccessfulRebuild: () => undefined,
        timeoutMs: 10_000,
        scheduleTimeout: callback => {
            triggerTimeout = callback;
            return 123;
        },
        cancelTimeout: () => undefined,
    });

    triggerTimeout();

    await assert.rejects(
        readiness.ready,
        /core printed no TypeScript watch output for 10 seconds.*VENDURE_DEV_WATCH_TIMEOUT_SECONDS/,
    );
});

test('watcher output restarts the readiness timer until the first build succeeds', async () => {
    const timers = [];
    const cancelled = [];
    const readiness = createWatcherReadiness({
        label: 'core',
        onSuccessfulRebuild: () => undefined,
        timeoutMs: 10_000,
        scheduleTimeout: callback => timers.push(callback),
        cancelTimeout: id => cancelled.push(id),
    });

    readiness.handleLine('Starting compilation in watch mode...');
    assert.equal(timers.length, 2);
    assert.deepEqual(cancelled, [undefined, 1]);

    readiness.handleLine('Found 0 errors. Watching for file changes.');
    assert.equal(readiness.isReady, true);
    await readiness.ready;
    // Output after the first build must not arm the timer again.
    readiness.handleLine('File change detected.');
    assert.equal(timers.length, 2);
});

test('reads the watch timeout from the environment and ignores invalid values', () => {
    assert.equal(resolveWatcherReadinessTimeoutMs({}), 120_000);
    assert.equal(resolveWatcherReadinessTimeoutMs({ VENDURE_DEV_WATCH_TIMEOUT_SECONDS: '600' }), 600_000);
    assert.equal(resolveWatcherReadinessTimeoutMs({ VENDURE_DEV_WATCH_TIMEOUT_SECONDS: 'abc' }), 120_000);
    assert.equal(resolveWatcherReadinessTimeoutMs({ VENDURE_DEV_WATCH_TIMEOUT_SECONDS: '0' }), 120_000);
});

test('resolves a package executable from its declared bin metadata', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vendure-package-bin-'));
    try {
        const packageDir = path.join(dir, 'node_modules', 'example-package');
        const entryPath = path.join(packageDir, 'dist', 'index.js');
        mkdirSync(path.dirname(entryPath), { recursive: true });
        writeFileSync(entryPath, '');
        writeFileSync(
            path.join(packageDir, 'package.json'),
            JSON.stringify({
                name: 'example-package',
                main: './dist/index.js',
                bin: { example: './commands/example.js' },
            }),
        );

        assert.equal(
            resolvePackageBin(pathToFileURL(entryPath).href, 'example-package', 'example'),
            path.join(packageDir, 'commands', 'example.js'),
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
