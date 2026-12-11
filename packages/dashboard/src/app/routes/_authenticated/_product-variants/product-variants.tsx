import { FacetValueFacetedFilter } from '@/vdb/components/data-table/data-table-facet-value-faceted-filter.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useOwnerColumn } from '@/vdb/hooks/use-owner-column.js';
import { RoleScope } from '@/vdb/utils/role-grants.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';
import { useDebounce } from '@uidotdev/usehooks';
import { useState } from 'react';
import {
    AssignFacetValuesToProductVariantsBulkAction,
    DeleteProductVariantsBulkAction,
    ListProductVariantsInStoreBulkAction,
    PauseProductVariantsInStoreBulkAction,
    ResumeProductVariantsInStoreBulkAction,
    UnlistProductVariantsFromStoreBulkAction,
} from './components/product-variant-bulk-actions.js';
import { VariantPriceSummaryCell } from './components/variant-prices/variant-price-summary-cell.js';
import { productVariantListDocument } from './product-variants.graphql.js';

export const Route = createFileRoute('/_authenticated/_product-variants/product-variants')({
    component: ProductListPage,
    loader: () => ({ breadcrumb: () => <Trans>Product Variants</Trans> }),
});

// A variant is owned by its Product
const variantOwnerColumn = {
    getOwner: (variant: { product?: { owner?: RoleScope | null } }) => variant.product?.owner,
    dependencies: ['product'],
};

const disabledColumn = { meta: { disabled: true } };
const BasePricesCell = ({ row }: { row: { original: { id: string } } }) => (
    <VariantPriceSummaryCell productVariantId={row.original.id} />
);

function ProductListPage() {
    const { t } = useLingui();
    const [searchTerm, setSearchTerm] = useState('');
    const debouncedSearchTerm = useDebounce(searchTerm, 500);
    const owner = useOwnerColumn(variantOwnerColumn);

    return (
        <ListPage
            pageId="product-variant-list"
            title={<Trans>Product Variants</Trans>}
            listQuery={productVariantListDocument}
            debouncedSearchTerm={debouncedSearchTerm}
            onSearchInputChange={setSearchTerm}
            defaultVisibility={{
                featuredAsset: true,
                name: true,
                product: true,
                sku: true,
                enabled: true,
                basePrices: true,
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
                    meta: { width: '10rem' },
                    enableSorting: false,
                    cell: ({ row: { original } }) => (
                        <DetailPageButton
                            href={`/products/${original.product.id}`}
                            label={original.product.name}
                        />
                    ),
                },
                // The price, stock and purchasable status of a variant differ per Store and Market:
                // the list shows the base prices of every Market, the variant page the rest.
                currencyCode: disabledColumn,
                price: disabledColumn,
                priceWithTax: disabledColumn,
                stockLevels: disabledColumn,
                purchasable: disabledColumn,
            }}
            additionalColumns={{
                ...owner.additionalColumns,
                basePrices: {
                    header: t`Base prices`,
                    enableSorting: false,
                    cell: BasePricesCell,
                    meta: { width: '24rem' },
                },
                facetValueId: {
                    header: '',
                    cell: () => null,
                    enableSorting: false,
                    enableHiding: false,
                    enableColumnFilter: false,
                },
            }}
            transformVariables={owner.transformVariables}
            facetedFilters={{
                ...owner.facetedFilters,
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
        ></ListPage>
    );
}
