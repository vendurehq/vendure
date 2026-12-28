import { VendurePlugin } from '@vendure/core';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../command-host/__tests__/command-harness.js';
import { configResolverPackage } from '../../shared/__tests__/config-resolver-package.js';
import { createProjectTree, packageFiles, removeProjectTrees } from '../../shared/__tests__/project-tree.js';
import { loadVendureConfigFile } from '../../shared/load-vendure-config-file.js';
import { resolveCommandManifests } from '../../shared/resolve-cli-plugins.js';
import { VendureConfigRef } from '../../shared/vendure-config-ref.js';

import { schemaDefinition } from './schema.command.js';

/** Runs `vendure schema` through the command host. */
function generateSchema(input: Record<string, unknown>) {
    return runCommandInHarness(schemaDefinition, input);
}

vi.mock('../../shared/open-project.js', () => ({
    openConfigProject: vi.fn(() => Promise.resolve({ project: {}, tsConfigPath: undefined })),
}));

vi.mock('../../shared/vendure-config-ref.js', () => ({
    // A `function` (not an arrow function) because the code under test calls it with `new`.
    VendureConfigRef: vi.fn(function () {
        return {
            getPathRelativeToProjectRoot: () => 'vendure-config.ts',
            sourceFile: { getFilePath: () => '/project/vendure-config.ts' },
        };
    }),
}));

vi.mock('../../shared/load-vendure-config-file.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../../shared/load-vendure-config-file.js')>()),
    loadVendureConfigFile: vi.fn(),
    prepareToRequireProjectFiles: vi.fn(() => Promise.resolve()),
}));

// No enabled package has a config resolver, unless a test says otherwise.
vi.mock('../../shared/resolve-cli-plugins.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../../shared/resolve-cli-plugins.js')>()),
    resolveCommandManifests: vi.fn(() => ({
        manifests: [],
        failures: [],
        scopeErrors: [],
        watchedFiles: [],
    })),
}));

const projectCoreMode = vi.hoisted(() => ({ useRealProject: false }));

// Use the workspace packages as the "project" copies, so that the plugins below and the
// schema generator share one `@vendure/core`. Tests that build a project on disk set
// `useRealProject` to resolve from it instead.
vi.mock('../../shared/project-core.js', async importActual => {
    const actual = await importActual<typeof import('../../shared/project-core.js')>();
    return {
        withCoreRunningInCli: actual.withCoreRunningInCli,
        requireProjectCore: (cwd?: string) =>
            projectCoreMode.useRealProject ? actual.requireProjectCore(cwd) : require('@vendure/core'),
        requireFromProject: (packageName: string, cwd?: string) =>
            projectCoreMode.useRealProject
                ? actual.requireFromProject(packageName, cwd)
                : require(packageName),
        requireFromProjectCore: (packageName: string, cwd?: string) =>
            projectCoreMode.useRealProject
                ? actual.requireFromProjectCore(packageName, cwd)
                : require(packageName),
    };
});

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { parse } = require('graphql');

@VendurePlugin({
    adminApiExtensions: {
        schema: parse(`
            type ComposedChildType {
                id: ID!
            }
            extend type Query {
                composedChild: ComposedChildType
            }
        `),
    },
    configuration: config => {
        config.customFields.Product.push({ name: 'composedChildField', type: 'string' });
        return config;
    },
})
class ChildPlugin {}

@VendurePlugin({
    plugins: [ChildPlugin],
    adminApiExtensions: {
        schema: parse(`
            extend type ComposedChildType {
                parentField: String
            }
        `),
    },
})
class ParentPlugin {}

describe('vendure schema', () => {
    let outputDir: string;

    beforeEach(() => {
        vi.clearAllMocks();
        outputDir = mkdtempSync(path.join(tmpdir(), 'vendure-cli-schema-'));
    });

    afterEach(() => {
        projectCoreMode.useRealProject = false;
        vi.restoreAllMocks();
        removeProjectTrees();
        rmSync(outputDir, { recursive: true, force: true });
    });

    // #5755 — graphql and @nestjs/graphql are dependencies of @vendure/core, so a strict
    // install places them under core rather than at the project root
    it('prints the schema with the graphql installed under the project @vendure/core', async () => {
        const root = createProjectTree({
            'package.json': JSON.stringify({ dependencies: { '@vendure/core': '3.8.1' } }),
            ...packageFiles(
                'node_modules/@vendure/core',
                '@vendure/core',
                `let config;
                exports.VENDURE_ADMIN_API_TYPE_PATHS = [];
                exports.VENDURE_SHOP_API_TYPE_PATHS = [];
                exports.resetConfig = () => { config = undefined; };
                exports.setConfig = async c => { config = c; };
                exports.getConfig = () => config;
                exports.runPluginConfigurations = async c => c;
                exports.getFinalVendureSchema = async ({ typesLoader }) => {
                    if (!typesLoader.fromCoreCopy) throw new Error('wrong @nestjs/graphql');
                    return { name: 'core-schema' };
                };`,
            ),
            ...packageFiles(
                'node_modules/@vendure/core/node_modules/graphql',
                'graphql',
                `exports.printSchema = schema => 'printed ' + schema.name + ' with the core copy of graphql';
                exports.getIntrospectionQuery = () => '';
                exports.graphqlSync = () => ({ data: {} });`,
            ),
            ...packageFiles(
                'node_modules/@vendure/core/node_modules/@nestjs/graphql',
                '@nestjs/graphql',
                `exports.GraphQLTypesLoader = class { constructor() { this.fromCoreCopy = true; } };`,
            ),
        });
        vi.spyOn(process, 'cwd').mockReturnValue(root);
        projectCoreMode.useRealProject = true;
        vi.mocked(loadVendureConfigFile).mockResolvedValue({} as any);

        const result = await generateSchema({ api: 'admin', out: outputDir });

        expect(result.envelope.status).toBe('ok');
        expect(readFileSync(path.join(outputDir, 'schema.graphql'), 'utf-8')).toBe(
            'printed core-schema with the core copy of graphql',
        );
    });

    // #5430 — the schema command does not use preBootstrapConfig, so it receives the
    // plugin list before composed plugins are flattened into it.
    it('includes the API extensions and configuration of composed plugins', async () => {
        vi.mocked(loadVendureConfigFile).mockResolvedValue({
            apiOptions: {},
            authOptions: {},
            dbConnectionOptions: { type: 'better-sqlite3' },
            plugins: [{ module: ParentPlugin }],
        } as any);

        const result = await generateSchema({ api: 'admin', out: outputDir });

        expect(result.envelope.status).toBe('ok');
        const schema = readFileSync(path.join(outputDir, 'schema.graphql'), 'utf-8');
        expect(schema).toContain('composedChild: ComposedChildType');
        expect(schema).toMatch(/type ComposedChildType \{[^}]*parentField: String/);
        expect(schema).toContain('composedChildField: String');
    });
});

describe('vendure schema in a monorepo', () => {
    const core = JSON.stringify({ dependencies: { '@vendure/core': '4.0.0' } });
    let originalCwd: string;
    let root: string;

    beforeEach(() => {
        vi.clearAllMocks();
        originalCwd = process.cwd();
        root = realpathSync(
            createProjectTree({
                'package.json': JSON.stringify({ workspaces: ['apps/*'] }),
                'apps/server/package.json': core,
                'apps/server/src/vendure-config.ts': '',
                'apps/other/package.json': core,
                'apps/other/src/vendure-config.ts': '',
            }),
        );
        process.chdir(root);
    });

    afterEach(() => {
        process.chdir(originalCwd);
        removeProjectTrees();
    });

    /** Records the working directory when the config is loaded, as the project's modules are required from it. */
    function recordWorkingDirectory() {
        const seen: { cwd?: string; config?: string } = {};
        vi.mocked(loadVendureConfigFile).mockImplementation(() => {
            seen.cwd = process.cwd();
            return Promise.resolve({
                apiOptions: {},
                authOptions: {},
                dbConnectionOptions: { type: 'better-sqlite3' },
                plugins: [],
            } as any);
        });
        vi.mocked(VendureConfigRef).mockImplementation(function (_project: unknown, config?: string) {
            seen.config = config;
            return {
                getPathRelativeToProjectRoot: () => 'vendure-config.ts',
                sourceFile: { getFilePath: () => '/project/vendure-config.ts' },
            } as any;
        } as any);
        return seen;
    }

    it('runs in the project that --project selects, and writes the schema to its directory by default', async () => {
        const seen = recordWorkingDirectory();

        await generateSchema({ api: 'admin', project: 'apps/other' });

        expect(seen.cwd).toBe(path.join(root, 'apps/other'));
        expect(process.cwd()).toBe(root);
        expect(readFileSync(path.join(root, 'apps/other/schema.graphql'), 'utf-8')).toContain('type Query');
    });

    it('runs in the project of --config, and finds the config file from where the command was run', async () => {
        mkdirSync(path.join(root, 'out'));
        const seen = recordWorkingDirectory();

        await generateSchema({
            api: 'admin',
            config: 'apps/server/src/vendure-config.ts',
            out: 'out',
        });

        expect(seen.cwd).toBe(path.join(root, 'apps/server'));
        expect(seen.config).toBe(path.join(root, 'apps/server/src/vendure-config.ts'));
        expect(process.cwd()).toBe(root);
        expect(readFileSync(path.join(root, 'out/schema.graphql'), 'utf-8')).toContain('type Query');
    });

    it('stays in the working directory when it is a project', async () => {
        process.chdir(path.join(root, 'apps/server'));
        const seen = recordWorkingDirectory();

        const result = await generateSchema({ api: 'admin' });

        expect(seen.cwd).toBe(path.join(root, 'apps/server'));
        expect(result.envelope.notices).not.toContainEqual(
            expect.objectContaining({ message: expect.stringContaining('Using the Vendure project') }),
        );
    });

    it('names --project when several projects are found and none is selected', async () => {
        const seen = recordWorkingDirectory();

        const result = await generateSchema({ api: 'admin' });

        expect(result.exitCode).toBe(1);
        expect(result.envelope.error).toMatchObject({
            code: 'project.invalid',
            message: expect.stringMatching(
                /Multiple Vendure projects found .*Use --project <dir> to select one/,
            ),
        });
        expect(seen.cwd).toBeUndefined();
        expect(process.cwd()).toBe(root);
    });

    it('reports a --project that is not a Vendure project', async () => {
        const result = await generateSchema({ api: 'admin', project: 'apps' });

        expect(result.envelope.error).toMatchObject({
            code: 'project.invalid',
            message: expect.stringContaining('Invalid --project directory'),
        });
    });
});

describe('vendure schema with a config resolver', () => {
    let dir: string;

    beforeEach(() => {
        vi.clearAllMocks();
        dir = mkdtempSync(path.join(tmpdir(), 'vendure-cli-schema-resolver-'));
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    /** Enables `@acme/cloud`, whose config resolver's `resolve(ctx)` runs `body`. */
    function enableResolver(body: string) {
        vi.mocked(resolveCommandManifests).mockReturnValueOnce({
            manifests: [configResolverPackage(dir, '@acme/cloud', body)],
            failures: [],
            scopeErrors: [],
            watchedFiles: [],
        });
    }

    it('generates the schema from the config the resolver returns', async () => {
        enableResolver(
            "return { apiOptions: {}, authOptions: {}, dbConnectionOptions: { type: 'better-sqlite3' }, plugins: [] };",
        );

        const result = await generateSchema({ api: 'admin', out: dir });

        expect(result.envelope.status).toBe('ok');
        expect(result.envelope.notices).toContainEqual({
            level: 'info',
            message: 'Using the VendureConfig from the config resolver of @acme/cloud',
        });
        expect(loadVendureConfigFile).not.toHaveBeenCalled();
    });

    it('reports a failed resolver with the config.resolver-failed code', async () => {
        enableResolver("throw new Error('no Cloud config handle');");

        const result = await generateSchema({ api: 'admin', out: dir });

        expect(result.exitCode).toBe(1);
        expect(result.envelope.error).toMatchObject({
            code: 'config.resolver-failed',
            message: 'The config resolver of @acme/cloud failed: no Cloud config handle',
        });
    });
});
