import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../command-host/__tests__/command-harness.js';
import { getBuildTypeScriptVersion } from '../../shared/project-typescript.js';

import { buildDefinition } from './build.command.js';
import {
    getBuildCleanPathsForTarget,
    type BuildOptions,
    getBuildProcessDefinitions,
    getBuildProcessGroupsForTarget,
    getBuildProcessesForTarget,
    getBuildTsConfigsForTarget,
    getTsConfigOutDir,
    resolveBuildTsConfigs,
    shouldUseProgress,
    shouldUseProgressRenderer,
    validateTsConfig,
} from './build.js';

const originalCwd = process.cwd();

function createTempDir() {
    return mkdtempSync(path.join(tmpdir(), 'vendure-cli-build-'));
}

function writeJsonFile(filePath: string, value: unknown) {
    writeFileSync(filePath, JSON.stringify(value, null, 2));
}

function writePackageBin(projectDir: string, packageName: string, binName: string, script: string) {
    const packageDir = path.join(projectDir, 'node_modules', ...packageName.split('/'));
    mkdirSync(packageDir, { recursive: true });
    writeJsonFile(path.join(packageDir, 'package.json'), {
        name: packageName,
        version: '0.0.0',
        bin: {
            [binName]: `./${binName}.js`,
        },
    });
    writeFileSync(path.join(packageDir, `${binName}.js`), script);
}

afterEach(() => {
    process.chdir(originalCwd);
});

/** Runs `vendure build` through the command host, in the project at `dir`. */
function build(dir: string, input: Record<string, unknown>) {
    return runCommandInHarness(buildDefinition, input, { projectRoot: dir });
}

const DEFAULT_TSCONFIGS = { serverTsconfig: './tsconfig.json', workerTsconfig: './tsconfig.json' };

function definitionsFor(options: BuildOptions = {}) {
    return getBuildProcessDefinitions(options, {
        serverTsconfig: options.tsconfig ?? DEFAULT_TSCONFIGS.serverTsconfig,
        workerTsconfig: options.workerTsconfig ?? options.tsconfig ?? DEFAULT_TSCONFIGS.workerTsconfig,
    });
}

describe('build command', () => {
    describe('vendure build through the command host', () => {
        it('preserves the first failing target exit code when stopping remaining builds', async () => {
            const dir = createTempDir();
            try {
                writeJsonFile(path.join(dir, 'package.json'), {
                    dependencies: {
                        '@vendure/core': '0.0.0',
                    },
                });
                writeFileSync(path.join(dir, 'index.ts'), 'export const value = 1;\n');
                writeJsonFile(path.join(dir, 'tsconfig.server.json'), {
                    compilerOptions: {},
                    include: ['index.ts'],
                });
                writeJsonFile(path.join(dir, 'tsconfig.worker.json'), {
                    compilerOptions: {},
                    include: ['index.ts'],
                });
                writePackageBin(
                    dir,
                    'typescript',
                    'tsc',
                    [
                        "if (process.argv.includes('./tsconfig.server.json')) {",
                        '    setTimeout(() => process.exit(2), 20);',
                        '} else {',
                        "    process.on('SIGTERM', () => process.exit(0));",
                        '    setTimeout(() => process.exit(0), 30000);',
                        '}',
                    ].join('\n'),
                );
                writePackageBin(dir, 'vite', 'vite', 'process.exit(0);\n');

                process.chdir(dir);

                const result = await build(dir, { target: 'all', progress: false });

                expect(result.envelope).toMatchObject({
                    status: 'failed',
                    output: { target: 'all', processExitCode: 2, stopped: false },
                });
                expect(result.exitCode).toBe(1);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        // A stopped run ended as it should, so it exits 0, as `vendure dev` does.
        it('ends with exit code 0 when the run is stopped', async () => {
            const dir = createTempDir();
            try {
                writeJsonFile(path.join(dir, 'package.json'), { dependencies: { '@vendure/core': '0.0.0' } });
                writeFileSync(path.join(dir, 'index.ts'), 'export const value = 1;\n');
                writeJsonFile(path.join(dir, 'tsconfig.json'), {
                    compilerOptions: {},
                    include: ['index.ts'],
                });
                // A watch that runs until it is stopped.
                writePackageBin(dir, 'typescript', 'tsc', 'setInterval(() => undefined, 1000);\n');
                process.chdir(dir);
                const controller = new AbortController();
                setTimeout(() => controller.abort(), 500);

                const result = await runCommandInHarness(
                    buildDefinition,
                    { target: 'server', progress: false },
                    { projectRoot: dir, signal: controller.signal },
                );

                expect(result.envelope).toMatchObject({
                    status: 'ok',
                    output: { target: 'server', stopped: true },
                });
                expect(result.exitCode).toBe(0);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('refuses to watch as a Developer MCP tool, whose call would never return', async () => {
            const dir = createTempDir();
            try {
                writeJsonFile(path.join(dir, 'package.json'), { dependencies: { '@vendure/core': '0.0.0' } });

                const result = await runCommandInHarness(
                    buildDefinition,
                    { watch: true },
                    { projectRoot: dir, mcp: true },
                );

                expect(result.envelope.error).toMatchObject({
                    code: 'build.watch-not-a-tool',
                    fixes: [expect.objectContaining({ path: ['build'], input: { watch: false } })],
                });
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('builds the dashboard before TypeScript outputs can be emitted to the same directory', async () => {
            const dir = createTempDir();
            try {
                writeJsonFile(path.join(dir, 'package.json'), {
                    dependencies: {
                        '@vendure/core': '0.0.0',
                    },
                });
                writeFileSync(path.join(dir, 'index.ts'), 'export const value = 1;\n');
                writeJsonFile(path.join(dir, 'tsconfig.json'), {
                    compilerOptions: {
                        outDir: './dist',
                    },
                    include: ['index.ts'],
                });
                writePackageBin(
                    dir,
                    'typescript',
                    'tsc',
                    [
                        "const fs = require('node:fs');",
                        "const path = require('node:path');",
                        "const outDir = path.join(process.cwd(), 'dist');",
                        'fs.mkdirSync(outDir, { recursive: true });',
                        "fs.writeFileSync(path.join(outDir, 'index.js'), 'server');",
                        'process.exit(0);',
                    ].join('\n'),
                );
                writePackageBin(
                    dir,
                    'vite',
                    'vite',
                    [
                        "const fs = require('node:fs');",
                        "const path = require('node:path');",
                        'setTimeout(() => {',
                        "    const outDir = path.join(process.cwd(), 'dist');",
                        '    fs.rmSync(outDir, { recursive: true, force: true });',
                        '    fs.mkdirSync(outDir, { recursive: true });',
                        "    fs.writeFileSync(path.join(outDir, 'dashboard.html'), 'dashboard');",
                        '    process.exit(0);',
                        '}, 20);',
                    ].join('\n'),
                );

                process.chdir(dir);

                const result = await build(dir, { target: 'all', progress: false });

                expect(result.envelope).toMatchObject({ status: 'ok', output: { processExitCode: 0 } });
                expect(existsSync(path.join(dir, 'dist', 'index.js'))).toBe(true);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    });

    describe('definitionsFor()', () => {
        it('uses tsc by default', () => {
            const definitions = definitionsFor();

            expect(definitions.server.packageName).toBe('typescript');
            expect(definitions.server.binName).toBe('tsc');
            expect(definitions.server.args).toEqual(['-p', './tsconfig.json', '--noEmitOnError']);
            expect(definitions.dashboard.args).toEqual(['build', '--logLevel', 'warn']);
        });

        it('uses watch mode for server, worker and Dashboard builds', () => {
            const definitions = definitionsFor({
                watch: true,
            });

            expect(definitions.server.args).toEqual(['-p', './tsconfig.json', '--noEmitOnError', '--watch']);
            expect(definitions.worker.args).toEqual(['-p', './tsconfig.json', '--noEmitOnError', '--watch']);
            expect(definitions.dashboard.args).toEqual(['build', '--watch', '--logLevel', 'warn']);
            expect(definitions.server.captureOutput).toBe(false);
            expect(definitions.dashboard.captureOutput).toBe(false);
        });

        it('passes emptyOutDir to Vite when cleaning Dashboard builds', () => {
            const definitions = definitionsFor({
                clean: true,
            });

            expect(definitions.dashboard.args).toEqual(['build', '--emptyOutDir', '--logLevel', 'warn']);
        });

        it('uses a custom worker TypeScript config for worker builds', () => {
            const definitions = definitionsFor({
                tsconfig: './tsconfig.server.json',
                workerTsconfig: './tsconfig.worker.json',
            });

            expect(definitions.server.args).toEqual(['-p', './tsconfig.server.json', '--noEmitOnError']);
            expect(definitions.worker.args).toEqual(['-p', './tsconfig.worker.json', '--noEmitOnError']);
        });

        it('passes a custom Vite config to the dashboard build', () => {
            const definitions = definitionsFor({
                viteConfig: './config/vite.dashboard.mts',
            });

            expect(definitions.dashboard.args).toEqual([
                'build',
                '--config',
                './config/vite.dashboard.mts',
                '--logLevel',
                'warn',
            ]);
        });

        it('shows full Vite output in verbose mode', () => {
            const definitions = definitionsFor({
                verbose: true,
            });

            expect(definitions.dashboard.args).toEqual(['build']);
        });
    });

    describe('getBuildProcessesForTarget()', () => {
        it('builds server, worker and dashboard for all without duplicate TypeScript compiles', () => {
            const definitions = definitionsFor();
            const processes = getBuildProcessesForTarget('all', definitions);

            expect(processes).toHaveLength(2);
            expect(processes[0]).toMatchObject({
                target: 'server',
                displayLabel: 'server and worker',
                prefixLabel: 'server/worker',
            });
            expect(processes[1].target).toBe('dashboard');
        });

        it('builds the worker target directly when requested', () => {
            const definitions = definitionsFor();

            expect(getBuildProcessesForTarget('worker', definitions)).toEqual([definitions.worker]);
        });

        it('runs separate server and worker builds for all when their tsconfigs differ', () => {
            const definitions = definitionsFor({
                tsconfig: './tsconfig.server.json',
                workerTsconfig: './tsconfig.worker.json',
            });
            const processes = getBuildProcessesForTarget('all', definitions);

            expect(processes.map(process => process.target)).toEqual(['server', 'worker', 'dashboard']);
            expect(processes[0].args).toEqual(['-p', './tsconfig.server.json', '--noEmitOnError']);
            expect(processes[1].args).toEqual(['-p', './tsconfig.worker.json', '--noEmitOnError']);
        });
    });

    describe('getBuildProcessGroupsForTarget()', () => {
        it('runs dashboard builds before server output can be emitted', () => {
            const definitions = definitionsFor();
            const groups = getBuildProcessGroupsForTarget('all', definitions);

            expect(groups.map(group => group.map(process => process.target))).toEqual([
                ['dashboard'],
                ['server'],
            ]);
        });
    });

    describe('getBuildTsConfigsForTarget()', () => {
        it('uses the server tsconfig for server builds', () => {
            expect(
                getBuildTsConfigsForTarget('server', {
                    serverTsconfig: './tsconfig.server.json',
                    workerTsconfig: './tsconfig.worker.json',
                }),
            ).toEqual(['./tsconfig.server.json']);
        });

        it('uses the worker tsconfig for worker builds', () => {
            expect(
                getBuildTsConfigsForTarget('worker', {
                    serverTsconfig: './tsconfig.server.json',
                    workerTsconfig: './tsconfig.worker.json',
                }),
            ).toEqual(['./tsconfig.worker.json']);
        });

        it('validates both TypeScript configs for all when they differ', () => {
            expect(
                getBuildTsConfigsForTarget('all', {
                    serverTsconfig: './tsconfig.server.json',
                    workerTsconfig: './tsconfig.worker.json',
                }),
            ).toEqual(['./tsconfig.server.json', './tsconfig.worker.json']);
        });

        it('validates the shared TypeScript config only once for all', () => {
            expect(
                getBuildTsConfigsForTarget('all', {
                    serverTsconfig: './tsconfig.server.json',
                    workerTsconfig: './tsconfig.server.json',
                }),
            ).toEqual(['./tsconfig.server.json']);
        });
    });

    describe('getBuildCleanPathsForTarget()', () => {
        it('returns unique TypeScript outDirs for the selected target', () => {
            const dir = createTempDir();
            try {
                writeFileSync(path.join(dir, 'index.ts'), 'export const value = 1;\n');
                writeFileSync(
                    path.join(dir, 'tsconfig.server.json'),
                    JSON.stringify({ compilerOptions: { outDir: './dist/server' } }),
                );
                writeFileSync(
                    path.join(dir, 'tsconfig.worker.json'),
                    JSON.stringify({ compilerOptions: { outDir: './dist/worker' } }),
                );

                expect(
                    getBuildCleanPathsForTarget(dir, 'all', {
                        serverTsconfig: './tsconfig.server.json',
                        workerTsconfig: './tsconfig.worker.json',
                    }).map(cleanPath => path.relative(dir, cleanPath)),
                ).toEqual(['dist/server', 'dist/worker']);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('deduplicates shared TypeScript outDirs', () => {
            const dir = createTempDir();
            try {
                writeFileSync(path.join(dir, 'index.ts'), 'export const value = 1;\n');
                writeFileSync(
                    path.join(dir, 'tsconfig.build.json'),
                    JSON.stringify({ compilerOptions: { outDir: './dist' } }),
                );

                expect(
                    getBuildCleanPathsForTarget(dir, 'all', {
                        serverTsconfig: './tsconfig.build.json',
                        workerTsconfig: './tsconfig.build.json',
                    }).map(cleanPath => path.relative(dir, cleanPath)),
                ).toEqual(['dist']);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    });

    describe('getTsConfigOutDir()', () => {
        it('resolves an outDir from a tsconfig file', () => {
            const dir = createTempDir();
            try {
                writeFileSync(path.join(dir, 'index.ts'), 'export const value = 1;\n');
                writeFileSync(
                    path.join(dir, 'tsconfig.json'),
                    JSON.stringify({ compilerOptions: { outDir: './dist' } }),
                );

                expect(getTsConfigOutDir(dir, './tsconfig.json')).toBe(path.join(dir, 'dist'));
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    });

    describe('resolveBuildTsConfigs()', () => {
        it('prefers server and worker specific configs', () => {
            const dir = createTempDir();
            try {
                writeFileSync(path.join(dir, 'tsconfig.json'), '{}');
                writeFileSync(path.join(dir, 'tsconfig.build.json'), '{}');
                writeFileSync(path.join(dir, 'tsconfig.server.json'), '{}');
                writeFileSync(path.join(dir, 'tsconfig.worker.json'), '{}');

                expect(resolveBuildTsConfigs(dir)).toEqual({
                    serverTsconfig: './tsconfig.server.json',
                    workerTsconfig: './tsconfig.worker.json',
                });
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('falls back to tsconfig.build.json before tsconfig.json', () => {
            const dir = createTempDir();
            try {
                writeFileSync(path.join(dir, 'tsconfig.json'), '{}');
                writeFileSync(path.join(dir, 'tsconfig.build.json'), '{}');

                expect(resolveBuildTsConfigs(dir)).toEqual({
                    serverTsconfig: './tsconfig.build.json',
                    workerTsconfig: './tsconfig.build.json',
                });
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('falls back to tsconfig.json when no build-specific config exists', () => {
            const dir = createTempDir();
            try {
                writeFileSync(path.join(dir, 'tsconfig.json'), '{}');

                expect(resolveBuildTsConfigs(dir)).toEqual({
                    serverTsconfig: './tsconfig.json',
                    workerTsconfig: './tsconfig.json',
                });
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('uses explicit TypeScript config options before discovered configs', () => {
            const dir = createTempDir();
            try {
                writeFileSync(path.join(dir, 'tsconfig.server.json'), '{}');
                writeFileSync(path.join(dir, 'tsconfig.worker.json'), '{}');

                expect(
                    resolveBuildTsConfigs(dir, {
                        tsconfig: './custom-server.json',
                        workerTsconfig: './custom-worker.json',
                    }),
                ).toEqual({
                    serverTsconfig: './custom-server.json',
                    workerTsconfig: './custom-worker.json',
                });
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('uses an explicit server TypeScript config as the worker default', () => {
            const dir = createTempDir();
            try {
                writeFileSync(path.join(dir, 'tsconfig.worker.json'), '{}');

                expect(
                    resolveBuildTsConfigs(dir, {
                        tsconfig: './custom-server.json',
                    }),
                ).toEqual({
                    serverTsconfig: './custom-server.json',
                    workerTsconfig: './custom-server.json',
                });
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    });

    describe('shouldUseProgressRenderer()', () => {
        it('draws the progress of quiet builds', () => {
            const definitions = definitionsFor();

            expect(shouldUseProgressRenderer(getBuildProcessesForTarget('all', definitions))).toBe(true);
            expect(shouldUseProgressRenderer(getBuildProcessesForTarget('server', definitions))).toBe(true);
        });

        it('does not draw over the output of verbose builds', () => {
            const definitions = definitionsFor({ verbose: true });
            const processes = getBuildProcessesForTarget('all', definitions);

            expect(shouldUseProgressRenderer(processes)).toBe(false);
        });
    });

    describe('shouldUseProgress()', () => {
        it('draws progress only for a person at a terminal, unless it is turned off or the build watches', () => {
            expect(shouldUseProgress({}, true)).toBe(true);
            expect(shouldUseProgress({}, false)).toBe(false);
            expect(shouldUseProgress({ progress: false }, true)).toBe(false);
            expect(shouldUseProgress({ watch: true }, true)).toBe(false);
        });
    });

    describe('validateTsConfig()', () => {
        it('accepts a valid tsconfig file with comments', () => {
            const dir = createTempDir();
            try {
                mkdirSync(path.join(dir, 'src'), { recursive: true });
                writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const value = 1;\n');
                writeFileSync(
                    path.join(dir, 'tsconfig.json'),
                    `{
                        // comments are valid in tsconfig files
                        "compilerOptions": {
                            "target": "ES2021",
                            "module": "CommonJS",
                        },
                        "include": ["src/**/*.ts"],
                    }`,
                );

                expect(() => validateTsConfig(dir)).not.toThrow();
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('rejects a missing tsconfig file', () => {
            const dir = createTempDir();
            try {
                expect(() => validateTsConfig(dir, './missing.json')).toThrow(
                    'Could not find TypeScript config file',
                );
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        it('rejects a tsconfig using options removed in TypeScript 7', () => {
            const dir = createTempDir();
            try {
                mkdirSync(path.join(dir, 'src'), { recursive: true });
                writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const value = 1;\n');
                writeFileSync(
                    path.join(dir, 'tsconfig.json'),
                    JSON.stringify({
                        compilerOptions: { module: 'nodenext', baseUrl: './', outDir: './dist' },
                        include: ['src/**/*.ts'],
                    }),
                );

                expect(() => validateTsConfig(dir)).toThrow(/not compatible with TypeScript 7/);
                expect(() => validateTsConfig(dir)).toThrow(/TS5102/);
                expect(() => validateTsConfig(dir)).toThrow(/TS5011/);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });

        describe('depending on the TypeScript version the build compiles with', () => {
            const legacyTsConfig = {
                compilerOptions: {
                    module: 'commonjs',
                    moduleResolution: 'node',
                    baseUrl: './',
                    outDir: './dist',
                },
                include: ['src/**/*.ts'],
            };

            function createLegacyProject(typescriptVersion?: string) {
                const dir = createTempDir();
                mkdirSync(path.join(dir, 'src'), { recursive: true });
                writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const value = 1;\n');
                writeJsonFile(path.join(dir, 'tsconfig.json'), legacyTsConfig);
                writeJsonFile(path.join(dir, 'package.json'), { name: 'legacy-project' });
                if (typescriptVersion) {
                    const packageDir = path.join(dir, 'node_modules', 'typescript');
                    mkdirSync(packageDir, { recursive: true });
                    writeJsonFile(path.join(packageDir, 'package.json'), {
                        name: 'typescript',
                        version: typescriptVersion,
                        bin: { tsc: './bin/tsc' },
                    });
                }
                return dir;
            }

            it.each(['5.4.5', '5.8.2', '6.0.3'])(
                'skips the TypeScript 7 checks when the project compiles with TypeScript %s',
                version => {
                    const dir = createLegacyProject(version);
                    try {
                        expect(getBuildTypeScriptVersion(dir)).toBe(version);
                        expect(() => validateTsConfig(dir)).not.toThrow();
                    } finally {
                        rmSync(dir, { recursive: true, force: true });
                    }
                },
            );

            it('enforces the TypeScript 7 checks when the project compiles with TypeScript 7', () => {
                const dir = createLegacyProject('7.1.1-rc');
                try {
                    expect(() => validateTsConfig(dir)).toThrow(/not compatible with TypeScript 7/);
                } finally {
                    rmSync(dir, { recursive: true, force: true });
                }
            });

            it("enforces the TypeScript 7 checks when the project has no TypeScript, as the build uses the CLI's", () => {
                const dir = createLegacyProject();
                try {
                    // Falls back to @vendure/cli's own TypeScript 7, like the build's tsc resolution
                    expect(getBuildTypeScriptVersion(dir)).toMatch(/^7\./);
                    expect(() => validateTsConfig(dir)).toThrow(/TS5102/);
                } finally {
                    rmSync(dir, { recursive: true, force: true });
                }
            });

            it('still rejects an unreadable tsconfig on TypeScript 5.x', () => {
                const dir = createLegacyProject('5.8.2');
                try {
                    writeFileSync(path.join(dir, 'tsconfig.json'), '{ invalid json');
                    expect(() => validateTsConfig(dir)).toThrow(/TS1005/);
                } finally {
                    rmSync(dir, { recursive: true, force: true });
                }
            });
        });

        it('rejects an invalid tsconfig file', () => {
            const dir = createTempDir();
            try {
                writeFileSync(path.join(dir, 'tsconfig.json'), '{ invalid json');

                expect(() => validateTsConfig(dir)).toThrow(/TS1005/);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    });
});
