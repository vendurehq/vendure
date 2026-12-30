import { loadLocalScope } from '@/vdb/components/shared/local-scope-provider.js';
import { api } from '@/vdb/graphql/api.js';
import { getScopeCoverage } from '@/vdb/utils/scope.js';
import type { ParsedLocation } from '@tanstack/react-router';

import { getLocationStoreScope, getLocationStoreSearch } from '../../../../common/store-search.js';
import { productIdNameDocument } from '../../_products/product-option-groups.graphql.js';

/**
 * Loads what the location of an option group page or an option page names, for the route loader:
 *
 * - `scopeRequest`: the scope of the `store` search param. It is the scope of the page's
 *   `StoreSearchScope`, so the page reads the queries of the loader.
 * - `storeSearch`: the search of a breadcrumb which stays in that Store.
 * - `product`: the product which links to the page, from the `from` and `productId` search params.
 */
export async function loadOptionPageLocation(context: any, location: ParsedLocation, pageId: string) {
    const scopeRequest = await loadLocalScope(
        context.queryClient,
        getLocationStoreScope(location),
        getScopeCoverage(context.auth?.scopes),
        !!context.auth?.isAuthenticated,
    );
    const storeSearch = getLocationStoreSearch(location);
    const { from, productId } = location.search as Record<string, string>;
    if (from !== 'product' || !productId) {
        return { scopeRequest, storeSearch, product: undefined };
    }
    const { product } = await context.queryClient.fetchQuery({
        queryKey: [pageId, 'productIdName', productId, scopeRequest?.queryKey],
        queryFn: () => api.query(productIdNameDocument, { id: productId }, scopeRequest?.requestHeaders),
    });
    return {
        scopeRequest,
        storeSearch,
        product: product && {
            name: product.name as string,
            link: { path: `/products/${productId}`, search: storeSearch },
        },
    };
}
