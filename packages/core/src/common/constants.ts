import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import {
    CrudPermissionDefinition,
    PermissionDefinition,
    PermissionMetadata,
    PermissionScope,
} from './permission-definition';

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
const GLOBAL_ONLY: PermissionScope[] = ['global'];
const GLOBAL_STORE: PermissionScope[] = ['global', 'store'];
const GLOBAL_STORE_SELLER: PermissionScope[] = ['global', 'store', 'seller'];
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
        scopes: GLOBAL_ONLY,
    }),
    new PermissionDefinition({
        name: 'ReadSecret',
        description:
            'Grants permission to read the decrypted value of custom fields and config args marked as `secret`',
        assignable: true,
        internal: false,
        scopes: GLOBAL_STORE_SELLER,
    }),
    new CrudPermissionDefinition(
        'Catalog',
        operation => `Grants permission to ${operation} Products, Facets, Assets, Collections`,
        GLOBAL_STORE_SELLER,
    ),
    new CrudPermissionDefinition(
        'Settings',
        operation =>
            `Grants permission to ${operation} PaymentMethods, ShippingMethods, TaxCategories, TaxRates, Zones, Countries, System & GlobalSettings`,
        GLOBAL_STORE,
    ),
    new CrudPermissionDefinition('Administrator', undefined, GLOBAL_STORE_SELLER),
    new CrudPermissionDefinition('ApiKey', undefined, GLOBAL_STORE_SELLER),
    new CrudPermissionDefinition('Asset', undefined, GLOBAL_STORE_SELLER),
    new CrudPermissionDefinition('Channel', undefined, {
        create: GLOBAL_ONLY,
        read: GLOBAL_STORE,
        update: GLOBAL_STORE,
        delete: GLOBAL_ONLY,
    }),
    new CrudPermissionDefinition('Collection', undefined, GLOBAL_STORE),
    new CrudPermissionDefinition('Country', undefined, GLOBAL_ONLY),
    new CrudPermissionDefinition('Customer', undefined, GLOBAL_STORE),
    new CrudPermissionDefinition('CustomerGroup', undefined, GLOBAL_STORE),
    new CrudPermissionDefinition('Facet', undefined, GLOBAL_STORE),
    new CrudPermissionDefinition('Order', undefined, GLOBAL_STORE_SELLER),
    new CrudPermissionDefinition('PaymentMethod', undefined, GLOBAL_STORE),
    new CrudPermissionDefinition('Product', undefined, GLOBAL_STORE_SELLER),
    new CrudPermissionDefinition('Promotion', undefined, GLOBAL_STORE_SELLER),
    new CrudPermissionDefinition('Role', undefined, GLOBAL_STORE_SELLER),
    new CrudPermissionDefinition('ShippingMethod', undefined, GLOBAL_STORE_SELLER),
    new CrudPermissionDefinition('Store', undefined, {
        create: GLOBAL_ONLY,
        read: GLOBAL_STORE,
        update: GLOBAL_STORE,
        delete: GLOBAL_ONLY,
    }),
    new CrudPermissionDefinition('Tag', undefined, GLOBAL_STORE),
    new CrudPermissionDefinition('TaxCategory', undefined, GLOBAL_ONLY),
    new CrudPermissionDefinition('TaxRate', undefined, GLOBAL_STORE),
    new CrudPermissionDefinition('Seller', undefined, {
        create: GLOBAL_ONLY,
        read: GLOBAL_STORE_SELLER,
        update: GLOBAL_STORE_SELLER,
        delete: GLOBAL_ONLY,
    }),
    new CrudPermissionDefinition('StockLocation', undefined, GLOBAL_STORE_SELLER),
    new CrudPermissionDefinition('System', undefined, GLOBAL_ONLY),
    new CrudPermissionDefinition('Zone', undefined, GLOBAL_STORE),
    new PermissionDefinition({
        name: 'ApproveListing',
        description: 'Grants permission to approve the Listings of Sellers in a Store',
        scopes: GLOBAL_STORE,
    }),
    new PermissionDefinition({
        name: 'UpdateListing',
        description: 'Grants permission to update Listings',
        scopes: GLOBAL_STORE_SELLER,
    }),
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
