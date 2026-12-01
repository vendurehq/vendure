import { Money } from '@/vdb/components/data-display/money.js';
import { FacetValueFacetedFilter } from '@/vdb/components/data-table/data-table-facet-value-faceted-filter.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { StockLevelLabel } from '@/vdb/components/shared/stock-level-label.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useChannelAvailabilityList } from '@/vdb/hooks/use-channel-availability-list.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';
import {
    AssignFacetValuesToProductVariantsBulkAction,
    AssignProductVariantsToChannelBulkAction,
    DeleteProductVariantsBulkAction,
    RemoveProductVariantsFromChannelBulkAction,
} from './components/product-variant-bulk-actions.js';
import { productVariantListDocument } from './product-variants.graphql.js';

// The loading block of the featured asset has the size of its thumbnail, so a
// loading row is as tall as a loaded row.
const thumbnail = <Skeleton className="size-[50px] rounded-sm" />;

export const Route = createFileRoute('/_authenticated/_product-variants/product-variants')({
    component: ProductListPage,
    loader: () => ({ breadcrumb: () => <Trans>Product Variants</Trans> }),
});

function ProductListPage() {
    const { formatCurrencyName } = useLocalFormat();
    const { t } = useLingui();
    const channelAvailability = useChannelAvailabilityList();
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
                priceWithTax: true,
                enabled: true,
                stockLevels: true,
            }}
            skeletonCells={{ featuredAsset: thumbnail }}
            bulkActions={[
                [
                    { component: AssignProductVariantsToChannelBulkAction, order: 100 },
                    { component: RemoveProductVariantsFromChannelBulkAction, order: 200 },
                    { component: AssignFacetValuesToProductVariantsBulkAction, order: 300 },
                ],
                [{ component: DeleteProductVariantsBulkAction }],
            ]}
            customizeColumns={{
                enabled: channelAvailability.statusColumn,
                enabledInChannel: channelAvailability.enabledInChannelColumn,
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
                currencyCode: {
                    cell: ({ row: { original } }) => formatCurrencyName(original.currencyCode, 'full'),
                },
                price: {
                    meta: { dependencies: ['currencyCode'] },
                    cell: ({ row: { original } }) => (
                        <Money value={original.price} currency={original.currencyCode} />
                    ),
                },
                priceWithTax: {
                    meta: { dependencies: ['currencyCode'] },
                    cell: ({ row: { original } }) => (
                        <Money value={original.priceWithTax} currency={original.currencyCode} />
                    ),
                },
                stockLevels: {
                    cell: ({ row: { original } }) => <StockLevelLabel stockLevels={original.stockLevels} />,
                },
            }}
            additionalColumns={{
                facetValueId: {
                    header: '',
                    cell: () => null,
                    enableSorting: false,
                    enableHiding: false,
                    enableColumnFilter: false,
                },
                [channelAvailability.filterId]: channelAvailability.filterColumn,
            }}
            transformVariables={channelAvailability.transformVariables}
            facetedFilters={{
                [channelAvailability.filterId]: channelAvailability.facetedFilter,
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
