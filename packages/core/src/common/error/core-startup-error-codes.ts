/**
 * The codes of the {@link VendureStartupError}s which core throws. They are stable across releases and
 * listed in `vendure-codes.snapshot.json`.
 */
export const CORE_STARTUP_ERROR_CODES = {
    invalidCustomFields: 'core.config.invalid-custom-fields',
    incompatiblePlugin: 'core.config.incompatible-plugin',
    invalidSecretConfigArg: 'core.config.invalid-secret-config-arg',
    secretListConfigArg: 'core.config.secret-list-config-arg',
    missingEncryptionStrategy: 'core.config.missing-encryption-strategy',
    reservedRefundDestinationCode: 'core.config.reserved-refund-destination-code',
    duplicateRefundDestinationCode: 'core.config.duplicate-refund-destination-code',
    invalidBuyerTargetType: 'core.config.invalid-buyer-target-type',
    invalidBuyerVisibilityCode: 'core.config.invalid-buyer-visibility-code',
    invalidBuyerVisibilityMembership: 'core.config.invalid-buyer-visibility-membership',
    removedOrderTaxCalculationStrategy: 'core.config.removed-order-tax-calculation-strategy',
    invalidActiveOrderStrategy: 'core.config.invalid-active-order-strategy',
} as const;
