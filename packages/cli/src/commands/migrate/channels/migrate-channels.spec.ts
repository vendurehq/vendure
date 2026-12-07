import type { ChannelsMigrationPreview } from '@vendure/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../../command-host/__tests__/command-harness.js';

import { migrateChannelsDefinition } from './migrate-channels.command.js';
import { previewFailed } from './migrate-channels.errors.js';
import { formatChannelsMigrationPreview, POOL_NOTE } from './migrate-channels.render.js';
import { output } from './migrate-channels.schema.js';

const previewChannelsMigrationOfDatabase = vi.hoisted(() => vi.fn());
const projectConfig = vi.hoisted(() => ({ dbConnectionOptions: { type: 'sqljs' } }));

vi.mock('../migration-project.js', () => ({
    openMigrationProject: () => Promise.resolve({ config: projectConfig }),
}));

vi.mock('../../../shared/project-core.js', () => ({
    requireProjectCore: () => ({ previewChannelsMigrationOfDatabase }),
    withCoreRunningInCli: (fn: () => Promise<unknown>) => fn(),
}));

const preview: ChannelsMigrationPreview = {
    before: {
        channels: 2,
        orders: 3,
        customers: 1,
        productAssignments: 4,
        variantAssignments: 6,
        collectionAssignments: null,
        prices: 6,
    },
    after: {
        stores: 2,
        markets: 3,
        salesChannels: 2,
        ordersByStore: { __default_channel__: 1, uk: 2 },
        sellerListings: 0,
    },
    channels: [
        { code: '__default_channel__', currencies: ['USD'], pool: 'default' },
        { code: 'uk', currencies: ['GBP', 'EUR'], pool: 'default' },
    ],
    sellerChannels: [
        {
            code: 'uk',
            channelId: 2,
            sellerId: 2,
            kind: 'store',
            detectedKind: 'seller',
            signals: {
                ownSeller: true,
                variants: 3,
                twoChannelShape: true,
                sellerOrders: 1,
                storefrontOrders: 0,
                ownCustomers: 0,
            },
        },
    ],
    pools: ['default'],
    roleAssignments: 5,
};

describe('vendure migrate channels', () => {
    beforeEach(() => {
        previewChannelsMigrationOfDatabase.mockReset();
    });

    it("returns the preview of the project's core, which matches the output schema", async () => {
        previewChannelsMigrationOfDatabase.mockResolvedValue(preview);
        const { envelope, exitCode } = await runCommandInHarness(migrateChannelsDefinition, {
            defaultChannelAssignments: 'store',
        });
        expect(exitCode).toBe(0);
        expect(envelope.status).toBe('ok');
        expect(output.parse(envelope.output)).toEqual(preview);
        expect(previewChannelsMigrationOfDatabase).toHaveBeenCalledWith(projectConfig, {
            defaultChannelAssignments: 'store',
            sellerChannels: undefined,
        });
    });

    it('passes the overrides of Seller detection as sellerChannels', async () => {
        previewChannelsMigrationOfDatabase.mockResolvedValue(preview);
        await runCommandInHarness(migrateChannelsDefinition, {
            seller: ['bobs-parts', 'carols-crafts'],
            sellerAndStore: ['alices-wares'],
            store: ['uk'],
        });
        expect(previewChannelsMigrationOfDatabase).toHaveBeenCalledWith(projectConfig, {
            defaultChannelAssignments: undefined,
            sellerChannels: {
                'bobs-parts': 'seller',
                'carols-crafts': 'seller',
                'alices-wares': 'seller-and-store',
                uk: 'store',
            },
        });
    });

    it('refuses a Channel given two kinds', async () => {
        const { envelope } = await runCommandInHarness(migrateChannelsDefinition, {
            seller: ['uk'],
            store: ['uk'],
        });
        expect(envelope.status).toBe('error');
        expect(envelope.error?.message).toContain('"uk" is given two kinds');
        expect(previewChannelsMigrationOfDatabase).not.toHaveBeenCalled();
    });

    it('reports a failed preview', async () => {
        previewChannelsMigrationOfDatabase.mockRejectedValue(new Error('no channel table'));
        const { envelope, exitCode } = await runCommandInHarness(migrateChannelsDefinition, {});
        expect(envelope.status).toBe('error');
        expect(envelope.error?.code).toBe(previewFailed.code);
        expect(envelope.error?.message).toContain('no channel table');
        expect(exitCode).toBe(previewFailed.exit);
    });

    it('never writes', () => {
        expect(migrateChannelsDefinition.behavior).toBe('readonly');
    });

    it('renders the counts as a list', () => {
        expect(formatChannelsMigrationPreview(preview)).toEqual([
            'Before (the v3 data):',
            '  Channels: 2',
            '  Orders: 3',
            '  Customers: 1',
            '  Product assignments: 4',
            '  Variant assignments: 6',
            '  Collection assignments: no v3 table',
            '  Prices: 6',
            'After the migration:',
            '  Stores: 2',
            '  Markets: 3',
            '  SalesChannels: 2',
            '  Seller Listings: 0',
            '  CustomerPools: default',
            '  Role assignments: 5',
            '  Orders by Store:',
            '    __default_channel__: 1',
            '    uk: 2',
            'Seller detection:',
            '  uk: Store (set by an override; detected: Seller)',
            '    own Seller: yes',
            '    variants: 3, each in this Channel and the default Channel only: yes',
            '    seller Orders: 1, storefront Orders: 0',
            '    Customers of its own: 0',
            'Channels:',
            '  __default_channel__: USD (pool default)',
            '  uk: GBP, EUR (pool default)',
            POOL_NOTE,
        ]);
    });
});
