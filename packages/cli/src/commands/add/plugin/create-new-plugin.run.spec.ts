import { afterEach, describe, expect, it, vi } from 'vitest';

import { configResolverOwners, enabledManifests } from '../../../shared/load-project-config.js';
import { VendureConfigRef } from '../../../shared/vendure-config-ref.js';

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

    it('reports the error as it is when no package has a config resolver', async () => {
        const result = await run({ name: 'reviews', dir: '/nonexistent/reviews-plugin' });

        expect(result).toMatchObject({
            code: 'add.vendure-config-not-found',
            details: { message: 'Could not find the VendureConfig declaration in your project.' },
        });
    });
});
