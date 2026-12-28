import { DataSource, DataSourceOptions, EntityMetadata } from 'typeorm';

import { Logger } from '../config/logger/vendure-logger';
import { getStoreAssignmentEntities } from '../entity/store-assignment/store-assignment-registry';
import { isV3ChannelSchema } from '../migration-utils/v4_0_channels';
import { assertNoCustomersWithoutPoolToSynchronize } from '../migration-utils/v4_0_customer_pools';
import { V4_UPGRADE_HINT } from '../migration-utils/v4_0_data_migration_checks';
import { assertEntityIdColumnsMigrated } from '../migration-utils/v4_0_entity_id_foreign_keys';
import { assertNoV3OrdersToSynchronize } from '../migration-utils/v4_0_order_pricing_upgrade';
import {
    findTimestampColumnsToMigrate,
    findTimestamptzColumnsDeclaredAsTimestamp,
} from '../migration-utils/v4_0_timestamptz';

import { isMysqlDatabase, isPostgresDatabase } from './database-type';
import { alignOwnerMetadata, createMissingOwnerChecks } from './owner-metadata';
import { getDriverTimezone, isUtcTimezone } from './timezone-utils';

/**
 * @description
 * Creates and initializes a TypeORM DataSource, like `new DataSource(options).initialize()`, but
 * applies {@link alignOwnerMetadata} after the entity
 * metadata is built and before migrations and schema synchronization run. After schema
 * synchronization it adds the owner checks which TypeORM does not create on MySQL and MariaDB.
 *
 * It keeps TypeORM's behaviour otherwise: `dropSchema` runs during initialization, then
 * `migrationsRun`, then `synchronize`, and the DataSource is destroyed if any of them fails.
 */
export async function initializeDataSource(options: DataSourceOptions): Promise<DataSource> {
    const dataSource = new DataSource({ ...options, synchronize: false, migrationsRun: false });
    pinMysqlSessionTimezone(dataSource);
    await dataSource.initialize();
    try {
        alignOwnerMetadata(dataSource);
        // Restore the configured values, which other code reads from the DataSource
        Object.assign(dataSource.options, {
            synchronize: options.synchronize,
            migrationsRun: options.migrationsRun,
        });
        if (options.migrationsRun) {
            await dataSource.runMigrations({ transaction: options.migrationsTransactionMode });
        }
        if (options.synchronize) {
            await refuseToSynchronizeV3Database(dataSource);
            await assertDateColumnTypesMatch(dataSource);
            await assertEntityIdColumnsReady(dataSource);
            await refuseToSynchronizeV3Orders(dataSource);
            await dataSource.synchronize();
            await createMissingOwnerChecks(dataSource);
        }
    } catch (e) {
        if (dataSource.isInitialized) {
            await dataSource.destroy().catch(() => {
                /* the original error is more useful */
            });
        }
        throw e;
    }
    return dataSource;
}

/**
 * MySQL and MariaDB fill `createdAt`/`updatedAt` with `CURRENT_TIMESTAMP` in the session
 * `time_zone`, while the driver writes all other dates in the TypeORM `timezone` option (Vendure
 * default `'Z'`). When the server `time_zone` is not UTC, the two disagree (#1375). So when the
 * driver writes UTC, every new pooled connection sets its session `time_zone` to UTC too.
 *
 * Exported for testing.
 */
export function pinMysqlSessionTimezone(dataSource: DataSource) {
    if (!isMysqlDatabase(dataSource.options.type)) {
        return;
    }
    if (!isUtcTimezone(getDriverTimezone(dataSource.options))) {
        return;
    }
    const driver = dataSource.driver as any;
    const mysql = driver.mysql;
    // The aurora-mysql driver uses the RDS Data API and has no connection pool to hook into.
    // checkDatabaseTimezone() warns when its session time_zone is not UTC.
    if (!mysql || typeof mysql.createPool !== 'function') {
        return;
    }
    const onConnection = (connection: any) =>
        connection.query("SET time_zone = '+00:00'", (error?: Error) => {
            if (error) {
                Logger.error(
                    `Could not set the MySQL session time_zone to UTC: ${error.message}. createdAt and ` +
                        'updatedAt of rows written on this connection follow the server time_zone.',
                    'TypeORM',
                );
            }
        });
    driver.mysql = Object.assign(Object.create(mysql), {
        createPool: (...args: any[]) => {
            const pool = mysql.createPool(...args);
            pool.on('connection', onConnection);
            return pool;
        },
        // With `replication`, the cluster creates one pool per node in `add()`, and the cluster
        // itself emits no 'connection' event.
        createPoolCluster: (...args: any[]) => {
            const cluster = mysql.createPoolCluster(...args);
            const add = cluster.add.bind(cluster);
            cluster.add = (...addArgs: any[]) => {
                const before = new Set(Object.keys(cluster._nodes ?? {}));
                const result = add(...addArgs);
                for (const [id, node] of Object.entries<any>(cluster._nodes ?? {})) {
                    if (!before.has(id)) {
                        node.pool?.on?.('connection', onConnection);
                    }
                }
                return result;
            };
            return cluster;
        },
    });
}

/**
 * Refuse to synchronize a database which Vendure v3 created: the upgrade to v4 migrates data,
 * which synchronizing the schema cannot do. Synchronizing first would also drop v3 columns and
 * tables which the data migrations read. The v4 migration upgrades it, and creates the `store`
 * table, after which the database is synchronized as usual.
 */
async function refuseToSynchronizeV3Database(dataSource: DataSource) {
    const queryRunner = dataSource.createQueryRunner();
    try {
        if (await isV3ChannelSchema(queryRunner)) {
            throw new Error(
                'This database was created by Vendure v3, and dbConnectionOptions.synchronize cannot ' +
                    'upgrade it: the upgrade migrates data, which synchronizing the schema would drop. ' +
                    `Set synchronize to false for the upgrade. ${V4_UPGRADE_HINT}`,
            );
        }
    } finally {
        await queryRunner.release();
    }
}

/**
 * Refuse to synchronize a v3 database until the v4 entity id migration has run: synchronizing would
 * drop and re-create the id columns whose type changes under the UUID strategy, and could not add
 * the new foreign keys while rows refer to deleted rows. See prepareEntityIdForeignKeys().
 */
async function assertEntityIdColumnsReady(dataSource: DataSource) {
    const queryRunner = dataSource.createQueryRunner();
    try {
        await assertEntityIdColumnsMigrated(queryRunner);
    } finally {
        await queryRunner.release();
    }
}

/**
 * Synchronizing a database with v3 orders would give them all totals of 0 (see
 * assertNoV3OrdersToSynchronize()), and one with v3 Customers fails on the NOT NULL poolId (see
 * assertNoCustomersWithoutPoolToSynchronize()).
 */
async function refuseToSynchronizeV3Orders(dataSource: DataSource) {
    const queryRunner = dataSource.createQueryRunner();
    try {
        await assertNoV3OrdersToSynchronize(queryRunner);
        await assertNoCustomersWithoutPoolToSynchronize(queryRunner);
    } finally {
        await queryRunner.release();
    }
}

/**
 * TypeORM changes a column between `timestamp` and `timestamptz` by dropping and re-adding it, which
 * deletes the stored dates. Refuse to synchronize while any date column's type differs from the
 * entity metadata, e.g. on the first v4 start against a v3 database. The upgrade converts them with
 * a migration (see the v4 "Date and time columns" guide).
 */
async function assertDateColumnTypesMatch(dataSource: DataSource) {
    if (!isPostgresDatabase(dataSource.options.type)) {
        return;
    }
    const queryRunner = dataSource.createQueryRunner();
    try {
        const mismatched = [
            ...(await findTimestampColumnsToMigrate(queryRunner)),
            ...(await findTimestamptzColumnsDeclaredAsTimestamp(queryRunner)),
        ];
        if (mismatched.length) {
            const { table, column } = mismatched[0];
            throw new Error(
                `The database type of ${mismatched.length} date columns (e.g. "${table}"."${column}") differs ` +
                    'from entityOptions.timestampColumnType. Synchronizing would drop and re-create them, ' +
                    'which deletes their data. Set synchronize to false and run a migration which calls ' +
                    'migrateTimestampColumnsToTimestamptz() (or revertTimestamptzMigration()). See the ' +
                    'v4 "Date and time columns" migration guide.',
            );
        }
    } finally {
        await queryRunner.release();
    }
}
