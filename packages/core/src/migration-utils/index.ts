export {
    StoreMergeBlocker,
    StoreMergeMode,
    StoreMergeOptions,
    StoreMergePreview,
    mergeStores,
    previewStoreMerge,
} from './store-merge';
export {
    TranslationTableColumnNames,
    TranslationTableToDeduplicate,
    deduplicateTranslations,
} from './translation-deduplication';
export { V3Channel, V3ChannelRelation } from './v3-channels';
export { migrateAssetTranslationData } from './v3_6_asset_translations';
export { migrateProductOptionGroupData } from './v3_6_shared_option_groups';
export {
    RescaleOrderLinePromotionAdjustmentsOptions,
    rescaleOrderLinePromotionAdjustments,
} from './v3_8_orderline_promotion_rescale';
export {
    NarrowApiKeyRoleAssignmentsResult,
    NarrowedApiKey,
    narrowApiKeyRoleAssignments,
} from './v4_0_api_key_scope';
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
} from './v4_0_channels';
export {
    ChannelPattern,
    ChannelPatternKind,
    ChannelsMigrationMethodCopy,
    ChannelsMigrationReport,
    ChannelsMigrationReportOptions,
    buildChannelsMigrationReport,
} from './v4_0_channels_report';
export {
    CustomerPoolsMigrationOptions,
    CustomerPoolsMigrationResult,
    CustomerSplit,
    migrateCustomersToPools,
} from './v4_0_customer_pools';
export {
    CustomerStoreLinksMigrationOptions,
    CustomerStoreLinksMigrationResult,
    LegacyCustomerChannelTableRemovalResult,
    migrateCustomerStoreLinks,
    removeLegacyCustomerChannelTable,
} from './v4_0_customer_store_links';
export {
    V4DataMigrationCheck,
    V4DataMigrationFinding,
    checkV4DataMigrations,
} from './v4_0_data_migration_checks';
export { V4DataMigrationRefusal } from './v4_0_data_migration_refusal';
export { EntityIdForeignKeyMigrationResult, prepareEntityIdForeignKeys } from './v4_0_entity_id_foreign_keys';
export { KeptLegacyChannelTable, LegacyChannelTableDropResult } from './v4_0_legacy_channel_tables';
export {
    OrderLineSellersMigrationResult,
    migrateOrderLineSellers,
    prepareOrderLineSellers,
} from './v4_0_order_line_sellers';
export {
    OrderPricingBackfillOptions,
    OrderPricingBackfillPreview,
    OrderPricingBackfillResult,
    backfillOrderPricingSnapshot,
    previewOrderPricingBackfill,
} from './v4_0_order_pricing_backfill';
export { V3BackfillDifference, V3BackfillDifferenceKind } from './v4_0_order_pricing_backfill_order';
export {
    OrderPricingSnapshotColumn,
    OrderPricingSnapshotColumnKind,
    OrderPricingSnapshotIndex,
    V4_ORDER_PRICING_SNAPSHOT_COLUMNS,
    V4_ORDER_PRICING_SNAPSHOT_INDICES,
} from './v4_0_order_pricing_snapshot_columns';
export {
    RevertOrderPricingSnapshotColumnsOptions,
    finishOrderPricingSnapshotColumns,
    revertOrderPricingSnapshotColumns,
} from './v4_0_order_pricing_upgrade';
export { OrderPricingUpgradePreview, previewOrderPricingUpgrade } from './v4_0_order_pricing_preview';
export { OrderStoresMigrationResult, OrdersWithoutMarket, migrateOrdersToStores } from './v4_0_order_stores';
export {
    OutOfStockThresholdMigrationResult,
    migrateOutOfStockThresholdToChannels,
} from './v4_0_out_of_stock_threshold';
export {
    PaymentMethodCopy,
    PaymentMethodOwnersMigrationResult,
    migratePaymentMethodOwners,
} from './v4_0_payment_method_owners';
export {
    PluginEntityConflict,
    PluginEntityConflictReason,
    PluginEntityMigrationOptions,
    PluginEntityMigrationResult,
    migrateOwnedEntity,
    migrateStoreAwareEntity,
    migrateStoreRecordEntity,
} from './v4_0_plugin_entities';
export {
    PoolScopedEntityMigrationOptions,
    PoolScopedEntityMigrationResult,
    migratePoolScopedEntity,
} from './v4_0_pool_scoped_entity';
export {
    PromotionAndShippingOwnersMigrationResult,
    PromotionOrShippingMethodCopy,
    migratePromotionAndShippingOwners,
} from './v4_0_promotion_shipping_owners';
export {
    RoleAssignmentMigrationOptions,
    migrateRoleAssignmentData,
    removeLegacyRoleData,
} from './v4_0_role_assignments';
export {
    RoleAssignmentMigrationPreview,
    RoleAssignmentMigrationPreviewOptions,
    formatRoleAssignmentMigrationPreview,
    previewRoleAssignmentMigration,
} from './v4_0_role_assignments_preview';
export {
    SellerChannelClassification,
    SellerChannelConversionResult,
    SellerChannelDetectionOptions,
    SellerChannelSignals,
    detectSellerChannels,
} from './v4_0_seller_channels';
export { SessionActiveScopeMigrationResult, migrateSessionActiveScope } from './v4_0_session_active_scope';
export { SettingsStoreScopesMigrationResult, migrateSettingsStoreScopes } from './v4_0_settings_store_scopes';
export { SkuConflict, findSkuConflicts, formatSkuConflicts } from './v4_0_sku_conflicts';
export { SlugConflict, findSlugConflicts, formatSlugConflicts } from './v4_0_slug_conflicts';
export {
    SharedStockLocation,
    StockLocationOwnersMigrationResult,
    migrateStockLocationOwners,
} from './v4_0_stock_location_owners';
export {
    StockLocationStoresMigrationResult,
    migrateStockLocationsToStores,
} from './v4_0_stock_location_stores';
export {
    CatalogAssignmentsMigrationOptions,
    CatalogAssignmentsMigrationResult,
    LegacyCatalogAssignmentRemovalResult,
    StoreCatalogMigrationOptions,
    StoreCatalogMigrationResult,
    migrateCatalogAssignmentsToStores,
    migrateStoreCatalog,
    removeLegacyCatalogAssignmentTables,
} from './v4_0_stores_catalog';
export {
    LegacyStoreCustomFieldValueTablesRemovalResult,
    StoreCustomFieldValuesEntity,
    StoreCustomFieldValuesMigrationResult,
    StoreCustomFieldValuesTableResult,
} from './v4_0_store_custom_field_values';
export {
    ChannelsToStoresMigrationOptions,
    ChannelsToStoresMigrationResult,
    DeletedStoreMirrorOrphan,
    StoreMirrorDrift,
    migrateChannelsToStores,
} from './v4_0_stores_mirror';
export {
    LegacyProductVariantPriceRemovalResult,
    ProductVariantPricesCopyOptions,
    ProductVariantPricesMigrationOptions,
    ProductVariantPricesMigrationResult,
    migrateProductVariantPricesToPriceLists,
    removeLegacyProductVariantPriceTable,
} from './v4_0_stores_prices';
export {
    TimestampColumnToMigrate,
    TimestamptzMigrationOptions,
    TimestamptzMigrationPreview,
    findTimestampColumnsToMigrate,
    migrateTimestampColumnsToTimestamptz,
    previewTimestamptzMigration,
    previewTimestamptzMigrationFromSchema,
    revertTimestamptzMigration,
} from './v4_0_timestamptz';
export { TrackInventoryMigrationResult, migrateTrackInventoryToChannels } from './v4_0_track_inventory';
export { customerPoolPreset } from './v4_0_upgrade_decisions';
export type {
    CustomerPoolPreset,
    DefaultChannelAssignments,
    SellerChannelKind,
    V4UpgradeDecisions,
} from '@vendure/common/lib/upgrade-steps';
export { V4UpgradeLayoutResult, applyV4UpgradeLayout, dropV4UpgradeTables } from './v4_0_upgrade_layout';
export { GlobalStockSettingPreview, previewGlobalStockSettings } from './v4_0_global_stock_settings_preview';
export {
    UPGRADE_PREVIEW_NAMES,
    UpgradePreviewName,
    UpgradePreviewOptions,
    UpgradePreviews,
    assertV3Database,
    runUpgradePreviews,
} from './upgrade-previews';
