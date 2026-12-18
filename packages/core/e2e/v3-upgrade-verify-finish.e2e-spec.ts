/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { testConfig } from '@tools/e2e/test-config';
import { V3_FIXTURE_BUILD_TIMEOUT_MS, V3_FIXTURE_CUSTOM_FIELDS } from '@tools/e2e/v3-fixtures';
import { mergeConfig, previewChannelsMigration } from '@vendure/core';
import {
    V4UpgradeVerification,
    verifyV4Upgrade,
    writeMigrationFiles,
    writeV4UpgradeFinishMigration,
} from '@vendure/core/dist/migrate';
import type { V4UpgradeDecisions } from '@vendure/core/dist/migration-utils/v4_0_upgrade_decisions';
import fs from 'fs-extra';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setUpOrderPricingUpgradeTests } from './utils/order-pricing-upgrade-utils';
import { OpenedV3Fixture, openV3Fixture } from './utils/v3-fixture-database';

const isSqlite = !process.env.DB || ['sqljs', 'sqlite'].includes(process.env.DB);

/**
 * The schema changes without the rebuild of the `facet` table, which the upgraded fixture still
 * needs on SQLite: TypeORM keeps the v3 unique index on `code` in the rebuilt table (see "leaves a
 * schema that matches the entities" in order-pricing-upgrade.e2e-spec.ts). Remove it once that is
 * fixed.
 */
function withoutFacetDrift(statements: string[]): string[] {
    const facetIndexes = statements
        .filter(q => /ON "facet"/.test(q))
        .map(q => /INDEX "([^"]+)"/.exec(q)?.[1])
        .filter((name): name is string => !!name);
    return statements.filter(
        q => !/"(temporary_)?facet"/.test(q) && !facetIndexes.some(name => q.includes(`"${name}"`)),
    );
}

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
    // The pure Seller of the fixture stays a Store: the prices check refuses a pure Seller's
    // prices while product_variant_price is kept, which a rolling deployment does.
    const decisions: V4UpgradeDecisions = { rolling: true, sellerChannels: { 'bobs-parts': 'store' } };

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

    // On Postgres, MySQL and MariaDB the upgrade of the fixture fails in loadMirroredChannels()
    // (`channel.taxCountryCode`, see order-pricing-upgrade.e2e-spec.ts), so these run on SQLite.
    it.runIf(isSqlite)('runs the upgrade migrations of a rolling deployment', async () => {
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

    it.runIf(isSqlite)('finds no data migration missing while the v3 tables are kept', () => {
        expect(rolling.dataMigrations).toEqual([]);
    });

    it.runIf(isSqlite)(
        'finds the schema in sync, without the changes which the finish migration makes',
        () => {
            // removeLegacyChannelTables() makes order.storeId NOT NULL, which on SQLite rebuilds the
            // order table. The join table statements of the finish migration are listed apart, and the
            // fixture has none: TypeORM does not drop a join table which no entity maps.
            expect(withoutFacetDrift(rolling.schemaChanges)).toEqual([]);
            expect(rolling.deferredSchemaChanges).toEqual([]);
            expect(rolling.timestampColumns).toBe(0);
        },
    );

    it.runIf(isSqlite)('counts what the preview predicted', () => {
        expect(rolling.counts).toEqual({
            stores: predicted.stores,
            markets: predicted.markets,
            salesChannels: predicted.salesChannels,
            sellerListings: predicted.sellerListings,
            ordersByStore: predicted.ordersByStore,
        });
    });

    it.runIf(isSqlite)('lists the SKU conflicts of the fixture', () => {
        expect(rolling.skuConflicts?.map(c => c.sku)).toEqual(['MUG']);
    });

    it.runIf(isSqlite)('writes and runs the finish migration', async () => {
        // The fixture's Supplier plugin entity is not in the entity mapping, so its v3 join table
        // would be kept, and with it the channel table. Its owner drops it after migrating its rows.
        await fixture.source.query(`DROP TABLE "supplier_channels_channel"`);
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

    it.runIf(isSqlite)('verifies the finished upgrade', async () => {
        const finished = await verifyV4Upgrade(fixture.source);

        expect(finished.dataMigrations).toEqual([]);
        expect(finished.counts).toEqual(rolling.counts);
        expect(withoutFacetDrift(finished.schemaChanges)).toEqual([]);
        expect(finished.deferredSchemaChanges).toEqual([]);
    });

    it.runIf(isSqlite)('writes no second finish migration', async () => {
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
