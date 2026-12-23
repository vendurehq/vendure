/**
 * The entry point `@vendure/core/upgrade`: the helpers, previews and checks of the upgrade of a
 * database from Vendure v3 to v4. The migrations that `vendure migrate upgrade` generates import
 * them from here, and so does the CLI.
 *
 * They are kept for all of Vendure 4.x and removed in 5.0. Before upgrading to 5.0, remove the
 * migrations of the v3 to v4 upgrade from the project once every database has run them.
 *
 * The migration helpers of v3, such as `migrateAssetTranslationData()`, and the Store merge stay in
 * `@vendure/core`.
 */
export {
    generateV4UpgradeFinishMigration,
    generateV4UpgradeSchemaMigration,
    previewChannelsMigrationOfDatabase,
    previewOrderPricingBackfillOfDatabase,
    verifyV4UpgradeOfDatabase,
} from './migrate';
export type {
    V4UpgradeFinishMigrationOptions,
    V4UpgradeSchemaMigration,
    V4UpgradeSchemaMigrationOptions,
    V4UpgradeVerification,
    V4UpgradeVerificationOptions,
} from './migrate';
export type {
    CustomerPoolPreset,
    DefaultChannelAssignments,
    SellerChannelKind,
    V4UpgradeDecisions,
} from '@vendure/common/lib/upgrade-steps';
export { V3Channel, V3ChannelRelation } from './migration-utils/v3-channels';
export {
    NarrowApiKeyRoleAssignmentsResult,
    NarrowedApiKey,
    narrowApiKeyRoleAssignments,
} from './migration-utils/v4_0_api_key_scope';
export {
    ChannelsMigrationCounts,
    ChannelsMigrationOptions,
    ChannelsMigrationPreparationResult,
    ChannelsMigrationPreview,
    ChannelsMigrationResult,
    ChannelsMigrationStepResults,
    LegacyChannelTablesRemovalResult,
    PluginEntityMapping,
    PluginEntityMappingEntry,
    PluginEntityShape,
    PluginEntityStepResult,
    migrateChannelsFromV3,
    prepareChannelsMigration,
    previewChannelsMigration,
    removeLegacyChannelTables,
} from './migration-utils/v4_0_channels';
export {
    ChannelPattern,
    ChannelPatternKind,
    ChannelsMigrationMethodCopy,
    ChannelsMigrationReport,
    ChannelsMigrationReportOptions,
    buildChannelsMigrationReport,
    EntityRowsInNoChannel,
} from './migration-utils/v4_0_channels_report';
export {
    CustomerPoolsMigrationOptions,
    CustomerPoolsMigrationResult,
    CustomerSplit,
    migrateCustomersToPools,
} from './migration-utils/v4_0_customer_pools';
export {
    CustomerStoreLinksMigrationOptions,
    CustomerStoreLinksMigrationResult,
    LegacyCustomerChannelTableRemovalResult,
    migrateCustomerStoreLinks,
    removeLegacyCustomerChannelTable,
} from './migration-utils/v4_0_customer_store_links';
export {
    V4DataMigrationCheck,
    V4DataMigrationFinding,
    checkV4DataMigrations,
} from './migration-utils/v4_0_data_migration_checks';
export { V4DataMigrationRefusal } from './migration-utils/v4_0_data_migration_refusal';
export {
    EntityIdForeignKeyMigrationResult,
    prepareEntityIdForeignKeys,
} from './migration-utils/v4_0_entity_id_foreign_keys';
export {
    KeptLegacyChannelTable,
    LegacyChannelTableDropResult,
} from './migration-utils/v4_0_legacy_channel_tables';
export {
    OrderLineSellersMigrationResult,
    migrateOrderLineSellers,
    prepareOrderLineSellers,
} from './migration-utils/v4_0_order_line_sellers';
export {
    OrderPricingBackfillOptions,
    OrderPricingBackfillPreview,
    OrderPricingBackfillResult,
    backfillOrderPricingSnapshot,
    previewOrderPricingBackfill,
} from './migration-utils/v4_0_order_pricing_backfill';
export {
    V3BackfillDifference,
    V3BackfillDifferenceKind,
} from './migration-utils/v4_0_order_pricing_backfill_order';
export {
    OrderPricingSnapshotColumn,
    OrderPricingSnapshotColumnKind,
    OrderPricingSnapshotIndex,
    V4_ORDER_PRICING_SNAPSHOT_COLUMNS,
    V4_ORDER_PRICING_SNAPSHOT_INDICES,
} from './migration-utils/v4_0_order_pricing_snapshot_columns';
export {
    RevertOrderPricingSnapshotColumnsOptions,
    finishOrderPricingSnapshotColumns,
    revertOrderPricingSnapshotColumns,
} from './migration-utils/v4_0_order_pricing_upgrade';
export {
    OrderPricingUpgradePreview,
    previewOrderPricingUpgrade,
} from './migration-utils/v4_0_order_pricing_preview';
export {
    OrderStoresMigrationResult,
    OrdersWithoutMarket,
    migrateOrdersToStores,
} from './migration-utils/v4_0_order_stores';
export {
    OutOfStockThresholdMigrationResult,
    migrateOutOfStockThresholdToStores,
} from './migration-utils/v4_0_out_of_stock_threshold';
export {
    PaymentMethodCopy,
    PaymentMethodOwnersMigrationResult,
    migratePaymentMethodOwners,
} from './migration-utils/v4_0_payment_method_owners';
export {
    PluginEntityConflict,
    PluginEntityConflictReason,
    PluginEntityMigrationOptions,
    PluginEntityMigrationResult,
    migrateOwnedEntity,
    migrateStoreAwareEntity,
    migrateStoreRecordEntity,
} from './migration-utils/v4_0_plugin_entities';
export {
    PoolScopedEntityMigrationOptions,
    PoolScopedEntityMigrationResult,
    migratePoolScopedEntity,
} from './migration-utils/v4_0_pool_scoped_entity';
export {
    PromotionAndShippingOwnersMigrationResult,
    PromotionOrShippingMethodCopy,
    migratePromotionAndShippingOwners,
} from './migration-utils/v4_0_promotion_shipping_owners';
export {
    RoleAssignmentMigrationOptions,
    migrateRoleAssignmentData,
    removeLegacyRoleData,
} from './migration-utils/v4_0_role_assignments';
export {
    RoleAssignmentMigrationPreview,
    RoleAssignmentMigrationPreviewOptions,
    formatRoleAssignmentMigrationPreview,
    previewRoleAssignmentMigration,
} from './migration-utils/v4_0_role_assignments_preview';
export {
    SellerChannelClassification,
    SellerChannelConversionResult,
    SellerChannelDetectionOptions,
    SellerChannelSignals,
    detectSellerChannels,
} from './migration-utils/v4_0_seller_channels';
export {
    SessionActiveScopeMigrationResult,
    migrateSessionActiveScope,
} from './migration-utils/v4_0_session_active_scope';
export {
    SettingsStoreScopesMigrationResult,
    migrateSettingsStoreScopes,
} from './migration-utils/v4_0_settings_store_scopes';
export { SkuConflict, findSkuConflicts, formatSkuConflicts } from './migration-utils/v4_0_sku_conflicts';
export { SlugConflict, findSlugConflicts, formatSlugConflicts } from './migration-utils/v4_0_slug_conflicts';
export {
    SharedStockLocation,
    StockLocationOwnersMigrationResult,
    migrateStockLocationOwners,
} from './migration-utils/v4_0_stock_location_owners';
export {
    StockLocationStoresMigrationResult,
    migrateStockLocationsToStores,
} from './migration-utils/v4_0_stock_location_stores';
export {
    CatalogAssignmentsMigrationOptions,
    CatalogAssignmentsMigrationResult,
    LegacyCatalogAssignmentRemovalResult,
    StoreCatalogMigrationOptions,
    StoreCatalogMigrationResult,
    migrateCatalogAssignmentsToStores,
    migrateStoreCatalog,
    removeLegacyCatalogAssignmentTables,
} from './migration-utils/v4_0_stores_catalog';
export {
    LegacyStoreCustomFieldValueTablesRemovalResult,
    StoreCustomFieldValuesEntity,
    StoreCustomFieldValuesMigrationResult,
    StoreCustomFieldValuesTableResult,
} from './migration-utils/v4_0_store_custom_field_values';
export {
    ChannelsToStoresMigrationOptions,
    ChannelsToStoresMigrationResult,
    DeletedStoreMirrorOrphan,
    StoreMirrorDrift,
    migrateChannelsToStores,
} from './migration-utils/v4_0_stores_mirror';
export {
    LegacyProductVariantPriceRemovalResult,
    ProductVariantPricesCopyOptions,
    ProductVariantPricesMigrationOptions,
    ProductVariantPricesMigrationResult,
    migrateProductVariantPricesToPriceLists,
    removeLegacyProductVariantPriceTable,
} from './migration-utils/v4_0_stores_prices';
export {
    PartitionKeyColumn,
    TimestampColumnToMigrate,
    TimestamptzMigrationOptions,
    TimestamptzMigrationPreview,
    TimezoneMismatch,
    findTimestampColumnsToMigrate,
    migrateTimestampColumnsToTimestamptz,
    previewTimestamptzMigration,
    previewTimestamptzMigrationFromSchema,
    revertTimestamptzMigration,
} from './migration-utils/v4_0_timestamptz';
export {
    TrackInventoryMigrationResult,
    migrateTrackInventoryToStores,
} from './migration-utils/v4_0_track_inventory';
export { customerPoolPreset } from './migration-utils/v4_0_upgrade_decisions';
export {
    V4UpgradeLayoutResult,
    applyV4UpgradeLayout,
    dropV4UpgradeTables,
} from './migration-utils/v4_0_upgrade_layout';
export {
    GlobalStockSettingPreview,
    previewGlobalStockSettings,
} from './migration-utils/v4_0_global_stock_settings_preview';
export {
    UPGRADE_PREVIEW_NAMES,
    UpgradePreviewName,
    UpgradePreviewOptions,
    UpgradePreviews,
    assertV3Database,
    runUpgradePreviews,
} from './migration-utils/upgrade-previews';
