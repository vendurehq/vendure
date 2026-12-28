import { Type } from '@vendure/common/lib/shared-types';
import {
    DefaultChannelAssignments,
    defaultChannelJoinTable,
    isSkippedUpgradeEntity,
    UPGRADE_ENTITY_SHAPES,
    UPGRADE_ENTITY_SKIP,
    UpgradeEntityShape,
    UpgradeEntitySkip,
} from '@vendure/common/lib/upgrade-steps';
import { QueryRunner } from 'typeorm';

import { Logger } from '../config/logger/vendure-logger';
import { getStoreAssignmentEntities } from '../entity/store-assignment/store-assignment-registry';

import { MigrationSql } from './migration-sql';
import { defaultChannelJoinTableName } from './plugin-entity-channels';
import { assertDefaultChannelOrEmpty } from './v3-empty-database';
import { narrowApiKeyRoleAssignments, NarrowApiKeyRoleAssignmentsResult } from './v4_0_api_key_scope';
import {
    type ChannelsMigrationCounts,
    type ChannelsMigrationPreview,
    previewChannelsMigration,
    sortKeys,
} from './v4_0_channels_preview';
import {
    CustomerPoolsMigrationOptions,
    CustomerPoolsMigrationResult,
    migrateCustomersToPools,
} from './v4_0_customer_pools';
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
    migrateOrdersToStores,
    OrderStoresMigrationResult,
    requireOrderStores,
} from './v4_0_order_stores';
import {
    migrateOutOfStockThresholdToStores,
    OutOfStockThresholdMigrationResult,
} from './v4_0_out_of_stock_threshold';
import { migratePaymentMethodOwners, PaymentMethodOwnersMigrationResult } from './v4_0_payment_method_owners';
import {
    migrateOwnedEntity,
    migrateStoreAwareEntity,
    migrateStoreRecordEntity,
    PluginEntityMigrationResult,
    requireStoreRecordStores,
} from './v4_0_plugin_entities';
import { migratePoolScopedEntity, PoolScopedEntityMigrationResult } from './v4_0_pool_scoped_entity';
import {
    migratePromotionAndShippingOwners,
    PromotionAndShippingOwnersMigrationResult,
} from './v4_0_promotion_shipping_owners';
import { migrateRoleAssignmentData, removeLegacyRoleData } from './v4_0_role_assignments';
import {
    convertSellerChannels,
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
import { migrateTrackInventoryToStores, TrackInventoryMigrationResult } from './v4_0_track_inventory';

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
export type PluginEntityShape = UpgradeEntityShape;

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
    /** The v4 shape, or `'Skip'`, see {@link PluginEntityMapping}. */
    shape: PluginEntityShape | UpgradeEntitySkip;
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
 * `'Skip'` skips the entity: the migration does not migrate its v3 Channels, and
 * {@link removeLegacyChannelTables} keeps its join table and rows. It drops only the join table's
 * foreign key to `channel`, so that `channel` can be dropped. It is for an entity which is
 * not in the Vendure config, such as one of a plugin package that the project does not use.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export type PluginEntityMapping = Record<
    string,
    PluginEntityShape | UpgradeEntitySkip | PluginEntityMappingEntry | null
>;

const PLUGIN_ENTITY_SHAPES: readonly PluginEntityShape[] = UPGRADE_ENTITY_SHAPES;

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
    allExceptStores?: StoreCatalogMigrationOptions['allExceptStores'];
    /**
     * @description
     * The v4 shape of each plugin entity which was `ChannelAware` in v3: the content of
     * `vendure-v4-entities.json`. Every entity must have a shape, or `'Skip'`. The mapping is
     * checked before anything is written.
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
    /**
     * The StoreRecord plugin entities of `entities` whose `storeId` column was not made NOT NULL,
     * as rows have no Store, with the number of such rows. Their v3 join tables are kept, see
     * `channelTables`. Give each row its Store, then call {@link removeLegacyChannelTables} again.
     */
    storeRecordsWithoutStore: Array<{ entity: string; rows: number }>;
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
        trackInventory: () => migrateTrackInventoryToStores(queryRunner),
        outOfStockThreshold: () => migrateOutOfStockThresholdToStores(queryRunner),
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
        storeCatalog: () =>
            migrateStoreCatalog(queryRunner, { log, allExceptStores: options.allExceptStores }),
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
 * {@link prepareOrderLineSellers}. `vendure migrate generate` writes the call. It throws, before it
 * changes anything, on a database with data and no default Channel.
 *
 * @docsCategory migration
 * @docsPage migrateChannelsFromV3
 * @since 4.0.0
 */
export async function prepareChannelsMigration(
    queryRunner: QueryRunner,
): Promise<ChannelsMigrationPreparationResult> {
    // Before the generated statements, which MySQL and MariaDB commit one by one
    await assertDefaultChannelOrEmpty(new MigrationSql(queryRunner), 'prepareChannelsMigration');
    const entityIdForeignKeys = await prepareEntityIdForeignKeys(queryRunner);
    const orderLineSellers = await prepareOrderLineSellers(queryRunner);
    return { entityIdForeignKeys, orderLineSellers };
}

/**
 * @description
 * v4.0 data migration of a v3 database with Channels, in one call. It runs every data-migration
 * helper of the Channel redesign, in order, after the generated statements of the v4 migration:
 *
 * 1. `migrateTrackInventoryToStores` and `migrateOutOfStockThresholdToStores`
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
 * It keeps the v3 tables, so that v3 servers can serve anonymous catalog reads during a rolling
 * deployment (writes by v3 servers are not supported). Drop them
 * with {@link removeLegacyChannelTables}: in the same migration once every v3 server has stopped,
 * or in a later one.
 *
 * Before the first step it predicts the counts of the result with {@link previewChannelsMigration},
 * and after the last step it compares them with the database. It throws when they differ, so that
 * the migration fails rather than passing with wrong data.
 *
 * On a database with the v3 schema and no data, such as a new database on which the baseline
 * migration of the project ran, there is nothing to migrate: it only makes the schema changes of
 * its steps, and the server creates the default Store when it starts. It refuses a database which
 * has data but no default Channel.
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
 * import { migrateChannelsFromV3, prepareChannelsMigration, removeLegacyChannelTables } from '\@vendure/core/upgrade';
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
    const skippedEntities = skippedPluginEntities(queryRunner, options.entities ?? {});
    await assertPluginJoinTablesExist(queryRunner, pluginEntities);
    await assertDefaultChannelOrEmpty(
        new MigrationSql(queryRunner),
        'migrateChannelsFromV3',
        pluginEntities.map(e => e.tablePath),
    );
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
            const error = new Error(
                `migrateChannelsFromV3: the step "${step.name}" failed. Steps which ran before it: ${ran}. ` +
                    `${e instanceof Error ? e.message : String(e)}`,
            );
            // The CLI prints the stack of the cause when it is a bug, such as a TypeError.
            throw Object.assign(error, { cause: e });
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
    if (skippedEntities.length) {
        log.warn(
            'Not applied: the entity mapping skips the plugin entities ' +
                `${skippedEntities.map(e => `${e.name} (${e.channelJoinTable})`).join(', ')}. Their v3 Channels ` +
                'were not migrated, and their join tables and rows are kept. removeLegacyChannelTables() drops ' +
                'the foreign key of each join table to the channel table, so their channelId values will name ' +
                'Channels which no longer exist.',
        );
    }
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
 * It makes the `storeId` column of each `StoreRecord` entity of `entities` NOT NULL, unless rows
 * have no Store, such as the conflicts of {@link migrateStoreRecordEntity}. It lists those in the
 * result's `storeRecordsWithoutStore`, logs them as a warning, and keeps their v3 join tables, which
 * say which Channels the rows were in.
 *
 * Last, it drops the other v3 `channels` join tables: those of the core entities, and those of the
 * plugin entities of `entities`, the mapping which `migrateChannelsFromV3` migrated. Then it drops
 * the `v4_seller_channel` record of the Seller detection and the `channel` table. It keeps a table
 * which an entity of the connection still maps, and a plugin join table which `entities` does not
 * name, as its rows may not have been migrated. It keeps the join table of an entity which
 * `entities` skips (`'Skip'`), with its rows, and drops its foreign key to `channel`, so its
 * `channelId` values then name Channels which no longer exist. It keeps `channel` while another table refers to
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
    const skippedEntities = skippedPluginEntities(queryRunner, options.entities ?? {});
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
    // The schema migration added the storeId column of the StoreRecord plugin entities nullable
    const storeRecordsWithoutStore: LegacyChannelTablesRemovalResult['storeRecordsWithoutStore'] = [];
    const withoutStoreJoinTables: string[] = [];
    for (const entity of pluginEntities.filter(e => e.shape === 'StoreRecord')) {
        const rows = await requireStoreRecordStores(queryRunner, entity.target);
        if (rows) {
            storeRecordsWithoutStore.push({ entity: entity.name, rows });
            withoutStoreJoinTables.push(entity.channelJoinTable);
        }
    }
    if (storeRecordsWithoutStore.length) {
        log.warn(
            'Not applied: the storeId column of these StoreRecord entities stays nullable, as rows have no ' +
                `Store: ${storeRecordsWithoutStore.map(e => `${e.entity} (${e.rows} row(s))`).join(', ')}. ` +
                'Their v3 join tables are kept. Give each row its Store, then call removeLegacyChannelTables() ' +
                'again, which makes the column NOT NULL.',
        );
    }
    // Last: the steps above read the channel table
    const channelTables = await dropLegacyChannelTables(queryRunner, {
        log,
        pluginJoinTables: pluginEntities.map(e => e.channelJoinTable),
        withoutStoreJoinTables,
        skippedJoinTables: skippedEntities.map(e => e.channelJoinTable),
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
        storeRecordsWithoutStore,
    };
}

/**
 * The counts of {@link ChannelsMigrationCounts} in the migrated database.
 *
 * @internal
 */
export async function countChannelsMigration(sql: MigrationSql): Promise<ChannelsMigrationCounts> {
    const { esc, tbl } = sql;
    const count = async (table: string) =>
        Number((await sql.rows<{ n: unknown }>(`SELECT COUNT(*) AS ${esc('n')} FROM ${tbl(table)}`))[0].n);
    // The migration gives each Store the code of its Channel
    const orders = await sql.rows<{ code: string; n: unknown }>(
        `SELECT s.${esc('code')} AS ${esc('code')}, COUNT(*) AS ${esc('n')}
         FROM ${tbl('order')} o INNER JOIN ${tbl('store')} s ON s.${esc('id')} = o.${esc('storeId')}
         GROUP BY s.${esc('code')}`,
    );
    // The Store of a pure Seller which the conversion had to keep is not counted, nor its Markets.
    // The conversion moves the SalesChannel of a pure Seller to another Store, so the kept Store is
    // the one without a SalesChannel. This holds after removeLegacyChannelTables() has dropped the
    // record of the pure Sellers (v4_seller_channel), so the counts do not change when it goes.
    const hasSalesChannel = (column: string) =>
        `EXISTS (SELECT 1 FROM ${tbl('sales_channel')} sc WHERE sc.${esc('storeId')} = t.${esc(column)})`;
    const countWhere = async (table: string, condition: string) =>
        Number(
            (
                await sql.rows<{ n: unknown }>(
                    `SELECT COUNT(*) AS ${esc('n')} FROM ${tbl(table)} t WHERE ${condition}`,
                )
            )[0].n,
        );
    return {
        stores: await countWhere('store', hasSalesChannel('id')),
        markets: await countWhere('market', hasSalesChannel('storeId')),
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

interface ResolvedPluginEntity {
    name: string;
    shape: PluginEntityShape;
    target: Type<any>;
    /** The path of its table, as TypeORM's metadata has it. */
    tablePath: string;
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
    const migrated = Object.entries(mapping).filter(([, value]) => !isSkippedUpgradeEntity(value));
    return migrated.map(([name, value]) => {
        const entry = value != null && typeof value === 'object' ? value : undefined;
        const shape = (entry ? entry.shape : value) as PluginEntityShape | null;
        if (shape == null) {
            throw new Error(
                `migrateChannelsFromV3: the plugin entity "${name}" has no v4 shape in the entity mapping ` +
                    `(vendure-v4-entities.json). Set it to one of ${PLUGIN_ENTITY_SHAPES.join(', ')}, ` +
                    `or to ${UPGRADE_ENTITY_SKIP} to leave its v3 Channels as they are.`,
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
            tablePath: metadata.tablePath,
            channelJoinTable: entry?.channelJoinTable ?? defaultChannelJoinTableName(queryRunner, metadata),
        };
    });
}

/**
 * The entities which the mapping skips, with their v3 join table: the one of the entry, else the
 * one the naming strategy gives an entity of the connection, else the default name. A skipped
 * entity need not be an entity of the connection.
 */
function skippedPluginEntities(
    queryRunner: QueryRunner,
    mapping: PluginEntityMapping,
): Array<{ name: string; channelJoinTable: string }> {
    return Object.entries(mapping)
        .filter(([, value]) => isSkippedUpgradeEntity(value))
        .map(([name, value]) => {
            const entry = value != null && typeof value === 'object' ? value : undefined;
            const metadata = queryRunner.connection.entityMetadatas.find(
                m => typeof m.target === 'function' && m.target.name === name,
            );
            return {
                name,
                channelJoinTable:
                    entry?.channelJoinTable ??
                    (metadata
                        ? defaultChannelJoinTableName(queryRunner, metadata)
                        : defaultChannelJoinTable(name)),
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
    for (const [linkEntity, options] of getStoreAssignmentEntities()) {
        if (options.storage === 'entity' && options.entity() === root) {
            return linkEntity;
        }
    }
}

export {
    channelCurrencies,
    type ChannelsMigrationCounts,
    type ChannelsMigrationPreview,
    isV3ChannelSchema,
    previewChannelsMigration,
    sortKeys,
} from './v4_0_channels_preview';
