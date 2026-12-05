import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import type { RequestContext } from '../api/common/request-context';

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
    new CrudPermissionDefinition('Facet'),
    // TODO(v4-channels P4-4): tag the Market permissions with the global and Store scopes.
    new CrudPermissionDefinition('Market'),
    new CrudPermissionDefinition('Order'),
    new CrudPermissionDefinition('PaymentMethod'),
    // TODO(v4-channels P4-4): tag the PriceList permissions with the global and Store scopes.
    new CrudPermissionDefinition('PriceList'),
    new CrudPermissionDefinition('Product'),
    new CrudPermissionDefinition('Promotion'),
    // TODO(v4-channels P4-4): tag the SalesChannel permissions with the global and Store scopes.
    new CrudPermissionDefinition('SalesChannel'),
    new CrudPermissionDefinition('Role'),
    new CrudPermissionDefinition('ShippingMethod'),
    new CrudPermissionDefinition('Tag'),
    new CrudPermissionDefinition('TaxCategory'),
    new CrudPermissionDefinition('TaxRate'),
    new CrudPermissionDefinition('Seller'),
    new CrudPermissionDefinition('StockLocation'),
    new CrudPermissionDefinition('System'),
    new CrudPermissionDefinition('Zone'),
    new PermissionDefinition({
        name: 'ApproveListing',
        description: 'Grants permission to approve the Listings of Sellers in a Store',
        assignable: true,
        internal: false,
    }),
    new PermissionDefinition({
        name: 'UpdateListing',
        description: 'Grants permission to update Listings',
        assignable: true,
        internal: false,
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
    // By Store and Market: an Order is priced in a copy of the context in its own Market, whose
    // cache starts empty, so a key of the request's scope is never read for another Market.
    ActiveTaxZone: (ctx: RequestContext, orderId?: ID) =>
        `ActiveTaxZone:${ctx.store?.id ?? ''}:${ctx.market?.id ?? ''}:${orderId ?? ''}`,
    // By Store and Market: the search indexer switches both within one context. A context built
    // by hand from a Channel has no Market, so the Market id may be missing.
    ActiveTaxZone_PPA: (ctx: RequestContext, orderId?: ID) =>
        `ActiveTaxZone_PPA:${ctx.store?.id ?? ''}:${ctx.market?.id ?? ''}:${orderId ?? ''}`,
    CollectionVariantCounts: 'CollectionService.getProductVariantCounts',
    CollectionVariantCountLoader: 'CollectionEntityResolver.productVariantCountLoader',
    CollectionBreadcrumbs: 'CollectionService.getBreadcrumbsForMany',
    ProductChannelsLoader: 'ProductAdminEntityResolver.channelsLoader',
    ProductEnabledInChannelLoader: 'ProductAdminEntityResolver.enabledInChannelLoader',
    ProductVariantChannelsLoader: 'ProductVariantAdminEntityResolver.channelsLoader',
    ProductVariantEnabledInChannelLoader: 'ProductVariantAdminEntityResolver.enabledInChannelLoader',
    VariantPricedInStoreLoader: (storeId: ID) => `ChannelEnabledChecker.pricedLoader:${storeId}`,
    CatalogGates: 'ChannelEnabledChecker.catalogGates',
    CatalogGateReasonLoader: 'ChannelEnabledChecker.catalogGateReasonLoader',
    ListedWithoutRowLoader: (entityName: string, storeId: ID) =>
        `ChannelEnabledChecker.listedWithoutRowLoader:${entityName}:${storeId}`,
    /** `promotionIds`: the ids of the Promotions that were checked, which include the Sellers' of an Order */
    ExhaustedPromotions: (storeId: ID, customerId: ID | undefined, promotionIds: ID[]) =>
        `ExhaustedPromotions:${storeId}:${customerId ?? 'guest'}:${promotionIds.map(String).sort().join(',')}`,
};

/**
 * @description
 * The target type which every buyer matches, with an empty `targetId`. It is built in, and has no
 * {@link BuyerTargetStrategy}.
 *
 * @docsCategory products & stock
 * @docsPage BuyerTargetStrategy
 * @since 4.0.0
 */
export const PUBLIC_BUYER_TARGET_TYPE = 'public';
