import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { graphql, ResultOf, VariablesOf } from '@/vdb/graphql/graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useEditableBaseData } from '@/vdb/hooks/use-editable-base-data.js';
import { usePermissionScopesByName } from '@/vdb/hooks/use-permission-scopes-by-name.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { DashboardScope, useScope } from '@/vdb/hooks/use-scope.js';
import { hasAllowedPermissionInScope } from '@/vdb/utils/permissions-in-store.js';
import { getScopeHeaders, getScopeKey } from '@/vdb/utils/scope.js';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

import { createProductVariantsDocument } from '../products.graphql.js';

export type CreateProductVariantInput = VariablesOf<typeof createProductVariantsDocument>['input'][number];

const variantOwnerDocument = graphql(`
    query VariantOwner($productId: ID!) {
        product(id: $productId) {
            id
            owner {
                kind
                storeId
                sellerId
            }
        }
        activeScope {
            isGlobal
            store {
                id
            }
        }
    }
`);

const variantMarketCurrenciesDocument = graphql(`
    query VariantMarketCurrencies {
        marketCurrencyCodes
    }
`);

const variantSellerCurrenciesDocument = graphql(`
    query VariantSellerCurrencies($options: PriceListListOptions!) {
        priceLists(options: $options) {
            totalItems
            items {
                id
                currencyCode
                owner {
                    kind
                    sellerId
                }
            }
        }
    }
`);

const variantStockLocationsDocument = graphql(`
    query VariantStockLocations($options: StockLocationListOptions!) {
        stockLocations(options: $options) {
            totalItems
            items {
                id
                name
            }
        }
    }
`);

type PriceCurrencyCode = NonNullable<
    NonNullable<CreateProductVariantInput['prices']>[number]
>['currencyCode'];
export type VariantPricing = ReturnType<typeof useVariantPricing>;

function requestHeaders(target: DashboardScope) {
    return target.kind === 'GLOBAL' ? WITHOUT_SCOPE_HEADERS : getScopeHeaders(target, uiConfig.api);
}

async function loadCurrencies(target: DashboardScope, signal: AbortSignal) {
    // Store base lists can outlive the last Market using their currency. Only Sellers
    // choose their base currencies independently of the current Markets.
    const headers = requestHeaders(target);
    if (target.kind !== 'SELLER') {
        const { marketCurrencyCodes } = await api.query(variantMarketCurrenciesDocument, {}, headers);
        return marketCurrencyCodes;
    }
    const currencies = new Set<PriceCurrencyCode>();
    let skip = 0;
    for (;;) {
        signal.throwIfAborted();
        const { priceLists } = await api.query(
            variantSellerCurrenciesDocument,
            { options: { skip, take: 100, sort: { id: 'ASC' }, filter: { isBase: { eq: true } } } },
            headers,
        );
        for (const { owner, currencyCode } of priceLists.items) {
            if (owner?.kind === 'SELLER' && owner.sellerId === target.sellerId) {
                currencies.add(currencyCode);
            }
        }
        skip += priceLists.items.length;
        if (skip >= priceLists.totalItems) return [...currencies].sort((a, b) => a.localeCompare(b));
        if (!priceLists.items.length) throw new Error('Incomplete price list page');
    }
}

/**
 * The number of the target's own stock locations, and the first one. Stock goes to a single
 * location by its ID. With several, the server puts it in the default location of the Store or
 * Seller. Without one, no stock is written.
 */
async function loadStockLocations(target: DashboardScope, storeId: string | undefined) {
    const filter = target.sellerId
        ? { ownerSellerId: { eq: target.sellerId } }
        : { ownerStoreId: { eq: storeId } };
    const { stockLocations } = await api.query(
        variantStockLocationsDocument,
        { options: { filter, take: 1 } },
        requestHeaders(target),
    );
    return { count: stockLocations.totalItems, first: stockLocations.items[0] };
}

const freshOptions = {
    // The Dashboard defaults to keepPreviousData. A new product or target must not show the
    // previous one's currencies or stock location. An explicit undefined overrides that default.
    placeholderData: undefined,
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
} as const;

type VariantOwner = NonNullable<ResultOf<typeof variantOwnerDocument>['product']>['owner'];
type CurrencyPick = { identity: string; targetKey: string; code: string };
type TrackedQuery = { isPending: boolean; isFetching: boolean; isError: boolean; refetch: () => unknown };

/**
 * The scope that receives the prices and stock. A Store's or Seller's product always uses its
 * owner. A global product uses the Store chosen in the form, or else the sidebar scope.
 */
function resolveTarget(
    scope: DashboardScope | undefined,
    owner: VariantOwner | undefined,
    chosenStore: { storeId?: string } | undefined,
): DashboardScope {
    if (owner?.kind === 'SELLER') return { kind: 'SELLER', sellerId: owner.sellerId ?? undefined };
    if (owner?.kind === 'STORE') {
        // The sidebar's own Store keeps its Market.
        const sidebarStore = scope?.kind === 'STORE' && scope.storeId === owner.storeId;
        return sidebarStore ? scope : { kind: 'STORE', storeId: owner.storeId ?? undefined };
    }
    if (chosenStore) return { kind: 'STORE', storeId: chosenStore.storeId };
    return scope ?? { kind: 'GLOBAL' };
}

// The form's write scope can differ from the sidebar, including for a fixed owner.
function getTargetAccess(
    target: DashboardScope,
    scopes: Parameters<typeof hasAllowedPermissionInScope>[0],
    permissionScopes: Parameters<typeof hasAllowedPermissionInScope>[3],
) {
    const permitted = (permissions: string[]) =>
        hasAllowedPermissionInScope(scopes, target, permissions, permissionScopes);
    return {
        canWrite: permitted(['UpdateCatalog', 'UpdateProduct']),
        canReadCurrencies: target.kind !== 'SELLER' || permitted(['ReadCatalog', 'ReadPriceList']),
        canSetStock: permitted(['ReadCatalog', 'ReadStockLocation']) && permitted(['UpdateStockLocation']),
    };
}

/** A Store or Seller target needs its ID before it can be priced. */
function isCompleteTarget(target: DashboardScope) {
    if (target.kind === 'STORE') return !!target.storeId;
    if (target.kind === 'SELLER') return !!target.sellerId;
    return true;
}

/**
 * The currency picked for this product and target. Until one is picked: the only currency
 * offered, or else the `preferred` one when it is offered.
 */
function pickCurrency<T extends string>(
    codes: readonly T[],
    picked: CurrencyPick | undefined,
    identity: string,
    targetKey: string,
    preferred: string | undefined,
) {
    const current = picked?.identity === identity && picked.targetKey === targetKey;
    if (current) return codes.find(code => code === picked.code);
    if (codes.length === 1) return codes[0];
    return codes.find(code => code === preferred);
}

/** The sidebar Market's currency, when the prices go to the Store that the sidebar shows. */
function getSidebarCurrency(
    scope: DashboardScope | undefined,
    target: DashboardScope,
    sidebar: Pick<ReturnType<typeof useScope>, 'market' | 'store'>,
) {
    const sidebarStore =
        scope?.kind === 'STORE' && target.kind === 'STORE' && scope.storeId === target.storeId;
    if (!sidebarStore) return undefined;
    return sidebar.market?.currencyCode ?? sidebar.store?.defaultMarket?.currencyCode;
}

function isLoading(queries: ReadonlyArray<readonly [enabled: boolean, query: TrackedQuery]>) {
    return queries.some(([enabled, query]) => enabled && (query.isPending || query.isFetching));
}

/** The first enabled query that failed, so that the form can offer to retry it. */
function firstFailed(queries: ReadonlyArray<readonly [enabled: boolean, query: TrackedQuery]>) {
    return queries.find(([enabled, query]) => enabled && query.isError)?.[1];
}

export function useVariantPricing(productId: string) {
    const { scope, market, store, isLoading: scopeLoading } = useScope();
    const { user, scopes } = useAuth();
    const permissionScopes = usePermissionScopesByName();
    const { hasPermissions, permissionsLoaded } = usePermissions();
    const canUpdate = hasPermissions(['UpdateCatalog', 'UpdateProduct']);
    const ready = !!scope && !scopeLoading && permissionsLoaded;
    const context = [user?.id, productId, getScopeKey(scope), canUpdate];
    const product = useQuery({
        ...freshOptions,
        queryKey: ['variantOwner', ...context],
        enabled: ready && canUpdate,
        queryFn: () => api.query(variantOwnerDocument, { productId }, scope && requestHeaders(scope)),
    });
    const owner = product.data?.product?.owner;
    const active = product.data?.activeScope;
    // The product can be missing or outside the sidebar scope. That is not a permission problem.
    const missingProduct = product.isSuccess && !product.data.product;
    const { isEditable } = useEditableBaseData(owner, ['CreateCatalog', 'CreateProduct']);
    const allowed = canUpdate && isEditable;
    const picksTarget = allowed && owner?.kind === 'GLOBAL' && active?.isGlobal && !active.store;
    const identity = JSON.stringify([...context, owner, active]);
    const [choice, setChoice] = useState<{ identity: string; storeId?: string }>();
    const storePrice = picksTarget && choice?.identity === identity;
    const target = resolveTarget(scope, owner, storePrice ? choice : undefined);
    const access = getTargetAccess(target, scopes, permissionScopes);
    const canWrite = allowed && access.canWrite;
    const { canReadCurrencies, canSetStock } = access;
    const needsStore = target.kind === 'STORE' && !target.storeId;
    const ownerSettled = !product.isFetching && !product.isError;
    const hasTarget =
        ready && canWrite && canReadCurrencies && ownerSettled && !!owner && isCompleteTarget(target);
    const targetKey = getScopeKey(target);
    const prices = useQuery({
        ...freshOptions,
        queryKey: ['variantPriceCurrencies', ...context, targetKey],
        enabled: hasTarget,
        queryFn: ({ signal }) => loadCurrencies(target, signal),
    });
    const currencyCodes = hasTarget && prices.isSuccess && !prices.isFetching ? prices.data : [];
    const [picked, setPicked] = useState<CurrencyPick>();
    const preferredCurrency = getSidebarCurrency(scope, target, { market, store });
    const currencyCode = pickCurrency(currencyCodes, picked, identity, targetKey, preferredCurrency);
    const storeId = target.kind === 'GLOBAL' ? active?.store?.id : target.storeId;
    const checkStock = hasTarget && canSetStock && !!(storeId || target.sellerId);
    const stock = useQuery({
        ...freshOptions,
        queryKey: ['variantStockLocations', ...context, targetKey, storeId],
        enabled: checkStock,
        queryFn: () => loadStockLocations(target, storeId),
    });
    const queries = [
        [canUpdate, product],
        [hasTarget, prices],
        [checkStock, stock],
    ] as const;
    const loading = !ready || isLoading(queries);
    const failed = firstFailed(queries);
    const settled = hasTarget && !loading && !failed;
    const locations = settled && checkStock && currencyCodes.length ? stock.data : undefined;
    const canCreate = settled && !!currencyCode;
    return {
        target,
        picksTarget,
        needsStore,
        setShared: () => setChoice(undefined),
        setStore: (storeId?: string) => setChoice({ identity, storeId }),
        currencyCodes,
        currencyCode: settled ? currencyCode : undefined,
        setCurrencyCode: (code: string) => setPicked({ identity, targetKey, code }),
        loading,
        retry: failed ? () => void failed.refetch() : undefined,
        missingProduct,
        denied: !canWrite || !canReadCurrencies,
        canCreate,
        stockLocation: locations?.count === 1 ? locations.first : undefined,
        sendsStock: !!locations?.count,
        createVariants: (variables: VariablesOf<typeof createProductVariantsDocument>) => {
            if (!canCreate) throw new Error('Variant pricing is not ready');
            return api.mutate(createProductVariantsDocument, variables, requestHeaders(target));
        },
    };
}
