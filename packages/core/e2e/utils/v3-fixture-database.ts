import {
    dropV3Fixture,
    fixtureDbOf,
    LoadedV3Fixture,
    loadV3Fixture,
    V3FixtureManifest,
} from '@tools/e2e/v3-fixtures';
import { initializeDataSource } from '@vendure/core/dist/connection/initialize-data-source';
import { DataSource, DataSourceOptions } from 'typeorm';

export interface OpenedV3Fixture {
    /** A DataSource with the v4 entities on the database that the v3 release wrote. */
    source: DataSource;
    manifest: V3FixtureManifest;
    /** Closes the DataSource and drops the database. */
    close(): Promise<void>;
}

/**
 * Loads a database that a Vendure 3 release from npm wrote (see `tools/e2e/v3-fixtures`) into a
 * new database of the spec's database type, and opens it with the entities of `entitySource`, as
 * `vendure migrate` would open it with the v4 config. `entitySource` is the DataSource of the
 * spec's test server, whose config declares the fixture's custom fields
 * (`V3_FIXTURE_CUSTOM_FIELDS`). Neither synchronizes nor runs migrations.
 *
 * @param minor - the v3 minor, such as `'3.8'`
 * @param name - the name of the database, unique among the specs
 * @param sqliteDir - the folder of the SQLite copy, such as the spec's `__data__` folder
 */
export async function openV3Fixture(
    minor: string,
    entitySource: DataSource,
    { name, sqliteDir }: { name: string; sqliteDir?: string },
): Promise<OpenedV3Fixture> {
    const loaded: LoadedV3Fixture = await loadV3Fixture(minor, fixtureDbOf(), { name, sqliteDir });
    let source: DataSource;
    try {
        source = await initializeDataSource({
            ...entitySource.options,
            ...loaded.dbConnectionOptions,
            synchronize: false,
            migrationsRun: false,
            migrations: [],
        } as DataSourceOptions);
    } catch (e) {
        await dropV3Fixture(loaded);
        throw e;
    }
    return {
        source,
        manifest: loaded.manifest,
        close: async () => {
            try {
                await source.destroy();
            } finally {
                await dropV3Fixture(loaded);
            }
        },
    };
}
