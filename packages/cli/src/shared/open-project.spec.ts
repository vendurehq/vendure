import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openConfigProject, openProject } from './open-project.js';
import { VendureConfigRef } from './vendure-config-ref.js';

const IMPORT = `import { VendureConfig } from '@vendure/core';\n`;
const CONFIG = `${IMPORT}export const config: VendureConfig = { plugins: [] };\n`;
const TSCONFIG = {
    compilerOptions: { module: 'commonjs', target: 'es2022', strict: true, skipLibCheck: true, types: [] },
    include: ['src'],
};

interface TestCase {
    name: string;
    files: Record<string, string | object>;
    /** Symbolic links, from the path of the link to its target. */
    links?: Record<string, string>;
    /** The `--config` option. */
    configFile?: string;
    /** The working directory, from the root of the files. */
    cwd?: string;
    /** The file and the variable that is found, or the message of the error. */
    expected: string | RegExp;
    /** Whether the config is found without the types of the dependencies. */
    quick: boolean;
}

const only = (source: string) => ({ 'src/vendure-config.ts': source });
const FOUND = 'src/vendure-config.ts config';
const NOT_FOUND = /Could not find the VendureConfig declaration/;
const MULTIPLE = /Multiple Vendure config files found/;

const testCases: TestCase[] = [
    // Declarations
    { name: 'an annotated variable', files: only(CONFIG), expected: FOUND, quick: true },
    {
        name: 'a type-only import',
        files: only(CONFIG.replace('import {', 'import type {')),
        expected: FOUND,
        quick: true,
    },
    {
        name: 'other variables before the config',
        files: only(`import path, { join } from 'node:path';
            import { fileURLToPath } from 'node:url';
            ${IMPORT}
            const isDev = process.env.APP_ENV === 'dev';
            const port = +(process.env.PORT ?? 3000);
            const host = process.env.HOST || (isDev ? 'localhost' : \`0.0.0.0\`);
            const file = fileURLToPath('file:///a.ts');
            const dir = path.join(path.dirname(file), join('a', 'b'));
            const retries = parseInt(process.env.RETRIES ?? '3', 10) + Number('1');
            const extra = JSON.parse(process.env.EXTRA ?? '{}');
            const origins: string[] = [];
            const connection = { synchronize: false } satisfies Partial<VendureConfig>;
            export const config: VendureConfig = { plugins: [] };`),
        expected: FOUND,
        quick: true,
    },
    {
        name: 'a config that is not a literal',
        files: only(
            `import { mergeConfig, VendureConfig, defaults } from '@vendure/core';
            export const config: VendureConfig = mergeConfig(defaults, {});`,
        ),
        expected: FOUND,
        quick: true,
    },
    {
        name: 'mergeConfig() with no annotation',
        files: only(
            `import { mergeConfig, VendureConfig, defaults } from '@vendure/core';
            export const config = mergeConfig(defaults as VendureConfig, {});`,
        ),
        expected: FOUND,
        quick: false,
    },
    {
        name: 'a variable before the config that only the types tell apart',
        files: only(
            `import { defaults, VendureConfig } from '@vendure/core';
            export const base = defaults;
            export const config: VendureConfig = { plugins: [] };`,
        ),
        expected: 'src/vendure-config.ts base',
        quick: false,
    },
    {
        name: 'mergeConfig() of a config in another file, with the type in scope',
        files: {
            'src/base.ts': CONFIG,
            'src/vendure-config.ts': `import { mergeConfig, VendureConfig } from '@vendure/core';
                import { config as base } from './base';
                export const config = mergeConfig(base, {});
                export type Config = VendureConfig;`,
        },
        expected: MULTIPLE,
        quick: false,
    },
    {
        name: 'mergeConfig() of a config in another file, without the type in scope',
        files: {
            'src/base.ts': CONFIG,
            'src/dev-config.ts': `import { mergeConfig } from '@vendure/core';
                import { config as base } from './base';
                export const devConfig = mergeConfig(base, {});`,
        },
        expected: 'src/base.ts config',
        quick: true,
    },
    {
        name: 'a type assertion',
        files: only(`${IMPORT}export const config = {} as VendureConfig;`),
        expected: FOUND,
        quick: false,
    },
    {
        name: 'satisfies',
        files: only(`${IMPORT}export const config = { plugins: [] } satisfies VendureConfig;`),
        expected: NOT_FOUND,
        quick: false,
    },
    {
        name: 'no type',
        files: only(`export const config = { plugins: [] };`),
        expected: NOT_FOUND,
        quick: false,
    },
    {
        name: 'a config in a function',
        files: only(`${IMPORT}export function get() { const config: VendureConfig = {}; return config; }`),
        expected: NOT_FOUND,
        quick: false,
    },
    {
        name: 'a union with undefined',
        files: only(`${IMPORT}export let config: VendureConfig | undefined;`),
        expected: NOT_FOUND,
        quick: false,
    },
    {
        name: 'a union with undefined, not strict',
        files: {
            'tsconfig.json': { ...TSCONFIG, compilerOptions: { ...TSCONFIG.compilerOptions, strict: false } },
            ...only(`${IMPORT}export let config: VendureConfig | undefined;`),
        },
        expected: FOUND,
        quick: false,
    },

    // The name of the type
    {
        name: 'a renamed import',
        files: only(
            `import { VendureConfig as Config } from '@vendure/core';\nexport const config: Config = {};`,
        ),
        expected: NOT_FOUND,
        quick: false,
    },
    {
        name: 'the type imported under two names',
        files: only(
            `import { VendureConfig as Config, VendureConfig } from '@vendure/core';
            export const config: VendureConfig = {}; export const c: Config = {};`,
        ),
        expected: NOT_FOUND,
        quick: false,
    },
    {
        name: 'a namespace import',
        files: only(`import * as core from '@vendure/core';\nexport const config: core.VendureConfig = {};`),
        expected: NOT_FOUND,
        quick: false,
    },
    {
        name: 'another type renamed to VendureConfig',
        files: only(
            `import { RuntimeVendureConfig as VendureConfig } from '@vendure/core';
            export const config: VendureConfig = {};`,
        ),
        expected: FOUND,
        quick: false,
    },
    {
        name: 'an alias of the type',
        files: only(`${IMPORT}type Config = VendureConfig;\nexport const config: Config = {};`),
        expected: FOUND,
        quick: false,
    },
    {
        name: 'the type re-exported by another file',
        files: {
            'src/types.ts': `export { VendureConfig } from '@vendure/core';`,
            'src/vendure-config.ts': `import { VendureConfig } from './types';\nexport const config: VendureConfig = {};`,
        },
        expected: FOUND,
        quick: false,
    },
    {
        name: 'another type with the same name',
        files: {
            ...only(CONFIG),
            'src/other.ts': `interface VendureConfig { a?: string }\nexport const other: VendureConfig = {};`,
        },
        expected: MULTIPLE,
        quick: false,
    },
    {
        name: 'an augmented core',
        files: {
            ...only(CONFIG),
            'src/types.ts': `import '@vendure/core';\ndeclare module '@vendure/core' { interface CustomProductFields { a: string } }`,
        },
        expected: FOUND,
        quick: true,
    },
    {
        name: 'an ambient module in place of core',
        files: { ...only(CONFIG), 'src/core.d.ts': `declare module '@vendure/core';` },
        expected: FOUND,
        quick: true,
    },
    {
        name: 'an ambient module in place of core that lacks the type',
        files: { ...only(CONFIG), 'src/core.d.ts': `declare module '@vendure/core' { const a: string; }` },
        expected: FOUND,
        quick: true,
    },
    {
        name: 'an ambient module in place of core with another VendureConfig',
        files: {
            ...only(CONFIG),
            'src/core.d.ts': `declare module '@vendure/core' { type VendureConfig = string; }`,
        },
        expected: NOT_FOUND,
        quick: false,
    },
    {
        name: 'a core that does not resolve',
        files: {
            ...only(CONFIG),
            'node_modules/@vendure/core/package.json': {},
            'node_modules/@vendure/core/index.d.ts': '',
        },
        expected: FOUND,
        quick: true,
    },
    {
        name: 'the type under another name from an import',
        files: {
            'src/types.ts': `export { VendureConfig as Config } from '@vendure/core';`,
            ...only(`import { Config } from './types';\n${CONFIG}export const c: Config = {};`),
        },
        expected: NOT_FOUND,
        quick: false,
    },

    // Several files
    {
        name: 'several configs',
        files: { ...only(CONFIG), 'src/other-config.ts': CONFIG },
        expected: MULTIPLE,
        quick: false,
    },
    {
        name: 'several configs, with --config',
        files: { ...only(CONFIG), 'src/other-config.ts': CONFIG.replace('config:', 'other:') },
        configFile: 'src/other-config.ts',
        expected: 'src/other-config.ts other',
        quick: true,
    },
    {
        name: '--config with no such file',
        files: only(CONFIG),
        configFile: 'src/missing.ts',
        expected: /Could not find a config file at "src\/missing.ts"/,
        quick: false,
    },
    {
        name: '--config with a file that has no config',
        files: { ...only(CONFIG), 'src/index.ts': 'export const a = 1;' },
        configFile: 'src/index.ts',
        expected: 'src/index.ts undefined',
        quick: false,
    },
    {
        name: 'a config file that only an import leads to',
        files: {
            'src/index.ts': `import { config } from '../config/vendure-config';\nexport const c = [config];`,
            'config/vendure-config.ts': CONFIG,
        },
        expected: 'config/vendure-config.ts config',
        quick: true,
    },

    // The tsconfig
    {
        name: 'a tsconfig that extends another, with path mappings',
        files: {
            'tsconfig.base.json': {
                compilerOptions: {
                    ...TSCONFIG.compilerOptions,
                    baseUrl: '.',
                    paths: { '@shop/*': ['libs/*/src'] },
                },
            },
            'tsconfig.json': { extends: './tsconfig.base.json', include: ['src'] },
            'src/index.ts': `import { config } from '@shop/shared';\nexport const c = [config];`,
            'libs/shared/src/index.ts': `export * from './config';`,
            'libs/shared/src/config.ts': CONFIG,
        },
        expected: 'libs/shared/src/config.ts config',
        quick: true,
    },
    {
        name: 'a path mapping of core',
        files: {
            'tsconfig.json': {
                ...TSCONFIG,
                compilerOptions: {
                    ...TSCONFIG.compilerOptions,
                    baseUrl: '.',
                    paths: { '@vendure/core': ['core-types.ts'] },
                },
            },
            ...only(CONFIG),
            'core-types.ts': `export type { VendureConfig } from './node_modules/@vendure/core';`,
        },
        expected: FOUND,
        quick: false,
    },
    {
        name: 'project references',
        files: {
            'tsconfig.json': {
                files: [],
                references: [{ path: './tsconfig.app.json' }, { path: './tsconfig.server.json' }],
            },
            'tsconfig.app.json': { ...TSCONFIG, include: ['app'] },
            'tsconfig.server.json': TSCONFIG,
            'app/main.ts': `export const app = 1;`,
            ...only(CONFIG),
        },
        expected: FOUND,
        quick: true,
    },
    {
        name: 'an ES module project',
        files: {
            'package.json': { type: 'module', dependencies: { '@vendure/core': '4.0.0' } },
            'tsconfig.json': {
                ...TSCONFIG,
                compilerOptions: { ...TSCONFIG.compilerOptions, module: 'nodenext' },
            },
            'src/index.ts': `import { config } from '../config/main.js';\nexport const c = [config];`,
            'config/main.ts': CONFIG,
        },
        expected: 'config/main.ts config',
        quick: true,
    },
    {
        name: 'an ES module project that leaves out a file extension',
        files: {
            'package.json': { type: 'module', dependencies: { '@vendure/core': '4.0.0' } },
            'tsconfig.json': {
                ...TSCONFIG,
                compilerOptions: { ...TSCONFIG.compilerOptions, module: 'nodenext' },
            },
            'src/index.ts': `import { other } from '../config/other';\nexport const o = [other];`,
            'config/other.ts': CONFIG.replace('config:', 'other:'),
            ...only(CONFIG),
        },
        expected: MULTIPLE,
        quick: false,
    },
    ...['module', 'commonjs'].map(type => ({
        name: `a linked package with other types for import and require, in a ${type} project`,
        files: {
            'package.json': { type, dependencies: { '@vendure/core': '4.0.0' } },
            'tsconfig.json': {
                ...TSCONFIG,
                compilerOptions: { ...TSCONFIG.compilerOptions, module: 'nodenext' },
            },
            'src/index.ts': `import * as shared from '@shop/shared';
                import type * as imported from '@shop/shared' with { 'resolution-mode': 'import' };
                export const s = [shared];`,
            'libs/shared/package.json': {
                name: '@shop/shared',
                exports: { import: './src/import.ts', require: './src/require.ts' },
            },
            'libs/shared/src/import.ts': CONFIG,
            'libs/shared/src/require.ts': CONFIG,
        },
        links: { 'node_modules/@shop/shared': 'libs/shared' },
        expected: MULTIPLE,
        quick: false,
    })),
    {
        name: 'JavaScript with a JSDoc type',
        files: {
            'tsconfig.json': {
                ...TSCONFIG,
                compilerOptions: { ...TSCONFIG.compilerOptions, allowJs: true, checkJs: true },
            },
            'src/vendure-config.js': `import { VendureConfig } from '@vendure/core';\n/** @type {VendureConfig} */\nexport const config = {};`,
        },
        expected: 'src/vendure-config.js config',
        quick: false,
    },

    // Workspaces
    {
        name: 'a workspace of apps with a config each',
        files: {
            'apps/a/package.json': { dependencies: { '@vendure/core': '4.0.0' } },
            'apps/a/tsconfig.json': TSCONFIG,
            'apps/a/src/vendure-config.ts': CONFIG,
            'apps/b/package.json': { dependencies: { '@vendure/core': '4.0.0' } },
            'apps/b/tsconfig.json': TSCONFIG,
            'apps/b/src/vendure-config.ts': CONFIG,
        },
        cwd: 'apps/b',
        expected: 'apps/b/src/vendure-config.ts config',
        quick: true,
    },
    {
        name: 'a config in a linked workspace package',
        files: {
            'apps/a/package.json': { dependencies: { '@vendure/core': '4.0.0' } },
            'apps/a/tsconfig.json': TSCONFIG,
            'apps/a/src/index.ts': `import { config } from '@shop/shared';\nexport const c = [config];`,
            'libs/shared/package.json': { name: '@shop/shared', types: 'src/index.ts' },
            'libs/shared/src/index.ts': CONFIG,
        },
        links: { 'node_modules/@shop/shared': 'libs/shared' },
        cwd: 'apps/a',
        expected: 'libs/shared/src/index.ts config',
        quick: true,
    },
    {
        name: 'a second config in a linked workspace package',
        files: {
            ...only(`import { base } from '@shop/shared';\n${CONFIG}export const c = [base];`),
            'libs/shared/package.json': { name: '@shop/shared', types: 'src/index.ts' },
            'libs/shared/src/index.ts': CONFIG.replace('config:', 'base:'),
        },
        links: { 'node_modules/@shop/shared': 'libs/shared' },
        expected: MULTIPLE,
        quick: false,
    },
    {
        name: 'a config in a dependency',
        files: {
            ...only(`import { base } from 'preset';\n${CONFIG}export const c = [base];`),
            'node_modules/preset/index.d.ts': `${IMPORT}export declare const base: VendureConfig;`,
        },
        expected: FOUND,
        quick: true,
    },
];

describe('openConfigProject()', () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-open-config-project-')));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.removeSync(dir);
    });

    function write(files: TestCase['files'], links: TestCase['links'] = {}) {
        const all: TestCase['files'] = {
            'package.json': { dependencies: { '@vendure/core': '4.0.0' } },
            'tsconfig.json': TSCONFIG,
            'node_modules/@vendure/core/package.json': { name: '@vendure/core', types: 'index.d.ts' },
            'node_modules/@vendure/core/index.d.ts': `
                export interface VendureConfig { plugins?: unknown[] }
                export interface RuntimeVendureConfig extends VendureConfig { runtime?: true }
                export interface CustomProductFields {}
                export declare const defaults: VendureConfig;
                export declare function mergeConfig<T extends VendureConfig>(a: T, b: Partial<VendureConfig>): T;`,
            ...files,
        };
        for (const [file, content] of Object.entries(all)) {
            fs.outputFileSync(
                path.join(dir, file),
                typeof content === 'string' ? content : JSON.stringify(content),
            );
        }
        for (const [link, target] of Object.entries(links)) {
            fs.ensureSymlinkSync(path.join(dir, target), path.join(dir, link), 'dir');
        }
    }

    /** What the caller of an opened project can see of it. */
    function describeOpened(
        opened: Awaited<ReturnType<typeof openProject>> & { ref?: VendureConfigRef },
        configFile?: string,
    ) {
        const found = () => {
            const ref = opened.ref ?? new VendureConfigRef(opened.project, configFile);
            return {
                config: `${path.relative(dir, ref.sourceFile.getFilePath())} ${ref.getConfigObjectVariableName()}`,
                source: ref.configObject?.getText(),
                relativePath: ref.getPathRelativeToProjectRoot(),
            };
        };
        let result: ReturnType<typeof found> | { error: string };
        try {
            result = found();
        } catch (e) {
            result = { error: (e as Error).message };
        }
        return {
            result,
            tsConfigPath: opened.tsConfigPath,
            vendureTsConfig: opened.vendureTsConfig,
            files: opened.project.getSourceFiles().map(sf => sf.getFilePath()),
        };
    }

    it.each(testCases)('gives the same result as the types: $name', async testCase => {
        const { files, links, configFile, expected, quick } = testCase;
        write(files, links);
        const cwd = path.join(dir, testCase.cwd ?? '.');
        // process.chdir() is not available in vitest worker threads.
        vi.spyOn(process, 'cwd').mockReturnValue(cwd);

        const opened = await openConfigProject(configFile, cwd);
        const actual = describeOpened(opened, configFile);

        expect(actual).toEqual(describeOpened(await openProject(cwd), configFile));
        const { result } = actual;
        expect('error' in result ? result.error : result.config).toEqual(
            typeof expected === 'string' ? expected : expect.stringMatching(expected),
        );
        expect(opened.ref !== undefined).toBe(quick);
    });
});
