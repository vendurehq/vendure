import { QueryFailedError, QueryRunner } from 'typeorm';

import { assertCustomerPoolsMigrated } from './v4_0_customer_pools';
import { V4DataMigrationRefusal } from './v4_0_data_migration_refusal';
import { assertGlobalStockSettingsMigrated } from './v4_0_global_stock_settings';
import { assertOrderPricingSnapshotComplete } from './v4_0_order_pricing_upgrade';
import { assertOrderStoresMigrated } from './v4_0_order_stores';
import { assertRoleAssignmentDataMigrated } from './v4_0_role_assignments';
import { assertCatalogAssignmentsMigrated } from './v4_0_stores_catalog';
import { assertStoreMirrorWritten, findChannelsWithoutStore } from './v4_0_stores_mirror';
import { assertProductVariantPricesMigrated } from './v4_0_stores_prices';

/**
 * @description
 * The command which upgrades a v3 database, named by every refusal to start.
 *
 * @internal
 */
export const V4_UPGRADE_HINT =
    'Upgrade the database with "npx vendure migrate upgrade", which generates and runs the v4 ' +
    'migration, or call migrateChannelsFromV3() from your own v4 migration. See ' +
    'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration';

/**
 * @description
 * The checks of {@link checkV4DataMigrations}, in the order it runs them.
 *
 * @internal
 */
export const V4_DATA_MIGRATION_CHECKS: V4DataMigrationCheck[] = [
    'stock-settings',
    'order-pricing',
    'customer-pools',
    'order-stores',
    'stores',
    'role-assignments',
    'catalog',
    'prices',
];

/**
 * @description
 * The data migration which a {@link V4DataMigrationFinding} is about.
 *
 * @docsCategory migration
 * @docsPage checkV4DataMigrations
 * @since 4.0.0
 */
export type V4DataMigrationCheck =
    | 'stock-settings'
    | 'order-pricing'
    | 'customer-pools'
    | 'order-stores'
    | 'stores'
    | 'role-assignments'
    | 'catalog'
    | 'prices';

/**
 * @description
 * A result of {@link checkV4DataMigrations}.
 *
 * @docsCategory migration
 * @docsPage checkV4DataMigrations
 * @since 4.0.0
 */
export interface V4DataMigrationFinding {
    check: V4DataMigrationCheck;
    /**
     * `refusal`: Vendure v4 does not start until the data migration has run. `warning`: it starts,
     * and logs the message.
     */
    severity: 'refusal' | 'warning';
    /** What is missing, and the helper or step which fixes it. */
    message: string;
}

/**
 * @description
 * Checks that the v4 data migrations have run on a database upgraded from v3, and returns what is
 * missing. These are the checks with which Vendure v4 refuses to start, in the order it runs them:
 * the stock settings, the order pricing snapshot, the CustomerPools, the Stores of the Orders, the
 * Stores, Markets and SalesChannels of the Channels, the role assignments, the catalog and the
 * prices. A database which v4 created, or which is fully migrated, gives no findings.
 *
 * It only reads, so it is safe to run against production, for example after the migration has run.
 * A check refuses with a {@link V4DataMigrationRefusal}. Any other error, such as a failed query, is
 * thrown. After a refusal, a failed query ends the checks instead, since the checks which follow
 * need the tables of the earlier migration steps; the refusals found so far are returned.
 *
 * Pass `checks` to run only some of the checks, in the same order.
 *
 * Vendure does not migrate data on startup. Upgrade the database with
 * `npx vendure migrate upgrade`, or call `migrateChannelsFromV3()` from your own v4 migration.
 *
 * @example
 * ```ts
 * import { checkV4DataMigrations } from '\@vendure/core';
 *
 * const queryRunner = dataSource.createQueryRunner();
 * try {
 *     for (const finding of await checkV4DataMigrations(queryRunner)) {
 *         console.log(`${finding.severity} (${finding.check}): ${finding.message}`);
 *     }
 * } finally {
 *     await queryRunner.release();
 * }
 * ```
 *
 * @docsCategory migration
 * @docsPage checkV4DataMigrations
 * @docsWeight 0
 * @since 4.0.0
 */
export async function checkV4DataMigrations(
    queryRunner: QueryRunner,
    options: { checks?: V4DataMigrationCheck[] } = {},
): Promise<V4DataMigrationFinding[]> {
    const findings: V4DataMigrationFinding[] = [];
    const checks: Array<[V4DataMigrationCheck, (warn: (message: string) => void) => Promise<void>]> = [
        ['stock-settings', () => assertGlobalStockSettingsMigrated(queryRunner)],
        ['order-pricing', warn => assertOrderPricingSnapshotComplete(queryRunner, { warn })],
        ['customer-pools', () => assertCustomerPoolsMigrated(queryRunner)],
        ['order-stores', warn => assertOrderStoresMigrated(queryRunner, { warn })],
        ['stores', warn => checkStores(queryRunner, warn)],
        ['role-assignments', () => assertRoleAssignmentDataMigrated(queryRunner)],
        ['catalog', () => assertCatalogAssignmentsMigrated(queryRunner)],
        ['prices', () => assertProductVariantPricesMigrated(queryRunner)],
    ];
    for (const [check, run] of checks) {
        if (options.checks && !options.checks.includes(check)) {
            continue;
        }
        try {
            await run(message => findings.push({ check, severity: 'warning', message }));
        } catch (e: unknown) {
            if (e instanceof V4DataMigrationRefusal) {
                findings.push({ check, severity: 'refusal', message: e.message });
                continue;
            }
            if (e instanceof QueryFailedError && findings.some(f => f.severity === 'refusal')) {
                break;
            }
            throw e;
        }
    }
    return findings;
}

async function checkStores(queryRunner: QueryRunner, warn: (message: string) => void): Promise<void> {
    await assertStoreMirrorWritten(queryRunner);
    const channelIds = await findChannelsWithoutStore(queryRunner);
    if (channelIds.length) {
        warn(
            `Channel(s) ${channelIds.join(', ')} have no Store, Market or SalesChannel. A v3 server ` +
                'created them. Vendure writes them on startup, or when the Channel is saved.',
        );
    }
}

/**
 * Runs {@link checkV4DataMigrations}, or only the given `checks`, on startup: passes the warnings to `warn`, and throws one
 * error which lists every refusal and names the command which upgrades the database.
 *
 * @internal
 */
export async function assertV4DataMigrationsComplete(
    queryRunner: QueryRunner,
    options: { warn: (message: string) => void; checks?: V4DataMigrationCheck[] },
): Promise<void> {
    const findings = await checkV4DataMigrations(queryRunner, { checks: options.checks });
    for (const finding of findings) {
        if (finding.severity === 'warning') {
            options.warn(finding.message);
        }
    }
    const refusals = findings.filter(f => f.severity === 'refusal');
    if (refusals.length) {
        throw new Error(
            'Vendure v4 cannot start: the data of this database has not been migrated from v3.\n' +
                refusals.map(r => `- ${r.message}`).join('\n') +
                `\n${V4_UPGRADE_HINT}`,
        );
    }
}
