import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { CrudPermissionDefinition, PermissionDefinition, PermissionMetadata } from './permission-definition';

/**
 * This value should be rarely used - only in those contexts where we have no access to the
 * VendureConfig to ensure at least a valid LanguageCode is available.
 */
export const DEFAULT_LANGUAGE_CODE = LanguageCode.en;
export const TRANSACTION_MANAGER_KEY = Symbol('TRANSACTION_MANAGER');
/**
 * Set on a QueryRunner's `data` when the current attempt of a transaction must not be retried.
 * See `TransactionalConnection.preventTransactionRetry()`.
 */
export const TRANSACTION_NO_RETRY_KEY = 'vendureTransactionNoRetry';
/**
 * Set on a QueryRunner's `data` to the isolation level its transaction was started at, `undefined`
 * meaning the database default. See `LockRowOptions.requireReadCommitted`.
 */
export const TRANSACTION_ISOLATION_LEVEL_KEY = 'vendureTransactionIsolationLevel';
/**
 * Injection token for the {@link ConfigurableOperationTranslator}. A token is used rather than the
 * `I18nService` class itself so that the low-level ConfigurableOperationDef base class does not
 * need to import from the i18n module.
 */
export const CONFIGURABLE_OPERATION_TRANSLATOR = Symbol('CONFIGURABLE_OPERATION_TRANSLATOR');
export const REQUEST_CONTEXT_KEY = 'vendureRequestContext';
export const REQUEST_CONTEXT_MAP_KEY = 'vendureRequestContextMap';
export const DEFAULT_PERMISSIONS: PermissionDefinition[] = [
    new PermissionDefinition({
        name: 'Authenticated',
        description: 'Authenticated means simply that the user is logged in',
        assignable: true,
        internal: true,
    }),
    new PermissionDefinition({
        name: 'SuperAdmin',
        description: 'SuperAdmin has unrestricted access to all operations',
        assignable: true,
        internal: true,
    }),
    new PermissionDefinition({
        name: 'Owner',
        description: "Owner means the user owns this entity, e.g. a Customer's own Order",
        assignable: false,
        internal: true,
    }),
    new PermissionDefinition({
        name: 'Public',
        description: 'Public means any unauthenticated user may perform the operation',
        assignable: false,
        internal: true,
    }),
    new PermissionDefinition({
        name: 'UpdateGlobalSettings',
        description: 'Grants permission to update GlobalSettings',
        assignable: true,
        internal: false,
    }),
    new PermissionDefinition({
        name: 'ReadSecret',
        description:
            'Grants permission to read the decrypted value of custom fields and config args marked as `secret`',
        assignable: true,
        internal: false,
    }),
    // TODO(v4-channels P4-4): tag ReadPoolCustomers and UpdatePoolCustomers Store-only; a global assignment already sees every pool.
    new PermissionDefinition({
        name: 'ReadPoolCustomers',
        description:
            'Grants permission to read every Customer of the CustomerPool of the active Store, not only those linked to the Store',
        assignable: true,
        internal: false,
    }),
    new PermissionDefinition({
        name: 'UpdatePoolCustomers',
        description:
            'Grants permission to change the email address of a Customer who is also linked to another Store of the pool',
        assignable: true,
        internal: false,
    }),
    new CrudPermissionDefinition(
        'Catalog',
        operation => `Grants permission to ${operation} Products, Facets, Assets, Collections`,
    ),
    new CrudPermissionDefinition(
        'Settings',
        operation =>
            `Grants permission to ${operation} PaymentMethods, ShippingMethods, TaxCategories, TaxRates, Zones, Countries, System & GlobalSettings`,
    ),
    new CrudPermissionDefinition('Administrator'),
    new CrudPermissionDefinition('ApiKey'),
    new CrudPermissionDefinition('Asset'),
    new CrudPermissionDefinition('Channel'),
    new CrudPermissionDefinition('Collection'),
    new CrudPermissionDefinition('Country'),
    new CrudPermissionDefinition('Customer'),
    new CrudPermissionDefinition('CustomerGroup'),
    // TODO(v4-channels P4-4): tag the CustomerPool permissions global-only; they must grant nothing in a Store or Seller role.
    new CrudPermissionDefinition('CustomerPool'),
    new CrudPermissionDefinition('Facet'),
    new CrudPermissionDefinition('Order'),
    new CrudPermissionDefinition('PaymentMethod'),
    new CrudPermissionDefinition('Product'),
    new CrudPermissionDefinition('Promotion'),
    new CrudPermissionDefinition('Role'),
    new CrudPermissionDefinition('ShippingMethod'),
    new CrudPermissionDefinition('Tag'),
    new CrudPermissionDefinition('TaxCategory'),
    new CrudPermissionDefinition('TaxRate'),
    new CrudPermissionDefinition('Seller'),
    new CrudPermissionDefinition('StockLocation'),
    new CrudPermissionDefinition('System'),
    new CrudPermissionDefinition('Zone'),
];

export function getAllPermissionsMetadata(customPermissions: PermissionDefinition[]): PermissionMetadata[] {
    const allPermissions = [...DEFAULT_PERMISSIONS, ...customPermissions];
    return allPermissions.reduce((all, def) => [...all, ...def.getMetadata()], [] as PermissionMetadata[]);
}

export const CacheKey = {
    GlobalSettings: 'GlobalSettings',
    AllZones: 'AllZones',
    // Keyed by Order too: the Zone can depend on the Order, and a price with no Order must not
    // share the Zone of an Order priced in the same request.
    ActiveTaxZone: (channelId: ID, orderId?: ID) => `ActiveTaxZone:${channelId}:${orderId ?? ''}`,
    ActiveTaxZone_PPA: (marketId: ID, orderId?: ID) => `ActiveTaxZone_PPA:${marketId}:${orderId ?? ''}`,
    CollectionVariantCounts: 'CollectionService.getProductVariantCounts',
    CollectionVariantCountLoader: 'CollectionEntityResolver.productVariantCountLoader',
    CollectionBreadcrumbs: 'CollectionService.getBreadcrumbsForMany',
    ProductChannelsLoader: 'ProductAdminEntityResolver.channelsLoader',
    ProductEnabledInChannelLoader: 'ProductAdminEntityResolver.enabledInChannelLoader',
    ProductVariantChannelsLoader: 'ProductVariantAdminEntityResolver.channelsLoader',
    ProductVariantEnabledInChannelLoader: 'ProductVariantAdminEntityResolver.enabledInChannelLoader',
    VariantPricedInChannelLoader: (channelId: ID) => `ChannelEnabledChecker.pricedLoader:${channelId}`,
    ListedWithoutRowLoader: (entityName: string, storeId: ID) =>
        `ChannelEnabledChecker.listedWithoutRowLoader:${entityName}:${storeId}`,
    ExhaustedPromotions: (storeId: ID, customerId: ID | undefined) =>
        `ExhaustedPromotions:${storeId}:${customerId ?? 'guest'}`,
};
