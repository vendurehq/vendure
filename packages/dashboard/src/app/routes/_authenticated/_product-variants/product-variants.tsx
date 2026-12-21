import { Money } from '@/vdb/components/data-display/money.js';
import { FacetValueFacetedFilter } from '@/vdb/components/data-table/data-table-facet-value-faceted-filter.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { PickAStorePrompt } from '@/vdb/components/shared/pick-a-store-prompt.js';
import { PurchasableStatus } from '@/vdb/components/shared/purchasable-status.js';
import { StockLevelLabel } from '@/vdb/components/shared/stock-level-label.js';
import { Alert, AlertDescription, AlertTitle } from '@/vdb/components/ui/alert.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useOwnerColumn } from '@/vdb/hooks/use-owner-column.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { RoleScope } from '@/vdb/utils/role-grants.js';
import { isWithoutListStore } from '@/vdb/utils/scope.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';
import { useDebounce } from '@uidotdev/usehooks';
import { AlertCircle } from 'lucide-react';
import { useState } from 'react';

import { ScopeStorePicker } from '../../../common/scope-store-picker.js';
import { StoreSearchScope, useLocalStoreSearch } from '../../../common/store-search-scope.js';
import { validateStoreListSearch } from '../../../common/store-search.js';

import {
    AssignFacetValuesToProductVariantsBulkAction,
    DeleteProductVariantsBulkAction,
    EditProductVariantPricesBulkAction,
    ListProductVariantsInStoreBulkAction,
    PauseProductVariantsInStoreBulkAction,
    ResumeProductVariantsInStoreBulkAction,
    UnlistProductVariantsFromStoreBulkAction,
} from './components/product-variant-bulk-actions.js';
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

// Hoisted to module scope so re-renders (e.g. "Load more" in the dropdown) do not unmount the cell
const PickAStoreForPriceCell = () => <PickAStorePrompt />;
const PickAStoreForStockCell = () => <PickAStorePrompt message={<Trans>Pick a Store to see stock</Trans>} />;
const PickAStoreForPurchasableCell = () => (
    <PickAStorePrompt message={<Trans>Pick a Store to see purchasable status</Trans>} />
);
const disabledColumn = { meta: { disabled: true } };

/**
 * The variant list works in the Store of its `store` search param, which its "Sold in" picker and
 * its "Pick a Store" prompts set. Prices, stock and purchasable status then show for that Store.
 */
function ProductVariantListPage() {
    return (
        <StoreSearchScope>
            <ProductVariantList />
        </StoreSearchScope>
    );
}

function ProductVariantList() {
    const { formatCurrencyName } = useLocalFormat();
    const { t } = useLingui();
    const [searchTerm, setSearchTerm] = useState('');
    const debouncedSearchTerm = useDebounce(searchTerm, 500);
    const owner = useOwnerColumn(variantOwnerColumn);
    const purchasableFilter = usePurchasableVariantFilter('product-variant-list', debouncedSearchTerm);
    const { scope, store } = useScope();
    // Prices, stock and purchasable status exist per Store (global or Seller without a Store has none)
    const hasNoStore = isWithoutListStore({ scope, store });
    // A variant or product of the picked Store opens in that Store, which can read it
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
                product: true,
                sku: true,
                enabled: true,
                ...(hasNoStore
                    ? { pricePrompt: true, stockPrompt: true, purchasablePrompt: true }
                    : { priceWithTax: true, stockLevels: true, purchasable: true }),
                ...owner.defaultVisibility,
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
                    cell: ({ row: { original } }) => (
                        <DetailPageButton
                            href={`/products/${original.product.id}`}
                            label={original.product.name}
                            search={storeSearch}
                        />
                    ),
                },
                currencyCode: hasNoStore
                    ? disabledColumn
                    : {
                          // Null without a Market: there is no currency to name, as there is no price
                          cell: ({ row: { original } }) =>
                              original.currencyCode ? (
                                  formatCurrencyName(original.currencyCode, 'full')
                              ) : (
                                  <span className="text-muted-foreground">—</span>
                              ),
                      },
                price: hasNoStore
                    ? disabledColumn
                    : {
                          meta: { dependencies: ['currencyCode'] },
                          cell: ({ row: { original } }) => (
                              <Money value={original.price} currency={original.currencyCode ?? undefined} />
                          ),
                      },
                priceWithTax: hasNoStore
                    ? disabledColumn
                    : {
                          meta: { dependencies: ['currencyCode'] },
                          cell: ({ row: { original } }) => (
                              <Money
                                  value={original.priceWithTax}
                                  currency={original.currencyCode ?? undefined}
                              />
                          ),
                      },
                stockLevels: hasNoStore
                    ? disabledColumn
                    : {
                          cell: ({ row: { original } }) => (
                              <StockLevelLabel stockLevels={original.stockLevels} />
                          ),
                      },
                purchasable: hasNoStore
                    ? disabledColumn
                    : {
                          header: t`Purchasable`,
                          cell: ({ row: { original } }) => (
                              <PurchasableStatus status={original.purchasable} compact />
                          ),
                      },
            }}
            additionalColumns={{
                ...owner.additionalColumns,
                ...purchasableFilter.additionalColumns,
                ...(hasNoStore
                    ? {
                          pricePrompt: {
                              header: t`Price with tax`,
                              enableSorting: false,
                              cell: PickAStoreForPriceCell,
                          },
                          stockPrompt: {
                              header: t`Stock levels`,
                              enableSorting: false,
                              cell: PickAStoreForStockCell,
                          },
                          purchasablePrompt: {
                              header: t`Purchasable`,
                              enableSorting: false,
                              cell: PickAStoreForPurchasableCell,
                          },
                      }
                    : {}),
                facetValueId: {
                    header: '',
                    cell: () => null,
                    enableSorting: false,
                    enableHiding: false,
                    enableColumnFilter: false,
                },
            }}
            transformVariables={variables =>
                purchasableFilter.transformVariables(owner.transformVariables(variables))
            }
            transformQueryKey={purchasableFilter.transformQueryKey}
            facetedFilters={{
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
        >
            <ActionBarItem itemId="store-picker">
                <ScopeStorePicker label={<Trans>Sold in</Trans>} />
            </ActionBarItem>
        </ListPage>
    );
}
