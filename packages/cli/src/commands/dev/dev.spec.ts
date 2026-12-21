import { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DevChildMonitor } from './dev-runner.js';
import {
    discoverDashboardExtensionDirectories,
    getDevProcessDefinitions,
    getRegisterHookPath,
    ManagedDevProcess,
    normalizeDevTarget,
    resolveReloadIgnoredPaths,
    resolveVendureProjectDirectory,
    shouldRestartOnFileChange,
    startSupervisedDevProcess,
    waitForDevProcesses,
} from './dev.js';

function createTempDir() {
    return mkdtempSync(path.join(tmpdir(), 'vendure-cli-dev-'));
}

function writePackageJson(dir: string, packageJson: Record<string, any>) {
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify(packageJson, null, 2));
}

// Stands in for a spawned child process, so that a test can decide exactly how and when it exits.
class FakeChildProcess extends EventEmitter {
    exitCode: number | null = null;
    signalCode: NodeJS.Signals | null = null;

    kill(signal: NodeJS.Signals): boolean {
        this.close(null, signal);
        return true;
    }

    close(code: number | null, signal: NodeJS.Signals | null) {
        this.exitCode = code;
        this.signalCode = signal;
        this.emit('close', code, signal);
    }
}

/** Swallows the status lines a supervised process writes. */
const silentIo = {
    write: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
};

describe('dev command', () => {
    describe('getDevProcessDefinitions()', () => {
        it('runs the server and worker with the @vendure/cli/register hook', () => {
            const registerHookPath = getRegisterHookPath();

            expect(registerHookPath.endsWith(path.join('cli', 'dist', 'register.js'))).toBe(true);
            // Requires the CLI to be built, as the hook must be plain JavaScript
            expect(existsSync(registerHookPath)).toBe(true);
        });

        it('uses default entrypoints', () => {
            const definitions = getDevProcessDefinitions();

            expect(definitions.server.nodeArgs).toEqual(['--require', getRegisterHookPath()]);
            expect(definitions.server.args).toEqual(['./src/index.ts']);
            expect(definitions.server.reloadOnChange).toBe(true);
            expect(definitions.worker.nodeArgs).toEqual(['--require', getRegisterHookPath()]);
            expect(definitions.worker.args).toEqual(['./src/index-worker.ts']);
            expect(definitions.worker.reloadOnChange).toBe(true);
            expect(definitions.dashboard.args).toEqual(['--clearScreen', 'false']);
            expect(definitions.dashboard.reloadOnChange).toBe(false);
        });

        it('uses custom entrypoints', () => {
            const definitions = getDevProcessDefinitions({
                serverEntry: './server.ts',
                workerEntry: './worker.ts',
                viteConfig: './config/vite.dashboard.mts',
            });

            expect(definitions.server.args).toEqual(['./server.ts']);
            expect(definitions.worker.args).toEqual(['./worker.ts']);
            expect(definitions.dashboard.args).toEqual([
                '--clearScreen',
                'false',
                '--config',
                './config/vite.dashboard.mts',
            ]);
        });

        it('adds inspector flags to a single dev target', () => {
            const definitions = getDevProcessDefinitions(
                {
                    inspect: '127.0.0.1:9230',
                },
                'server',
            );

            expect(definitions.server.nodeArgs).toEqual([
                '--inspect=127.0.0.1:9230',
                '--require',
                getRegisterHookPath(),
            ]);
            expect(definitions.worker.nodeArgs).toEqual([
                '--inspect=127.0.0.1:9230',
                '--require',
                getRegisterHookPath(),
            ]);
        });

        it('assigns adjacent inspector ports for dev all', () => {
            const definitions = getDevProcessDefinitions(
                {
                    inspect: true,
                },
                'all',
            );

            expect(definitions.server.nodeArgs).toEqual([
                '--inspect=9229',
                '--require',
                getRegisterHookPath(),
            ]);
            expect(definitions.worker.nodeArgs).toEqual([
                '--inspect=9230',
                '--require',
                getRegisterHookPath(),
            ]);
        });

        it('increments a custom inspector port for the worker in dev all', () => {
            const definitions = getDevProcessDefinitions(
                {
                    inspectBrk: '127.0.0.1:9330',
                },
                'all',
            );

            expect(definitions.server.nodeArgs).toEqual([
                '--inspect-brk=127.0.0.1:9330',
                '--require',
                getRegisterHookPath(),
            ]);
            expect(definitions.worker.nodeArgs).toEqual([
                '--inspect-brk=127.0.0.1:9331',
                '--require',
                getRegisterHookPath(),
            ]);
        });

        it('rejects inspect for the dashboard target', () => {
            expect(() =>
                getDevProcessDefinitions(
                    {
                        inspect: true,
                    },
                    'dashboard',
                ),
            ).toThrow('--inspect can only be used');
        });
    });

    describe('normalizeDevTarget()', () => {
        it('defaults to all', () => {
            expect(normalizeDevTarget()).toBe('all');
        });

        it('accepts known targets', () => {
            expect(normalizeDevTarget('all')).toBe('all');
            expect(normalizeDevTarget('server')).toBe('server');
            expect(normalizeDevTarget('worker')).toBe('worker');
            expect(normalizeDevTarget('dashboard')).toBe('dashboard');
        });

        it('rejects unknown targets', () => {
            expect(() => normalizeDevTarget('api')).toThrow('Unknown dev target');
        });
    });

    describe('resolveVendureProjectDirectory()', () => {
        // A workspace server can be outside the conventional package directories.
        it('finds the server workspace from the root', () => {
            const dir = createTempDir();
            const serverDir = path.join(dir, 'server');
            try {
                mkdirSync(serverDir);
                writePackageJson(dir, { workspaces: ['server'] });
                writePackageJson(serverDir, { dependencies: { '@vendure/core': '3.6.0' } });
                expect(resolveVendureProjectDirectory(dir)).toBe(serverDir);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('uses --project before root discovery and ambiguous workspace members', () => {
            const dir = createTempDir();
            try {
                for (const name of ['server', 'other']) {
                    mkdirSync(path.join(dir, name));
                    writePackageJson(path.join(dir, name), { dependencies: { '@vendure/core': '3.6.0' } });
                }
                writePackageJson(dir, { workspaces: ['server', 'other'] });
                expect(resolveVendureProjectDirectory(dir, 'server')).toBe(path.join(dir, 'server'));
                expect(() => resolveVendureProjectDirectory(dir)).toThrow(
                    `Multiple Vendure projects found in "${dir}": other, server. Use --project <dir> to select one.`,
                );
                writePackageJson(dir, { dependencies: { '@vendure/core': '3.6.0' } });
                expect(resolveVendureProjectDirectory(dir, 'server')).toBe(path.join(dir, 'server'));
                expect(resolveVendureProjectDirectory(dir, path.join(dir, 'other'))).toBe(
                    path.join(dir, 'other'),
                );
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('rejects invalid --project paths without falling back', () => {
            const dir = createTempDir();
            try {
                writePackageJson(dir, { dependencies: { '@vendure/core': '3.6.0' } });
                mkdirSync(path.join(dir, 'empty'));
                writePackageJson(path.join(dir, 'empty'), {});
                for (const name of ['missing', 'empty', 'package.json']) {
                    expect(() => resolveVendureProjectDirectory(dir, name)).toThrow(
                        `Invalid --project directory "${path.join(dir, name)}"`,
                    );
                }
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('names the searched directory and --project when no project exists', () => {
            const dir = createTempDir();
            try {
                writePackageJson(dir, { workspaces: ['missing'] });
                expect(() => resolveVendureProjectDirectory(dir)).toThrow(
                    `No Vendure project found in "${dir}". Use --project <dir> to select a project directory.`,
                );
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('returns the current directory for a Vendure package', () => {
            const dir = createTempDir();
            try {
                writePackageJson(dir, {
                    dependencies: {
                        '@vendure/core': '3.6.0',
                    },
                });

                expect(resolveVendureProjectDirectory(dir)).toBe(dir);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('finds a Vendure package in a monorepo root', () => {
            const dir = createTempDir();
            const serverDir = path.join(dir, 'apps', 'server');
            try {
                mkdirSync(serverDir, { recursive: true });
                writePackageJson(dir, {
                    private: true,
                    workspaces: ['apps/*'],
                });
                writePackageJson(serverDir, {
                    dependencies: {
                        '@vendure/core': '3.6.0',
                    },
                });

                expect(resolveVendureProjectDirectory(dir)).toBe(serverDir);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('finds a Vendure package in a monorepo root when @vendure/core is a devDependency', () => {
            const dir = createTempDir();
            const serverDir = path.join(dir, 'apps', 'server');
            try {
                mkdirSync(serverDir, { recursive: true });
                writePackageJson(dir, {
                    private: true,
                    workspaces: ['apps/*'],
                });
                writePackageJson(serverDir, {
                    devDependencies: {
                        '@vendure/core': '3.6.0',
                    },
                });

                expect(resolveVendureProjectDirectory(dir)).toBe(serverDir);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    });

    describe('reload file filtering', () => {
        it('does not restart server or worker processes for Dashboard extension files declared in plugin metadata', () => {
            const projectDir = path.resolve('/project');
            const dashboardDir = path.join(projectDir, 'src', 'plugins', 'reviews', 'dashboard');

            expect(
                shouldRestartOnFileChange(path.join(dashboardDir, 'index.tsx'), projectDir, {
                    dashboardExtensionDirectories: [dashboardDir],
                }),
            ).toBe(false);
            expect(
                shouldRestartOnFileChange(path.join(dashboardDir, 'components', 'rating.ts'), projectDir, {
                    dashboardExtensionDirectories: [dashboardDir],
                }),
            ).toBe(false);
        });

        it('does not restart server or worker processes for discovered Dashboard extension directories', () => {
            const projectDir = path.resolve('/project');
            const dashboardDir = path.join(projectDir, 'src', 'plugins', 'reviews', 'ui');

            expect(
                shouldRestartOnFileChange(path.join(dashboardDir, 'components', 'rating.ts'), projectDir, {
                    dashboardExtensionDirectories: [dashboardDir],
                }),
            ).toBe(false);
        });

        it('restarts server or worker processes for backend source files', () => {
            const projectDir = path.resolve('/project');

            expect(
                shouldRestartOnFileChange(
                    path.join(projectDir, 'src', 'plugins', 'reviews', 'reviews.plugin.ts'),
                    projectDir,
                ),
            ).toBe(true);
        });

        it('does not restart server or worker processes for generated type declaration files', () => {
            const projectDir = path.resolve('/project');

            expect(
                shouldRestartOnFileChange(
                    path.join(projectDir, 'src', 'graphql', 'graphql-env.d.ts'),
                    projectDir,
                ),
            ).toBe(false);
            expect(
                shouldRestartOnFileChange(path.join(projectDir, 'src', 'types', 'schema.d.cts'), projectDir),
            ).toBe(false);
            expect(
                shouldRestartOnFileChange(path.join(projectDir, 'src', 'types', 'schema.d.mts'), projectDir),
            ).toBe(false);
        });

        it('does not restart server or worker processes for Vite config changes', () => {
            const projectDir = path.resolve('/project');

            expect(shouldRestartOnFileChange(path.join(projectDir, 'vite.config.mts'), projectDir)).toBe(
                false,
            );
        });

        it('does not restart server or worker processes for paths a caller declares as generated', () => {
            const projectDir = path.resolve('/project');
            const generatedDir = path.join(projectDir, 'src', 'gql');

            expect(
                shouldRestartOnFileChange(path.join(generatedDir, 'graphql.ts'), projectDir, {
                    reloadIgnoredPaths: [generatedDir],
                }),
            ).toBe(false);
            expect(
                shouldRestartOnFileChange(path.join(projectDir, 'src', 'vendure-config.ts'), projectDir, {
                    reloadIgnoredPaths: [generatedDir],
                }),
            ).toBe(true);
        });

        it('does not restart server or worker processes for the state file and logs of the run', () => {
            const projectDir = '/workspace/project';

            expect(shouldRestartOnFileChange(`${projectDir}/.vendure/devserver.json`, projectDir)).toBe(
                false,
            );
            expect(shouldRestartOnFileChange(`${projectDir}/.vendure/logs/dev.jsonl`, projectDir)).toBe(
                false,
            );
            expect(shouldRestartOnFileChange(`${projectDir}/.vendure/plugin.ts`, projectDir)).toBe(false);
        });

        it('treats the gqlOutputPath of the Dashboard Vite config as generated', () => {
            const projectDir = createTempDir();
            try {
                writeFileSync(
                    path.join(projectDir, 'vite.config.mts'),
                    `import { vendureDashboardPlugin } from '@vendure/dashboard/vite';
export default { plugins: [vendureDashboardPlugin({ gqlOutputPath: './src/gql' })] };`,
                );

                expect(resolveReloadIgnoredPaths(projectDir)).toEqual([path.join(projectDir, 'src', 'gql')]);
                expect(
                    resolveReloadIgnoredPaths(projectDir, { reloadIgnoredPaths: ['src/generated'] }),
                ).toEqual([path.join(projectDir, 'src', 'generated'), path.join(projectDir, 'src', 'gql')]);
            } finally {
                rmSync(projectDir, { recursive: true, force: true });
            }
        });

        it('reads gqlOutputPath from the Vite config passed with --vite-config', () => {
            const projectDir = createTempDir();
            try {
                mkdirSync(path.join(projectDir, 'config'));
                writeFileSync(
                    path.join(projectDir, 'config', 'dashboard.mts'),
                    `export default { plugins: [dashboard({ gqlOutputPath: 'src/dashboard-gql' })] };`,
                );

                expect(
                    resolveReloadIgnoredPaths(projectDir, { viteConfig: './config/dashboard.mts' }),
                ).toEqual([path.join(projectDir, 'src', 'dashboard-gql')]);
                expect(resolveReloadIgnoredPaths(projectDir)).toEqual([]);
            } finally {
                rmSync(projectDir, { recursive: true, force: true });
            }
        });

        it('restarts server or worker processes for TypeScript source files and env changes only', () => {
            const projectDir = path.resolve('/project');

            expect(
                shouldRestartOnFileChange(path.join(projectDir, 'src', 'vendure-config.js'), projectDir),
            ).toBe(false);
            expect(shouldRestartOnFileChange(path.join(projectDir, '.env'), projectDir)).toBe(true);
            expect(shouldRestartOnFileChange(path.join(projectDir, '.env.local'), projectDir)).toBe(true);
            expect(shouldRestartOnFileChange(path.join(projectDir, 'package.json'), projectDir)).toBe(false);
        });

        it('discovers Dashboard extension directories from plugin metadata', () => {
            const dir = createTempDir();
            const pluginDir = path.join(dir, 'src', 'plugins', 'reviews');
            try {
                mkdirSync(pluginDir, { recursive: true });
                writeFileSync(
                    path.join(pluginDir, 'reviews.plugin.ts'),
                    `
                    import { VendurePlugin } from '@vendure/core';

                    @VendurePlugin({
                        dashboard: { location: './ui/index.tsx' },
                    })
                    export class ReviewsPlugin {}
                `,
                );

                expect(discoverDashboardExtensionDirectories(dir)).toEqual([path.join(pluginDir, 'ui')]);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('discovers conventional Dashboard extension directories from plugin metadata', () => {
            const dir = createTempDir();
            const pluginDir = path.join(dir, 'src', 'plugins', 'reviews');
            try {
                mkdirSync(pluginDir, { recursive: true });
                writeFileSync(
                    path.join(pluginDir, 'reviews.plugin.ts'),
                    `
                    import { VendurePlugin } from '@vendure/core';

                    @VendurePlugin({
                        dashboard: './dashboard/index.tsx',
                    })
                    export class ReviewsPlugin {}
                `,
                );

                expect(discoverDashboardExtensionDirectories(dir)).toEqual([
                    path.join(pluginDir, 'dashboard'),
                ]);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    });

    describe('startSupervisedDevProcess()', () => {
        const startedProcesses: ManagedDevProcess[] = [];
        const temporaryDirectories: string[] = [];

        afterEach(() => {
            for (const startedProcess of startedProcesses) {
                startedProcess.stop('SIGTERM');
            }
            startedProcesses.length = 0;
            for (const directory of temporaryDirectories) {
                rmSync(directory, { recursive: true, force: true });
            }
            temporaryDirectories.length = 0;
        });

        function startSupervisor(
            options: {
                childClass?: typeof FakeChildProcess;
                monitor?: DevChildMonitor;
                reloadIgnoredPaths?: (projectDir: string) => string[];
            } = {},
        ) {
            const projectDir = createTempDir();
            temporaryDirectories.push(projectDir);
            mkdirSync(path.join(projectDir, 'src', 'gql'), { recursive: true });
            const children: FakeChildProcess[] = [];
            const ChildClass = options.childClass ?? FakeChildProcess;
            const spawnChild = vi.fn(() => {
                const child = new ChildClass();
                children.push(child);
                return child as unknown as ChildProcess;
            });
            const supervised = startSupervisedDevProcess(
                projectDir,
                getDevProcessDefinitions().server,
                // The server runs the entry file directly with the @vendure/cli/register hook
                undefined,
                {
                    prefixOutput: false,
                    reloadIgnoredPaths: options.reloadIgnoredPaths?.(projectDir) ?? [],
                    spawnChild,
                    monitor: options.monitor ?? createMonitor(),
                    io: silentIo,
                },
            );
            startedProcesses.push(supervised);
            return { children, projectDir, spawnChild, supervised };
        }

        function createMonitor() {
            return {
                onChangeDetected: vi.fn(),
                onSpawn: vi.fn(),
                onOutput: vi.fn(),
                onRecoverableExit: vi.fn(() => 'The server exited with code 1'),
                hasStartupError: vi.fn(() => false),
            };
        }

        // Saves a file until the supervisor reacts. See the comment in the respawn test below.
        async function saveUntil(filePath: string, reacted: () => void) {
            await vi.waitFor(
                () => {
                    writeFileSync(filePath, `export const revision = ${Date.now()};`);
                    reacted();
                },
                { timeout: 15000, interval: 300 },
            );
        }

        it('does not restart again for the generated file that codegen writes after an edit', async () => {
            const { children, projectDir, spawnChild, supervised } = startSupervisor({
                reloadIgnoredPaths: dir => [path.join(dir, 'src', 'gql')],
            });
            const promise = waitForDevProcesses([supervised]);

            await saveUntil(path.join(projectDir, 'src', 'plugin.ts'), () =>
                expect(spawnChild.mock.calls.length).toBeGreaterThanOrEqual(2),
            );
            // The last save of the loop above may still restart the server once more, so let the
            // restarts settle before counting.
            await new Promise(resolve => setTimeout(resolve, 400));
            const spawnsAfterEdit = spawnChild.mock.calls.length;
            writeFileSync(
                path.join(projectDir, 'src', 'gql', 'graphql.ts'),
                'export const generated = true;',
            );
            await new Promise(resolve => setTimeout(resolve, 600));

            expect(spawnChild).toHaveBeenCalledTimes(spawnsAfterEdit);
            expect(children[children.length - 1].exitCode).toBeNull();
            process.emit('SIGINT');
            await expect(promise).resolves.toBe(130);
        }, 20000);

        it('folds a change that arrives while the child shuts down into the restart under way', async () => {
            // A child that takes its time to exit after SIGTERM, as a server closing connections does.
            class SlowChildProcess extends FakeChildProcess {
                kills: NodeJS.Signals[] = [];
                kill(signal: NodeJS.Signals): boolean {
                    this.kills.push(signal);
                    if (signal === 'SIGINT' || signal === 'SIGKILL') {
                        this.close(null, signal);
                    }
                    return true;
                }
            }
            const monitor = createMonitor();
            const { children, projectDir, spawnChild, supervised } = startSupervisor({
                childClass: SlowChildProcess,
                monitor,
            });
            const promise = waitForDevProcesses([supervised]);
            const first = children[0] as SlowChildProcess;
            const configPath = path.join(projectDir, 'src', 'vendure-config.ts');

            await saveUntil(configPath, () => expect(first.kills).toEqual(['SIGTERM']));
            // The restart was reported when the change was seen, while the old child still runs.
            expect(monitor.onChangeDetected).toHaveBeenCalled();
            expect(monitor.onSpawn).not.toHaveBeenCalledWith(true);
            writeFileSync(configPath, 'export const second = true;');
            await new Promise(resolve => setTimeout(resolve, 400));

            expect(first.kills).toEqual(['SIGTERM']);
            first.close(null, 'SIGTERM');
            expect(spawnChild).toHaveBeenCalledTimes(2);

            process.emit('SIGINT');
            await expect(promise).resolves.toBe(130);
        }, 20000);

        it('keeps the run going when a child that reported a startup error exits with code 0', async () => {
            const monitor = createMonitor();
            monitor.hasStartupError.mockReturnValue(true);
            const { children, supervised } = startSupervisor({ monitor });
            const promise = waitForDevProcesses([supervised]);

            children[0].close(0, null);

            expect(supervised.hasClosed).toBe(false);
            expect(monitor.onRecoverableExit).toHaveBeenCalledWith(1);
            process.emit('SIGINT');
            await expect(promise).resolves.toBe(130);
        });

        it('tells the monitor about each spawn and each crash it can recover from', async () => {
            const monitor = createMonitor();
            const { children, projectDir, supervised } = startSupervisor({ monitor });
            const promise = waitForDevProcesses([supervised]);

            expect(monitor.onSpawn).toHaveBeenCalledWith(false);
            children[0].close(1, null);
            expect(monitor.onRecoverableExit).toHaveBeenCalledWith(1);

            await saveUntil(path.join(projectDir, 'src', 'index.ts'), () =>
                expect(monitor.onSpawn).toHaveBeenLastCalledWith(true),
            );
            expect(monitor.onChangeDetected.mock.invocationCallOrder[0]).toBeLessThan(
                monitor.onSpawn.mock.invocationCallOrder[1],
            );

            process.emit('SIGINT');
            await expect(promise).resolves.toBe(130);
            expect(monitor.onRecoverableExit).toHaveBeenCalledTimes(1);
        }, 20000);

        it('leaves the other dev processes running when a supervised child crashes', async () => {
            const { children, supervised } = startSupervisor();
            const stopDashboard = vi.fn();
            const dashboard = new ManagedDevProcess(stopDashboard);
            const promise = waitForDevProcesses([supervised, dashboard]);

            children[0].close(1, null);

            expect(supervised.hasClosed).toBe(false);
            expect(stopDashboard).not.toHaveBeenCalled();

            process.emit('SIGINT');
            dashboard.emitClose(null, 'SIGINT');
            await expect(promise).resolves.toBe(130);
        });

        it('respawns a crashed supervised child on the next relevant file change', async () => {
            const { children, projectDir, spawnChild, supervised } = startSupervisor();
            const promise = waitForDevProcesses([supervised]);
            const configPath = path.join(projectDir, 'src', 'vendure-config.ts');

            children[0].close(1, null);
            expect(spawnChild).toHaveBeenCalledTimes(1);

            // The save is repeated because chokidar reports nothing for a file that appeared
            // before it finished its initial scan of the directory. A single save that loses that
            // race is invisible for the rest of the run, however long the test then waits. The
            // interval is longer than `reloadDebounceMs` so that a save which did land has time to
            // restart the process before the next one arrives.
            await vi.waitFor(
                () => {
                    writeFileSync(configPath, `export const config = { revision: ${Date.now()} };`);
                    expect(spawnChild.mock.calls.length).toBeGreaterThanOrEqual(2);
                },
                { timeout: 15000, interval: 300 },
            );
            expect(supervised.hasClosed).toBe(false);

            process.emit('SIGINT');
            await expect(promise).resolves.toBe(130);
        }, 20000);

        it('reports the crash exit code when something else ends the run', async () => {
            const { children, supervised } = startSupervisor();
            const dashboard = new ManagedDevProcess(vi.fn());
            const promise = waitForDevProcesses([supervised, dashboard]);

            children[0].close(1, null);
            // The Dashboard then exits cleanly on its own, which ends the run while the server is
            // still crashed. The run must not resolve 0.
            dashboard.emitClose(0, null);

            await expect(promise).resolves.toBe(1);
        });

        it('ends the whole run when a supervised child is killed by a signal', async () => {
            const { children, supervised } = startSupervisor();
            const stopDashboard = vi.fn();
            const dashboard = new ManagedDevProcess(stopDashboard);
            const promise = waitForDevProcesses([supervised, dashboard]);

            children[0].close(null, 'SIGKILL');

            expect(supervised.hasClosed).toBe(true);
            expect(stopDashboard).toHaveBeenCalledWith('SIGTERM');

            dashboard.emitClose(null, 'SIGTERM');
            await expect(promise).resolves.toBe(1);
        });

        it('ends the whole run when a child closes with neither an exit code nor a signal', async () => {
            const { children, supervised } = startSupervisor();
            const promise = waitForDevProcesses([supervised]);

            children[0].close(null, null);

            expect(supervised.hasClosed).toBe(true);
            await expect(promise).resolves.toBe(1);
        });
    });

    describe('waitForDevProcesses()', () => {
        it('resolves SIGINT shutdowns with the canonical signal exit code', async () => {
            const stopFirst = vi.fn();
            const stopSecond = vi.fn();
            const onShutdownSignal = vi.fn();
            const firstChild = new ManagedDevProcess(stopFirst);
            const secondChild = new ManagedDevProcess(stopSecond);
            const sigintListenerCount = process.listenerCount('SIGINT');
            const sigtermListenerCount = process.listenerCount('SIGTERM');
            const promise = waitForDevProcesses([firstChild, secondChild], { onShutdownSignal });

            process.emit('SIGINT');

            expect(stopFirst).toHaveBeenCalledWith('SIGINT');
            expect(stopSecond).toHaveBeenCalledWith('SIGINT');
            expect(onShutdownSignal).toHaveBeenCalledOnce();
            expect(onShutdownSignal).toHaveBeenCalledWith('SIGINT');
            firstChild.emitClose(null, 'SIGINT');
            secondChild.emitClose(0, null);
            await expect(promise).resolves.toBe(130);
            expect(process.listenerCount('SIGINT')).toBe(sigintListenerCount);
            expect(process.listenerCount('SIGTERM')).toBe(sigtermListenerCount);
        });

        it('resolves SIGTERM shutdowns with the canonical signal exit code', async () => {
            const firstChild = new ManagedDevProcess(vi.fn());
            const secondChild = new ManagedDevProcess(vi.fn());
            const promise = waitForDevProcesses([firstChild, secondChild]);

            process.emit('SIGTERM');

            firstChild.emitClose(0, null);
            secondChild.emitClose(null, 'SIGTERM');
            await expect(promise).resolves.toBe(143);
        });

        it('stops the processes with SIGINT when the signal aborts, and leaves process signals alone', async () => {
            const stop = vi.fn();
            const child = new ManagedDevProcess(stop);
            const controller = new AbortController();
            const sigintListenerCount = process.listenerCount('SIGINT');
            const sigtermListenerCount = process.listenerCount('SIGTERM');
            const onShutdownSignal = vi.fn();
            const promise = waitForDevProcesses([child], { signal: controller.signal, onShutdownSignal });

            // The caller owns SIGINT and SIGTERM, so the run adds no handler of its own.
            expect(process.listenerCount('SIGINT')).toBe(sigintListenerCount);
            expect(process.listenerCount('SIGTERM')).toBe(sigtermListenerCount);

            controller.abort();
            expect(stop).toHaveBeenCalledWith('SIGINT');
            expect(onShutdownSignal).toHaveBeenCalledWith('SIGINT');
            child.emitClose(null, 'SIGINT');
            await expect(promise).resolves.toBe(130);
        });

        it('stops at once when the signal has already aborted', async () => {
            const stop = vi.fn();
            const child = new ManagedDevProcess(stop);
            const controller = new AbortController();
            controller.abort();
            const promise = waitForDevProcesses([child], { signal: controller.signal });

            expect(stop).toHaveBeenCalledWith('SIGINT');
            child.emitClose(0, null);
            await expect(promise).resolves.toBe(130);
        });

        it('stops listening to the signal once the processes have ended', async () => {
            const child = new ManagedDevProcess(vi.fn());
            const controller = new AbortController();
            const removeEventListener = vi.spyOn(controller.signal, 'removeEventListener');
            const promise = waitForDevProcesses([child], { signal: controller.signal });

            child.emitClose(0, null);
            await expect(promise).resolves.toBe(0);
            expect(removeEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
        });
    });
});
