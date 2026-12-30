import { Money } from '@/vdb/components/data-display/money.js';
import { FacetValueFacetedFilter } from '@/vdb/components/data-table/data-table-facet-value-faceted-filter.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { PurchasableStatus } from '@/vdb/components/shared/purchasable-status.js';
import { StockLevelLabel } from '@/vdb/components/shared/stock-level-label.js';
import { Alert, AlertDescription, AlertTitle } from '@/vdb/components/ui/alert.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { isWithoutListStore, isWithoutStore } from '@/vdb/utils/scope.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';
import { useDebounce } from '@uidotdev/usehooks';
import { AlertCircle } from 'lucide-react';
import { useState } from 'react';

import { hiddenFilterColumn } from '../../../common/list-filter.js';
import { useCatalogOwnerColumn } from '../../../common/owner/use-catalog-owner-column.js';
import { useBasePricesColumn } from '../../../common/prices/use-base-prices-column.js';
import { StoreSearchFilterScope } from '../../../common/store-filter/store-filter-scope.js';
import { useStoreFilter } from '../../../common/store-filter/use-store-filter.js';
import { useStoresColumn } from '../../../common/store-filter/use-stores-column.js';
import { useLocalStoreSearch } from '../../../common/store-search-scope.js';
import { validateStoreListSearch } from '../../../common/store-search.js';
import {
    AssignFacetValuesToProductVariantsBulkAction,
    DeleteProductVariantsBulkAction,
    EditProductVariantPricesBulkAction,
    ListProductVariantsInStoreBulkAction,
    PauseProductVariantsInStoreBulkAction,
    ResumeProductVariantsInStoreBulkAction,
    UnlistProductVariantsFromStoreBulkAction,
} from '../../../common/variants/product-variant-bulk-actions.js';

import { usePurchasableVariantFilter } from './hooks/use-purchasable-variant-filter.js';
import { productVariantListDocument } from './product-variants.graphql.js';

export const Route = createFileRoute('/_authenticated/_product-variants/product-variants')({
    component: ProductVariantListPage,
    // The Store which sells the variants listed, `all` for every Store, or the Dashboard's scope without one
    validateSearch: validateStoreListSearch,
    loader: () => ({ breadcrumb: () => <Trans>Product Variants</Trans> }),
});

// A variant is owned by its Product
const variantOwnerColumn = {
    getOwner: (variant: { product?: { owner?: RoleScope | null } }) => variant.product?.owner,
    dependencies: ['product'],
};

const disabledColumn = { meta: { disabled: true } };

interface VariantProductCellProps {
    row: { original: { product?: { id: string; name: string } } };
}

/** The link to the product of a variant. It opens in the Store of the list's Store filter. */
function VariantProductCell({ row }: Readonly<VariantProductCellProps>) {
    const storeSearch = useLocalStoreSearch();
    const { product } = row.original;
    // The rows have no product until the list has loaded with this column
    return product ? (
        <DetailPageButton href={`/products/${product.id}`} label={product.name} search={storeSearch} />
    ) : null;
}

/**
 * The variant list works in the Store of its `store` search param, which its Store filter sets. It
 * then shows the price, the stock and the purchasable status in that Store. Without a Store it shows
 * the base prices, the stock at all locations and the Stores of each variant.
 */
function ProductVariantListPage() {
    return (
        <StoreSearchFilterScope>
            <ProductVariantList />
        </StoreSearchFilterScope>
    );
}

function ProductVariantList() {
    const { formatCurrencyName } = useLocalFormat();
    const { t } = useLingui();
    const [searchTerm, setSearchTerm] = useState('');
    const debouncedSearchTerm = useDebounce(searchTerm, 500);
    const owner = useCatalogOwnerColumn(variantOwnerColumn);
    const storeFilter = useStoreFilter();
    const stores = useStoresColumn();
    const purchasableFilter = usePurchasableVariantFilter('product-variant-list', debouncedSearchTerm);
    const { scope, store } = useScope();
    // The price which a buyer pays exists per Store (global or Seller without a Store has none)
    const hasNoStore = isWithoutListStore({ scope, store });
    // So does the purchasable status. With a single Store, All Stores has the status of that Store.
    const hasPurchasableStatus = !isWithoutStore({ scope, store });
    const basePrices = useBasePricesColumn({ isShown: hasNoStore });
    // A variant or product of the filter's Store opens in that Store, which can read it
    const storeSearch = useLocalStoreSearch();

    const filterBanner = purchasableFilter.error ? (
        <Alert variant="destructive" data-testid="purchasable-filter-error">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>
                <Trans>Could not filter by purchasable status</Trans>
            </AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>
                    {purchasableFilter.isNoSearchPlugin ? (
                        <Trans>
                            Filtering by purchasable status requires a search plugin to be configured on the
                            server.
                        </Trans>
                    ) : (
                        <Trans>
                            The search index could not be queried. Retry or clear the purchasable filter.
                        </Trans>
                    )}
                </span>
                <div className="flex items-center gap-2">
                    {!purchasableFilter.isNoSearchPlugin && (
                        <Button variant="outline" size="sm" onClick={purchasableFilter.retrySearch}>
                            <Trans>Retry</Trans>
                        </Button>
                    )}
                    <Button variant="outline" size="sm" onClick={purchasableFilter.clearFilter}>
                        <Trans>Clear filter</Trans>
                    </Button>
                </div>
            </AlertDescription>
        </Alert>
    ) : purchasableFilter.isTruncated ? (
        <Alert data-testid="purchasable-filter-truncated">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>
                <Trans>Showing the first {purchasableFilter.cap} matching variants</Trans>
            </AlertTitle>
            <AlertDescription>
                <Trans>
                    {purchasableFilter.totalMatching} variants match this purchasable filter. Use the search
                    box to narrow the results.
                </Trans>
            </AlertDescription>
        </Alert>
    ) : undefined;

    return (
        <ListPage
            pageId="product-variant-list"
            title={<Trans>Product Variants</Trans>}
            listQuery={productVariantListDocument}
            queryEnabled={purchasableFilter.queryEnabled}
            isLoading={purchasableFilter.isLoading}
            debouncedSearchTerm={debouncedSearchTerm}
            onSearchInputChange={setSearchTerm}
            onRefresh={purchasableFilter.invalidate}
            banner={filterBanner}
            defaultVisibility={{
                featuredAsset: true,
                name: true,
                sku: true,
                enabled: true,
                stockLevels: true,
                ...(hasNoStore ? {} : { priceWithTax: true }),
                ...(hasPurchasableStatus ? { purchasable: true } : {}),
                ...basePrices.defaultVisibility,
                ...stores.defaultVisibility,
            }}
            bulkActions={[
                [
                    { component: ListProductVariantsInStoreBulkAction, order: 100 },
                    { component: PauseProductVariantsInStoreBulkAction, order: 110 },
                    { component: ResumeProductVariantsInStoreBulkAction, order: 120 },
                    { component: UnlistProductVariantsFromStoreBulkAction, order: 130 },
                    { component: EditProductVariantPricesBulkAction, order: 200 },
                    { component: AssignFacetValuesToProductVariantsBulkAction, order: 300 },
                ],
                [{ component: DeleteProductVariantsBulkAction }],
            ]}
            customizeColumns={{
                ...owner.customizeColumns,
                ...basePrices.customizeColumns,
                ...stores.customizeColumns,
                name: {
                    // Truncation can hide the size or other distinguishing option at the end of the name.
                    cell: ({ row: { original } }) => (
                        <DetailPageButton
                            id={original.id}
                            label={original.name}
                            search={storeSearch}
                            className="inline-block text-balance wrap-anywhere whitespace-normal"
                        />
                    ),
                },
                product: {
                    header: t`Product`,
                    meta: { width: '10rem' },
                    enableSorting: false,
                    cell: VariantProductCell,
                },
                currencyCode: hasNoStore
                    ? disabledColumn
                    : {
                          // A variant has no currency in a context without a Market, so nothing is shown
                          cell: ({ row: { original } }) =>
                              original.currencyCode
                                  ? formatCurrencyName(original.currencyCode, 'full')
                                  : null,
                      },
                price: hasNoStore
                    ? disabledColumn
                    : {
                          meta: { dependencies: ['currencyCode'] },
                          cell: ({ row: { original } }) =>
                              original.currencyCode ? (
                                  <Money value={original.price} currency={original.currencyCode} />
                              ) : null,
                      },
                priceWithTax: hasNoStore
                    ? disabledColumn
                    : {
                          meta: { dependencies: ['currencyCode'] },
                          cell: ({ row: { original } }) =>
                              original.currencyCode ? (
                                  <Money value={original.priceWithTax} currency={original.currencyCode} />
                              ) : null,
                      },
                stockLevels: {
                    cell: ({ row: { original } }) => <StockLevelLabel stockLevels={original.stockLevels} />,
                },
                purchasable: hasPurchasableStatus
                    ? {
                          header: t`Purchasable`,
                          meta: { width: '9rem' },
                          cell: ({ row: { original } }) => (
                              <PurchasableStatus status={original.purchasable} compact />
                          ),
                      }
                    : disabledColumn,
            }}
            additionalColumns={{
                ...storeFilter.additionalColumns,
                ...owner.additionalColumns,
                ...purchasableFilter.additionalColumns,
                facetValueId: hiddenFilterColumn,
            }}
            transformVariables={variables =>
                purchasableFilter.transformVariables(
                    owner.transformVariables(storeFilter.transformVariables(variables)),
                )
            }
            transformQueryKey={purchasableFilter.transformQueryKey}
            facetedFilters={{
                ...storeFilter.facetedFilters,
                ...owner.facetedFilters,
                ...purchasableFilter.facetedFilters,
                facetValueId: {
                    title: t`Facet values`,
                    component: FacetValueFacetedFilter,
                },
            }}
            searchPlaceholder={t`Search product variants...`}
            onSearchTermChange={term =>
                term
                    ? {
                          _or: [{ name: { contains: term } }, { sku: { contains: term } }],
                      }
                    : {}
            }
            route={Route}
        />
    );
}
