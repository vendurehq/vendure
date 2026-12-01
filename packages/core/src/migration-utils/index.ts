export {
    TranslationTableColumnNames,
    TranslationTableToDeduplicate,
    deduplicateTranslations,
} from './translation-deduplication';
export { migrateAssetTranslationData } from './v3_6_asset_translations';
export { migrateProductOptionGroupData } from './v3_6_shared_option_groups';
export {
    RescaleOrderLinePromotionAdjustmentsOptions,
    rescaleOrderLinePromotionAdjustments,
} from './v3_8_orderline_promotion_rescale';
export {
    OrderPricingColumnKind,
    OrderPricingColumnRole,
    OrderPricingSnapshotColumn,
    OrderPricingSnapshotIndex,
    V4_ORDER_PRICING_COLUMNS,
    V4_ORDER_PRICING_INDICES,
    V4_ORDER_PRICING_SNAPSHOT_COLUMNS,
    v4PricingSnapshotColumns,
} from './v4_0_order_pricing_snapshot_columns';
export { V4PricingSnapshotPlugin } from './v4_0_order_pricing_snapshot_plugin';
export { V4PricingStagedSurcharge } from './v4_0_order_pricing_staged_surcharge.entity';
