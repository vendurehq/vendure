import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { ID, idsAreEqual, StockLocation, StoreService, TransactionalConnection } from '@vendure/core';
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import {
    buildChannelsMigrationReport,
    migrateChannelsFromV3,
    prepareChannelsMigration,
    previewChannelsMigration,
    previewRoleAssignmentMigration,
    removeLegacyChannelTables,
} from '@vendure/core/upgrade';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { chooseStockLocationOwner } from '../src/migration-utils/v4_0_stock_location_owners';

import { LoadedFixture, loadFixture, summarizeChannels } from './fixtures/v3-channels';
import { multiBranch } from './fixtures/v3-channels/multi-branch';
import { V3ChannelEntity } from './fixtures/v3-channels/v3-channel-tables';
import { countMigratedRows, rewindChannelsToV3, runGeneratedV4Statements } from './utils/channels-v3';

const silent = { info: () => undefined, warn: () => undefined };

describe('migrateChannelsFromV3() with multi-branch quick-commerce archetype', () => {
    let loaded: LoadedFixture;
    let queryRunner: QueryRunner;

    beforeAll(async () => {
        loaded = await loadFixture({ ...multiBranch, name: 'multi_branch_channels' }, testConfig());
        queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
        await rewindChannelsToV3(queryRunner);
        // loadFixture() creates StockLocations with ownerStoreId = 1 (the default Store);
        // clear ownerStoreId so migrateStockLocationOwners() runs against true v3 rows.
        const esc = (name: string) => queryRunner.connection.driver.escape(name);
        await queryRunner.query(`UPDATE ${esc('stock_location')} SET ${esc('ownerStoreId')} = NULL`);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await queryRunner?.release();
        await loaded?.server.destroy();
    });

    it('chooseStockLocationOwner() assigns each branch StockLocation to its branch, not head office', async () => {
        const manager = queryRunner.manager;
        const defaultChannel = await manager
            .getRepository(V3ChannelEntity)
            .findOneOrFail({ where: { code: V3_DEFAULT_CHANNEL_CODE } });
        const locations = await manager.getRepository(StockLocation).find({ order: { name: 'ASC' } });
        const channels = await manager.getRepository(V3ChannelEntity).find();
        // The v3 assignments, which the rewind put back in the v3 table
        const esc = (name: string) => queryRunner.connection.driver.escape(name);
        const rows: Array<{ stockLocationId: ID; channelId: ID }> = await queryRunner.query(
            `SELECT ${esc('stockLocationId')}, ${esc('channelId')} FROM ${esc('stock_location_channels_channel')}`,
        );
        const chosen = locations.map(location => {
            const ordered = channels
                .filter(c =>
                    rows.some(
                        r => idsAreEqual(r.stockLocationId, location.id) && idsAreEqual(r.channelId, c.id),
                    ),
                )
                .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
            const { owner, shared } = chooseStockLocationOwner(ordered, defaultChannel);
            return { name: location.name, ownerCode: owner.code, shared };
        });
        expect(chosen).toEqual([
            { name: 'Default Stock Location', ownerCode: '__default_channel__', shared: false },
            { name: 'East Branch Stock', ownerCode: 'branch-east', shared: false },
            { name: 'North Branch Stock', ownerCode: 'branch-north', shared: false },
            { name: 'South Branch Stock', ownerCode: 'branch-south', shared: false },
            { name: 'West Branch Stock', ownerCode: 'branch-west', shared: false },
        ]);
    });

    it('previewRoleAssignmentMigration() distinguishes head-office, per-branch, and multi-branch roles', async () => {
        const globalPreview = await previewRoleAssignmentMigration(queryRunner, {
            defaultChannelAssignments: 'global',
        });
        expect(globalPreview.defaultChannelGrants.defaultChannelAssignments).toBe('global');
        expect(globalPreview.defaultChannelGrants.users.map(u => u.identifier).sort()).toEqual([
            'catalog-hq@example.com',
            'head-office@example.com',
        ]);
        // Only roles spanning >1 Channel become global: area-manager spans branch-north + branch-south.
        // Single-branch staff/rider roles become Store-owned.
        expect(globalPreview.rolesBecomingGlobal.map(r => r.roleCode).sort()).toEqual(['area-manager']);
        expect(globalPreview.storeRolesWithGlobalOnlyPermissions).toEqual([]);

        // With 'store', head-office grants stay on __default_channel__ Store (no widening)
        const storePreview = await previewRoleAssignmentMigration(queryRunner, {
            defaultChannelAssignments: 'store',
        });
        expect(storePreview.defaultChannelGrants.defaultChannelAssignments).toBe('store');
        expect(storePreview.defaultChannelGrants.users.map(u => u.identifier).sort()).toEqual([
            'catalog-hq@example.com',
            'head-office@example.com',
        ]);
    });

    it('buildChannelsMigrationReport() classifies branches as branches (mergeInto: null) and reports shared method copies', async () => {
        const report = await buildChannelsMigrationReport(queryRunner);
        // Physical branches with dedicated per-branch StockLocations and Channel-scoped Roles
        // must be classified as branches (mergeInto: null), not b2bSegments or touchpoints
        expect(report.patterns.map(p => [p.kind, p.channelCodes, p.mergeInto])).toEqual([
            ['branches', ['branch-east', 'branch-north', 'branch-south', 'branch-west'], null],
        ]);
        expect(report.review.sharedStockLocations).toEqual([]);
        expect(report.review.defaultChannelAdmins?.users.map(u => u.identifier).sort()).toEqual([
            'catalog-hq@example.com',
            'head-office@example.com',
        ]);
        expect(
            report.review.methodCopies.map(m => ({
                entity: m.entity,
                name: m.name,
                owner: m.ownerChannelCode,
                copies: m.copyChannelCodes,
            })),
        ).toEqual([
            {
                entity: 'PaymentMethod',
                name: 'card-online',
                owner: '__default_channel__',
                copies: ['branch-east', 'branch-north', 'branch-south', 'branch-west'],
            },
            {
                entity: 'PaymentMethod',
                name: 'cash-on-delivery',
                owner: '__default_channel__',
                copies: ['branch-east', 'branch-north', 'branch-south', 'branch-west'],
            },
            {
                entity: 'Promotion',
                name: 'free-delivery',
                owner: '__default_channel__',
                copies: ['branch-east', 'branch-north', 'branch-south', 'branch-west'],
            },
            {
                entity: 'ShippingMethod',
                name: 'branch-pickup',
                owner: '__default_channel__',
                copies: ['branch-east', 'branch-north', 'branch-south', 'branch-west'],
            },
            {
                entity: 'ShippingMethod',
                name: 'express-delivery',
                owner: '__default_channel__',
                copies: ['branch-east', 'branch-north', 'branch-south', 'branch-west'],
            },
        ]);
        expect(report.review.slugConflicts).toEqual([]);
        expect(report.review.skuConflicts).toEqual([]);
    });

    it(
        'migrateChannelsFromV3() migrates all branches, stock locations, shared methods, roles, prices, and orders',
        async () => {
            const preview = await previewChannelsMigration(queryRunner);
            await prepareChannelsMigration(queryRunner);
            await runGeneratedV4Statements(queryRunner);
            const result = await migrateChannelsFromV3(queryRunner, { log: silent });
            const removal = await removeLegacyChannelTables(queryRunner, { log: silent });
            loaded.server.app.get(StoreService).clearStoreCaches();

            expect(removal.catalogAssignments.notApplied).toEqual([]);
            expect(removal.prices.notApplied).toEqual([]);
            expect(result.after).toEqual(preview.after);
            expect(result.after.stores).toBe(5);
            expect(result.after.ordersByStore).toEqual({
                'branch-east': 2,
                'branch-north': 1,
                'branch-south': 2,
                'branch-west': 1,
            });
            expect(result.steps.stockLocationOwners?.migrated).toBe(5);
            expect(result.steps.stockLocationOwners?.shared).toEqual([]);

            // Verify each branch StockLocation is owned by its branch Store in DB
            const esc = (name: string) => queryRunner.connection.driver.escape(name);
            const stockOwners: Array<{ name: string; storeCode: string }> = await queryRunner.query(
                `SELECT sl.${esc('name')} AS ${esc('name')}, s.${esc('code')} AS ${esc('storeCode')}
                 FROM ${esc('stock_location')} sl
                 INNER JOIN ${esc('store')} s ON s.${esc('id')} = sl.${esc('ownerStoreId')}
                 ORDER BY sl.${esc('name')}`,
            );
            expect(stockOwners).toEqual([
                { name: 'Default Stock Location', storeCode: '__default_channel__' },
                { name: 'East Branch Stock', storeCode: 'branch-east' },
                { name: 'North Branch Stock', storeCode: 'branch-north' },
                { name: 'South Branch Stock', storeCode: 'branch-south' },
                { name: 'West Branch Stock', storeCode: 'branch-west' },
            ]);

            // Verify single-branch staff/rider roles are Store-owned, while area-manager is global
            const roleOwners: Array<{ code: string; storeCode: string | null }> = await queryRunner.query(
                `SELECT r.${esc('code')} AS ${esc('code')}, s.${esc('code')} AS ${esc('storeCode')}
                 FROM ${esc('role')} r
                 LEFT JOIN ${esc('store')} s ON s.${esc('id')} = r.${esc('ownerStoreId')}
                 WHERE r.${esc('code')} IN ('head-office', 'catalog-hq', 'north-staff', 'north-rider', 'south-staff', 'east-staff', 'west-staff', 'area-manager')
                 ORDER BY r.${esc('code')}`,
            );
            expect(roleOwners).toEqual([
                { code: 'area-manager', storeCode: null },
                { code: 'catalog-hq', storeCode: null },
                { code: 'east-staff', storeCode: 'branch-east' },
                { code: 'head-office', storeCode: null },
                { code: 'north-rider', storeCode: 'branch-north' },
                { code: 'north-staff', storeCode: 'branch-north' },
                { code: 'south-staff', storeCode: 'branch-south' },
                { code: 'west-staff', storeCode: 'branch-west' },
            ]);

            // Verify idempotency
            const before = await countMigratedRows(queryRunner);
            const summary = await summarizeChannels(loaded.server);
            const again = await migrateChannelsFromV3(queryRunner, { log: silent });
            await removeLegacyChannelTables(queryRunner, { log: silent });
            expect(again.stepsSkipped).toEqual(['customerPools', 'customerStoreLinks', 'apiKeys']);
            expect(await countMigratedRows(queryRunner)).toEqual(before);
            expect(await summarizeChannels(loaded.server)).toEqual(summary);
        },
        TEST_SETUP_TIMEOUT_MS,
    );
});
