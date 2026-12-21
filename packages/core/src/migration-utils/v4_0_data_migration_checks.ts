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
 * How to upgrade a v3 database, named by every refusal to start.
 *
 * @internal
 */
export const V4_UPGRADE_HINT =
    'Upgrade the database as the v3 to v4 database migration guide describes: ' +
    'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration#running-the-migration. ' +
    '"npx vendure migrate upgrade status" reports which steps are left, and "npx vendure migrate ' +
    'upgrade preview" what the Channels migration writes. To migrate by hand, call ' +
    'migrateChannelsFromV3() from your v4 migration.';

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
 * Vendure does not migrate data on startup. Upgrade the database as the v3 to v4 database
 * migration guide describes. `npx vendure migrate upgrade status` reports which steps are left.
 *
 * @example
 * ```ts
 * import { checkV4DataMigrations } from '\@vendure/core/upgrade';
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
    return runChecks(queryRunner, options);
}

async function runChecks(
    queryRunner: QueryRunner,
    options: {
        checks?: V4DataMigrationCheck[];
        /** Receives the Channels without a Store, instead of a warning about them. */
        onChannelsWithoutStore?: (channelIds: string[]) => void;
    },
): Promise<V4DataMigrationFinding[]> {
    const findings: V4DataMigrationFinding[] = [];
    const checks: Array<[V4DataMigrationCheck, (warn: (message: string) => void) => Promise<void>]> = [
        ['stock-settings', () => assertGlobalStockSettingsMigrated(queryRunner)],
        ['order-pricing', warn => assertOrderPricingSnapshotComplete(queryRunner, { warn })],
        ['customer-pools', () => assertCustomerPoolsMigrated(queryRunner)],
        ['order-stores', warn => assertOrderStoresMigrated(queryRunner, { warn })],
        ['stores', warn => checkStores(queryRunner, options.onChannelsWithoutStore ?? warnAbout(warn))],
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

function warnAbout(warn: (message: string) => void) {
    return (channelIds: string[]) =>
        warn(
            `Channel(s) ${channelIds.join(', ')} have no Store, Market or SalesChannel. A v3 server ` +
                'created them. Vendure writes them on startup, or when the Channel is saved.',
        );
}

async function checkStores(
    queryRunner: QueryRunner,
    onChannelsWithoutStore: (channelIds: string[]) => void,
): Promise<void> {
    await assertStoreMirrorWritten(queryRunner);
    const channelIds = await findChannelsWithoutStore(queryRunner);
    if (channelIds.length) {
        onChannelsWithoutStore(channelIds);
    }
}

/**
 * Runs the checks of {@link checkV4DataMigrations} on startup, in one pass, and throws one error
 * which lists every refusal and names the command which upgrades the database. The warnings go to
 * `warn`.
 *
 * When only the prices check refuses, or none does, it passes the Channels which a v3 server
 * created during a rolling deployment to `writeStoresOfNewChannels`, and then runs the prices check
 * again, since that check counts a Channel without a Store as not migrated. Nothing is written
 * while an earlier data migration has not run.
 *
 * @internal
 */
export async function assertV4DataMigrationsComplete(
    queryRunner: QueryRunner,
    options: {
        warn: (message: string) => void;
        writeStoresOfNewChannels: (channelIds: string[]) => Promise<void>;
    },
): Promise<void> {
    let channelsWithoutStore: string[] = [];
    let findings = await runChecks(queryRunner, {
        onChannelsWithoutStore: channelIds => (channelsWithoutStore = channelIds),
    });
    const blocking = findings.filter(f => f.severity === 'refusal' && f.check !== 'prices');
    if (!blocking.length && channelsWithoutStore.length) {
        await options.writeStoresOfNewChannels(channelsWithoutStore);
        findings = [
            ...findings.filter(f => f.check !== 'prices'),
            ...(await runChecks(queryRunner, { checks: ['prices'] })),
        ];
    }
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
