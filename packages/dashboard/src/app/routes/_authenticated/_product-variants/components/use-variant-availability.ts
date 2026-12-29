import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { getScopeHeaders, getScopeKey } from '@/vdb/utils/scope.js';
import type { StoreListingStatus } from '@/vdb/utils/store-listings.js';
import { hashKey, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

import { buyerPriceResultFragment } from '../../../../common/prices/market-price/market-price.graphql.js';
import { VARIANT_STORES_PAGE_SIZE } from '../../../../common/prices/use-variant-price-lists.js';

import {
    availabilityRows,
    limitPreview,
    previewSelections,
    storesToCheck,
    type AvailabilityRow,
    type AvailabilityStore,
    type PreviewBuyer,
    type PreviewResult,
} from './variant-availability-model.js';

// The listing of the variant in each Store: no Markets or sales channels yet. Those load with
// the check of a Store.
export const variantAvailabilityStoresDocument = graphql(`
    query VariantAvailabilityStores($id: ID!, $stores: Int!) {
        productVariantStoreListings(productVariantId: $id, options: { take: $stores }) {
            totalItems
            items {
                status
                store {
                    id
                    code
                }
            }
        }
    }
`);

// 50 Markets and sales channels of a Store. The card says when a page is short.
export const variantAvailabilityStoreDocument = graphql(`
    query VariantAvailabilityStore($id: ID!) {
        store(id: $id) {
            id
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
`);

export const variantAvailabilityPreviewDocument = graphql(
    `
        query VariantAvailabilityPreview($input: BuyerPricePreviewInput!) {
            previewBuyerPrices(input: $input) {
                marketId
                salesChannelId
                current {
                    ...BuyerPriceResult
                }
            }
        }
    `,
    [buyerPriceResultFragment],
);

// What previewBuyerPrices checks before it answers. Without one of them it rejects the request.
const PREVIEW_PERMISSIONS = [
    ['ReadStore'],
    ['ReadProduct', 'ReadCatalog'],
    ['ReadCatalog', 'ReadPriceList'],
    ['ReadMarket', 'ReadSettings'],
    ['ReadSalesChannel', 'ReadSettings'],
];

export function variantAvailabilityQueryKey(productVariantId: string | undefined) {
    // Starts like the query of the Store listings, so listing, pausing or unlisting refreshes it.
    return ['productVariantStoreListings', productVariantId, 'availability'];
}

export interface StoreAvailability {
    id: string;
    code: string;
    status: StoreListingStatus;
    /** Loaded with the check. */
    store?: AvailabilityStore;
    rows: AvailabilityRow[];
    /** False until the merchant opens a Store beyond the first ones. */
    checked: boolean;
    check: () => void;
    isLoading: boolean;
    /** The server refused the check for this Store: the role cannot read one of its parts. */
    forbidden: boolean;
    error: unknown;
    refetch: () => void;
}

/**
 * Checks the Stores of the variant again when `revision` changes: when the page saved something the
 * answers depend on, such as prices, stock or the variant. The page calls it once, for all parts of
 * the page that show the answers.
 */
export function useAvailabilityRechecks(productVariantId: string | undefined, revision: unknown) {
    // A save checks every Store again, and the answers stay on screen until the new ones arrive.
    // A check that is still running starts over, since it may have read the variant before the
    // save. That costs a second request, which is better than a wrong answer. The check is
    // cancelled first, because a refetch joins a running first check instead of restarting it.
    const queryClient = useQueryClient();
    const revisionHash = hashKey([revision]);
    const checkedRevision = useRef(revisionHash);
    useEffect(() => {
        if (checkedRevision.current === revisionHash) {
            return;
        }
        checkedRevision.current = revisionHash;
        const checksKey = [...variantAvailabilityQueryKey(productVariantId), 'check'];
        void queryClient
            .cancelQueries({ queryKey: checksKey })
            .then(() => queryClient.invalidateQueries({ queryKey: checksKey }));
    }, [queryClient, revisionHash, productVariantId]);
}

/**
 * Whether the variant can be bought, by a guest unless `buyer` names a customer, in each Market and
 * sales channel of the Stores that have it. The answers are the server's previewBuyerPrices, one
 * check per Store, so a Store the role cannot check does not hide the others. A Store scope checks
 * only its own Store. In the global scope the first Stores are checked at once, and the others when
 * the merchant opens them. The Stores of `firstStoreIds` come before the others. It is null while
 * the page does not know them yet: no Store is checked until then, because it could be another one.
 *
 * Every part of the page that asks about the same buyer shares the answers.
 */
export function useVariantAvailability(
    productVariantId: string | undefined,
    buyer: PreviewBuyer = {},
    firstStoreIds: readonly string[] | null = [],
) {
    const { user, scopes } = useAuth();
    const { scope, isLoading: scopeLoading } = useScope();
    const { hasPermissions, permissionsLoaded } = usePermissions();
    const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
    // A Seller context cannot preview the shop's own offer.
    const sellerScope = scope?.kind === 'SELLER';
    const allowed = PREVIEW_PERMISSIONS.every(names => hasPermissions(names));
    const headers = scope?.kind === 'GLOBAL' ? WITHOUT_SCOPE_HEADERS : getScopeHeaders(scope, uiConfig.api);
    const identity = [user?.id, scopes, getScopeKey(scope)];
    const enabled =
        !!productVariantId && !scopeLoading && permissionsLoaded && !!scope && allowed && !sellerScope;
    const listings = useQuery({
        queryKey: [...variantAvailabilityQueryKey(productVariantId), ...identity],
        queryFn: async () =>
            (
                await api.query(
                    variantAvailabilityStoresDocument,
                    { id: productVariantId!, stores: VARIANT_STORES_PAGE_SIZE },
                    headers,
                )
            ).productVariantStoreListings,
        enabled,
        // The app keeps the previous data of a query by default. The Stores of another variant
        // are not a placeholder for these.
        placeholderData: undefined,
    });
    const loaded = (listings.data?.items ?? []).map(({ status, store }) => ({
        id: store.id,
        code: store.code,
        status,
    }));
    const items = [
        ...[...new Set(firstStoreIds)].flatMap(id => loaded.find(item => item.id === id) ?? []),
        ...loaded.filter(item => !firstStoreIds?.includes(item.id)),
    ];
    const toCheck = firstStoreIds ? storesToCheck(items, opened) : new Set<string>();
    const listed = items.filter(item => item.status !== 'NOT_LISTED');
    const checks = useQueries({
        queries: listed.map(item => ({
            // The listing status is part of the key, so pausing or resuming the variant checks
            // the Store again.
            queryKey: [
                ...variantAvailabilityQueryKey(productVariantId),
                'check',
                item.id,
                item.status,
                buyer.customerId ?? null,
                buyer.quantity ?? 1,
                ...identity,
            ],
            queryFn: async () => {
                const { store } = await api.query(variantAvailabilityStoreDocument, { id: item.id }, headers);
                // The server returns no Store the role holds no permission in.
                if (!store) {
                    return null;
                }
                const availabilityStore = limitPreview({ ...item, ...store });
                const results: PreviewResult[] = [];
                // One group at a time: each is a separate request, and the first refusal ends the
                // check of the Store without asking again under another identity.
                for (const selections of previewSelections(productVariantId!, availabilityStore, buyer)) {
                    const { previewBuyerPrices } = await api.query(
                        variantAvailabilityPreviewDocument,
                        { input: { selections } },
                        headers,
                    );
                    results.push(...(previewBuyerPrices as PreviewResult[]));
                }
                return { store: availabilityStore, rows: availabilityRows(availabilityStore, results) };
            },
            enabled: enabled && toCheck.has(item.id),
            // As above: never show the answers of another variant or identity in their place.
            placeholderData: undefined,
            retry: false,
        })),
    });
    /** Why the check cannot run: a Seller context, or a permission the role lacks. */
    function unavailableReason() {
        if (!permissionsLoaded || scopeLoading) {
            return undefined;
        }
        if (sellerScope) {
            return 'seller' as const;
        }
        if (!allowed) {
            return 'permissions' as const;
        }
        return undefined;
    }
    const stores: StoreAvailability[] = listed.map((item, index) => {
        const check = checks[index];
        // A failed check shows no answers, not the ones from before it failed.
        const data = check?.error ? undefined : check?.data;
        return {
            ...item,
            store: data?.store,
            rows: data?.rows ?? [],
            checked: toCheck.has(item.id),
            check: () => setOpened(previous => new Set(previous).add(item.id)),
            isLoading: toCheck.has(item.id) && !!check?.isLoading,
            forbidden: isForbiddenError(check?.error) || data === null,
            error: check?.error,
            refetch: () => void check?.refetch(),
        };
    });
    return {
        unavailable: unavailableReason(),
        isLoading: !permissionsLoaded || scopeLoading || listings.isLoading || !firstStoreIds,
        error: listings.error,
        refetch: () => void listings.refetch(),
        totalStores: listings.data?.totalItems ?? 0,
        shownStores: items.length,
        stores,
        /** The Stores that do not have the variant. */
        notListed: items.filter(item => item.status === 'NOT_LISTED'),
    };
}
