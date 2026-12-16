import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { graphql, type ResultOf } from '@/vdb/graphql/graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { getScopeHeaders, getScopeKey } from '@/vdb/utils/scope.js';
import { useQueries, useQuery } from '@tanstack/react-query';
import { uiConfig } from 'virtual:vendure-ui-config';

import {
    availabilityRows,
    previewSelections,
    type AvailabilityRow,
    type AvailabilityStore,
    type PreviewResult,
} from './variant-availability-model.js';

// 20 Stores, and 50 Markets and sales channels in each. The card says when a page is short.
export const variantAvailabilityStoresDocument = graphql(`
    query VariantAvailabilityStores($id: ID!) {
        productVariantStoreListings(productVariantId: $id, options: { take: 20 }) {
            totalItems
            items {
                status
                store {
                    id
                    code
                    markets(options: { take: 50, sort: { code: ASC } }) {
                        totalItems
                        items {
                            id
                            code
                            currencyCode
                        }
                    }
                    salesChannels(options: { take: 50, sort: { code: ASC } }) {
                        totalItems
                        items {
                            id
                            code
                            isDefault
                            allowedMarkets {
                                id
                                code
                            }
                        }
                    }
                }
            }
        }
    }
`);

export const variantAvailabilityPreviewDocument = graphql(`
    query VariantAvailabilityPreview($input: BuyerPricePreviewInput!) {
        previewBuyerPrices(input: $input) {
            marketId
            salesChannelId
            current {
                status
                isPurchasable
                reason
            }
        }
    }
`);

type StoresResult = ResultOf<typeof variantAvailabilityStoresDocument>['productVariantStoreListings'];

// What previewBuyerPrices checks before it answers. Without one of them it rejects the request.
const PREVIEW_PERMISSIONS = [
    ['ReadStore'],
    ['ReadProduct', 'ReadCatalog'],
    ['ReadCatalog', 'ReadPriceList'],
    ['ReadMarket', 'ReadSettings'],
    ['ReadSalesChannel', 'ReadSettings'],
];

export function variantAvailabilityQueryKey(productVariantId: string | undefined) {
    // Starts like the Stores card's queries, so listing, pausing or unlisting there refreshes it.
    return ['productVariantStoreListings', productVariantId, 'availability'];
}

export interface StoreAvailability {
    store: AvailabilityStore;
    rows: AvailabilityRow[];
    isLoading: boolean;
    /** The server refused the check for this Store: the role cannot read one of its parts. */
    forbidden: boolean;
    error: unknown;
    refetch: () => void;
}

/**
 * Whether the variant can be bought, for a guest, in each Market and sales channel of every Store
 * the administrator reads. The answers are the server's previewBuyerPrices, one request per Store,
 * so a Store the role cannot check does not hide the others.
 *
 * `revision` changes when something the answers depend on is saved on the page (prices, stock,
 * the variant), so the preview runs again.
 */
export function useVariantAvailability(productVariantId: string | undefined, revision: unknown) {
    const { user, scopes } = useAuth();
    const { scope, isLoading: scopeLoading } = useScope();
    const { hasPermissions, hasGlobalPermissions, permissionsLoaded } = usePermissions();
    const global = PREVIEW_PERMISSIONS.every(names => hasGlobalPermissions(names));
    const readScope = global ? { kind: 'GLOBAL' as const } : scope;
    // A Seller context cannot preview the shop's own offer.
    const sellerScope = !global && readScope?.kind === 'SELLER';
    const allowed = global || PREVIEW_PERMISSIONS.every(names => hasPermissions(names));
    const headers =
        readScope?.kind === 'GLOBAL' ? WITHOUT_SCOPE_HEADERS : getScopeHeaders(readScope, uiConfig.api);
    const identity = [user?.id, scopes, getScopeKey(readScope)];
    const enabled =
        !!productVariantId && !scopeLoading && permissionsLoaded && !!readScope && allowed && !sellerScope;
    const stores = useQuery({
        queryKey: [...variantAvailabilityQueryKey(productVariantId), ...identity],
        queryFn: async () =>
            (await api.query(variantAvailabilityStoresDocument, { id: productVariantId! }, headers))
                .productVariantStoreListings,
        enabled,
        placeholderData: undefined,
    });
    const items = stores.data?.items.map(toStore) ?? [];
    const previews = useQueries({
        queries: items.map(store => ({
            queryKey: [
                ...variantAvailabilityQueryKey(productVariantId),
                'preview',
                store.id,
                ...identity,
                stores.dataUpdatedAt,
                revision,
            ],
            queryFn: async () => {
                const results: PreviewResult[] = [];
                // One group at a time: each is a separate request, and the first refusal ends the
                // check of the Store without asking again under another identity.
                for (const selections of previewSelections(productVariantId!, store)) {
                    const { previewBuyerPrices } = await api.query(
                        variantAvailabilityPreviewDocument,
                        { input: { selections } },
                        headers,
                    );
                    results.push(...(previewBuyerPrices as PreviewResult[]));
                }
                return results;
            },
            enabled: enabled && !!stores.data,
            placeholderData: undefined,
            retry: false,
        })),
    });
    const storeAvailability: StoreAvailability[] = items.map((store, index) => {
        const preview = previews[index];
        return {
            store,
            // A failed check shows no answers, not the ones from before it failed.
            rows: preview?.data && !preview.error ? availabilityRows(store, preview.data) : [],
            isLoading: !!preview?.isLoading,
            forbidden: isForbiddenError(preview?.error),
            error: preview?.error,
            refetch: () => void preview?.refetch(),
        };
    });
    return {
        /** The role lacks a permission the check needs, or works as a Seller. */
        unavailable: permissionsLoaded && !scopeLoading && (!allowed || sellerScope),
        isLoading: !permissionsLoaded || scopeLoading || stores.isLoading,
        error: stores.error,
        refetch: () => void stores.refetch(),
        totalStores: stores.data?.totalItems ?? 0,
        stores: storeAvailability,
    };
}

function toStore(item: StoresResult['items'][number]): AvailabilityStore {
    return {
        id: item.store.id,
        code: item.store.code,
        status: item.status,
        markets: item.store.markets,
        salesChannels: item.store.salesChannels,
    };
}
