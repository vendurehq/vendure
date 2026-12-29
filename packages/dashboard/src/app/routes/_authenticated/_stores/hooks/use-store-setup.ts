import { api } from '@/vdb/graphql/api.js';
import type { ResultOf } from '@/vdb/graphql/graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { getPermissionsInStore } from '@/vdb/utils/scope-permissions.js';
import { useQuery } from '@tanstack/react-query';

import { storeSetupDocument } from '../stores.graphql.js';

export type OnlyMarket = NonNullable<
    ResultOf<typeof storeSetupDocument>['store']
>['markets']['items'][number];

export interface StoreSetup {
    /**
     * True for the only Store of the shop while it has one Market and one Sales Channel, which a line
     * of text describes better than two tables. Also true while they load, because most shops with
     * one Store have one of each.
     */
    isSimple: boolean;
    /** The Market of a simple Store. Undefined while it loads. */
    market: OnlyMarket | undefined;
}

/**
 * Tells how much of a Store there is to set up. A shop with several Stores sends no request.
 */
export function useStoreSetup(storeId: string | undefined): StoreSetup {
    const { scopes } = useAuth();
    const { coverage } = useScope();
    const storeCount = useStoreCount();
    // Only an administrator of all Stores sees how many there are. With role assignments in one Store,
    // the count is 1 in every shop.
    const isOnlyStore = coverage.global && storeCount === 1;
    const permissions = getPermissionsInStore(scopes, storeId);
    // The server refuses the Sales Channels without one of these, and any reader of the Store reads
    // its Markets. Someone who can't see the Sales Channels gets the line for one Market.
    const canReadSalesChannels = permissions.has('ReadSettings') || permissions.has('ReadSalesChannel');
    const { data, isError, isFetchedAfterMount } = useQuery({
        queryKey: ['store-setup', storeId, canReadSalesChannels],
        // Without the headers of a scope, because the shop has no other Store
        queryFn: () => api.query(storeSetupDocument, { id: storeId ?? '', canReadSalesChannels }),
        enabled: !!storeId && isOnlyStore,
        retry: false,
        // Markets and Sales Channels are added on pages of their own. An answer from before that would
        // show the line for a moment, and then the tables.
        refetchOnMount: 'always',
    });
    const store = isFetchedAfterMount ? data?.store : undefined;
    // `null` is the answer for a Store that the administrator can't read
    if (!isOnlyStore || isError || store === null) {
        return { isSimple: false, market: undefined };
    }
    const isSimple =
        !store || (store.markets.totalItems === 1 && (store.salesChannels?.totalItems ?? 1) === 1);
    return { isSimple, market: isSimple ? store?.markets.items[0] : undefined };
}
