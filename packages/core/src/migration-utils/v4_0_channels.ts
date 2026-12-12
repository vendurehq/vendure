import { ID, Type } from '@vendure/common/lib/shared-types';
import { QueryRunner } from 'typeorm';

import { Logger } from '../config/logger/vendure-logger';
import { getChannelAssignmentEntities } from '../entity/channel-assignment/channel-assignment-registry';
import {
    isPureSellerChannelSql,
    SELLER_CHANNEL_TABLE,
} from '../service/helpers/store-mirror/seller-channel-record';
import { DEFAULT_CUSTOMER_POOL_CODE } from '../service/helpers/store-mirror/store-mirror';

import { MigrationSql } from './migration-sql';
import { defaultChannelJoinTableName } from './plugin-entity-channels';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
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
    assertChannelsMigrated,
    dropLegacyChannelTables,
    LegacyChannelTableDropResult,
} from './v4_0_legacy_channel_tables';
import {
    migrateOrderLineSellers,
    OrderLineSellersMigrationResult,
    prepareOrderLineSellers,
} from './v4_0_order_line_sellers';
import {
    assertEveryOrderHasStore,
    countOrdersByChannel,
    migrateOrdersToStores,
    OrderCountsByChannel,
    OrderStoresMigrationResult,
    requireOrderStores,
} from './v4_0_order_stores';
import {
    migrateOutOfStockThresholdToChannels,
    OutOfStockThresholdMigrationResult,
} from './v4_0_out_of_stock_threshold';
import { migratePaymentMethodOwners, PaymentMethodOwnersMigrationResult } from './v4_0_payment_method_owners';
import {
    migrateOwnedEntity,
    migrateStoreAwareEntity,
    migrateStoreRecordEntity,
    PluginEntityMigrationResult,
} from './v4_0_plugin_entities';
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
import {
    convertSellerChannels,
    detectSellerChannelsWithOrderCounts,
    SellerChannelClassification,
    SellerChannelConversionResult,
    SellerChannelDetectionOptions,
} from './v4_0_seller_channels';
import { migrateSessionActiveScope, SessionActiveScopeMigrationResult } from './v4_0_session_active_scope';
import { migrateSettingsStoreScopes, SettingsStoreScopesMigrationResult } from './v4_0_settings_store_scopes';
import { migrateStockLocationOwners, StockLocationOwnersMigrationResult } from './v4_0_stock_location_owners';
import {
    migrateStockLocationsToStores,
    StockLocationStoresMigrationResult,
} from './v4_0_stock_location_stores';
import {
    LegacyStoreCustomFieldValueTablesRemovalResult,
    migrateStoreCustomFieldValues,
    removeLegacyStoreCustomFieldValueTables,
    StoreCustomFieldValuesMigrationResult,
} from './v4_0_store_custom_field_values';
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
 * - `StoreAware`: assigned to Stores, as Products are. See {@link migrateStoreAwareEntity}.
 * - `StoreRecord`: belongs to exactly one Store, as an Order does. See {@link migrateStoreRecordEntity}.
 * - `Owned`: owned by a Store, a Seller or nobody (global), as Facets are. See {@link migrateOwnedEntity}.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export type PluginEntityShape = 'PoolScoped' | 'Child' | 'StoreAware' | 'StoreRecord' | 'Owned';

/**
 * @description
 * The v4 shape of a plugin entity, with the name of the v3 join table of its `channels`
 * relation, for a relation which had `@JoinTable({ name })`.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export interface PluginEntityMappingEntry {
    shape: PluginEntityShape;
    /**
     * @description
     * The name, without the `entityPrefix`, of the v3 join table of the entity's `channels`
     * relation.
     *
     * @default the name the naming strategy of the connection gives it, such as brand_channels_channel
     */
    channelJoinTable?: string;
}

/**
 * @description
 * The v4 shape of each plugin entity which was `ChannelAware` in v3, keyed by the entity's class
 * name: a shape, or a {@link PluginEntityMappingEntry} for a join table with another name. It is
 * the content of the `vendure-v4-entities.json` file in the project root, which
 * `vendure codemod channels` writes and reads. `null` means not decided yet.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export type PluginEntityMapping = Record<string, PluginEntityShape | PluginEntityMappingEntry | null>;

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
     * Sets the kind of a Channel by its code, instead of the kind which
     * {@link detectSellerChannels} detects: `'store'`, `'seller'` or `'seller-and-store'`.
     */
    sellerChannels?: SellerChannelDetectionOptions['sellerChannels'];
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
    /** One Store per Channel, except the Channels of pure Sellers. */
    stores: number;
    /** One Market per currency of each Store. */
    markets: number;
    /** One SalesChannel per Channel, with the Channel's token. */
    salesChannels: number;
    /** The Orders of each Store, by the code of its Channel. A seller Order is counted in the Store of its aggregate Order. */
    ordersByStore: Record<string, number>;
    /**
     * The Listings of Sellers: the shop Listings of a Seller's ProductVariants which become the
     * Seller's, and those of a "Seller + Store" in its own Store. `null` when the v3 assignments
     * of ProductVariants are gone, and the prediction can't be made.
     */
    sellerListings: number | null;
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
    /** What each Channel other than the default Channel becomes, and why. See {@link detectSellerChannels}. */
    sellerChannels: SellerChannelClassification[];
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
 * The result of the migration of one plugin entity by {@link migrateChannelsFromV3}: that of
 * {@link migratePoolScopedEntity} for a `PoolScoped` entity, that of {@link migrateStoreAwareEntity},
 * {@link migrateStoreRecordEntity} or {@link migrateOwnedEntity} for the other shapes, and `null`
 * for a `Child`, which has nothing to migrate.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export type PluginEntityStepResult = PoolScopedEntityMigrationResult | PluginEntityMigrationResult | null;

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
    storeCustomFieldValues: StoreCustomFieldValuesMigrationResult;
    orderLineSellers: OrderLineSellersMigrationResult;
    ordersToStores: OrderStoresMigrationResult;
    prices: ProductVariantPricesMigrationResult;
    stockLocationStores: StockLocationStoresMigrationResult;
    stockLocationOwners: StockLocationOwnersMigrationResult;
    paymentMethodOwners: PaymentMethodOwnersMigrationResult;
    promotionAndShippingOwners: PromotionAndShippingOwnersMigrationResult;
    settingsStoreScopes: SettingsStoreScopesMigrationResult;
    sellerChannels: SellerChannelConversionResult;
    sessionActiveScope: SessionActiveScopeMigrationResult;
    pluginEntities: Record<string, PluginEntityStepResult>;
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
    /**
     * The Orders which v3 servers created since {@link migrateChannelsFromV3}, given their Store,
     * Market and SalesChannel. Then `order.storeId` is made NOT NULL. `withoutStore` is 0, as the
     * helper refuses to go on while an Order has no Store.
     */
    orders: OrderStoresMigrationResult;
    storeCustomFieldValues: LegacyStoreCustomFieldValueTablesRemovalResult;
    /** Whether the v3 `api_key_channels_channel` table was dropped. */
    apiKeyChannelsDropped: boolean;
    /** The StockLocation assignments which v3 servers made since the first step, copied before the drop. */
    stockLocationStores: StockLocationStoresMigrationResult;
    /**
     * Whether the v3 `stock_location_channels_channel` table was dropped, with the other join
     * tables of `channelTables`.
     */
    stockLocationChannelsDropped: boolean;
    /** The v3 `channel` table and the other v3 `channels` join tables. */
    channelTables: LegacyChannelTableDropResult;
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
    preview: ChannelsMigrationPreview,
    log: Log,
    pluginEntities: ResolvedPluginEntity[],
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
        // Before sellerChannels, which deletes the rows of the Stores it removes
        storeCustomFieldValues: () => migrateStoreCustomFieldValues(queryRunner),
        orderLineSellers: () => migrateOrderLineSellers(queryRunner),
        ordersToStores: () => migrateOrdersToStores(queryRunner),
        prices: () => migrateProductVariantPricesToPriceLists(queryRunner, { log }),
        // Before the owners, which read the assignments through the StockLocation's relation
        stockLocationStores: () => migrateStockLocationsToStores(queryRunner),
        stockLocationOwners: () => migrateStockLocationOwners(queryRunner),
        paymentMethodOwners: () => migratePaymentMethodOwners(queryRunner),
        promotionAndShippingOwners: () => migratePromotionAndShippingOwners(queryRunner),
        settingsStoreScopes: () => migrateSettingsStoreScopes(queryRunner),
        // After every per-Store step: it moves what each Seller holds from its Channel's Store
        sellerChannels: () => convertSellerChannels(queryRunner, preview.sellerChannels),
        // After the Seller conversion, which may remove the Store of a Seller's Channel: a session
        // whose active Channel has no Store gets its scope on its next request
        sessionActiveScope: () => migrateSessionActiveScope(queryRunner),
        // After the pools, which the pool roots go to
        pluginEntities: () => migratePluginEntities(queryRunner, pluginEntities, log),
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
 * 8. `migrateStockLocationsToStores`, `migrateStockLocationOwners`, `migratePaymentMethodOwners` and
 *    `migratePromotionAndShippingOwners`
 * 9. `migrateSettingsStoreScopes` and `convertSellerChannels`
 * 10. `migrateSessionActiveScope`: the active Store, Market and SalesChannel of each session
 * 11. the plugin entities of the `entities` mapping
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
    await assertPluginJoinTablesExist(queryRunner, pluginEntities);
    const preview = await previewChannelsMigration(queryRunner, options);
    const result: ChannelsMigrationResult = {
        preview,
        after: preview.after,
        stepsRun: [],
        stepsSkipped: [],
        steps: {},
    };
    const steps: Partial<Record<keyof ChannelsMigrationStepResults, unknown>> = result.steps;
    for (const step of channelsMigrationSteps(queryRunner, options, preview, log, pluginEntities)) {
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
    for (const kept of result.steps.sellerChannels?.keptStores ?? []) {
        log.warn(
            `The Store of the Seller Channel "${kept.code}" was kept, because it or its Markets still ` +
                `have rows in: ${kept.tables.join(', ')}. Move them to another Store, then delete the Store.`,
        );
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
 * {@link migrateChannelsFromV3} keeps for v3 servers. First it runs {@link migrateOrdersToStores}
 * again, for the Orders which v3 servers created since. It refuses to go on before
 * `migrateChannelsFromV3` has run, as its Seller detection reads the Seller of each Channel from
 * `channel`; while a Channel which a v3 server created since has no Store; and while an Order has
 * no Store. It checks these before it drops anything, as MySQL and MariaDB commit each drop on its
 * own. Then it runs {@link removeLegacyRoleData}, {@link removeLegacyCatalogAssignmentTables},
 * {@link removeLegacyProductVariantPriceTable}, {@link migrateCustomerStoreLinks} and
 * {@link removeLegacyCustomerChannelTable}. Each helper first applies or lists what v3 servers
 * changed since the first step, see its guide. It copies the Store-scoped custom field values of a
 * database created by a 4.0 pre-release and drops the Channel tables of Facets, FacetValues,
 * Assets, ProductOptionGroups and ProductOptions. Then it makes `order.storeId` NOT NULL, drops
 * `api_key_channels_channel`, and runs {@link migrateStockLocationsToStores} again, for the
 * StockLocation assignments which v3 servers made since.
 *
 * Last, it drops the other v3 `channels` join tables: those of the core entities, and those of the
 * plugin entities of `entities`, the mapping which `migrateChannelsFromV3` migrated. Then it drops
 * the `v4_seller_channel` record of the Seller detection and the `channel` table. It keeps a table
 * which an entity of the connection still maps, and a plugin join table which `entities` does not
 * name, as its rows may not have been migrated. It keeps `channel` while another table refers to
 * it. The result lists each kept table, and it is logged as a warning: migrate or drop it, and
 * call the helper again.
 *
 * Call it once no v3 server or worker is running: after `migrateChannelsFromV3` in the same
 * migration, or from a later migration for a rolling deployment. It can be run again.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export async function removeLegacyChannelTables(
    queryRunner: QueryRunner,
    options: Pick<ChannelsMigrationOptions, 'defaultChannelIsStorefront' | 'entities' | 'log'> = {},
): Promise<LegacyChannelTablesRemovalResult> {
    const log = options.log ?? defaultLog;
    const pluginEntities = resolvePluginEntities(queryRunner, options.entities ?? {});
    const sql = new MigrationSql(queryRunner);
    // The refusals come before anything is dropped, as MySQL and MariaDB commit each drop on its
    // own. The Orders which v3 servers created since get their Store while the v3 tables still
    // say which one it is.
    const channelTableExists = await sql.hasTable('channel');
    if (channelTableExists) {
        await assertChannelsMigrated(sql);
    }
    const orders = channelTableExists
        ? await migrateOrdersToStores(queryRunner)
        : { migrated: 0, withoutMarket: [], sellerOrders: 0, withoutStore: 0 };
    // So withoutStore is 0 whenever this returns
    await assertEveryOrderHasStore(queryRunner);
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
    // After the refusals above, as it drops tables
    const storeCustomFieldValues = await removeLegacyStoreCustomFieldValueTables(queryRunner);
    await requireOrderStores(queryRunner);
    const apiKeyChannelsDropped = await sql.hasTable('api_key_channels_channel');
    if (apiKeyChannelsDropped) {
        await queryRunner.dropTable(sql.qualified('api_key_channels_channel'));
    }
    const stockLocationStores = await migrateStockLocationsToStores(queryRunner);
    if (stockLocationStores.notInLegacyTable.length) {
        log.warn(
            `Kept ${stockLocationStores.notInLegacyTable.length} StockLocation assignment(s) which the v3 ` +
                'table does not hold. Each was either made on a v4 server or removed on a v3 server after ' +
                'the upgrade. Remove the ones a v3 server removed:\n' +
                stockLocationStores.notInLegacyTable
                    .map(a => `  StockLocation ${a.stockLocationId} in Store ${a.storeId}`)
                    .join('\n'),
        );
    }
    // Last: the steps above read the channel table
    const channelTables = await dropLegacyChannelTables(queryRunner, {
        log,
        pluginJoinTables: pluginEntities.map(e => e.channelJoinTable),
    });
    return {
        catalogAssignments,
        prices,
        customerStoreLinks,
        customerChannels,
        orders,
        storeCustomFieldValues,
        apiKeyChannelsDropped,
        stockLocationStores,
        stockLocationChannelsDropped: channelTables.dropped.includes('stock_location_channels_channel'),
        channelTables,
    };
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
    options: Pick<
        ChannelsMigrationOptions,
        'defaultChannelAssignments' | 'poolForChannel' | 'sellerChannels'
    > = {},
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
    const defaultChannel = channels.find(c => c.code === V3_DEFAULT_CHANNEL_CODE);
    // Read once, for the prediction of the Orders and the detection of Sellers
    const orderCounts = defaultChannel ? await countOrdersByChannel(sql, defaultChannel.id) : new Map();
    const sellerChannels = await detectSellerChannelsWithOrderCounts(
        queryRunner,
        { sellerChannels: options.sellerChannels },
        orderCounts,
    );
    const pureSellers = new Set(sellerChannels.filter(c => c.kind === 'seller').map(c => c.code));
    const stores = channels.filter(c => !pureSellers.has(c.code));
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
            stores: stores.length,
            markets: stores.reduce((sum, c) => sum + c.currencies.length, 0),
            // The SalesChannel of a pure Seller moves to the Store where it sells
            salesChannels: channels.length,
            ordersByStore: predictOrdersByStore(channels, orderCounts),
            sellerListings: await predictSellerListings(sql, sellerChannels),
        },
        channels: channels.map(({ code, currencies, pool }) => ({ code, currencies, pool })),
        sellerChannels,
        pools: [...new Set([DEFAULT_CUSTOMER_POOL_CODE, ...channels.map(c => c.pool)])].sort((a, b) =>
            a.localeCompare(b),
        ),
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
/** @internal */
export function channelCurrencies(
    defaultCurrencyCode: string,
    available: string | string[] | null,
): string[] {
    // A simple-array column, which a raw query returns as a comma-separated string
    const list = Array.isArray(available) ? available : (available ?? '').split(',');
    return [...new Set([defaultCurrencyCode, ...list.filter(code => code)])];
}

/**
 * The Orders which `migrateOrdersToStores` gives to each Store, by Channel code. A seller Order
 * is counted in the Store of its aggregate Order.
 *
 * It calls the same `chooseOrderChannel()` as the migration, so the check after the migration
 * shows that every Order got a Store, not that the choice is right: the e2e specs check the
 * Orders per Store of each fixture against counts written by hand.
 */
function predictOrdersByStore(
    channels: Array<{ id: ID; code: string }>,
    orderCounts: OrderCountsByChannel,
): Record<string, number> {
    const codeOf = new Map(channels.map(c => [String(c.id), c.code]));
    const result: Record<string, number> = {};
    for (const [channelId, counts] of orderCounts) {
        const code = codeOf.get(channelId) ?? channelId;
        result[code] = (result[code] ?? 0) + counts.orders + counts.sellerOrders;
    }
    return sortKeys(result);
}

/**
 * The Listings which `convertSellerChannels()` gives the Sellers: one per v3 assignment of a
 * Seller's ProductVariant to another Channel, and for a "Seller + Store", one per ProductVariant
 * in its own Store. A Seller converted by an earlier run already has them.
 */
async function predictSellerListings(
    sql: MigrationSql,
    sellerChannels: SellerChannelClassification[],
): Promise<number | null> {
    const { esc, tbl } = sql;
    if (!(await sql.hasTable('product_variant_channels_channel'))) {
        return null;
    }
    const pvcc = tbl('product_variant_channels_channel');
    // On a v3 schema, the v4 migration has not created the table yet
    let total = (await sql.hasTable('listing'))
        ? Number(
              (
                  await sql.rows<{ n: unknown }>(
                      `SELECT COUNT(*) AS ${esc('n')} FROM ${tbl('listing')} WHERE ${esc('sellerId')} IS NOT NULL`,
                  )
              )[0].n,
          )
        : 0;
    const recorded = await sql.hasTable(SELLER_CHANNEL_TABLE);
    const pureSellerIds = sellerChannels.filter(c => c.kind === 'seller').map(c => c.channelId);
    for (const channel of sellerChannels.filter(c => c.kind !== 'store')) {
        if (
            recorded &&
            (await sql.exists(`SELECT 1 FROM ${tbl(SELLER_CHANNEL_TABLE)} WHERE ${esc('channelId')} = :id`, {
                id: channel.channelId,
            }))
        ) {
            continue;
        }
        const own = channel.kind === 'seller-and-store' ? '' : ` AND b.${esc('channelId')} <> :id`;
        const otherPureSellers = pureSellerIds.filter(id => String(id) !== String(channel.channelId));
        const notPureSeller = otherPureSellers.length
            ? ` AND b.${esc('channelId')} NOT IN (:...otherPureSellers)`
            : '';
        const [row] = await sql.rows<{ n: unknown }>(
            `SELECT COUNT(*) AS ${esc('n')} FROM ${pvcc} b
             INNER JOIN ${tbl('product_variant')} pv ON pv.${esc('id')} = b.${esc('productVariantId')}
             WHERE pv.${esc('deletedAt')} IS NULL${own}${notPureSeller}
             AND EXISTS (SELECT 1 FROM ${pvcc} a WHERE a.${esc('productVariantId')} = b.${esc('productVariantId')}
                 AND a.${esc('channelId')} = :id)`,
            { id: channel.channelId, ...(otherPureSellers.length ? { otherPureSellers } : {}) },
        );
        total += Number(row.n);
    }
    return total;
}

/** The counts of {@link ChannelsMigrationCounts} in the migrated database. */
async function countChannelsMigration(sql: MigrationSql): Promise<ChannelsMigrationCounts> {
    const { esc, tbl } = sql;
    const count = async (table: string) =>
        Number((await sql.rows<{ n: unknown }>(`SELECT COUNT(*) AS ${esc('n')} FROM ${tbl(table)}`))[0].n);
    // The migration gives each Store the code of its Channel
    const orders = await sql.rows<{ code: string; n: unknown }>(
        `SELECT s.${esc('code')} AS ${esc('code')}, COUNT(*) AS ${esc('n')}
         FROM ${tbl('order')} o INNER JOIN ${tbl('store')} s ON s.${esc('id')} = o.${esc('storeId')}
         GROUP BY s.${esc('code')}`,
    );
    // The Store of a pure Seller which the conversion had to keep is not counted, nor its Markets
    const notAPureSeller = async (column: string) =>
        (await sql.hasTable(SELLER_CHANNEL_TABLE))
            ? `NOT ${isPureSellerChannelSql(esc, tbl(SELLER_CHANNEL_TABLE), esc(column))}`
            : '1 = 1';
    const countWhere = async (table: string, condition: string) =>
        Number(
            (
                await sql.rows<{ n: unknown }>(
                    `SELECT COUNT(*) AS ${esc('n')} FROM ${tbl(table)} WHERE ${condition}`,
                )
            )[0].n,
        );
    return {
        stores: await countWhere('store', await notAPureSeller('id')),
        markets: await countWhere('market', await notAPureSeller('storeId')),
        salesChannels: await count('sales_channel'),
        sellerListings: await countWhere('listing', `${esc('sellerId')} IS NOT NULL`),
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
    if (expected.sellerListings !== null && expected.sellerListings !== actual.sellerListings) {
        differences.push(
            `sellerListings: expected ${expected.sellerListings}, found ${actual.sellerListings}`,
        );
    }
    const codes = new Set([...Object.keys(expected.ordersByStore), ...Object.keys(actual.ordersByStore)]);
    for (const code of [...codes].sort((a, b) => a.localeCompare(b))) {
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
    /** The name TypeORM gave the join table of the v3 `channels` relation, without the prefix. */
    channelJoinTable: string;
}

/**
 * Checks the mapping, before anything is written: every entry names an entity of the
 * connection and a shape this version can migrate.
 */
function resolvePluginEntities(
    queryRunner: QueryRunner,
    mapping: PluginEntityMapping,
): ResolvedPluginEntity[] {
    return Object.entries(mapping).map(([name, value]) => {
        const entry = value != null && typeof value === 'object' ? value : undefined;
        const shape: PluginEntityShape | null = entry ? entry.shape : (value as PluginEntityShape | null);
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
        return {
            name,
            shape,
            target: metadata.target as Type<any>,
            channelJoinTable: entry?.channelJoinTable ?? defaultChannelJoinTableName(queryRunner, metadata),
        };
    });
}

/**
 * Checks, before anything is written and while the v3 tables still exist, that every mapped plugin
 * entity has its v3 join table. A helper which finds none migrates nothing, as on a re-run after
 * `removeLegacyChannelTables()`, so a wrong name would otherwise go unnoticed.
 */
async function assertPluginJoinTablesExist(
    queryRunner: QueryRunner,
    entities: ResolvedPluginEntity[],
): Promise<void> {
    const sql = new MigrationSql(queryRunner);
    if (!(await sql.hasTable('product_variant_channels_channel'))) {
        return;
    }
    for (const entity of entities.filter(e => e.shape !== 'Child')) {
        if (!(await sql.hasTable(entity.channelJoinTable))) {
            throw new Error(
                `migrateChannelsFromV3: the plugin entity "${entity.name}" has no v3 join table ` +
                    `${sql.qualified(entity.channelJoinTable)}. If its channels relation had ` +
                    '@JoinTable({ name }), set its entry in the entity mapping (vendure-v4-entities.json) ' +
                    `to { "shape": "${entity.shape}", "channelJoinTable": "<name>" }.`,
            );
        }
    }
}

/**
 * Migrates each plugin entity of the mapping with the recipe of its shape. A `Child` has nothing
 * to migrate, and its result is `null`.
 */
async function migratePluginEntities(
    queryRunner: QueryRunner,
    entities: ResolvedPluginEntity[],
    log: Log,
): Promise<Record<string, PluginEntityStepResult>> {
    const results: Record<string, PluginEntityStepResult> = {};
    for (const entity of entities) {
        const options = { channelJoinTable: entity.channelJoinTable, log };
        switch (entity.shape) {
            case 'PoolScoped':
                results[entity.name] = await migratePoolScopedEntity(queryRunner, entity.target, {
                    ...options,
                    linkEntity: findStoreLinkEntity(entity.target),
                });
                break;
            case 'StoreAware':
                results[entity.name] = await migrateStoreAwareEntity(queryRunner, entity.target, options);
                break;
            case 'StoreRecord':
                results[entity.name] = await migrateStoreRecordEntity(queryRunner, entity.target, options);
                break;
            case 'Owned':
                results[entity.name] = await migrateOwnedEntity(queryRunner, entity.target, options);
                break;
            case 'Child':
                results[entity.name] = null;
                break;
        }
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
