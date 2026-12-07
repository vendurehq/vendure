import { Money } from '@/vdb/components/data-display/money.js';
import { FacetValueFacetedFilter } from '@/vdb/components/data-table/data-table-facet-value-faceted-filter.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { PickAStorePrompt } from '@/vdb/components/shared/pick-a-store-prompt.js';
import { PurchasableStatus } from '@/vdb/components/shared/purchasable-status.js';
import { StockLevelLabel } from '@/vdb/components/shared/stock-level-label.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useChannelAvailabilityList } from '@/vdb/hooks/use-channel-availability-list.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useOwnerColumn } from '@/vdb/hooks/use-owner-column.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { RoleScope } from '@/vdb/utils/role-grants.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';
import {
    AssignFacetValuesToProductVariantsBulkAction,
    AssignProductVariantsToChannelBulkAction,
    DeleteProductVariantsBulkAction,
    RemoveProductVariantsFromChannelBulkAction,
} from './components/product-variant-bulk-actions.js';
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

function ProductListPage() {
    const { formatCurrencyName } = useLocalFormat();
    const { t } = useLingui();
    const channelAvailability = useChannelAvailabilityList();
    const owner = useOwnerColumn(variantOwnerColumn);
    // Prices, stock and purchasable status exist per Store
    const isGlobalScope = useScope().scope?.kind === 'GLOBAL';
    const pickAStore = () => <PickAStorePrompt />;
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
                purchasable: true,
                ...owner.defaultVisibility,
            }}
            bulkActions={[
                [
                    { component: AssignProductVariantsToChannelBulkAction, order: 100 },
                    { component: RemoveProductVariantsFromChannelBulkAction, order: 200 },
                    { component: AssignFacetValuesToProductVariantsBulkAction, order: 300 },
                ],
                [{ component: DeleteProductVariantsBulkAction }],
            ]}
            customizeColumns={{
                ...owner.customizeColumns,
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
                    cell: isGlobalScope
                        ? pickAStore
                        : ({ row: { original } }) => (
                              <Money value={original.price} currency={original.currencyCode} />
                          ),
                },
                priceWithTax: {
                    meta: { dependencies: ['currencyCode'] },
                    cell: isGlobalScope
                        ? pickAStore
                        : ({ row: { original } }) => (
                              <Money value={original.priceWithTax} currency={original.currencyCode} />
                          ),
                },
                stockLevels: {
                    cell: isGlobalScope
                        ? pickAStore
                        : ({ row: { original } }) => <StockLevelLabel stockLevels={original.stockLevels} />,
                },
                purchasable: {
                    header: t`Purchasable`,
                    cell: isGlobalScope
                        ? pickAStore
                        : ({ row: { original } }) => (
                              <PurchasableStatus status={original.purchasable} compact />
                          ),
                },
            }}
            additionalColumns={{
                ...owner.additionalColumns,
                facetValueId: {
                    header: '',
                    cell: () => null,
                    enableSorting: false,
                    enableHiding: false,
                    enableColumnFilter: false,
                },
                [channelAvailability.filterId]: channelAvailability.filterColumn,
            }}
            transformVariables={variables =>
                owner.transformVariables(channelAvailability.transformVariables(variables))
            }
            facetedFilters={{
                ...owner.facetedFilters,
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
