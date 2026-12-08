import { Money } from '@/vdb/components/data-display/money.js';
import { FacetValueFacetedFilter } from '@/vdb/components/data-table/data-table-facet-value-faceted-filter.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { PickAStorePrompt } from '@/vdb/components/shared/pick-a-store-prompt.js';
import { PurchasableStatus } from '@/vdb/components/shared/purchasable-status.js';
import { StockLevelLabel } from '@/vdb/components/shared/stock-level-label.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useOwnerColumn } from '@/vdb/hooks/use-owner-column.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { RoleScope } from '@/vdb/utils/role-grants.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';
import {
    AssignFacetValuesToProductVariantsBulkAction,
    DeleteProductVariantsBulkAction,
    ListProductVariantsInStoreBulkAction,
    PauseProductVariantsInStoreBulkAction,
    ResumeProductVariantsInStoreBulkAction,
    UnlistProductVariantsFromStoreBulkAction,
} from './components/product-variant-bulk-actions.js';
import { productVariantListDocument } from './product-variants.graphql.js';
import { usePurchasableVariantFilter } from './hooks/use-purchasable-variant-filter.js';

export const Route = createFileRoute('/_authenticated/_product-variants/product-variants')({
    component: ProductListPage,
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

function ProductListPage() {
    const { formatCurrencyName } = useLocalFormat();
    const { t } = useLingui();
    const owner = useOwnerColumn(variantOwnerColumn);
    const purchasableFilter = usePurchasableVariantFilter('product-variant-list');
    const { scope, store } = useScope();
    // Prices, stock and purchasable status exist per Store (global or Seller without a Store has none)
    const hasNoStore = scope?.kind === 'GLOBAL' || !store;
    return (
        <ListPage
            pageId="product-variant-list"
            title={<Trans>Product Variants</Trans>}
            listQuery={productVariantListDocument}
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
                    { component: AssignFacetValuesToProductVariantsBulkAction, order: 300 },
                ],
                [{ component: DeleteProductVariantsBulkAction }],
            ]}
            customizeColumns={{
                ...owner.customizeColumns,
                name: {
                    cell: ({ row: { original } }) => (
                        <DetailPageButton id={original.id} label={original.name} />
                    ),
                },
                product: {
                    header: t`Product`,
                    enableSorting: false,
                    cell: ({ row: { original } }) => (
                        <DetailPageButton
                            href={`/products/${original.product.id}`}
                            label={original.product.name}
                        />
                    ),
                },
                currencyCode: hasNoStore
                    ? disabledColumn
                    : {
                          cell: ({ row: { original } }) => formatCurrencyName(original.currencyCode, 'full'),
                      },
                price: hasNoStore
                    ? disabledColumn
                    : {
                          meta: { dependencies: ['currencyCode'] },
                          cell: ({ row: { original } }) => (
                              <Money value={original.price} currency={original.currencyCode} />
                          ),
                      },
                priceWithTax: hasNoStore
                    ? disabledColumn
                    : {
                          meta: { dependencies: ['currencyCode'] },
                          cell: ({ row: { original } }) => (
                              <Money value={original.priceWithTax} currency={original.currencyCode} />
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
            onSearchTermChange={searchTerm => {
                return searchTerm
                    ? {
                          _or: [{ name: { contains: searchTerm } }, { sku: { contains: searchTerm } }],
                      }
                    : {};
            }}
            route={Route}
        ></ListPage>
    );
}
