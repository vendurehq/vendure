import fs from 'fs-extra';
import { access, rm } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { compile } from '../utils/compiler.js';
import { debugLogger, noopLogger } from '../utils/logger.js';
import { clearRawTsConfigCache } from '../utils/tsconfig-utils.js';

const tempRoot = join(__dirname, './__temp');

beforeEach(() => {
    clearRawTsConfigCache();
});

describe('detecting plugins using tsconfig path aliases', () => {
    it('should detect plugins using tsconfig path aliases', { timeout: 60_000 }, async () => {
        const tempDir = join(tempRoot, 'path-alias');
        await rm(tempDir, { recursive: true, force: true });

        const result = await compile({
            outputPath: tempDir,
            vendureConfigPath: join(__dirname, 'fixtures-path-alias', 'vendure-config.ts'),
            logger: process.env.LOG ? debugLogger : noopLogger,
            pathAdapter: {
                transformTsConfigPathMappings: ({ phase, patterns }) => {
                    if (phase === 'loading') {
                        return patterns.map(pattern => {
                            return pattern.replace(/\/fixtures-path-alias/, '').replace(/.ts$/, '.js');
                        });
                    } else {
                        return patterns;
                    }
                },
            },
        });

        const plugins = result.pluginInfo.sort((a, b) => a.name.localeCompare(b.name));

        expect(plugins).toHaveLength(3);

        expect(plugins[0].name).toBe('JsAliasedPlugin');
        expect(plugins[0].dashboardEntryPath).toBe('./dashboard/index.tsx');
        expect(plugins[0].sourcePluginPath).toBe(
            join(__dirname, 'fixtures-path-alias', 'js-aliased', 'src', 'js-aliased.plugin.ts'),
        );
        expect(plugins[0].pluginPath).toBe(join(tempDir, 'js-aliased', 'src', 'js-aliased.plugin.js'));

        expect(plugins[1].name).toBe('StarAliasedPlugin');
        expect(plugins[1].dashboardEntryPath).toBe('./dashboard/index.tsx');
        expect(plugins[1].sourcePluginPath).toBe(
            join(__dirname, 'fixtures-path-alias', 'star-aliased', 'src', 'star-aliased.plugin.ts'),
        );
        expect(plugins[1].pluginPath).toBe(join(tempDir, 'star-aliased', 'src', 'star-aliased.plugin.js'));

        expect(plugins[2].name).toBe('TsAliasedPlugin');
        expect(plugins[2].dashboardEntryPath).toBe('./dashboard/index.tsx');
        expect(plugins[2].sourcePluginPath).toBe(
            join(__dirname, 'fixtures-path-alias', 'ts-aliased', 'src', 'ts-aliased.plugin.ts'),
        );
        expect(plugins[2].pluginPath).toBe(join(tempDir, 'ts-aliased', 'src', 'ts-aliased.plugin.js'));
    });
});

describe('compile() invokes PathAdapter for both phases', () => {
    it(
        'should call transformTsConfigPathMappings with both compiling and loading phases',
        { timeout: 60_000 },
        async () => {
            const tempDir = join(tempRoot, 'path-alias-phases');
            await rm(tempDir, { recursive: true, force: true });

            const transform = vi.fn(({ phase, patterns }) => {
                if (phase === 'loading') {
                    return patterns.map((pattern: string) => {
                        return pattern.replace(/\/fixtures-path-alias/, '').replace(/.ts$/, '.js');
                    });
                }
                return patterns;
            });

            await compile({
                outputPath: tempDir,
                vendureConfigPath: join(__dirname, 'fixtures-path-alias', 'vendure-config.ts'),
                logger: process.env.LOG ? debugLogger : noopLogger,
                pathAdapter: { transformTsConfigPathMappings: transform },
            });

            const phases = new Set(transform.mock.calls.map(call => call[0].phase));
            expect(phases).toContain('compiling');
            expect(phases).toContain('loading');
        },
    );
});

describe('concurrent compilation', () => {
    it('should serialize writes to the same output path', { timeout: 60_000 }, async () => {
        const tempDir = join(tempRoot, 'concurrent');
        await rm(tempDir, { recursive: true, force: true });

        const options: Parameters<typeof compile>[0] = {
            outputPath: tempDir,
            vendureConfigPath: join(__dirname, 'fixtures-path-alias', 'vendure-config.ts'),
            logger: process.env.LOG ? debugLogger : noopLogger,
            pathAdapter: {
                transformTsConfigPathMappings: ({ phase, patterns }) => {
                    if (phase === 'loading') {
                        return patterns.map(pattern => {
                            return pattern.replace(/\/fixtures-path-alias/, '').replace(/.ts$/, '.js');
                        });
                    }
                    return patterns;
                },
            },
        };

        const [firstResult, secondResult] = await Promise.all([compile(options), compile(options)]);

        expect(firstResult.pluginInfo).toHaveLength(3);
        expect(secondResult.pluginInfo).toHaveLength(3);
        await expect(access(join(tempDir, 'package.json'))).resolves.toBeUndefined();
    });
});

describe('loading a CommonJS config with the default path mappings', () => {
    let root: string;

    beforeEach(async () => {
        root = await fs.mkdtemp(join(os.tmpdir(), 'vendure-path-alias-'));
    });

    afterEach(async () => {
        await fs.remove(root);
    });

    /**
     * Writes a project, compiles its config from the root of the project, and returns the `value`
     * which the config imports through an alias. tsconfig-paths stays registered in the process, so
     * each test uses its own alias.
     */
    async function loadAliasedValue(
        specifier: string,
        files: Record<string, unknown>,
        logger = process.env.LOG ? debugLogger : noopLogger,
    ) {
        for (const [file, content] of Object.entries(files)) {
            await fs.outputFile(
                join(root, file),
                typeof content === 'string' ? content : JSON.stringify(content),
            );
        }
        const vendureConfigPath = join(root, 'app', 'vendure-config.ts');
        await fs.outputFile(
            vendureConfigPath,
            [
                `import type { VendureConfig } from '@vendure/core';`,
                `import { value } from '${specifier}';`,
                `export const config: VendureConfig = { apiOptions: { port: 3000, hostname: value } } as any;`,
            ].join('\n'),
        );
        const { vendureConfig } = await compile({
            outputPath: join(root, 'out'),
            vendureConfigPath,
            logger,
            pathAdapter: {
                sourceRoot: root,
                getCompiledConfigPath: ({ outputPath, configFileName }) =>
                    join(outputPath, 'app', configFileName),
            },
        });
        return vendureConfig.apiOptions?.hostname;
    }

    const source = `export const value: string = 'loaded';`;
    const tsconfig = (paths: Record<string, string[]>) => ({ compilerOptions: { paths } });

    it.each([
        ['a .ts file', '@target-ts', '@target-ts', ['./lib/a.ts'], 'app/lib/a.ts'],
        ['a .tsx file', '@target-tsx', '@target-tsx', ['./lib/a.tsx'], 'app/lib/a.tsx'],
        ['a .js file', '@target-js', '@target-js', ['./lib/a.js'], 'app/lib/a.ts'],
        ['no extension', '@target-none', '@target-none', ['./lib/a'], 'app/lib/a.ts'],
        ['a directory', '@target-dir', '@target-dir', ['./lib'], 'app/lib/index.ts'],
        ['a wildcard', '@target-star/a', '@target-star/*', ['./lib/*'], 'app/lib/a.ts'],
        ['a wildcard with .ts', '@target-star-ts/a', '@target-star-ts/*', ['./lib/*.ts'], 'app/lib/a.ts'],
        [
            'a wildcard before a file name',
            '@target-star-index/a',
            '@target-star-index/*',
            ['./lib/*/index.ts'],
            'app/lib/a/index.ts',
        ],
        [
            'several files, the second of which exists',
            '@target-several',
            '@target-several',
            ['./missing/a.ts', './lib/a.ts'],
            'app/lib/a.ts',
        ],
    ])('should load a target which names %s', async (_name, specifier, alias, targets, file) => {
        const value = await loadAliasedValue(specifier, {
            'app/tsconfig.json': tsconfig({ [alias]: targets }),
            [file]: source,
        });

        expect(value).toBe('loaded');
    });

    it('should leave a .d.ts target as it is', async () => {
        const debug = vi.spyOn(noopLogger, 'debug');
        const value = await loadAliasedValue(
            '@target-dts',
            {
                'app/tsconfig.json': tsconfig({ '@target-dts': ['./types/a.d.ts', './lib/a.ts'] }),
                'app/types/a.d.ts': 'export declare const value: string;',
                'app/lib/a.ts': source,
            },
            noopLogger,
        );
        const registered = debug.mock.calls.map(([message]) => message).join('\n');
        debug.mockRestore();

        expect(value).toBe('loaded');
        expect(registered).toContain('Registering tsconfig paths');
        expect(registered).toContain('"./types/a.d.ts"');
        expect(registered).not.toContain('a.d.js');
    });

    it('should resolve paths against the baseUrl of an extended tsconfig', async () => {
        const value = await loadAliasedValue('@base-inherited/a', {
            'config/shared.json': { compilerOptions: { baseUrl: '..' } },
            'app/tsconfig.json': {
                extends: '../config/shared.json',
                ...tsconfig({ '@base-inherited/*': ['libs/*'] }),
            },
            'libs/a.ts': source,
        });

        expect(value).toBe('loaded');
    });

    it('should prefer the baseUrl next to the paths to an inherited one', async () => {
        const value = await loadAliasedValue('@base-own/a', {
            'config/shared.json': { compilerOptions: { baseUrl: '..' } },
            'app/tsconfig.json': {
                extends: '../config/shared.json',
                compilerOptions: { baseUrl: './src', paths: { '@base-own/*': ['libs/*'] } },
            },
            'app/src/libs/a.ts': source,
        });

        expect(value).toBe('loaded');
    });

    it.each([
        ['has no baseUrl', '@base-none', { 'config/shared.json': { compilerOptions: { strict: true } } }],
        ['does not exist', '@base-missing', {}],
    ])(
        'should resolve paths against their own tsconfig when the extended one %s',
        async (_name, alias, files) => {
            const value = await loadAliasedValue(alias, {
                ...files,
                'app/tsconfig.json': {
                    extends: '../config/shared.json',
                    ...tsconfig({ [alias]: ['./lib/a'] }),
                },
                'app/lib/a.ts': source,
            });

            expect(value).toBe('loaded');
        },
    );
});
