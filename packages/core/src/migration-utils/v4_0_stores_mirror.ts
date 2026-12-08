/* eslint-disable no-console */
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { EntityManager, EntityMetadata, QueryRunner } from 'typeorm';

import { DEFAULT_CUSTOMER_POOL_CODE } from '../common/constants';
import { escapeTablePath } from '../connection/escape-table-path';
import { isWriteConflict } from '../connection/is-write-conflict';
import { CustomerPool } from '../entity/customer-pool/customer-pool.entity';
import { Market } from '../entity/market/market.entity';
import { SalesChannel } from '../entity/sales-channel/sales-channel.entity';
import { Store } from '../entity/store/store.entity';
import { writeBaseLists } from '../service/helpers/price-list/base-price-lists';

import { MigrationSql, qualifiedTableName } from './migration-sql';
import { withoutPureSellerChannels } from './v4_0_seller_channel_table';
import { copyLegacyCatalogAssignmentsOfChannels } from './v4_0_stores_catalog_rows';

/**
 * @description
 * A difference between a legacy v3 Channel and its migrated Store, Market or SalesChannel.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export interface StoreMirrorDrift {
    entity: 'Store' | 'Market' | 'SalesChannel' | 'PriceList';
    id: ID;
    code: string;
    kind: 'missing' | 'different' | 'orphaned';
    field?: string;
    expected?: unknown;
    found?: unknown;
    currencyCode?: string;
}

/**
 * @description
 * A Store or SalesChannel row that had no Channel and collided on code or token during migration.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export interface DeletedStoreMirrorOrphan {
    entity: 'Store' | 'SalesChannel';
    id: ID;
    field: 'code' | 'token';
    value: string;
    channelId: ID;
}

/**
 * @description
 * The result of {@link migrateChannelsToStores}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface ChannelsToStoresMigrationResult {
    /** The number of Store, Market and SalesChannel rows inserted. */
    created: number;
    /** The number of existing Store, Market and SalesChannel rows updated. */
    updated: number;
    deletedOrphans: DeletedStoreMirrorOrphan[];
    orphaned: StoreMirrorDrift[];
    /**
     * The v3 Product and Collection assignments of the Channels whose Store was created, which
     * were copied to `product_store` and `collection_store`, if the v3 tables still exist.
     */
    catalogAssignmentsCopied: { products: number; collections: number };
    /**
     * The base PriceLists created for the Stores, one per currency of each Channel, and those whose
     * `pricesIncludeTax` was set from their Channel.
     */
    basePriceLists: { created: number; updated: number };
}

/**
 * @description
 * Options of {@link migrateChannelsToStores}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface ChannelsToStoresMigrationOptions {
    log?: { info: (message: string) => void; warn: (message: string) => void };
}

const defaultLog: Required<ChannelsToStoresMigrationOptions>['log'] = {
    info: message => console.log(`[v4 stores] ${message}`),
    warn: message => console.log(`[v4 stores] ${message}`),
};

interface RawV3Channel {
    id: ID;
    code: string;
    token: string;
    defaultLanguageCode: LanguageCode;
    availableLanguageCodes: string | LanguageCode[] | null;
    defaultCurrencyCode: CurrencyCode;
    availableCurrencyCodes: string | CurrencyCode[] | null;
    pricesIncludeTax: boolean | number;
    taxCountryCode?: string | null;
    trackInventory?: boolean | number | null;
    outOfStockThreshold?: number | null;
    defaultTaxZoneId?: ID | null;
    defaultShippingZoneId?: ID | null;
}

/**
 * @description
 * v4.0 data migration for the Store, Market, SalesChannel and CustomerPool entities.
 *
 * Reads the legacy v3 `channel` table via raw SQL and writes one {@link Store}, default
 * {@link Market} (plus one Market per extra available currency), default {@link SalesChannel},
 * and base {@link PriceList}s for each non-pure-Seller Channel, preserving the Channel primary key
 * as the Store id.
 *
 * When it creates the Store of a Channel and the v3 `product_channels_channel` and
 * `collection_channels_channel` tables exist, it copies that Channel's rows of those tables to
 * `product_store` and `collection_store`.
 *
 * Safe to run on an already-migrated database (no-op when the `channel` table no longer exists or
 * every Channel already has its Store, Market and SalesChannel).
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateChannelsToStores(
    queryRunner: QueryRunner,
    options: ChannelsToStoresMigrationOptions = {},
): Promise<ChannelsToStoresMigrationResult> {
    const log = options.log ?? defaultLog;
    const sql = new MigrationSql(queryRunner);
    const result: ChannelsToStoresMigrationResult = {
        created: 0,
        updated: 0,
        deletedOrphans: [],
        orphaned: [],
        catalogAssignmentsCopied: { products: 0, collections: 0 },
        basePriceLists: { created: 0, updated: 0 },
    };

    if (!(await sql.hasTable('channel'))) {
        return result;
    }

    const channels = await loadV3Channels(queryRunner);
    if (!channels.length) {
        return result;
    }

    const { manager } = queryRunner;
    const defaultPool = await getOrCreateDefaultPool(manager);

    const existingStores = await manager.getRepository(Store).find();
    const storeById = new Map(existingStores.map(s => [String(s.id), s]));
    const existingMarkets = await manager.getRepository(Market).find();
    const existingSalesChannels = await manager.getRepository(SalesChannel).find();

    const marketsByStore = new Map<string, Market[]>();
    for (const m of existingMarkets) {
        const list = marketsByStore.get(String(m.storeId)) ?? [];
        list.push(m);
        marketsByStore.set(String(m.storeId), list);
    }
    const salesChannelsByStore = new Map<string, SalesChannel[]>();
    for (const sc of existingSalesChannels) {
        const list = salesChannelsByStore.get(String(sc.storeId)) ?? [];
        list.push(sc);
        salesChannelsByStore.set(String(sc.storeId), list);
    }

    const usedMarketIds = new Set(existingMarkets.map(m => String(m.id)));
    const usedSalesChannelIds = new Set(existingSalesChannels.map(sc => String(sc.id)));
    const createdStoreIds: string[] = [];
    const storesToInsert: Array<Record<string, unknown>> = [];

    for (const channel of channels) {
        const key = String(channel.id);
        const existing = storeById.get(key);
        const values = {
            code: channel.code,
            defaultLanguageCode: channel.defaultLanguageCode,
            trackInventory: channel.trackInventory == null ? true : Boolean(channel.trackInventory),
            outOfStockThreshold: Number(channel.outOfStockThreshold ?? 0),
        };
        if (existing) {
            const changed =
                existing.code !== values.code ||
                existing.defaultLanguageCode !== values.defaultLanguageCode ||
                Boolean(existing.trackInventory) !== values.trackInventory ||
                Number(existing.outOfStockThreshold) !== values.outOfStockThreshold;
            if (changed) {
                await manager.getRepository(Store).update(existing.id, values);
                result.updated++;
            }
        } else {
            storesToInsert.push({
                id: channel.id,
                poolId: defaultPool.id,
                ...values,
            });
            createdStoreIds.push(key);
        }
    }

    if (storesToInsert.length) {
        await insertWithIds(manager, Store, storesToInsert);
        result.created += storesToInsert.length;
        result.catalogAssignmentsCopied = await copyLegacyCatalogAssignmentsOfChannels(
            queryRunner,
            createdStoreIds,
        );
    }

    // Reload stores to get current defaultMarketId / defaultSalesChannelId
    const allStores = await manager.getRepository(Store).find();
    const refreshedStoreById = new Map(allStores.map(s => [String(s.id), s]));

    // Ensure default Market and extra currency Markets for every Channel
    const defaultMarketIdByStore = new Map<string, ID>();
    for (const channel of channels) {
        const storeId = String(channel.id);
        const store = refreshedStoreById.get(storeId);
        const storeMarkets = marketsByStore.get(storeId) ?? [];
        const availableLanguages = parseCodeList<LanguageCode>(
            channel.availableLanguageCodes,
            channel.defaultLanguageCode,
        );
        const defaultMarketValues = {
            storeId: channel.id,
            code: channel.code,
            currencyCode: channel.defaultCurrencyCode,
            defaultLanguageCode: channel.defaultLanguageCode,
            availableLanguageCodes: availableLanguages,
            pricesIncludeTax: Boolean(channel.pricesIncludeTax),
            taxCountryCode: channel.taxCountryCode ?? null,
            defaultTaxZoneId: channel.defaultTaxZoneId ?? null,
            defaultShippingZoneId: channel.defaultShippingZoneId ?? null,
        };

        let defaultMarket =
            (store?.defaultMarketId != null
                ? storeMarkets.find(m => String(m.id) === String(store.defaultMarketId))
                : undefined) ??
            storeMarkets.find(m => String(m.id) === storeId) ??
            storeMarkets.find(m => m.code === channel.code);

        if (defaultMarket) {
            await manager.getRepository(Market).update(defaultMarket.id, defaultMarketValues);
            result.updated++;
        } else if (!usedMarketIds.has(storeId)) {
            await insertWithIds(manager, Market, [{ id: channel.id, ...defaultMarketValues }]);
            usedMarketIds.add(storeId);
            defaultMarket = new Market({ id: channel.id, ...defaultMarketValues });
            storeMarkets.push(defaultMarket);
            marketsByStore.set(storeId, storeMarkets);
            result.created++;
        } else {
            defaultMarket = await manager.getRepository(Market).save(new Market(defaultMarketValues));
            usedMarketIds.add(String(defaultMarket.id));
            storeMarkets.push(defaultMarket);
            marketsByStore.set(storeId, storeMarkets);
            result.created++;
        }

        defaultMarketIdByStore.set(storeId, defaultMarket.id);
        if (!store?.defaultMarketId || String(store.defaultMarketId) !== String(defaultMarket.id)) {
            await manager.getRepository(Store).update(channel.id, { defaultMarketId: defaultMarket.id });
            if (!createdStoreIds.includes(storeId)) {
                result.updated++;
            }
        }

        // Extra currency Markets
        const availableCurrencies = parseCodeList<CurrencyCode>(
            channel.availableCurrencyCodes,
            channel.defaultCurrencyCode,
        );
        const existingCurrencies = new Set(storeMarkets.map(m => m.currencyCode));
        const usedCodes = new Set(storeMarkets.map(m => m.code));
        for (const currencyCode of availableCurrencies) {
            if (existingCurrencies.has(currencyCode)) {
                continue;
            }
            const code = uniqueMarketCode(channel.code, currencyCode, usedCodes);
            usedCodes.add(code);
            existingCurrencies.add(currencyCode);
            const extraMarket = await manager.getRepository(Market).save(
                new Market({
                    ...defaultMarketValues,
                    code,
                    currencyCode,
                }),
            );
            storeMarkets.push(extraMarket);
            result.created++;
        }
    }

    // Ensure default SalesChannel for every Channel
    for (const channel of channels) {
        const storeId = String(channel.id);
        const store = refreshedStoreById.get(storeId);
        const storeSalesChannels = salesChannelsByStore.get(storeId) ?? [];
        const defaultMarketId = defaultMarketIdByStore.get(storeId) ?? null;
        const scValues = {
            storeId: channel.id,
            code: channel.code,
            token: channel.token,
            defaultMarketId,
        };

        let defaultSc =
            (store?.defaultSalesChannelId != null
                ? storeSalesChannels.find(sc => String(sc.id) === String(store.defaultSalesChannelId))
                : undefined) ??
            storeSalesChannels.find(sc => String(sc.id) === storeId) ??
            storeSalesChannels.find(sc => sc.token === channel.token);

        if (defaultSc) {
            await manager.getRepository(SalesChannel).update(defaultSc.id, {
                code: scValues.code,
                token: scValues.token,
            });
            result.updated++;
        } else if (!usedSalesChannelIds.has(storeId)) {
            await insertWithIds(manager, SalesChannel, [{ id: channel.id, ...scValues }]);
            usedSalesChannelIds.add(storeId);
            defaultSc = new SalesChannel({ id: channel.id, ...scValues });
            storeSalesChannels.push(defaultSc);
            salesChannelsByStore.set(storeId, storeSalesChannels);
            result.created++;
        } else {
            defaultSc = await manager.getRepository(SalesChannel).save(new SalesChannel(scValues));
            usedSalesChannelIds.add(String(defaultSc.id));
            storeSalesChannels.push(defaultSc);
            salesChannelsByStore.set(storeId, storeSalesChannels);
            result.created++;
        }

        if (!store?.defaultSalesChannelId || String(store.defaultSalesChannelId) !== String(defaultSc.id)) {
            await manager.getRepository(Store).update(channel.id, { defaultSalesChannelId: defaultSc.id });
            if (!createdStoreIds.includes(storeId)) {
                result.updated++;
            }
        }
    }

    // Write base PriceLists for each migrated Store
    result.basePriceLists = await writeBaseLists(
        manager,
        channels.map(c => c.id),
    );

    log.info(`Wrote ${result.created} and updated ${result.updated} Store, Market and SalesChannel row(s).`);
    if (result.basePriceLists.created || result.basePriceLists.updated) {
        log.info(
            `Created ${result.basePriceLists.created} and updated ${result.basePriceLists.updated} base PriceList(s) of the Stores.`,
        );
    }
    const { products, collections } = result.catalogAssignmentsCopied;
    if (products || collections) {
        log.info(
            `Copied ${products} Product and ${collections} Collection assignment(s) from the v3 tables to the new Stores of their Channels.`,
        );
    }

    return result;
}

/**
 * Startup check: ensures the Store, CustomerPool, Market and SalesChannel tables exist, and if a
 * legacy v3 `channel` table is still present with no migrated Stores yet, either throws a clear
 * migration error or (when `synchronize` is enabled) runs `migrateChannelsToStores()`.
 *
 * On a clean v4 database (no `channel` table), returns immediately once the core tables exist.
 *
 * @internal
 */
export async function ensureStoreMirrorInSync(
    queryRunner: QueryRunner,
    options: { synchronize: boolean; warn: (message: string) => void },
): Promise<void> {
    const missingTables = await findMissingTables(queryRunner);
    if (missingTables.length) {
        throw new Error(
            `The table(s) ${missingTables.join(', ')} of the Store, Market, SalesChannel and ` +
                'CustomerPool entities do not exist. Generate and run the v4 migration, which ' +
                'creates them and calls migrateChannelsToStores(). See ' +
                'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration#stores-markets-and-saleschannels',
        );
    }
    const channelTable = qualifiedTableName(queryRunner, 'channel');
    if (!(await queryRunner.hasTable(channelTable))) {
        return;
    }
    const channels = await loadV3Channels(queryRunner);
    if (!channels.length) {
        return;
    }
    const storeCount = await queryRunner.manager.getRepository(Store).count({ select: { id: true } });
    if (storeCount === 0 && !options.synchronize) {
        throw new Error(
            'No Stores, Markets or SalesChannels have been written for the Channels yet. Call ' +
                'migrateChannelsToStores() from a migration. See ' +
                'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration#stores-markets-and-saleschannels',
        );
    }
    if (storeCount === 0 && options.synchronize) {
        try {
            await migrateChannelsToStores(queryRunner, {
                log: {
                    info: () => undefined,
                    warn: options.warn,
                },
            });
        } catch (e) {
            if (!isWriteConflict(e)) {
                throw e;
            }
        }
    }
}

async function loadV3Channels(queryRunner: QueryRunner): Promise<RawV3Channel[]> {
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    const table = await queryRunner.getTable(qualifiedTableName(queryRunner, 'channel'));
    const columnNames = new Set(table?.columns.map(c => c.name) ?? []);
    const optionalCols = [
        'taxCountryCode',
        'trackInventory',
        'outOfStockThreshold',
        'defaultTaxZoneId',
        'defaultShippingZoneId',
    ].filter(c => columnNames.has(c));
    const selectCols = [
        'id',
        'code',
        'token',
        'defaultLanguageCode',
        'availableLanguageCodes',
        'defaultCurrencyCode',
        'availableCurrencyCodes',
        'pricesIncludeTax',
        ...optionalCols,
    ]
        .map(c => `${esc(c)} AS ${esc(c)}`)
        .join(', ');
    const rows = await sql.rows<RawV3Channel>(
        `SELECT ${selectCols} FROM ${tbl('channel')} ORDER BY ${esc('id')} ASC`,
    );
    return withoutPureSellerChannels(queryRunner.manager, rows);
}

function parseCodeList<T extends string>(raw: string | T[] | null | undefined, fallback: T): T[] {
    if (Array.isArray(raw)) {
        const cleaned = raw.filter(Boolean);
        return cleaned.length ? cleaned : [fallback];
    }
    if (typeof raw === 'string' && raw.length > 0) {
        const cleaned = raw.split(',').filter(Boolean) as T[];
        return cleaned.length ? cleaned : [fallback];
    }
    return [fallback];
}

function uniqueMarketCode(channelCode: string, currencyCode: string, used: Set<string>): string {
    const base = `${channelCode}-${currencyCode.toLowerCase()}`;
    if (!used.has(base)) {
        return base;
    }
    let i = 2;
    while (used.has(`${base}-${i}`)) {
        i++;
    }
    return `${base}-${i}`;
}

async function getOrCreateDefaultPool(manager: EntityManager): Promise<CustomerPool> {
    const repository = manager.getRepository(CustomerPool);
    const existing = await repository.findOne({ where: { code: DEFAULT_CUSTOMER_POOL_CODE } });
    if (existing) {
        return existing;
    }
    return repository.save(new CustomerPool({ code: DEFAULT_CUSTOMER_POOL_CODE }));
}

async function insertWithIds(
    manager: EntityManager,
    entity: typeof Store | typeof Market | typeof SalesChannel,
    rows: Array<Record<string, unknown>>,
): Promise<void> {
    const metadata = manager.connection.getMetadata(entity);
    const columns = Object.keys(rows[0]);
    await manager
        .createQueryBuilder()
        .insert()
        .into(entity, columns)
        .values(rows)
        .updateEntity(false)
        .execute();
    await advancePostgresSequence(manager, metadata);
}

async function advancePostgresSequence(manager: EntityManager, metadata: EntityMetadata): Promise<void> {
    const primary = metadata.primaryColumns[0];
    if (manager.connection.options.type !== 'postgres' || primary?.generationStrategy !== 'increment') {
        return;
    }
    const driver = manager.connection.driver;
    const table = escapeTablePath(driver, metadata.tablePath);
    const id = driver.escape(primary.databaseName);
    await manager.query(
        `SELECT setval(seq, GREATEST((SELECT MAX(${id}) FROM ${table}), COALESCE(pg_sequence_last_value(seq::regclass), 1)))
         FROM (SELECT pg_get_serial_sequence($1, $2) AS seq) s WHERE seq IS NOT NULL`,
        [table, primary.databaseName],
    );
}

async function findMissingTables(queryRunner: QueryRunner): Promise<string[]> {
    const missing: string[] = [];
    for (const entity of [Store, CustomerPool, Market, SalesChannel]) {
        const { tablePath } = queryRunner.connection.getMetadata(entity);
        if (!(await queryRunner.hasTable(tablePath))) {
            missing.push(tablePath);
        }
    }
    return missing;
}
