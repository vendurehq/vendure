import { VendureConfig } from '@vendure/core';
import { preBootstrapConfig } from '@vendure/core/dist/bootstrap';
import { initializeDataSource } from '@vendure/core/dist/connection/initialize-data-source';
import { DataSource } from 'typeorm';

/* eslint-disable no-console */
/* eslint-disable @typescript-eslint/no-floating-promises */
/**
 * Clears all tables in the database specified by the connectionOptions
 */
export async function clearAllTables(config: VendureConfig, logging = true) {
    if (logging) {
        console.log('Clearing all tables...');
    }
    config = await preBootstrapConfig(config);
    const entityIdStrategy = config.entityOptions?.entityIdStrategy;
    let connection: DataSource | undefined;
    try {
        // Drops the schema and synchronizes it as Vendure does on startup, which fills in the raw
        // SQL of the owner checks and scope keys for the database (see initializeDataSource())
        connection = await initializeDataSource({
            ...config.dbConnectionOptions,
            dropSchema: true,
            synchronize: true,
            migrationsRun: false,
        });
    } catch (err: any) {
        console.error('Error occurred when attempting to clear tables!');
        console.log(err);
    } finally {
        await connection?.destroy();
    }
    if (logging) {
        console.log('Done!');
    }
}
