import type { CommandContext } from '@vendure/common/lib/command';
import path from 'node:path';
import { Project } from 'ts-morph';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Prompter } from '../../../command-host/host.js';
import { testCommand } from '../../../command-host/test-command.js';
import { configResolverOwners, enabledManifests } from '../../../shared/load-project-config.js';
import { openProject } from '../../../shared/open-project.js';
import { VendureConfigRef } from '../../../shared/vendure-config-ref.js';

import { addPluginDefinition } from './create-new-plugin.command.js';
import { extensionNotFound, pluginListNotEditable } from './create-new-plugin.errors.js';
import { run } from './create-new-plugin.run.js';

vi.mock('../../../shared/open-project.js', () => ({
    openProject: vi.fn(() =>
        Promise.resolve({
            project: { getSourceFiles: () => [], getRootDirectories: () => [] },
            vendureTsConfig: undefined,
        }),
    ),
}));
vi.mock('../../../shared/vendure-config-ref.js', async importOriginal => {
    const actual = await importOriginal<typeof import('../../../shared/vendure-config-ref.js')>();
    return {
        ...actual,
        VendureConfigRef: vi.fn(function () {
            throw new actual.VendureConfigNotDeclaredError();
        }),
    };
});
vi.mock('../../../shared/load-project-config.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../shared/load-project-config.js')>()),
    enabledManifests: vi.fn(() => ({ plugins: [], unreadable: [] })),
    configResolverOwners: vi.fn(() => []),
}));

describe('vendure add plugin without a VendureConfig in the source', () => {
    afterEach(() => {
        vi.clearAllMocks();
    });

    it('names the packages whose config resolver may provide the config', async () => {
        vi.mocked(configResolverOwners).mockReturnValueOnce(['@acme/cloud']);

        const result = await run({ name: 'reviews', dir: '/nonexistent/reviews-plugin' });

        expect(result).toMatchObject({
            code: 'add.vendure-config-not-found',
            details: {
                message:
                    "Could not find the VendureConfig declaration in your project. This project's config may come " +
                    'from the config resolver of @acme/cloud. This command can add a plugin only to a ' +
                    'VendureConfig declared in the source.',
            },
        });
    });

    it('names an enabled package whose manifest could not be read', async () => {
        vi.mocked(enabledManifests).mockReturnValueOnce({
            plugins: [],
            unreadable: [
                {
                    packageName: '@acme/cloud',
                    reason: 'vendure-commands.json is missing',
                    scope: 'project',
                    notInstalled: false,
                },
            ],
        });

        const result = await run({ name: 'reviews', dir: '/nonexistent/reviews-plugin' });

        expect(result).toMatchObject({
            code: 'add.vendure-config-not-found',
            details: {
                message:
                    'Could not find the VendureConfig declaration in your project. The manifest of these enabled ' +
                    'packages could not be read, so whether they provide the config is not known: ' +
                    '@acme/cloud (vendure-commands.json is missing)',
            },
        });
    });

    it('adds no resolver hint when the source has a config, such as several config files', async () => {
        vi.mocked(VendureConfigRef).mockImplementationOnce(function () {
            throw new Error('Multiple Vendure config files found.');
        });

        const result = await run({ name: 'reviews', dir: '/nonexistent/reviews-plugin' });

        expect(result).toMatchObject({
            code: 'add.vendure-config-not-found',
            details: { message: 'Multiple Vendure config files found.' },
        });
        expect(configResolverOwners).not.toHaveBeenCalled();
    });

    it('names the plugin lists it looked for when a package with a config resolver describes them', async () => {
        vi.mocked(configResolverOwners).mockReturnValueOnce(['@acme/cloud']);
        vi.mocked(enabledManifests).mockReturnValueOnce({
            plugins: [
                {
                    packageName: '@acme/cloud',
                    scope: 'project',
                    definitionsPath: '',
                    manifest: {
                        manifestVersion: 1,
                        package: '@acme/cloud',
                        version: '1.0.0',
                        commands: [],
                        hasConfigResolver: true,
                        pluginLists: [
                            { function: 'defineExtension', modules: ['@acme/cloud'], property: 'plugins' },
                        ],
                    },
                },
            ],
            unreadable: [],
        });

        const result = await run({ name: 'reviews', dir: '/nonexistent/reviews-plugin' });

        expect(result).toMatchObject({
            code: 'add.vendure-config-not-found',
            details: {
                message: expect.stringContaining(
                    'This command can add a plugin only to a VendureConfig declared in the source, or to a ' +
                        'plugin list declared with defineExtension() from @acme/cloud.',
                ),
            },
        });
    });

    it('reads --config as the end of a source file path, in any separator, and refuses several matches', async () => {
        const files = ['/app/src/vendure-config.ts', '/app/test/vendure-config.ts'];
        const projectOf = (paths: string[]) =>
            ({
                project: {
                    getSourceFiles: () => paths.map(p => ({ getFilePath: () => p })),
                    getRootDirectories: () => [],
                },
                vendureTsConfig: undefined,
            }) as unknown as Awaited<ReturnType<typeof openProject>>;
        const runWith = (paths: string[], config: string) => {
            vi.mocked(openProject).mockResolvedValueOnce(projectOf(paths));
            return run({ name: 'reviews', dir: '/nonexistent/reviews-plugin', config });
        };

        await expect(runWith(files, 'vendure-config.ts')).resolves.toMatchObject({
            details: { message: expect.stringContaining('More than one file matches "vendure-config.ts"') },
        });
        await expect(runWith(files, 'src/other.ts')).resolves.toMatchObject({
            details: { message: 'Could not find a config file at "src/other.ts".' },
        });
        // Found, then handed to VendureConfigRef, which the test makes find no VendureConfig.
        await expect(runWith(files, 'src\\vendure-config.ts')).resolves.toMatchObject({
            details: { message: 'Could not find the VendureConfig declaration in your project.' },
        });
        expect(vi.mocked(VendureConfigRef).mock.calls.at(-1)?.[1]).toBe('/app/src/vendure-config.ts');
    });

    it('takes the file at the --config path from here first, then a match at a folder boundary', async () => {
        const here = (file: string) => path.join(process.cwd(), file).replace(/\\/g, '/');
        const files = [here('src/config.ts'), here('src/vendure-config.ts')];
        vi.mocked(openProject).mockResolvedValue({
            project: {
                getSourceFiles: () => files.map(p => ({ getFilePath: () => p })),
                getRootDirectories: () => [],
            },
            vendureTsConfig: undefined,
        } as unknown as Awaited<ReturnType<typeof openProject>>);

        for (const [config, file] of [
            ['./src/vendure-config.ts', 'src/vendure-config.ts'],
            ['src/config.ts', 'src/config.ts'],
            ['config.ts', 'src/config.ts'],
        ]) {
            await run({ name: 'reviews', dir: '/nonexistent/reviews-plugin', config });
            expect(vi.mocked(VendureConfigRef).mock.calls.at(-1)?.[1], config).toBe(here(file));
        }
    });

    it('reports the error as it is when no package has a config resolver', async () => {
        const result = await run({ name: 'reviews', dir: '/nonexistent/reviews-plugin' });

        expect(result).toMatchObject({
            code: 'add.vendure-config-not-found',
            details: { message: 'Could not find the VendureConfig declaration in your project.' },
        });
    });
});

describe('vendure add plugin with several extensions and none is the default', () => {
    const extensions = [
        "import { defineShopExtension } from '@acme/shop';",
        "defineShopExtension({ id: 'erp', plugins: [] });",
        "defineShopExtension({ id: 'crm', plugins: [] });",
    ].join('\n');
    const input = { name: 'reviews', dir: '/app/src/plugins/reviews' };

    function openExtensions() {
        const project = new Project({ useInMemoryFileSystem: true });
        project.createDirectory('/app');
        project.createSourceFile('/app/src/vendure-config.ts', extensions);
        vi.mocked(openProject).mockResolvedValueOnce({
            project,
            vendureTsConfig: undefined,
        } as unknown as Awaited<ReturnType<typeof openProject>>);
        vi.mocked(enabledManifests).mockReturnValueOnce({
            plugins: [
                {
                    packageName: '@acme/shop',
                    scope: 'project',
                    definitionsPath: '',
                    manifest: {
                        manifestVersion: 1,
                        package: '@acme/shop',
                        version: '1.0.0',
                        commands: [],
                        pluginLists: [
                            {
                                function: 'defineShopExtension',
                                modules: ['@acme/shop'],
                                property: 'plugins',
                                idProperty: 'id',
                                defaultId: 'store',
                            },
                        ],
                    },
                },
            ],
            unreadable: [],
        });
        return project;
    }

    const configText = (project: Project) =>
        project.getSourceFileOrThrow('/app/src/vendure-config.ts').getText();
    const contextAsking = (answer: string | undefined) => {
        const select = vi.fn(() => Promise.resolve(answer));
        return { ctx: { ask: { select } } as unknown as CommandContext, select };
    };

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('adds the plugin to the extension that --extension names', async () => {
        const project = openExtensions();

        const result = await run({ ...input, extension: 'crm' });

        expect(result).toMatchObject({ plugin: 'ReviewsPlugin' });
        expect(configText(project)).toContain("id: 'crm', plugins: [ReviewsPlugin.init({})]");
        expect(configText(project)).toContain("id: 'erp', plugins: []");
    });

    it('asks a person which extension to use, and adds the plugin to it', async () => {
        const project = openExtensions();
        const { ctx, select } = contextAsking('erp');

        const result = await run(input, ctx);

        expect(select).toHaveBeenCalledWith('Which extension do you want to add the plugin to?', [
            { value: 'erp', label: 'erp' },
            { value: 'crm', label: 'crm' },
        ]);
        expect(result).toMatchObject({ plugin: 'ReviewsPlugin' });
        expect(configText(project)).toContain("id: 'erp', plugins: [ReviewsPlugin.init({})]");
    });

    it('is cancelled when the person cancels the question, and writes nothing', async () => {
        const project = openExtensions();

        const result = await run(input, contextAsking(undefined).ctx);

        expect(result).toMatchObject({ code: 'cli.cancelled' });
        expect(configText(project)).toBe(extensions);
        expect(project.getSourceFile('/app/src/plugins/reviews/reviews.plugin.ts')).toBeUndefined();
    });

    it('reports a cancelled question as cli.cancelled with exit code 130, as the host declares it', async () => {
        const project = openExtensions();
        const prompter = { select: vi.fn(() => Promise.resolve(undefined)) } as unknown as Prompter;

        const { envelope, exitCode } = await testCommand(addPluginDefinition, input, { prompter });

        expect(envelope).toMatchObject({ status: 'error', error: { code: 'cli.cancelled' } });
        expect(exitCode).toBe(130);
        expect(configText(project)).toBe(extensions);
    });

    it('refuses an empty --extension instead of falling back to the default', async () => {
        const project = openExtensions();

        const { envelope, exitCode } = await testCommand(addPluginDefinition, { ...input, extension: ' ' });

        expect(envelope).toMatchObject({ status: 'error', error: { code: 'input.invalid' } });
        expect(exitCode).toBe(1);
        expect(configText(project)).toBe(extensions);
    });

    it('does not ask when --extension is given', async () => {
        openExtensions();
        const { ctx, select } = contextAsking('erp');

        await run({ ...input, extension: 'crm' }, ctx);

        expect(select).not.toHaveBeenCalled();
    });

    it('stops without a person, and the fixes run the command again with each extension', async () => {
        const project = openExtensions();

        const result = await run({ ...input, config: 'src/vendure-config.ts' });

        expect(result).toMatchObject({
            code: 'add.plugin-list-not-editable',
            details: { location: 'src/vendure-config.ts:2', extensions: ['erp', 'crm'] },
        });
        const details = (result as { details: Parameters<typeof pluginListNotEditable.message>[0] }).details;
        expect(pluginListNotEditable.fix?.(details)).toEqual([
            {
                description: 'Add the plugin to the extension "erp"',
                path: ['add', 'plugin'],
                input: { ...input, config: 'src/vendure-config.ts', extension: 'erp' },
            },
            {
                description: 'Add the plugin to the extension "crm"',
                path: ['add', 'plugin'],
                input: { ...input, config: 'src/vendure-config.ts', extension: 'crm' },
            },
        ]);
        expect(configText(project)).toBe(extensions);
    });

    it('fails for an unknown extension, names the ids found, and writes nothing', async () => {
        const project = openExtensions();
        const { ctx, select } = contextAsking('erp');

        const result = await run({ ...input, extension: 'nope' }, ctx);

        expect(result).toMatchObject({
            code: 'add.extension-not-found',
            details: { extension: 'nope', found: ['erp', 'crm'] },
        });
        const details = (result as { details: Parameters<typeof extensionNotFound.message>[0] }).details;
        expect(extensionNotFound.message(details)).toBe(
            'Could not find the extension "nope" to add the plugin to: the ids found are "erp", "crm". Nothing was written.',
        );
        expect(select).not.toHaveBeenCalled();
        expect(configText(project)).toBe(extensions);
    });
});
