import { IdentifierDisplay } from '@/vdb/components/data-display/identifier.js';
import { FacetValueFacetedFilter } from '@/vdb/components/data-table/data-table-facet-value-faceted-filter.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { RichTextDescriptionCell } from '@/vdb/components/shared/table-cell/order-table-cell-components.js';
import { VendureImage } from '@/vdb/components/shared/vendure-image.js';
import { Button } from '@/vdb/components/ui/button.js';
import { DropdownMenuItem } from '@/vdb/components/ui/dropdown-menu.js';
import { NoProductsIllustration } from '@/vdb/components/ui/illustrations.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { api } from '@/vdb/graphql/api.js';
import { useOwnerColumn } from '@/vdb/hooks/use-owner-column.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ListRestart, PlusIcon } from 'lucide-react';
import { useCallback } from 'react';
import { toast } from 'sonner';

import { hiddenFilterColumn } from '../../../common/list-filter.js';
import { StoreSearchFilterScope } from '../../../common/store-filter/store-filter-scope.js';
import { useStoreFilter } from '../../../common/store-filter/use-store-filter.js';
import { useStoresColumn } from '../../../common/store-filter/use-stores-column.js';
import { useLocalStoreSearch } from '../../../common/store-search-scope.js';
import { validateStoreListSearch } from '../../../common/store-search.js';

import {
    AssignFacetValuesToProductsBulkAction,
    DeleteProductsBulkAction,
    DuplicateProductsBulkAction,
    EditProductPricesBulkAction,
    ListProductsInStoreBulkAction,
    PauseProductsInStoreBulkAction,
    ResumeProductsInStoreBulkAction,
    UnlistProductsFromStoreBulkAction,
} from './components/product-bulk-actions.js';
import { productListDocument, reindexDocument } from './products.graphql.js';

export const Route = createFileRoute('/_authenticated/_products/products')({
    component: ProductListPage,
    // The Store which sells the products listed, `all` for every Store, or the Dashboard's scope without one
    validateSearch: validateStoreListSearch,
    loader: () => ({ breadcrumb: () => <Trans>Products</Trans> }),
});

function SlugCell({ getValue }: Readonly<{ getValue: () => unknown }>) {
    return <IdentifierDisplay value={getValue() as string} />;
}

/** The link to a product. With a Store filter, it carries that Store, and the product opens in it. */
function ProductNameCell({ row }: Readonly<{ row: { original: { id: string; name: string } } }>) {
    const storeSearch = useLocalStoreSearch();
    return <DetailPageButton id={row.original.id} label={row.original.name} search={storeSearch} />;
}

// The thumbnail and its loading block have one size, so a loading row, a row
// with an image and a row without one have one height.
const thumbnail = <Skeleton className="size-[50px] rounded-sm" />;

/** The product list works in the Store of its `store` search param, which its Store filter sets. */
function ProductListPage() {
    return (
        <StoreSearchFilterScope>
            <ProductList />
        </StoreSearchFilterScope>
    );
}

function ProductList() {
    const owner = useOwnerColumn();
    const storeFilter = useStoreFilter();
    const stores = useStoresColumn();
    // Without a second Store, and no Seller but the default one that every shop has, there is no other
    // owner to tell apart. The column is left out and not hidden, because the table settings would
    // keep a hidden column hidden when a second Store comes.
    const severalStores = useStoreCount() > 1;
    const hasSeveralOwners = severalStores || useScope().sellers.totalItems > 1;
    const { t } = useLingui();
    // Links to a product, or to a new product, carry the Store of the filter. The product opens and
    // is created in that Store.
    const storeSearch = useLocalStoreSearch();
    const reindexMutation = useMutation({
        mutationFn: () => api.mutate(reindexDocument, {}),
        onSuccess: () => {
            toast.success(t`Search index rebuild started`);
        },
        onError: () => {
            toast.error(t`Search index rebuild could not be started`);
        },
    });

    const RebuildIndexMenuItem = useCallback(
        () => (
            <DropdownMenuItem onClick={() => reindexMutation.mutate()}>
                <ListRestart className="w-4 h-4" />
                <Trans>Rebuild search index</Trans>
            </DropdownMenuItem>
        ),
        [reindexMutation.mutate],
    );

    return (
        <ListPage
            pageId="product-list"
            emptyStateIllustration={<NoProductsIllustration />}
            listQuery={productListDocument}
            title={<Trans>Products</Trans>}
            dropdownMenuItems={[
                {
                    id: 'rebuild-index-button',
                    requiresPermission: ['UpdateCatalog'],
                    component: RebuildIndexMenuItem,
                },
            ]}
            skeletonCells={{ featuredAsset: thumbnail }}
            customizeColumns={{
                ...owner.customizeColumns,
                ...(hasSeveralOwners ? {} : { owner: { meta: { disabled: true } } }),
                ...stores.customizeColumns,
                featuredAsset: {
                    meta: { width: '5.5rem' },
                    // Without an image, the placeholder keeps the row as tall as a row with one.
                    cell: ({ row }) => <VendureImage asset={row.original.featuredAsset} preset="tiny" />,
                },
                name: {
                    // The one column without a width: it takes the rest of the row, and
                    // keeps a readable minimum on a narrow screen.
                    meta: { minWidth: '10rem' },
                    cell: ProductNameCell,
                },
                slug: {
                    meta: { width: '14rem' },
                    cell: SlugCell,
                },
                description: {
                    cell: RichTextDescriptionCell,
                },
            }}
            searchPlaceholder={t`Search products...`}
            onSearchTermChange={searchTerm => {
                return searchTerm
                    ? {
                          _or: [
                              { name: { contains: searchTerm } },
                              { slug: { contains: searchTerm } },
                              { sku: { contains: searchTerm } },
                          ],
                      }
                    : {};
            }}
            additionalColumns={{
                ...storeFilter.additionalColumns,
                ...owner.additionalColumns,
                facetValueId: hiddenFilterColumn,
            }}
            transformVariables={variables =>
                owner.transformVariables(storeFilter.transformVariables(variables))
            }
            facetedFilters={{
                ...storeFilter.facetedFilters,
                ...owner.facetedFilters,
                facetValueId: {
                    title: t`Facet values`,
                    component: FacetValueFacetedFilter,
                },
            }}
            defaultSort={[{ id: 'updatedAt', desc: true }]}
            defaultVisibility={{
                ...owner.defaultVisibility,
                ...stores.defaultVisibility,
                name: true,
                featuredAsset: true,
                slug: true,
                enabled: true,
            }}
            route={Route}
            restoreOnBack
            emptyStateAction={
                // The button shows once the permissions load. Its slot has the button's
                // height before that, so the empty state does not grow when it appears.
                <div className="flex min-h-8.5 items-center justify-center">
                    <PermissionGuard requires={['CreateProduct', 'CreateCatalog']}>
                        <Button render={<Link to="./new" search={storeSearch ?? {}} />}>
                            <PlusIcon className="mr-2 h-4 w-4" />
                            <Trans>Create your first product</Trans>
                        </Button>
                    </PermissionGuard>
                </div>
            }
            bulkActions={[
                [
                    { component: ListProductsInStoreBulkAction, order: 100 },
                    { component: PauseProductsInStoreBulkAction, order: 110 },
                    { component: ResumeProductsInStoreBulkAction, order: 120 },
                    { component: UnlistProductsFromStoreBulkAction, order: 130 },
                    { component: EditProductPricesBulkAction, order: 200 },
                    { component: AssignFacetValuesToProductsBulkAction, order: 300 },
                    { component: DuplicateProductsBulkAction, order: 400 },
                ],
                [{ component: DeleteProductsBulkAction }],
            ]}
        >
            <ActionBarItem itemId="create-button" requiresPermission={['CreateProduct', 'CreateCatalog']}>
                <Button render={<Link to="./new" search={storeSearch ?? {}} />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Product</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
