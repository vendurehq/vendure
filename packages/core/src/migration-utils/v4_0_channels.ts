import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { QueryRunner } from 'typeorm';

import { idsAreEqual } from '../common/utils';
import { Logger } from '../config/logger/vendure-logger';
import { getChannelAssignmentEntities } from '../entity/channel-assignment/channel-assignment-registry';
import { DEFAULT_CUSTOMER_POOL_CODE } from '../service/helpers/store-mirror/store-mirror';

import { MigrationSql, SELLER_ORDER_TYPE } from './migration-sql';
import { narrowApiKeyRoleAssignments, NarrowApiKeyRoleAssignmentsResult } from './v4_0_api_key_scope';
import {
    CustomerPoolsMigrationOptions,
    CustomerPoolsMigrationResult,
    migrateCustomersToPools,
} from './v4_0_customer_pools';
import { loadChannelPools } from './v4_0_customer_pools_plan';
import {
    CustomerStoreLinksMigrationResult,
    LegacyCustomerChannelTableRemovalResult,
    migrateCustomerStoreLinks,
    removeLegacyCustomerChannelTable,
} from './v4_0_customer_store_links';
import { EntityIdForeignKeyMigrationResult, prepareEntityIdForeignKeys } from './v4_0_entity_id_foreign_keys';
import {
    migrateOrderLineSellers,
    OrderLineSellersMigrationResult,
    prepareOrderLineSellers,
} from './v4_0_order_line_sellers';
import {
    chooseOrderChannel,
    getLineSellerChannelsSql,
    migrateOrdersToStores,
    OrderStoresMigrationResult,
} from './v4_0_order_stores';
import {
    migrateOutOfStockThresholdToChannels,
    OutOfStockThresholdMigrationResult,
} from './v4_0_out_of_stock_threshold';
import { migratePaymentMethodOwners, PaymentMethodOwnersMigrationResult } from './v4_0_payment_method_owners';
import { migratePoolScopedEntity, PoolScopedEntityMigrationResult } from './v4_0_pool_scoped_entity';
import {
    migratePromotionAndShippingOwners,
    PromotionAndShippingOwnersMigrationResult,
} from './v4_0_promotion_shipping_owners';
import {
    DefaultChannelAssignments,
    migrateRoleAssignmentData,
    removeLegacyRoleData,
} from './v4_0_role_assignments';
import { previewRoleAssignmentMigration } from './v4_0_role_assignments_preview';
import { migrateStockLocationOwners, StockLocationOwnersMigrationResult } from './v4_0_stock_location_owners';
import {
    CatalogAssignmentsMigrationResult,
    LegacyCatalogAssignmentRemovalResult,
    migrateCatalogAssignmentsToStores,
    migrateStoreCatalog,
    removeLegacyCatalogAssignmentTables,
    StoreCatalogMigrationOptions,
    StoreCatalogMigrationResult,
} from './v4_0_stores_catalog';
import { ChannelsToStoresMigrationResult, migrateChannelsToStores } from './v4_0_stores_mirror';
import {
    LegacyProductVariantPriceRemovalResult,
    migrateProductVariantPricesToPriceLists,
    ProductVariantPricesMigrationResult,
    removeLegacyProductVariantPriceTable,
} from './v4_0_stores_prices';
import { migrateTrackInventoryToChannels, TrackInventoryMigrationResult } from './v4_0_track_inventory';

/**
 * @description
 * The v4 shape of a plugin entity which was `ChannelAware` in v3:
 *
 * - `PoolScoped`: the root of a pool, such as a buyer account. See {@link migratePoolScopedEntity}.
 * - `Child`: a row which belongs to another entity, and is scoped through it. It has nothing to migrate.
 * - `StoreAware`: assigned to Stores, as Products are.
 * - `StoreRecord`: belongs to exactly one Store, as an Order does.
 * - `Owned`: owned by a Store, a Seller or nobody (global), as Facets are.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export type PluginEntityShape = 'PoolScoped' | 'Child' | 'StoreAware' | 'StoreRecord' | 'Owned';

/**
 * @description
 * The v4 shape of each plugin entity which was `ChannelAware` in v3, keyed by the entity's class
 * name. It is the content of the `vendure-v4-entities.json` file in the project root, which
 * `vendure codemod channels` writes and reads. `null` means not decided yet.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export type PluginEntityMapping = Record<string, PluginEntityShape | null>;

const PLUGIN_ENTITY_SHAPES: readonly PluginEntityShape[] = [
    'PoolScoped',
    'Child',
    'StoreAware',
    'StoreRecord',
    'Owned',
];

/**
 * @description
 * Options of {@link migrateChannelsFromV3} and {@link previewChannelsMigration}. Each is passed to
 * the helpers which take it.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export interface ChannelsMigrationOptions {
    /**
     * @description
     * Where the role grants on the default Channel go. See {@link migrateRoleAssignmentData}.
     *
     * @default 'global'
     */
    defaultChannelAssignments?: DefaultChannelAssignments;
    /**
     * @description
     * The CustomerPool of the Store of each Channel. See {@link migrateCustomersToPools}.
     */
    poolForChannel?: CustomerPoolsMigrationOptions['poolForChannel'];
    /**
     * @description
     * Called for each Customer copy written by a pool split. See {@link migrateCustomersToPools}.
     */
    onCustomerSplit?: CustomerPoolsMigrationOptions['onCustomerSplit'];
    /**
     * @description
     * Whether Customers shop in the default Channel. Passed to {@link migrateCustomersToPools} and
     * {@link migrateCustomerStoreLinks}. When it is not set, each helper uses its own default.
     */
    defaultChannelIsStorefront?: boolean;
    /**
     * @description
     * Which Stores list the whole global catalog. See {@link migrateStoreCatalog}.
     *
     * @default 'detect'
     */
    allStores?: StoreCatalogMigrationOptions['allStores'];
    /**
     * @description
     * The v4 shape of each plugin entity which was `ChannelAware` in v3: the content of
     * `vendure-v4-entities.json`. Every entity must have a shape. The mapping is checked before
     * anything is written.
     */
    entities?: PluginEntityMapping;
    /**
     * @description
     * Compares the counts after the migration with the counts that {@link previewChannelsMigration}
     * predicted from the v3 data, and throws when they differ. Turn it off only to re-run the
     * migration on a database which v4 servers have changed since the first run.
     *
     * @default true
     */
    verify?: boolean;
    /**
     * @description
     * Receives the messages of the helpers which take a log, and of this one. By default they go
     * to the Vendure Logger, as info and warnings.
     */
    log?: { info: (message: string) => void; warn: (message: string) => void };
}

/**
 * @description
 * The counts which {@link previewChannelsMigration} predicts and {@link migrateChannelsFromV3}
 * checks after migrating.
 *
 * @docsCategory migration
 * @docsPage previewChannelsMigration
 * @since 4.0.0
 */
export interface ChannelsMigrationCounts {
    /** One Store per Channel. */
    stores: number;
    /** One Market per currency of each Channel. */
    markets: number;
    /** One SalesChannel per Channel, with the Channel's token. */
    salesChannels: number;
    /** The Orders of each Store, by the code of its Channel. A seller Order is counted in the Store of its aggregate Order. */
    ordersByStore: Record<string, number>;
}

/**
 * @description
 * The result of {@link previewChannelsMigration}.
 *
 * @docsCategory migration
 * @docsPage previewChannelsMigration
 * @since 4.0.0
 */
export interface ChannelsMigrationPreview {
    /** What the v3 tables hold. A count is `null` when its table does not exist. */
    before: {
        channels: number;
        orders: number;
        customers: number;
        productAssignments: number | null;
        variantAssignments: number | null;
        collectionAssignments: number | null;
        prices: number | null;
    };
    /** The counts after the migration. {@link migrateChannelsFromV3} checks them. */
    after: ChannelsMigrationCounts;
    /** The Channels, each with the currencies which become its Store's Markets and base price lists. */
    channels: Array<{ code: string; currencies: string[]; pool: string }>;
    /** The CustomerPools after the migration, by code. */
    pools: string[];
    /**
     * The role assignments which {@link migrateRoleAssignmentData} writes, before API keys are
     * narrowed. `null` when the v3 role tables do not exist.
     */
    roleAssignments: number | null;
}

/**
 * @description
 * The result of each step of {@link migrateChannelsFromV3}, by step. A step which did not run is
 * missing.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export interface ChannelsMigrationStepResults {
    trackInventory: TrackInventoryMigrationResult;
    outOfStockThreshold: OutOfStockThresholdMigrationResult;
    channelsToStores: ChannelsToStoresMigrationResult;
    customerPools: CustomerPoolsMigrationResult;
    customerStoreLinks: CustomerStoreLinksMigrationResult;
    roleAssignments: number;
    apiKeys: NarrowApiKeyRoleAssignmentsResult;
    catalogAssignments: CatalogAssignmentsMigrationResult;
    storeCatalog: StoreCatalogMigrationResult;
    orderLineSellers: OrderLineSellersMigrationResult;
    ordersToStores: OrderStoresMigrationResult;
    prices: ProductVariantPricesMigrationResult;
    stockLocationOwners: StockLocationOwnersMigrationResult;
    paymentMethodOwners: PaymentMethodOwnersMigrationResult;
    promotionAndShippingOwners: PromotionAndShippingOwnersMigrationResult;
    pluginEntities: Record<string, PoolScopedEntityMigrationResult | null>;
}

/**
 * @description
 * The result of {@link migrateChannelsFromV3}.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export interface ChannelsMigrationResult {
    /** The prediction, made before the first step. */
    preview: ChannelsMigrationPreview;
    /** The counts after the last step. */
    after: ChannelsMigrationCounts;
    /** The names of the steps, in the order they ran. */
    stepsRun: Array<keyof ChannelsMigrationStepResults>;
    /**
     * The steps which had nothing to do, because an earlier run did their work and the v3 tables
     * they read have been removed since.
     */
    stepsSkipped: Array<keyof ChannelsMigrationStepResults>;
    steps: Partial<ChannelsMigrationStepResults>;
}

/**
 * @description
 * The result of {@link prepareChannelsMigration}.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export interface ChannelsMigrationPreparationResult {
    entityIdForeignKeys: EntityIdForeignKeyMigrationResult;
    /** The order lines given the Seller of their seller Channel. */
    orderLineSellers: number;
}

/**
 * @description
 * The result of {@link removeLegacyChannelTables}.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export interface LegacyChannelTablesRemovalResult {
    catalogAssignments: LegacyCatalogAssignmentRemovalResult;
    prices: LegacyProductVariantPriceRemovalResult;
    customerStoreLinks: CustomerStoreLinksMigrationResult;
    customerChannels: LegacyCustomerChannelTableRemovalResult;
    /** Whether the v3 `api_key_channels_channel` table was dropped. */
    apiKeyChannelsDropped: boolean;
}

type Log = Required<ChannelsMigrationOptions>['log'];

const defaultLog: Log = {
    info: message => Logger.info(message),
    warn: message => Logger.warn(message),
};

interface Step<K extends keyof ChannelsMigrationStepResults> {
    name: K;
    /** Returns `undefined` when the step has nothing to do on this database, and is skipped. */
    run: () => Promise<ChannelsMigrationStepResults[K] | undefined>;
}

/**
 * The steps of {@link migrateChannelsFromV3}, in order. A later phase adds or removes a step
 * here, without reordering the others.
 */
function channelsMigrationSteps(
    queryRunner: QueryRunner,
    options: ChannelsMigrationOptions,
    log: Log,
): Array<Step<keyof ChannelsMigrationStepResults>> {
    const storefront =
        options.defaultChannelIsStorefront === undefined
            ? {}
            : { defaultChannelIsStorefront: options.defaultChannelIsStorefront };
    const steps: { [K in keyof ChannelsMigrationStepResults]: Step<K>['run'] } = {
        // These two set Channel values which migrateChannelsToStores copies
        trackInventory: () => migrateTrackInventoryToChannels(queryRunner),
        outOfStockThreshold: () => migrateOutOfStockThresholdToChannels(queryRunner),
        channelsToStores: () => migrateChannelsToStores(queryRunner, { log }),
        // Sets the poolId columns NOT NULL, which is DDL: on MySQL and MariaDB it commits. It is
        // skipped once the v3 memberships are gone: an earlier run gave every Customer its pool.
        customerPools: async () =>
            (await hasAnyTable(queryRunner, ['customer_channels_channel']))
                ? migrateCustomersToPools(queryRunner, {
                      poolForChannel: options.poolForChannel,
                      onCustomerSplit: options.onCustomerSplit,
                      ...storefront,
                  })
                : undefined,
        // Skipped once the v3 memberships are gone: an earlier run gave every Customer its links
        customerStoreLinks: async () =>
            (await hasAnyTable(queryRunner, ['customer_channels_channel']))
                ? migrateCustomerStoreLinks(queryRunner, storefront)
                : undefined,
        roleAssignments: () =>
            migrateRoleAssignmentData(queryRunner, {
                defaultChannelAssignments: options.defaultChannelAssignments,
            }),
        // Once the v3 tables are gone, the keys were narrowed by an earlier run, and can't be again
        apiKeys: async () =>
            (await hasAnyTable(queryRunner, ['api_key_channels_channel', 'user_roles_role']))
                ? narrowApiKeyRoleAssignments(queryRunner)
                : undefined,
        catalogAssignments: () => migrateCatalogAssignmentsToStores(queryRunner, { log }),
        storeCatalog: () => migrateStoreCatalog(queryRunner, { log, allStores: options.allStores }),
        orderLineSellers: () => migrateOrderLineSellers(queryRunner),
        ordersToStores: () => migrateOrdersToStores(queryRunner),
        prices: () => migrateProductVariantPricesToPriceLists(queryRunner, { log }),
        stockLocationOwners: () => migrateStockLocationOwners(queryRunner),
        paymentMethodOwners: () => migratePaymentMethodOwners(queryRunner),
        promotionAndShippingOwners: () => migratePromotionAndShippingOwners(queryRunner),
        // After the pools, which the pool roots go to
        pluginEntities: () => migratePluginEntities(queryRunner, options.entities ?? {}),
    };
    return (Object.keys(steps) as Array<keyof ChannelsMigrationStepResults>).map(name => ({
        name,
        run: steps[name],
    }));
}

/**
 * Whether the database has the v3 shape of Channels: a `channel` table and no `store` table. A v4
 * database, and an empty one, has not.
 *
 * @internal
 */
export async function isV3ChannelSchema(queryRunner: QueryRunner): Promise<boolean> {
    const sql = new MigrationSql(queryRunner);
    return (await sql.hasTable('channel')) && !(await sql.hasTable('store'));
}

async function hasAnyTable(queryRunner: QueryRunner, tables: string[]): Promise<boolean> {
    const sql = new MigrationSql(queryRunner);
    for (const table of tables) {
        if (await sql.hasTable(table)) {
            return true;
        }
    }
    return false;
}

/**
 * @description
 * The first part of the v4.0 data migration of Channels, which runs **before** the generated
 * statements of the v4 migration: {@link prepareEntityIdForeignKeys}, then
 * {@link prepareOrderLineSellers}. `vendure migrate generate` writes the call.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export async function prepareChannelsMigration(
    queryRunner: QueryRunner,
): Promise<ChannelsMigrationPreparationResult> {
    const entityIdForeignKeys = await prepareEntityIdForeignKeys(queryRunner);
    const orderLineSellers = await prepareOrderLineSellers(queryRunner);
    return { entityIdForeignKeys, orderLineSellers };
}

/**
 * @description
 * v4.0 data migration of a v3 database with Channels, in one call. It runs every data-migration
 * helper of the Channel redesign, in order, after the generated statements of the v4 migration:
 *
 * 1. `migrateTrackInventoryToChannels` and `migrateOutOfStockThresholdToChannels`
 * 2. `migrateChannelsToStores`: a Store, Markets and a SalesChannel for each Channel
 * 3. `migrateCustomersToPools` and `migrateCustomerStoreLinks`
 * 4. `migrateRoleAssignmentData` and `narrowApiKeyRoleAssignments`
 * 5. `migrateCatalogAssignmentsToStores` and `migrateStoreCatalog`
 * 6. `migrateOrderLineSellers` and `migrateOrdersToStores`
 * 7. `migrateProductVariantPricesToPriceLists`
 * 8. `migrateStockLocationOwners`, `migratePaymentMethodOwners` and `migratePromotionAndShippingOwners`
 * 9. the plugin entities of the `entities` mapping
 *
 * It keeps the v3 tables, so that v3 servers keep working during a rolling deployment. Drop them
 * with {@link removeLegacyChannelTables}: in the same migration once every v3 server has stopped,
 * or in a later one.
 *
 * Before the first step it predicts the counts of the result with {@link previewChannelsMigration},
 * and after the last step it compares them with the database. It throws when they differ, so that
 * the migration fails rather than passing with wrong data.
 *
 * Each helper skips work which is already done, so it can be run again. On MySQL and MariaDB a
 * DDL statement commits on its own, so a migration which stops partway leaves the steps before it
 * applied. The error names the step which failed and those which ran.
 *
 * `vendure migrate generate` writes the calls into the generated migration of a v3 database.
 * Each helper stays exported, for a migration which needs another order.
 *
 * @example
 * ```ts
 * import { migrateChannelsFromV3, prepareChannelsMigration, removeLegacyChannelTables } from '\@vendure/core';
 * import entities from '../vendure-v4-entities.json';
 *
 * export class V4Upgrade1234567890 implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         await prepareChannelsMigration(queryRunner);
 *         // ... the generated statements
 *         await migrateChannelsFromV3(queryRunner, { entities });
 *         // For a rolling deployment, call this from a later migration instead
 *         await removeLegacyChannelTables(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @docsWeight 0
 * @since 4.0.0
 */
export async function migrateChannelsFromV3(
    queryRunner: QueryRunner,
    options: ChannelsMigrationOptions = {},
): Promise<ChannelsMigrationResult> {
    const log = options.log ?? defaultLog;
    const pluginEntities = resolvePluginEntities(queryRunner, options.entities ?? {});
    const preview = await previewChannelsMigration(queryRunner, options);
    const result: ChannelsMigrationResult = {
        preview,
        after: preview.after,
        stepsRun: [],
        stepsSkipped: [],
        steps: {},
    };
    const steps: Partial<Record<keyof ChannelsMigrationStepResults, unknown>> = result.steps;
    for (const step of channelsMigrationSteps(queryRunner, options, log)) {
        let stepResult: unknown;
        try {
            stepResult = await step.run();
        } catch (e: unknown) {
            const ran = result.stepsRun.length ? result.stepsRun.join(', ') : 'none';
            throw new Error(
                `migrateChannelsFromV3: the step "${step.name}" failed. Steps which ran before it: ${ran}. ` +
                    `${e instanceof Error ? e.message : String(e)}`,
            );
        }
        if (stepResult === undefined) {
            result.stepsSkipped.push(step.name);
        } else {
            steps[step.name] = stepResult;
            result.stepsRun.push(step.name);
        }
    }
    result.after = await countChannelsMigration(new MigrationSql(queryRunner));
    const differences = compareCounts(preview.after, result.after);
    if (differences.length && options.verify !== false) {
        throw new Error(
            'migrateChannelsFromV3: the migrated data differs from the prediction made from the v3 data:\n' +
                differences.map(d => `  - ${d}`).join('\n') +
                '\nRestore the backup and report the difference. To re-run the migration on a database ' +
                'which v4 servers have changed since, pass verify: false.',
        );
    }
    for (const difference of differences) {
        log.warn(`Differs from the prediction: ${difference}`);
    }
    log.info(
        `Migrated ${result.after.stores} Channel(s) to Stores, with ${result.after.markets} Market(s) ` +
            `and ${result.after.salesChannels} SalesChannel(s). Plugin entities: ` +
            `${pluginEntities.length ? pluginEntities.map(e => `${e.name} (${e.shape})`).join(', ') : 'none'}.`,
    );
    return result;
}

/**
 * @description
 * The last part of the v4.0 data migration of Channels: drops the v3 tables which
 * {@link migrateChannelsFromV3} keeps for v3 servers. It runs {@link removeLegacyRoleData},
 * {@link removeLegacyCatalogAssignmentTables}, {@link removeLegacyProductVariantPriceTable}, then
 * {@link migrateCustomerStoreLinks} and {@link removeLegacyCustomerChannelTable}, and drops
 * `api_key_channels_channel`. Each helper first applies or lists what v3 servers changed since the
 * first step, see its guide.
 *
 * Call it once no v3 server or worker is running: after `migrateChannelsFromV3` in the same
 * migration, or from a later migration for a rolling deployment.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export async function removeLegacyChannelTables(
    queryRunner: QueryRunner,
    options: Pick<ChannelsMigrationOptions, 'defaultChannelIsStorefront' | 'log'> = {},
): Promise<LegacyChannelTablesRemovalResult> {
    const log = options.log ?? defaultLog;
    await removeLegacyRoleData(queryRunner);
    const catalogAssignments = await removeLegacyCatalogAssignmentTables(queryRunner, { log });
    const prices = await removeLegacyProductVariantPriceTable(queryRunner, { log });
    const customerStoreLinks = await migrateCustomerStoreLinks(
        queryRunner,
        options.defaultChannelIsStorefront === undefined
            ? {}
            : { defaultChannelIsStorefront: options.defaultChannelIsStorefront },
    );
    const customerChannels = await removeLegacyCustomerChannelTable(queryRunner);
    const sql = new MigrationSql(queryRunner);
    const apiKeyChannelsDropped = await sql.hasTable('api_key_channels_channel');
    if (apiKeyChannelsDropped) {
        await queryRunner.dropTable(sql.qualified('api_key_channels_channel'));
    }
    return { catalogAssignments, prices, customerStoreLinks, customerChannels, apiKeyChannelsDropped };
}

/**
 * @description
 * Predicts, without writing anything, what {@link migrateChannelsFromV3} will write: the Stores,
 * Markets, SalesChannels and CustomerPools, the role assignments and the Orders of each Store. It
 * reads the v3 tables only, so it is safe to run against production, before the v4 migration.
 * `vendure migrate channels` prints it.
 *
 * Pass the options you will migrate with. The pools are predicted from `poolForChannel`.
 *
 * @docsCategory migration
 * @docsPage previewChannelsMigration
 * @docsWeight 0
 * @since 4.0.0
 */
export async function previewChannelsMigration(
    queryRunner: QueryRunner,
    options: Pick<ChannelsMigrationOptions, 'defaultChannelAssignments' | 'poolForChannel'> = {},
): Promise<ChannelsMigrationPreview> {
    const sql = new MigrationSql(queryRunner);
    const { esc, tbl } = sql;
    if (!(await sql.hasTable('channel'))) {
        throw new Error('previewChannelsMigration: the database has no channel table.');
    }
    const channelRows = await sql.rows<{
        id: ID;
        code: string;
        defaultCurrencyCode: string;
        availableCurrencyCodes: string | string[] | null;
    }>(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')},
            ${esc('defaultCurrencyCode')} AS ${esc('defaultCurrencyCode')},
            ${esc('availableCurrencyCodes')} AS ${esc('availableCurrencyCodes')}
         FROM ${tbl('channel')}`,
    );
    const poolOf = options.poolForChannel
        ? (await loadChannelPools(queryRunner, options.poolForChannel, true)).byChannel
        : undefined;
    const channels = channelRows
        .map(row => ({
            id: row.id,
            code: row.code,
            currencies: channelCurrencies(row.defaultCurrencyCode, row.availableCurrencyCodes),
            pool: poolOf?.get(String(row.id)) ?? DEFAULT_CUSTOMER_POOL_CODE,
        }))
        .sort((a, b) => a.code.localeCompare(b.code));
    const count = async (table: string) =>
        (await sql.hasTable(table))
            ? Number(
                  (await sql.rows<{ n: unknown }>(`SELECT COUNT(*) AS ${esc('n')} FROM ${tbl(table)}`))[0].n,
              )
            : null;
    const hasRoleTables =
        (await sql.hasTable('user_roles_role')) && (await sql.hasTable('role_channels_channel'));
    return {
        before: {
            channels: channels.length,
            orders: (await count('order')) ?? 0,
            customers: (await count('customer')) ?? 0,
            productAssignments: await count('product_channels_channel'),
            variantAssignments: await count('product_variant_channels_channel'),
            collectionAssignments: await count('collection_channels_channel'),
            prices: await count('product_variant_price'),
        },
        after: {
            stores: channels.length,
            markets: channels.reduce((sum, c) => sum + c.currencies.length, 0),
            salesChannels: channels.length,
            ordersByStore: await predictOrdersByStore(sql, channels),
        },
        channels: channels.map(({ code, currencies, pool }) => ({ code, currencies, pool })),
        pools: [...new Set([DEFAULT_CUSTOMER_POOL_CODE, ...channels.map(c => c.pool)])].sort(),
        roleAssignments: hasRoleTables
            ? (
                  await previewRoleAssignmentMigration(queryRunner, {
                      defaultChannelAssignments: options.defaultChannelAssignments,
                  })
              ).migration.assignmentCount
            : null,
    };
}

/** The currencies of a Channel: its default currency, then the others it accepts, each once. */
function channelCurrencies(defaultCurrencyCode: string, available: string | string[] | null): string[] {
    // A simple-array column, which a raw query returns as a comma-separated string
    const list = Array.isArray(available) ? available : (available ?? '').split(',');
    return [...new Set([defaultCurrencyCode, ...list.filter(code => code)])];
}

const ORDER_BATCH_SIZE = 500;

/**
 * The Orders which `migrateOrdersToStores` gives to each Store, from the v3 Channels of each
 * Order. A seller Order goes to the Store of its aggregate Order. It counts as it reads the
 * Orders, in batches, so it holds one batch at a time.
 *
 * It calls the same `chooseOrderChannel()` as the migration, so the check after the migration
 * shows that every Order got a Store, not that the choice is right: the e2e specs check the
 * Orders per Store of each fixture against counts written by hand.
 */
async function predictOrdersByStore(
    sql: MigrationSql,
    channels: Array<{ id: ID; code: string }>,
): Promise<Record<string, number>> {
    const { esc, tbl } = sql;
    const defaultChannel = channels.find(c => c.code === DEFAULT_CHANNEL_CODE);
    if (!defaultChannel || !(await sql.hasTable('order_channels_channel'))) {
        return {};
    }
    const lineSellerChannelsSql = await getLineSellerChannelsSql(sql);
    const codeOf = new Map(channels.map(c => [String(c.id), c.code]));
    const result: Record<string, number> = {};
    let lastId: ID | undefined;
    for (;;) {
        const after = lastId == null ? '' : `WHERE ${esc('id')} > :lastId`;
        const orders = await sql.rows<{ id: ID; type: string; aggregateOrderId: ID | null }>(
            `SELECT ${esc('id')} AS ${esc('id')}, ${esc('type')} AS ${esc('type')},
                ${esc('aggregateOrderId')} AS ${esc('aggregateOrderId')}
             FROM ${tbl('order')} ${after} ORDER BY ${esc('id')} LIMIT ${ORDER_BATCH_SIZE}`,
            { lastId },
        );
        if (!orders.length) {
            break;
        }
        lastId = orders[orders.length - 1].id;
        // A seller Order is counted with its aggregate Order, below
        const storeOrders = orders.filter(o => !(o.type === SELLER_ORDER_TYPE && o.aggregateOrderId != null));
        if (!storeOrders.length) {
            continue;
        }
        const orderIds = storeOrders.map(o => o.id);
        const assignments = await sql.rows<{ orderId: ID; channelId: ID }>(
            `SELECT ${esc('orderId')} AS ${esc('orderId')}, ${esc('channelId')} AS ${esc('channelId')}
             FROM ${tbl('order_channels_channel')} WHERE ${esc('orderId')} IN (:...orderIds)`,
            { orderIds },
        );
        const sellerChannels = await sql.rows<{ orderId: ID; sellerChannelId: ID }>(lineSellerChannelsSql, {
            orderIds,
        });
        const sellerOrders = await sql.rows<{ aggregateOrderId: ID; n: unknown }>(
            `SELECT ${esc('aggregateOrderId')} AS ${esc('aggregateOrderId')}, COUNT(*) AS ${esc('n')}
             FROM ${tbl('order')}
             WHERE ${esc('type')} = :sellerType AND ${esc('aggregateOrderId')} IN (:...orderIds)
             GROUP BY ${esc('aggregateOrderId')}`,
            { sellerType: SELLER_ORDER_TYPE, orderIds },
        );
        for (const order of storeOrders) {
            const channelId = chooseOrderChannel(
                assignments.filter(a => idsAreEqual(a.orderId, order.id)).map(a => a.channelId),
                defaultChannel.id,
                sellerChannels.filter(s => idsAreEqual(s.orderId, order.id)).map(s => s.sellerChannelId),
            );
            const code = codeOf.get(String(channelId)) ?? String(channelId);
            const ownSellerOrders = sellerOrders.find(s => idsAreEqual(s.aggregateOrderId, order.id));
            result[code] = (result[code] ?? 0) + 1 + Number(ownSellerOrders?.n ?? 0);
        }
    }
    return sortKeys(result);
}

/** The counts of {@link ChannelsMigrationCounts} in the migrated database. */
async function countChannelsMigration(sql: MigrationSql): Promise<ChannelsMigrationCounts> {
    const { esc, tbl } = sql;
    const count = async (table: string) =>
        Number((await sql.rows<{ n: unknown }>(`SELECT COUNT(*) AS ${esc('n')} FROM ${tbl(table)}`))[0].n);
    // A Store has the id of its Channel while Channel exists, so the join gives its Channel's code
    // TODO(v4-channels P11-2): count by the Store's own code once Channel is gone.
    const orders = await sql.rows<{ code: string; n: unknown }>(
        `SELECT c.${esc('code')} AS ${esc('code')}, COUNT(*) AS ${esc('n')}
         FROM ${tbl('order')} o INNER JOIN ${tbl('channel')} c ON c.${esc('id')} = o.${esc('storeId')}
         GROUP BY c.${esc('code')}`,
    );
    return {
        stores: await count('store'),
        markets: await count('market'),
        salesChannels: await count('sales_channel'),
        ordersByStore: sortKeys(Object.fromEntries(orders.map(row => [row.code, Number(row.n)]))),
    };
}

function compareCounts(expected: ChannelsMigrationCounts, actual: ChannelsMigrationCounts): string[] {
    const differences: string[] = [];
    for (const key of ['stores', 'markets', 'salesChannels'] as const) {
        if (expected[key] !== actual[key]) {
            differences.push(`${key}: expected ${expected[key]}, found ${actual[key]}`);
        }
    }
    const codes = new Set([...Object.keys(expected.ordersByStore), ...Object.keys(actual.ordersByStore)]);
    for (const code of [...codes].sort()) {
        const want = expected.ordersByStore[code] ?? 0;
        const found = actual.ordersByStore[code] ?? 0;
        if (want !== found) {
            differences.push(`Orders of the Store of "${code}": expected ${want}, found ${found}`);
        }
    }
    return differences;
}

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
    return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

interface ResolvedPluginEntity {
    name: string;
    shape: PluginEntityShape;
    target: Type<any>;
    tableName: string;
}

/**
 * Checks the mapping, before anything is written: every entry names an entity of the
 * connection and a shape this version can migrate.
 */
function resolvePluginEntities(
    queryRunner: QueryRunner,
    mapping: PluginEntityMapping,
): ResolvedPluginEntity[] {
    return Object.entries(mapping).map(([name, shape]) => {
        if (shape == null) {
            throw new Error(
                `migrateChannelsFromV3: the plugin entity "${name}" has no v4 shape in the entity mapping ` +
                    `(vendure-v4-entities.json). Set it to one of ${PLUGIN_ENTITY_SHAPES.join(', ')}.`,
            );
        }
        if (!PLUGIN_ENTITY_SHAPES.includes(shape)) {
            throw new Error(
                `migrateChannelsFromV3: the plugin entity "${name}" has the unknown shape "${String(shape)}". ` +
                    `Use one of ${PLUGIN_ENTITY_SHAPES.join(', ')}.`,
            );
        }
        const metadata = queryRunner.connection.entityMetadatas.find(
            m => typeof m.target === 'function' && m.target.name === name,
        );
        if (!metadata) {
            throw new Error(
                `migrateChannelsFromV3: the entity mapping names "${name}", which is not an entity of ` +
                    'this connection. Check that its plugin is in the config.',
            );
        }
        // TODO(v4-channels P9-3): the data recipes of StoreAware, StoreRecord and Owned plugin entities.
        if (shape !== 'PoolScoped' && shape !== 'Child') {
            throw new Error(
                `migrateChannelsFromV3: migrating ${shape} plugin entities, such as "${name}", is not ` +
                    'supported yet.',
            );
        }
        return { name, shape, target: metadata.target as Type<any>, tableName: metadata.tableName };
    });
}

/**
 * Migrates each plugin entity of the mapping with the recipe of its shape. A `Child` has nothing
 * to migrate, and its result is `null`.
 */
async function migratePluginEntities(
    queryRunner: QueryRunner,
    mapping: PluginEntityMapping,
): Promise<Record<string, PoolScopedEntityMigrationResult | null>> {
    const results: Record<string, PoolScopedEntityMigrationResult | null> = {};
    for (const entity of resolvePluginEntities(queryRunner, mapping)) {
        results[entity.name] =
            entity.shape === 'PoolScoped'
                ? await migratePoolScopedEntity(queryRunner, entity.target, {
                      // The name TypeORM gave the join table of the v3 channels relation
                      channelJoinTable: `${entity.tableName}_channels_channel`,
                      linkEntity: findStoreLinkEntity(entity.target),
                  })
                : null;
    }
    return results;
}

/** The StoreLink subclass declared for a pool root, if any. */
function findStoreLinkEntity(root: Type<any>): Type<any> | undefined {
    for (const [linkEntity, options] of getChannelAssignmentEntities()) {
        if (options.scope === 'store' && options.storage === 'entity' && options.entity() === root) {
            return linkEntity;
        }
    }
}
