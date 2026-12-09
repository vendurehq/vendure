import { DatabaseNameOptions, getTestDatabaseName } from './test-database-name';
import { DriverOptions, TestDbInitializer } from './test-db-initializer';

export class PostgresInitializer implements TestDbInitializer<DriverOptions<'postgres'>> {
    private client: import('pg').Client;

    constructor(private options: DatabaseNameOptions = {}) {}

    async init(
        testFileName: string,
        connectionOptions: DriverOptions<'postgres'>,
    ): Promise<DriverOptions<'postgres'>> {
        const dbName = getTestDatabaseName(testFileName, this.options.databaseNamePrefix);
        (connectionOptions as any).database = dbName;
        (connectionOptions as any).synchronize = true;
        this.client = await this.getPostgresConnection(connectionOptions);
        await this.client.query(`DROP DATABASE IF EXISTS ${dbName}`);
        await this.client.query(`CREATE DATABASE ${dbName}`);
        return connectionOptions;
    }

    async populate(populateFn: () => Promise<void>): Promise<void> {
        await populateFn();
    }

    destroy(): void | Promise<void> {
        return this.client.end();
    }

    private async getPostgresConnection(
        connectionOptions: DriverOptions<'postgres'>,
    ): Promise<import('pg').Client> {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { Client } = require('pg');
        const client = new Client({
            host: connectionOptions.host,
            port: connectionOptions.port,
            user: connectionOptions.username,
            password: connectionOptions.password,
            database: 'postgres',
        });
        await client.connect();
        return client;
    }
}
