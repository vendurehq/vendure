/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { testConfig } from '@tools/e2e/test-config';
import { V3_FIXTURE_BUILD_TIMEOUT_MS, V3_FIXTURE_CUSTOM_FIELDS } from '@tools/e2e/v3-fixtures';
import {
    checkV4DataMigrations,
    mergeConfig,
    previewChannelsMigration,
    PriceList,
    Store,
} from '@vendure/core';
import {
    V4UpgradeVerification,
    verifyV4Upgrade,
    writeMigrationFiles,
    writeV4UpgradeFinishMigration,
} from '@vendure/core/dist/migrate';
import type { V4UpgradeDecisions } from '@vendure/core/dist/migration-utils/v4_0_upgrade_decisions';
import fs from 'fs-extra';
import path from 'path';
import { IsNull } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setUpOrderPricingUpgradeTests } from './utils/order-pricing-upgrade-utils';
import { OpenedV3Fixture, openV3Fixture } from './utils/v3-fixture-database';

/**
 * The checks of `vendure migrate upgrade verify` and the migration of `vendure migrate upgrade
 * finish`, on a database that a real Vendure 3.8 release wrote (tools/e2e/v3-fixtures), upgraded
 * with a rolling deployment: the generated migrations keep the v3 tables, and the finish migration
 * drops them once the last v3 server has stopped.
 */
describe('Verify and finish the upgrade of a v3 database', () => {
    const { ds, migrationsDir, runMigrations } = setUpOrderPricingUpgradeTests(
        'v3-upgrade-verify-finish',
        // The custom fields of the database that Vendure 3.8 wrote
        mergeConfig(testConfig(), { customFields: V3_FIXTURE_CUSTOM_FIELDS }),
    );
    // The fixture's pure Seller, bobs-parts, keeps its Store, which its Orders reference, while its
    // base PriceLists move to the Seller. The prices check finds its prices in the Seller's lists.
    const decisions: V4UpgradeDecisions = { rolling: true };

    let fixture: OpenedV3Fixture;
    let predicted: Awaited<ReturnType<typeof previewChannelsMigration>>['after'];
    let rolling: V4UpgradeVerification;

    beforeAll(async () => {
        fixture = await openV3Fixture('3.8', ds(), {
            name: 'v3_upgrade_verify_finish_v3_8',
            sqliteDir: migrationsDir,
        });
        const queryRunner = fixture.source.createQueryRunner();
        try {
            predicted = (
                await previewChannelsMigration(queryRunner, { sellerChannels: decisions.sellerChannels })
            ).after;
        } finally {
            await queryRunner.release();
        }
    }, V3_FIXTURE_BUILD_TIMEOUT_MS);

    afterAll(async () => {
        await fixture?.close();
    });

    it('runs the upgrade migrations of a rolling deployment', async () => {
        const dir = path.join(migrationsDir, 'upgrade');
        await writeMigrationFiles(fixture.source, {
            name: 'v4-upgrade',
            outputDir: dir,
            v4Upgrade: decisions,
        });
        const files = (await fs.readdir(dir)).sort().map(file => path.join(dir, file));
        expect(files.map(f => path.basename(f).replace(/^\d+-/, ''))).not.toContain(
            'v4-upgrade-4-deferred-schema.ts',
        );

        expect(await runMigrations(files, fixture.source)).toHaveLength(files.length);

        rolling = await verifyV4Upgrade(fixture.source);
    });

    it('finds no data migration missing while the v3 tables are kept', () => {
        expect(rolling.dataMigrations).toEqual([]);
    });

    it("finds the prices of the pure Seller in the Seller's base PriceList", async () => {
        const queryRunner = fixture.source.createQueryRunner();
        try {
            const bobsParts = fixture.manifest.channels.find(c => c.code === 'bobs-parts')!;
            expect(bobsParts.sellerKind).toBe('seller');
            // Its Orders keep its Store, but its base PriceLists moved to the Seller
            expect(await queryRunner.manager.getRepository(Store).existsBy({ code: 'bobs-parts' })).toBe(
                true,
            );
            // The v3 channel table, which v4 has no entity of
            const esc = (name: string) => fixture.source.driver.escape(name);
            const channel: { sellerId: string | number } = await queryRunner.manager
                .createQueryBuilder()
                .select(`c.${esc('sellerId')}`, 'sellerId')
                .from('channel', 'c')
                .where(`c.${esc('id')} = :id`, { id: bobsParts.id })
                .getRawOne();
            const lists = await queryRunner.manager.getRepository(PriceList).findBy({
                ownerSellerId: channel.sellerId,
                ownerStoreId: IsNull(),
                isBase: true,
            });
            expect(lists.length).toBeGreaterThan(0);
            expect(await checkV4DataMigrations(queryRunner, { checks: ['prices'] })).toEqual([]);
        } finally {
            await queryRunner.release();
        }
    });

    it('finds the schema in sync, without the changes which the finish migration makes', () => {
        // removeLegacyChannelTables() makes order.storeId NOT NULL, which on SQLite rebuilds the
        // order table. The join table statements of the finish migration are listed apart, and the
        // fixture has none: TypeORM does not drop a join table which no entity maps.
        expect(rolling.schemaChanges).toEqual([]);
        expect(rolling.deferredSchemaChanges).toEqual([]);
        expect(rolling.timestampColumns).toBe(0);
    });

    it('counts what the preview predicted', () => {
        expect(rolling.counts).toEqual({
            stores: predicted.stores,
            markets: predicted.markets,
            salesChannels: predicted.salesChannels,
            sellerListings: predicted.sellerListings,
            ordersByStore: predicted.ordersByStore,
        });
    });

    it('lists the SKU conflicts of the fixture', () => {
        expect(rolling.skuConflicts?.map(c => c.sku)).toEqual(['MUG']);
    });

    it('writes and runs the finish migration', async () => {
        // The fixture's Supplier plugin entity is not in the entity mapping, so its v3 join table
        // would be kept, and with it the channel table. Its owner drops it after migrating its rows.
        const dropper = fixture.source.createQueryRunner();
        try {
            await dropper.dropTable('supplier_channels_channel');
        } finally {
            await dropper.release();
        }
        const dir = path.join(migrationsDir, 'finish');
        const file = await writeV4UpgradeFinishMigration(fixture.source, {
            name: 'v4-upgrade-finish',
            outputDir: dir,
            v4Upgrade: decisions,
        });
        expect(file).toBeDefined();
        const content = await fs.readFile(file!, 'utf-8');
        expect(content).toContain('await removeLegacyChannelTables(queryRunner);');
        expect(content).toContain('at the end of a rolling deployment');

        expect(await runMigrations([file!], fixture.source)).toHaveLength(1);

        const queryRunner = fixture.source.createQueryRunner();
        try {
            expect(await queryRunner.hasTable('channel')).toBe(false);
            expect(await queryRunner.hasTable('product_variant_price')).toBe(false);
        } finally {
            await queryRunner.release();
        }
    });

    it('verifies the finished upgrade', async () => {
        const finished = await verifyV4Upgrade(fixture.source);

        expect(finished.dataMigrations).toEqual([]);
        // The Store of bobs-parts, which its Orders keep, is counted once the finish migration has
        // dropped v4_seller_channel, which names it as a pure Seller's Store
        expect(finished.counts).toEqual({
            ...rolling.counts,
            stores: rolling.counts!.stores + 1,
            markets: rolling.counts!.markets + 1,
        });
        expect(finished.schemaChanges).toEqual([]);
        expect(finished.deferredSchemaChanges).toEqual([]);
    });

    it('writes no second finish migration', async () => {
        expect(
            await writeV4UpgradeFinishMigration(fixture.source, {
                name: 'v4-upgrade-finish',
                outputDir: path.join(migrationsDir, 'finish-again'),
                v4Upgrade: decisions,
            }),
        ).toBeUndefined();
        expect(await fs.pathExists(path.join(migrationsDir, 'finish-again'))).toBe(false);
    });
});
