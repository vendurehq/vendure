import {
    parseSeedSentinel,
    SEED_SENTINEL_KEYS,
    SeedPart,
    SeedSentinels,
} from '@vendure/common/lib/seed-sentinel';
import type { VendureConfig } from '@vendure/core';

import { requireFromProjectCore } from '../../shared/project-core.js';

/** What the database says about earlier seeds, and whether it can still be seeded. */
export interface SeedState {
    sentinels: SeedSentinels;
    /** Any country, zone, tax category, tax rate or shipping method. */
    hasSetupData: boolean;
    /** Any product, order or customer. */
    hasShopData: boolean;
    hasSeveralStores: boolean;
}

/**
 * The tables whose rows show that a database is in use. They are the ones `@vendure/core` counts
 * before it seeds, which makes the final decision. Payment methods are not among them: a payment
 * plugin can create its method when it starts.
 */
const SETUP_TABLES = ['region', 'zone', 'tax_category', 'tax_rate', 'shipping_method'];
const SHOP_TABLES = ['product', 'order', 'customer'];

/**
 * Reads the seed sentinels and whether the database is in use, over a plain database connection.
 * It loads no entities and does not bootstrap Vendure, so it stays fast enough to run on every
 * `vendure dev` start.
 */
export async function readSeedState(config: VendureConfig, cwd?: string): Promise<SeedState> {
    const { DataSource } = requireFromProjectCore<typeof import('typeorm')>('typeorm', cwd);
    const options = config.dbConnectionOptions as unknown as Record<string, unknown>;
    const prefix = typeof options.entityPrefix === 'string' ? options.entityPrefix : '';
    const dataSource = new DataSource({
        ...(config.dbConnectionOptions as object),
        entities: [],
        migrations: [],
        subscribers: [],
        synchronize: false,
        migrationsRun: false,
        logging: false,
    } as any);
    await dataSource.initialize();
    try {
        const { driver } = dataSource;
        const schema = (driver.options as { schema?: string }).schema;
        const table = (name: string) => driver.buildTableName(`${prefix}${name}`, schema, driver.database);
        const query = () => dataSource.createQueryBuilder();

        const rows = await query()
            .select('t.key', 'key')
            .addSelect('t.value', 'value')
            .from(table('settings_store_entry'), 't')
            .where('t.key IN (:...keys)', { keys: Object.values(SEED_SENTINEL_KEYS) })
            // Global settings have an empty scope.
            .andWhere("(t.scope = '' OR t.scope IS NULL)")
            .getRawMany<{ key: string; value: unknown }>();
        const sentinel = <P extends SeedPart>(part: P) =>
            parseSeedSentinel(part, parseJson(rows.find(r => r.key === SEED_SENTINEL_KEYS[part])?.value));

        const hasRows = async (tables: string[]) => {
            for (const name of tables) {
                if (await query().select('1', 'found').from(table(name), 't').limit(1).getRawOne()) {
                    return true;
                }
            }
            return false;
        };
        const stores = await query()
            .select('COUNT(*)', 'count')
            .from(table('store'), 't')
            .getRawOne<{ count: string | number }>();
        return {
            sentinels: {
                regions: sentinel('regions'),
                structure: sentinel('structure'),
                sampleData: sentinel('sampleData'),
            },
            hasSetupData: await hasRows(SETUP_TABLES),
            hasShopData: await hasRows(SHOP_TABLES),
            hasSeveralStores: Number(stores?.count ?? 0) > 1,
        };
    } finally {
        await dataSource.destroy();
    }
}

function parseJson(value: unknown): unknown {
    if (typeof value !== 'string') {
        return value;
    }
    try {
        return JSON.parse(value);
    } catch {
        // Not a sentinel, and not absent either: parseSeedSentinel() decides.
        return value;
    }
}
