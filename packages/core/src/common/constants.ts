import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import type { RequestContext } from '../api/common/request-context';
import type { EntityOwner } from '../connection/types';

import { CrudPermissionDefinition, PermissionDefinition, PermissionMetadata } from './permission-definition';

/**
 * This value should be rarely used - only in those contexts where we have no access to the
 * VendureConfig to ensure at least a valid LanguageCode is available.
 */
export const DEFAULT_LANGUAGE_CODE = LanguageCode.en;
export const TRANSACTION_MANAGER_KEY = Symbol('TRANSACTION_MANAGER');
/**
 * Set on a RequestContext, and so on its copies, to an {@link EventScope}. The EventBus drops the
 * events of a scope that is discarded, or that is inside a discarded scope. Use it for a nested
 * transaction that can be rolled back while the outer transaction commits, because the EventBus
 * waits for the outer transaction only.
 */
export const EVENT_SCOPE_KEY = Symbol('EVENT_SCOPE');
export interface EventScope {
    discarded: boolean;
    /** The scope in which this one started. */
    parent?: EventScope;
}
/**
 * The code of the CustomerPool which a new Store joins when it names none.
 *
 * @internal
 */
export const DEFAULT_CUSTOMER_POOL_CODE = 'default';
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
/**
 * The `authenticationStrategy` of an impersonation session. It is not the name of an
 * {@link AuthenticationStrategy}: an impersonation session is created by exchanging a one-time code.
 */
export const IMPERSONATION_AUTH_STRATEGY_NAME = 'impersonation';
export const REQUEST_CONTEXT_MAP_KEY = 'vendureRequestContextMap';
// The scopes of the default permissions. A tag limits only Store and Seller role assignments.
// Data which every Store shares, and the lifecycle of Stores and Sellers
const GLOBAL_ONLY: Array<EntityOwner['kind']> = ['global'];
// What a Store team manages, but which a Seller does not own
const GLOBAL_STORE: Array<EntityOwner['kind']> = ['global', 'store'];
// What a Seller can also own or work on: its products, orders, fulfilment setup and team
const GLOBAL_STORE_SELLER: Array<EntityOwner['kind']> = ['global', 'store', 'seller'];
// Shared data which every Store and Seller refers to, but which only a global role changes
const GLOBAL_READ_ANYWHERE = {
    create: GLOBAL_ONLY,
    read: GLOBAL_STORE_SELLER,
    update: GLOBAL_ONLY,
    delete: GLOBAL_ONLY,
};
// Only a global role creates or deletes the entity, while `scopes` can read and update it
const globalLifecycle = (scopes: Array<EntityOwner['kind']>) => ({
    create: GLOBAL_ONLY,
    read: scopes,
    update: scopes,
    delete: GLOBAL_ONLY,
});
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
        scopes: GLOBAL_ONLY,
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
    // A global assignment already sees every pool: these only widen a Store role
    new PermissionDefinition({
        name: 'ReadPoolCustomers',
        description:
            'Grants permission to read every Customer of the CustomerPool of the active Store, not only those linked to the Store',
        assignable: true,
        internal: false,
        scopes: GLOBAL_STORE,
    }),
    new PermissionDefinition({
        name: 'UpdatePoolCustomers',
        description:
            'Grants permission to change the email address of a Customer who is also linked to another Store of the pool',
        assignable: true,
        internal: false,
        scopes: GLOBAL_STORE,
    }),
    new PermissionDefinition({
        name: 'ImpersonateCustomer',
        description:
            'Grants permission to log in to the storefront as a Customer, and to list and end those sessions',
        assignable: true,
        internal: false,
        scopes: GLOBAL_STORE,
    }),
    new CrudPermissionDefinition('Catalog', {
        description: operation => `Grants permission to ${operation} Products, Facets, Assets, Collections`,
        scopes: GLOBAL_STORE_SELLER,
    }),
    new CrudPermissionDefinition('Settings', {
        description: operation =>
            `Grants permission to ${operation} PaymentMethods, ShippingMethods, TaxCategories, TaxRates, Zones, Countries, System & GlobalSettings`,
        scopes: GLOBAL_STORE,
    }),
    new CrudPermissionDefinition('Administrator', { scopes: GLOBAL_STORE_SELLER }),
    new CrudPermissionDefinition('ApiKey', { scopes: GLOBAL_STORE_SELLER }),
    new CrudPermissionDefinition('Asset', { scopes: GLOBAL_STORE_SELLER }),
    new CrudPermissionDefinition('Collection', { scopes: GLOBAL_STORE }),
    new CrudPermissionDefinition('Country', { scopes: GLOBAL_READ_ANYWHERE }),
    new CrudPermissionDefinition('Customer', { scopes: GLOBAL_STORE }),
    new CrudPermissionDefinition('CustomerGroup', { scopes: GLOBAL_STORE }),
    // CustomerPools are global-only: the permissions grant nothing in a Store or Seller role.
    new CrudPermissionDefinition('CustomerPool', { scopes: GLOBAL_ONLY }),
    // A Seller reads the global Facets to use them on its own Products, and owns none
    new CrudPermissionDefinition('Facet', {
        scopes: {
            create: GLOBAL_STORE,
            read: GLOBAL_STORE_SELLER,
            update: GLOBAL_STORE,
            delete: GLOBAL_STORE,
        },
    }),
    new CrudPermissionDefinition('Market', { scopes: GLOBAL_STORE }),
    new CrudPermissionDefinition('Order', { scopes: GLOBAL_STORE_SELLER }),
    new CrudPermissionDefinition('PaymentMethod', { scopes: GLOBAL_STORE }),
    // Price lists are owned globally, by a Store or by a Seller
    new CrudPermissionDefinition('PriceList', { scopes: GLOBAL_STORE_SELLER }),
    new CrudPermissionDefinition('Product', { scopes: GLOBAL_STORE_SELLER }),
    new CrudPermissionDefinition('Promotion', { scopes: GLOBAL_STORE_SELLER }),
    new CrudPermissionDefinition('SalesChannel', { scopes: GLOBAL_STORE }),
    new CrudPermissionDefinition('Role', { scopes: GLOBAL_STORE_SELLER }),
    new CrudPermissionDefinition('ShippingMethod', { scopes: GLOBAL_STORE_SELLER }),
    new CrudPermissionDefinition('Store', { scopes: globalLifecycle(GLOBAL_STORE) }),
    new CrudPermissionDefinition('Tag', { scopes: GLOBAL_STORE }),
    new CrudPermissionDefinition('TaxCategory', { scopes: GLOBAL_READ_ANYWHERE }),
    new CrudPermissionDefinition('TaxRate', { scopes: GLOBAL_STORE }),
    new CrudPermissionDefinition('Seller', { scopes: globalLifecycle(GLOBAL_STORE_SELLER) }),
    new CrudPermissionDefinition('StockLocation', { scopes: GLOBAL_STORE_SELLER }),
    new CrudPermissionDefinition('System', { scopes: GLOBAL_ONLY }),
    new CrudPermissionDefinition('Zone', { scopes: GLOBAL_STORE }),
    // A Seller creates its own Listings, and pauses or deletes them. The Store approves them.
    new CrudPermissionDefinition('Listing', { scopes: GLOBAL_STORE_SELLER }),
    new PermissionDefinition({
        name: 'ApproveListing',
        description: 'Grants permission to approve the Listings of Sellers in a Store',
        assignable: true,
        internal: false,
        scopes: GLOBAL_STORE,
    }),
];

/**
 * The metadata of the default and custom permissions. Where a name is used more than once, the
 * first definition wins, so a custom definition cannot change a default permission.
 */
export function getAllPermissionsMetadata(customPermissions: PermissionDefinition[]): PermissionMetadata[] {
    const byName = new Map<string, PermissionMetadata>();
    for (const metadata of [...DEFAULT_PERMISSIONS, ...customPermissions].flatMap(d => d.getMetadata())) {
        if (!byName.has(metadata.name)) {
            byName.set(metadata.name, metadata);
        }
    }
    return [...byName.values()];
}

/**
 * The permission names which a custom definition reuses from a default or another custom
 * definition. Registering the same definition object twice does not count.
 */
export function getReusedPermissionNames(customPermissions: PermissionDefinition[]): string[] {
    const seen = new Set<string>();
    const reused = new Set<string>();
    for (const definition of new Set([...DEFAULT_PERMISSIONS, ...customPermissions])) {
        for (const { name } of definition.getMetadata()) {
            if (seen.has(name)) {
                reused.add(name);
            }
            seen.add(name);
        }
    }
    return [...reused];
}

export const CacheKey = {
    GlobalSettings: 'GlobalSettings',
    AllZones: 'AllZones',
    // Keyed by Order too: the Zone can depend on the Order, and a price with no Order must not
    // share the Zone of an Order priced in the same request.
    // By Store and Market: an Order is priced in a copy of the context in its own Market, whose
    // cache starts empty, so a key of the request's scope is never read for another Market. The
    // search indexer switches both within one context. A context built by hand without a Market
    // has none, so the Market id may be missing.
    ActiveTaxZone: (ctx: RequestContext, orderId?: ID) =>
        `ActiveTaxZone:${ctx.store?.id ?? ''}:${ctx.market?.id ?? ''}:${orderId ?? ''}`,
    CollectionVariantCounts: 'CollectionService.getProductVariantCounts',
    CollectionVariantCountLoader: 'CollectionEntityResolver.productVariantCountLoader',
    CollectionReadableLoader: 'CollectionEntityResolver.readableLoader',
    CollectionBreadcrumbs: 'CollectionService.getBreadcrumbsForMany',
    CollectionStoreListingStatusLoader: 'CollectionAdminEntityResolver.storeListingStatusLoader',
    ProductStoreListingStatusLoader: 'ProductAdminEntityResolver.storeListingStatusLoader',
    ProductStoreIdsLoader: 'ProductAdminEntityResolver.storeIdsLoader',
    ProductVariantStoreIdsLoader: 'ProductVariantAdminEntityResolver.storeIdsLoader',
    ProductVariantStoreListingStatusLoader: 'ProductVariantAdminEntityResolver.storeListingStatusLoader',
    ProductVariantBasePriceSummariesLoader: 'BasePriceSummaryService.summariesLoader',
    VariantPricedInStoreLoader: (storeId: ID) => `StoreEnabledChecker.pricedLoader:${storeId}`,
    CatalogGates: 'StoreEnabledChecker.catalogGates',
    CatalogGateReasonLoader: 'StoreEnabledChecker.catalogGateReasonLoader',
    ListedWithoutRowLoader: (entityName: string, storeId: ID) =>
        `StoreEnabledChecker.listedWithoutRowLoader:${entityName}:${storeId}`,
    /** `promotionIds`: the ids of the Promotions that were checked, which include the Sellers' of an Order */
    ExhaustedPromotions: (storeId: ID, customerId: ID | undefined, promotionIds: ID[]) =>
        `ExhaustedPromotions:${storeId}:${customerId ?? 'guest'}:${promotionIds
            .map(String)
            .sort((a, b) => a.localeCompare(b))
            .join(',')}`,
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
