import type { ChannelsMigrationPreview, ChannelsMigrationReport } from '@vendure/core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../../../command-host/__tests__/command-harness.js';

import { upgradePreviewDefinition } from './upgrade-preview.command.js';
import { previewFailed } from './upgrade-preview.errors.js';
import {
    formatChannelsMigrationPreview,
    formatChannelsMigrationReport,
    POOL_NOTE,
} from './upgrade-preview.render.js';
import { previewConnectionOptions } from './upgrade-preview.run.js';
import { output } from './upgrade-preview.schema.js';

const previewChannelsMigrationOfDatabase = vi.hoisted(() => vi.fn());
const projectConfig = vi.hoisted(() => ({ dbConnectionOptions: { type: 'sqljs' } }));
const project = vi.hoisted(() => ({ dir: '' }));

vi.mock('../../migration-project.js', () => ({
    openMigrationProject: () => Promise.resolve({ config: projectConfig }),
}));

vi.mock('../../../../shared/project-core.js', () => ({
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

const report: ChannelsMigrationReport = {
    patterns: [
        {
            kind: 'regions',
            channelCodes: ['at', 'de'],
            signals: ['at and de: 100% of the products in common; they differ in the default tax zone'],
            mergeInto: 'markets',
            suggestion: 'Merge into Markets of one Store.',
        },
    ],
    review: {
        defaultChannelAdmins: {
            defaultChannelAssignments: 'global',
            assignmentCount: 1,
            users: [{ userId: '2', identifier: 'head-office@example.com', roleCodes: ['catalog'] }],
        },
        storeRolesWithGlobalOnlyPermissions: [],
        sharedStockLocations: [
            {
                id: '2',
                name: 'EU Warehouse',
                ownerChannelCode: '__default_channel__',
                channelCodes: ['at', 'de'],
            },
        ],
        methodCopies: [
            {
                entity: 'Promotion',
                id: '1',
                name: 'welcome',
                ownerChannelCode: 'de',
                copyChannelCodes: ['at'],
            },
        ],
        slugConflicts: [],
        skuConflicts: [{ owner: 'global', sku: 'MUG', variantIds: ['1', '7'] }],
        poolConflicts: [],
    },
};

const previewWithReport = { ...preview, report };

describe('vendure migrate upgrade preview', () => {
    beforeEach(() => {
        previewChannelsMigrationOfDatabase.mockReset();
        // The command reads vendure-v4-entities.json from the directory it runs in
        project.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-upgrade-preview-'));
        vi.spyOn(process, 'cwd').mockReturnValue(project.dir);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(project.dir, { recursive: true, force: true });
    });

    it("returns the preview and report of the project's core, which match the output schema", async () => {
        previewChannelsMigrationOfDatabase.mockResolvedValue(previewWithReport);
        const { envelope, exitCode } = await runCommandInHarness(upgradePreviewDefinition, {
            defaultChannelAssignments: 'store',
        });
        expect(exitCode).toBe(0);
        expect(envelope.status).toBe('ok');
        expect(output.parse(envelope.output)).toEqual(previewWithReport);
        expect(previewChannelsMigrationOfDatabase).toHaveBeenCalledWith(projectConfig, {
            defaultChannelAssignments: 'store',
            sellerChannels: undefined,
        });
    });

    it("passes the project's plugin entity mapping to the report", async () => {
        const entities = {
            BuyerAccount: 'PoolScoped',
            Brand: { shape: 'StoreAware', channelJoinTable: 'brands' },
        };
        fs.writeFileSync(path.join(project.dir, 'vendure-v4-entities.json'), JSON.stringify(entities));
        previewChannelsMigrationOfDatabase.mockResolvedValue(previewWithReport);
        await runCommandInHarness(upgradePreviewDefinition, {});
        expect(previewChannelsMigrationOfDatabase).toHaveBeenCalledWith(projectConfig, {
            defaultChannelAssignments: undefined,
            sellerChannels: undefined,
            entities,
        });
    });

    it('passes the overrides of Seller detection as sellerChannels', async () => {
        previewChannelsMigrationOfDatabase.mockResolvedValue(previewWithReport);
        await runCommandInHarness(upgradePreviewDefinition, {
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
        const { envelope } = await runCommandInHarness(upgradePreviewDefinition, {
            seller: ['uk'],
            store: ['uk'],
        });
        expect(envelope.status).toBe('error');
        expect(envelope.error?.message).toContain('"uk" is given two kinds');
        expect(previewChannelsMigrationOfDatabase).not.toHaveBeenCalled();
    });

    it('reports a failed preview', async () => {
        previewChannelsMigrationOfDatabase.mockRejectedValue(new Error('no channel table'));
        const { envelope, exitCode } = await runCommandInHarness(upgradePreviewDefinition, {});
        expect(envelope.status).toBe('error');
        expect(envelope.error?.code).toBe(previewFailed.code);
        expect(envelope.error?.message).toContain('no channel table');
        expect(exitCode).toBe(previewFailed.exit);
    });

    it('takes its options from the decisions file, and the flags override them', async () => {
        fs.writeFileSync(
            path.join(project.dir, 'vendure-v4-upgrade.json'),
            JSON.stringify({
                defaultChannelAssignments: 'store',
                sellerChannels: { uk: 'seller' },
                entities: { BuyerAccount: 'PoolScoped' },
            }),
        );
        // The entities of the decisions file win over vendure-v4-entities.json
        fs.writeFileSync(
            path.join(project.dir, 'vendure-v4-entities.json'),
            JSON.stringify({ Brand: 'StoreAware' }),
        );
        previewChannelsMigrationOfDatabase.mockResolvedValue(previewWithReport);
        await runCommandInHarness(upgradePreviewDefinition, {});
        expect(previewChannelsMigrationOfDatabase).toHaveBeenLastCalledWith(projectConfig, {
            defaultChannelAssignments: 'store',
            sellerChannels: { uk: 'seller' },
            entities: { BuyerAccount: 'PoolScoped' },
        });
        await runCommandInHarness(upgradePreviewDefinition, {
            defaultChannelAssignments: 'global',
            store: ['uk'],
        });
        expect(previewChannelsMigrationOfDatabase).toHaveBeenLastCalledWith(projectConfig, {
            defaultChannelAssignments: 'global',
            sellerChannels: { uk: 'store' },
            entities: { BuyerAccount: 'PoolScoped' },
        });
    });

    it('refuses an invalid decisions file', async () => {
        fs.writeFileSync(
            path.join(project.dir, 'vendure-v4-upgrade.json'),
            JSON.stringify({ customerPools: 'everywhere' }),
        );
        const { envelope } = await runCommandInHarness(upgradePreviewDefinition, {});
        expect(envelope.error?.code).toBe('migrate.upgrade-decisions-invalid');
        expect(envelope.error?.message).toContain('customerPools');
        expect(previewChannelsMigrationOfDatabase).not.toHaveBeenCalled();
    });

    it('reads the database of --db-url instead of the one in the config', async () => {
        previewChannelsMigrationOfDatabase.mockResolvedValue(previewWithReport);
        await runCommandInHarness(upgradePreviewDefinition, {
            dbUrl: 'postgres://reader@db.example.com/shop',
        });
        expect(previewChannelsMigrationOfDatabase.mock.calls[0][0]).toEqual({
            dbConnectionOptions: { type: 'postgres', url: 'postgres://reader@db.example.com/shop' },
        });
    });

    it('keeps the entityPrefix and schema of the config with --db-url, and opens SQLite read-only', () => {
        expect(
            previewConnectionOptions({ type: 'postgres', entityPrefix: 'shop_', schema: 'v3' } as never, {
                type: 'postgres',
                url: 'postgres://h/db',
            }),
        ).toEqual({ type: 'postgres', url: 'postgres://h/db', entityPrefix: 'shop_', schema: 'v3' });
        expect(
            previewConnectionOptions({ type: 'better-sqlite3', database: 'shop.sqlite' } as never, undefined),
        ).toEqual({ type: 'better-sqlite3', database: 'shop.sqlite', readonly: true, fileMustExist: true });
    });

    it('never writes', () => {
        expect(upgradePreviewDefinition.behavior).toBe('readonly');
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

    it('renders the report as lists', () => {
        expect(formatChannelsMigrationReport(report)).toEqual([
            'Detected patterns (suggestions only: the migration makes every Channel a Store or a Seller):',
            '  Regions of one brand: at, de',
            '    at and de: 100% of the products in common; they differ in the default tax zone',
            '    Suggestion: Merge into Markets of one Store.',
            'To review:',
            "  Administrators with grants on the default Channel ('global': they get the same grants in every Store):",
            '    head-office@example.com: catalog',
            '  Store Roles with permissions which apply only globally:',
            '    none',
            '  StockLocations which several Stores use (the owner can be changed):',
            '    EU Warehouse: owned by __default_channel__, used by at, de',
            '  Promotions, ShippingMethods and PaymentMethods which are copied to other Stores:',
            '    Promotion welcome: kept in de, copied to at',
            '  Slug conflicts:',
            '    none',
            '  SKU conflicts:',
            '    "MUG" in global: variant ids 1, 7',
            '  Plugin entity rows whose Channels are on two CustomerPools (left as they are):',
            '    none',
        ]);
    });

    it('says when the v3 role tables are gone and nothing was detected', () => {
        const lines = formatChannelsMigrationReport({
            patterns: [],
            review: {
                ...report.review,
                defaultChannelAdmins: null,
                storeRolesWithGlobalOnlyPermissions: null,
            },
        });
        expect(lines.slice(0, 5)).toEqual([
            'Detected patterns (suggestions only: the migration makes every Channel a Store or a Seller):',
            '  none',
            'To review:',
            '  Administrators with grants on the default Channel:',
            '    the v3 role tables are gone',
        ]);
    });
});
