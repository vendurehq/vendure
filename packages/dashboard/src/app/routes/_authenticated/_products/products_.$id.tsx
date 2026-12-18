import { RichTextInput } from '@/vdb/components/data-input/rich-text-input.js';
import { requireGeneratedSlug, SlugInput } from '@/vdb/components/data-input/slug-input.js';
import { AssignedFacetValues } from '@/vdb/components/shared/assigned-facet-values.js';
import { BaseDataOwnerNotice } from '@/vdb/components/shared/base-data-owner-notice.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { ProductStoreListingsBlock } from '@/vdb/components/shared/store-listings-block.js';
import { TranslatableFormFieldWrapper } from '@/vdb/components/shared/translatable-form-field.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
import { Switch } from '@/vdb/components/ui/switch.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import {
    CustomFieldsPageBlock,
    DetailFormGrid,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { detailPageRouteLoader } from '@/vdb/framework/page/detail-page-route-loader.js';
import { dropUnchangedTranslationRows } from '@/vdb/framework/page/strip-unchanged-translations.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { useEditableBaseData } from '@/vdb/hooks/use-editable-base-data.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import {
    ListRow,
    ListRowChevron,
    ListRowContent,
    ListRowLeading,
    ListRowLink,
    ListRowMeta,
} from '@vendure-io/ui/components/molecules/list-row';
import { Layers, Package, PlusIcon, Table2Icon } from 'lucide-react';
import { useRef, useState } from 'react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import { PageStoreLabel } from '../../../common/page-store-label.js';
import { StoreSearchScope, useLocalStoreSearch } from '../../../common/store-search-scope.js';
import { getLocationStoreScope, storeSearchRouteOptions } from '../../../common/store-search.js';
import { useCanEditInPriceEditor } from '../_price-lists/hooks/use-can-edit-in-price-editor.js';
import { priceEditorLink } from '../_price-lists/utils/price-editor-search.js';
import { AssetsBlockAnchor, MainFormAssetsField } from '../components/main-form-assets.js';

import { AddOptionGroupDialog } from './components/add-option-group-dialog.js';
import { GenerateVariantsPanel } from './components/generate-variants-panel.js';
import { ProductOptionGroupBadge } from './components/product-option-group-badge.js';
import { ProductVariantsTable } from './components/product-variants-table.js';
import { SharedOptionGroupWarning } from './components/shared-option-group-warning.js';
import { useRemoveOptionGroup } from './hooks/use-remove-option-group.js';
import { createProductDocument, productDetailDocument, updateProductDocument } from './products.graphql.js';

const pageId = 'product-detail';

export const Route = createFileRoute('/_authenticated/_products/products_/$id')({
    component: ProductDetailRoute,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                // The assets are in the main-form card, under the description.
                { column: 'main', blockId: 'main-form', editor: true, media: true, translated: true },
                { column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'Product' },
                { column: 'main', blockId: 'product-variants-table', content: 'table' },
                { column: 'main', blockId: 'product-stores', content: 'list', rows: 2, title: true },
                { column: 'side', blockId: 'option-groups', content: 'list', rows: 3, title: true },
                { column: 'side', blockId: 'facet-values', content: 'field', title: true },
            ],
        },
    },
    // The Store of a link from a list of another Store, such as the product list's "Sold in" picker
    ...storeSearchRouteOptions,
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: productDetailDocument,
        localScope: getLocationStoreScope,
        breadcrumb(isNew, entity) {
            return [
                { path: '/products', label: <Trans>Products</Trans> },
                isNew ? <Trans>New product</Trans> : entity?.name,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

/** The product page reads and saves the product in the Store of its `store` search param. */
function ProductDetailRoute() {
    return (
        <StoreSearchScope>
            <ProductDetailPage />
        </StoreSearchScope>
    );
}

function NoVariantsPrompt({
    productId,
    productName,
    onOptionGroupCreated,
    onVariantCreated,
}: Readonly<{
    productId: string;
    productName: string;
    onOptionGroupCreated: () => void;
    onVariantCreated: () => void;
}>) {
    const [mode, setMode] = useState<'choose' | 'single'>('choose');

    if (mode === 'single') {
        return (
            <GenerateVariantsPanel
                productId={productId}
                productName={productName}
                optionGroups={[]}
                onSuccess={onVariantCreated}
                onBack={{ handler: () => setMode('choose') }}
            />
        );
    }

    return (
        // Rows flush with the card edges, as in the Insights widgets.
        <div role="list" className="-ms-(--card-ps) -me-(--card-px)">
            <ListRow role="listitem">
                <ListRowLeading>
                    <Package />
                </ListRowLeading>
                <ListRowContent>
                    <ListRowLink onClick={() => setMode('single')}>
                        <Trans>Simple product</Trans>
                    </ListRowLink>
                    <ListRowMeta>
                        <Trans>Single variant, no options</Trans>
                    </ListRowMeta>
                </ListRowContent>
                <ListRowChevron />
            </ListRow>
            <ListRow role="listitem">
                <ListRowLeading>
                    <Layers />
                </ListRowLeading>
                <ListRowContent>
                    <AddOptionGroupDialog
                        productId={productId}
                        existingGroupIds={[]}
                        onSuccess={onOptionGroupCreated}
                        trigger={
                            <ListRowLink>
                                <Trans>Product with options</Trans>
                            </ListRowLink>
                        }
                    />
                    <ListRowMeta>
                        <Trans>Size, colour, etc.</Trans>
                    </ListRowMeta>
                </ListRowContent>
                <ListRowChevron />
            </ListRow>
        </div>
    );
}

function ProductDetailPage() {
    const params = Route.useParams();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();
    const canEditPrices = useCanEditInPriceEditor();
    const storeSearch = useLocalStoreSearch();
    const refreshRef = useRef<() => void>(() => {});

    const { form, submitHandler, entity, isPending, refreshEntity, resetForm } = useDetailPage({
        pageId,
        entityName: 'Product',
        queryDocument: productDetailDocument,
        createDocument: createProductDocument,
        updateDocument: updateProductDocument,
        transformUpdateInput: dropUnchangedTranslationRows((): UseFormReturn<any> => form),
        extendSchema: creatingNewEntity ? requireGeneratedSlug : undefined,
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                enabled: entity.enabled,
                featuredAssetId: entity.featuredAsset?.id,
                assetIds: entity.assets.map(asset => asset.id),
                facetValueIds: entity.facetValues.map(facetValue => facetValue.id),
                translations: entity.translations.map(translation => ({
                    id: translation.id,
                    languageCode: translation.languageCode,
                    name: translation.name,
                    slug: translation.slug,
                    description: translation.description,
                    customFields: (translation as any).customFields,
                })),
                customFields: entity.customFields as any,
            };
        },
        params: { id: params.id },
        onSuccess: async data => {
            toast.success(
                creatingNewEntity ? t`Successfully created product` : t`Successfully updated product`,
            );
            resetForm();
            if (creatingNewEntity) {
                await navigate({ to: `../$id`, params: { id: data.id }, search: storeSearch ?? {} });
            }
        },
        onError: err => {
            toast.error(creatingNewEntity ? t`Failed to create product` : t`Failed to update product`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });

    // Only the owner, or a global admin, may edit the base data. Others set the per-Store values.
    const { isReadOnly, owner } = useEditableBaseData(entity?.owner, ['UpdateCatalog', 'UpdateProduct']);

    // The empty-string fallback only ever applies before `entity` has loaded;
    // `removeAllOptionGroups` is reachable exclusively from the onBack handler below,
    // which is rendered only once `entity` exists, so the real id is always used.
    const { removeOptionGroupAsync } = useRemoveOptionGroup(entity?.id ?? '');

    // Batch-removes every option group when the user backs out of variant setup. This is
    // reached only while the product has zero variants, so ProductOptionInUseError cannot
    // realistically fire here — the branch is kept as a defensive guard. Note the loop is
    // not transactional: a mid-list failure leaves earlier groups already removed.
    const removeAllOptionGroups = async (optionGroups: Array<{ id: string }>) => {
        try {
            for (const group of optionGroups) {
                const result = await removeOptionGroupAsync(group.id);
                if (result.__typename === 'ProductOptionInUseError') {
                    toast.error(t`Could not remove option group`, {
                        description: result.message,
                    });
                    refreshEntity();
                    return;
                }
            }
            refreshEntity();
        } catch (error) {
            toast.error(t`Failed to remove option groups`, {
                description: error instanceof Error ? error.message : t`Unknown error`,
            });
            refreshEntity();
        }
    };

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{creatingNewEntity ? <Trans>New product</Trans> : (entity?.name ?? '')}</PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="store-label" showOnMobile>
                    <PageStoreLabel />
                </ActionBarItem>
                <ActionBarItem itemId="save-button" requiresPermission={['UpdateProduct', 'UpdateCatalog']}>
                    <div className="flex items-center gap-4">
                        <Controller
                            control={form.control}
                            name="enabled"
                            render={({ field }) => (
                                <div className="flex items-center gap-2" data-testid="product-enabled-switch">
                                    <Label htmlFor="product-enabled-switch-input">
                                        <Trans>Enabled</Trans>
                                    </Label>
                                    <Tooltip>
                                        <TooltipTrigger
                                            render={
                                                <Switch
                                                    id="product-enabled-switch-input"
                                                    disabled={isReadOnly}
                                                    checked={field.value ?? false}
                                                    onCheckedChange={field.onChange}
                                                />
                                            }
                                        />
                                        <TooltipContent>
                                            {t`When enabled, a product is available in every Store where it is listed`}
                                        </TooltipContent>
                                    </Tooltip>
                                </div>
                            )}
                        />
                        <Button
                            type="submit"
                            disabled={!form.formState.isDirty || !form.formState.isValid || isPending}
                        >
                            {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                        </Button>
                    </div>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                <PageBlock column="main" blockId="main-form">
                    {isReadOnly && <BaseDataOwnerNotice owner={owner} />}
                    <DetailFormGrid>
                        <TranslatableFormFieldWrapper
                            control={form.control}
                            name="name"
                            label={<Trans>Product name</Trans>}
                            render={({ field }) => <Input {...field} disabled={isReadOnly} />}
                        />
                        <TranslatableFormFieldWrapper
                            control={form.control}
                            name="slug"
                            label={<Trans>Slug</Trans>}
                            render={({ field }) => (
                                <SlugInput
                                    {...field}
                                    entityName="Product"
                                    fieldName="slug"
                                    watchFieldName="name"
                                    entityId={entity?.id}
                                    disabled={isReadOnly}
                                />
                            )}
                        />
                    </DetailFormGrid>

                    <TranslatableFormFieldWrapper
                        control={form.control}
                        name="description"
                        label={<Trans>Description</Trans>}
                        render={({ field }) => <RichTextInput {...field} disabled={isReadOnly} />}
                    />
                    <MainFormAssetsField
                        assets={entity?.assets}
                        featuredAsset={entity?.featuredAsset}
                        form={form}
                        updatePermissions={!isReadOnly}
                        className="mt-6"
                    />
                </PageBlock>
                <CustomFieldsPageBlock
                    column="main"
                    entityType="Product"
                    control={form.control}
                    baseDataReadOnly={isReadOnly}
                />
                {entity && entity.variantList.totalItems > 0 && (
                    <PageBlock column="main" blockId="product-variants-table" layout="bare">
                        <ProductVariantsTable
                            productId={params.id}
                            registerRefresher={refresher => {
                                refreshRef.current = refresher;
                            }}
                            title={<Trans>Product variants</Trans>}
                            actions={
                                <>
                                    {/* Every variant of the product, also more than a bulk action takes.
                                    A narrow table has no room for it beside the other tools, and keeps
                                    the "Edit prices" bulk action. */}
                                    {canEditPrices && (
                                        <Button
                                            render={
                                                <Link
                                                    {...priceEditorLink(
                                                        { kind: 'products', ids: [params.id] },
                                                        storeSearch?.store,
                                                    )}
                                                />
                                            }
                                            variant="outline"
                                            className="hidden @xl/table:inline-flex"
                                        >
                                            <Table2Icon />
                                            <Trans>Edit prices</Trans>
                                        </Button>
                                    )}
                                    <Button
                                        render={<Link to="./variants" search={storeSearch ?? {}} />}
                                        variant="outline"
                                    >
                                        <PlusIcon />
                                        <Trans>Manage variants</Trans>
                                    </Button>
                                </>
                            }
                        />
                    </PageBlock>
                )}
                {entity && entity.variantList.totalItems === 0 && !isReadOnly && (
                    <PageBlock
                        column="main"
                        blockId="generate-variants"
                        title={<Trans>Product variants</Trans>}
                    >
                        {entity.optionGroups.length === 0 ? (
                            <NoVariantsPrompt
                                productId={entity.id}
                                productName={entity.name}
                                onOptionGroupCreated={() => refreshEntity()}
                                onVariantCreated={() => refreshEntity()}
                            />
                        ) : (
                            <GenerateVariantsPanel
                                productId={entity.id}
                                productName={entity.name}
                                optionGroups={entity.optionGroups}
                                onSuccess={() => refreshEntity()}
                                onBack={{
                                    handler: () => removeAllOptionGroups(entity.optionGroups),
                                    confirmation: {
                                        title: t`Remove option groups?`,
                                        description: t`This will remove all option groups from this product and return to the variant setup choice.`,
                                    },
                                }}
                            />
                        )}
                    </PageBlock>
                )}
                {entity && entity.optionGroups.length > 0 && (
                    <PageBlock column="side" blockId="option-groups" title={<Trans>Product Options</Trans>}>
                        <div className="flex flex-wrap gap-1.5 mb-3">
                            {entity.optionGroups.map(g => {
                                const badge = (
                                    <ProductOptionGroupBadge
                                        key={g.id}
                                        id={g.id}
                                        name={g.name}
                                        productId={entity.id}
                                        onRemoved={isReadOnly ? undefined : () => refreshEntity()}
                                    />
                                );
                                // A shared group takes a full row so its warning sits next to its name
                                return g.productCount > 1 ? (
                                    <div key={g.id} className="w-full space-y-2">
                                        {badge}
                                        <SharedOptionGroupWarning productCount={g.productCount} />
                                    </div>
                                ) : (
                                    badge
                                );
                            })}
                        </div>
                        {!isReadOnly && (
                            <AddOptionGroupDialog
                                productId={entity.id}
                                existingGroupIds={entity.optionGroups.map(g => g.id)}
                                onSuccess={() => refreshEntity()}
                            />
                        )}
                    </PageBlock>
                )}
                <PageBlock column="side" blockId="facet-values" title={<Trans>Facet values</Trans>}>
                    <FormFieldWrapper
                        control={form.control}
                        name="facetValueIds"
                        render={({ field }) => (
                            <AssignedFacetValues
                                facetValues={entity?.facetValues ?? []}
                                canUpdate={!isReadOnly}
                                {...field}
                            />
                        )}
                    />
                </PageBlock>
                {entity && (
                    <PageBlock column="main" blockId="product-stores" title={<Trans>Stores</Trans>}>
                        <ProductStoreListingsBlock
                            productId={entity.id}
                            isSellerOwned={entity.owner?.kind === 'SELLER'}
                        />
                    </PageBlock>
                )}

                <AssetsBlockAnchor column="side" blockId="assets" />
            </PageLayout>
        </Page>
    );
}
