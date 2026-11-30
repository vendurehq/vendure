import { RichTextInput } from '@/vdb/components/data-input/rich-text-input.js';
import { requireGeneratedSlug, SlugInput } from '@/vdb/components/data-input/slug-input.js';
import { usePriceFactor } from '@/vdb/components/shared/assign-to-channel-dialog.js';
import { AssignedChannels } from '@/vdb/components/shared/assigned-channels.js';
import { AssignedFacetValues } from '@/vdb/components/shared/assigned-facet-values.js';
import { ChannelAvailabilityFormField } from '@/vdb/components/shared/channel-availability.js';
import { EntityAssets } from '@/vdb/components/shared/entity-assets.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { TranslatableFormFieldWrapper } from '@/vdb/components/shared/translatable-form-field.js';
import { Button } from '@/vdb/components/ui/button.js';
import { FieldLegend, FieldSet } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
import { Switch } from '@/vdb/components/ui/switch.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { getDashboardPageBlocks } from '@/vdb/framework/layout-engine/layout-extensions.js';
import {
    CustomFieldsPageBlock,
    DetailFormGrid,
    Page,
    PageActionBar,
    PageBlock,
    type PageBlockProps,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { detailPageRouteLoader } from '@/vdb/framework/page/detail-page-route-loader.js';
import { dropUnchangedTranslationRows } from '@/vdb/framework/page/strip-unchanged-translations.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { api } from '@/vdb/graphql/api.js';
import { useChannelAvailabilityOption } from '@/vdb/hooks/use-channel-availability-option.js';
import { useChannel } from '@/vdb/hooks/use-channel.js';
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
import { Layers, Package, PlusIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';
import { AddOptionGroupDialog } from './components/add-option-group-dialog.js';
import { GenerateVariantsPanel } from './components/generate-variants-panel.js';
import { ProductOptionGroupBadge } from './components/product-option-group-badge.js';
import { ProductVariantsTable } from './components/product-variants-table.js';
import { SharedOptionGroupWarning } from './components/shared-option-group-warning.js';
import { useRemoveOptionGroup } from './hooks/use-remove-option-group.js';
import {
    assignProductsToChannelDocument,
    createProductDocument,
    productDetailDocument,
    removeProductsFromChannelDocument,
    updateProductDocument,
} from './products.graphql.js';

const pageId = 'product-detail';

export const Route = createFileRoute('/_authenticated/_products/products_/$id')({
    component: ProductDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                // The assets are in the main-form card, under the description.
                { column: 'main', blockId: 'main-form', rows: 2, editor: true },
                { column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'Product' },
                { column: 'main', blockId: 'product-variants-table', content: 'table' },
                { column: 'side', blockId: 'option-groups', content: 'list', rows: 3, title: true },
                { column: 'side', blockId: 'facet-values', content: 'list', rows: 4, title: true },
            ],
        },
    },
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: productDetailDocument,
        breadcrumb(isNew, entity) {
            return [
                { path: '/products', label: <Trans>Products</Trans> },
                isNew ? <Trans>New product</Trans> : entity?.name,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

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

/**
 * Renders nothing. The assets are in the `main-form` card, and this keeps `assets` as a
 * block id that extension blocks can be placed before or after. `PageLayout` reads the
 * `column` and `blockId` props of its children.
 */
function BlockAnchor(_props: Readonly<Pick<PageBlockProps, 'column' | 'blockId'>>) {
    return null;
}

/** An extension block that replaces `assets` takes the place of the assets in the main-form card. */
function isAssetsBlockReplaced() {
    return getDashboardPageBlocks(pageId).some(
        block => block.location.position.blockId === 'assets' && block.location.position.order === 'replace',
    );
}

function ProductDetailPage() {
    const params = Route.useParams();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();
    const refreshRef = useRef<() => void>(() => {});
    const { channels } = useChannel();
    const { priceFactor, priceFactorField } = usePriceFactor();
    const { enabledInChannel, channelAvailabilityField } = useChannelAvailabilityOption();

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
                enabledInChannel: entity.enabledInChannel,
                featuredAssetId: entity.featuredAsset?.id,
                assetIds: entity.assets.map(asset => asset.id),
                facetValueIds: entity.facetValues.map(facetValue => facetValue.id),
                channelIds: entity.channels.map(c => c.id) ?? [],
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
                await navigate({ to: `../$id`, params: { id: data.id } });
            }
        },
        onError: err => {
            toast.error(creatingNewEntity ? t`Failed to create product` : t`Failed to update product`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });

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
                                                    checked={field.value ?? false}
                                                    onCheckedChange={field.onChange}
                                                />
                                            }
                                        />
                                        <TooltipContent>
                                            {channels.length > 1
                                                ? t`When enabled, a product is available in the shop of every channel where it is not hidden`
                                                : t`When enabled, a product is available in the shop`}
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
                {channels.length > 1 && (
                    <PageBlock
                        column="side"
                        blockId="channel-availability"
                        title={<Trans>Availability</Trans>}
                    >
                        <ChannelAvailabilityFormField control={form.control} />
                    </PageBlock>
                )}
                <PageBlock column="main" blockId="main-form">
                    <DetailFormGrid>
                        <TranslatableFormFieldWrapper
                            control={form.control}
                            name="name"
                            label={<Trans>Product name</Trans>}
                            render={({ field }) => <Input {...field} />}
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
                                />
                            )}
                        />
                    </DetailFormGrid>

                    <TranslatableFormFieldWrapper
                        control={form.control}
                        name="description"
                        label={<Trans>Description</Trans>}
                        render={({ field }) => <RichTextInput {...field} />}
                    />
                    {!isAssetsBlockReplaced() && (
                        <FieldSet className="mt-6">
                            <FieldLegend variant="label">
                                <Trans>Assets</Trans>
                            </FieldLegend>
                            <EntityAssets
                                assets={entity?.assets}
                                featuredAsset={entity?.featuredAsset}
                                value={form.getValues()}
                                onChange={value => {
                                    form.setValue('featuredAssetId', value.featuredAssetId ?? undefined, {
                                        shouldDirty: true,
                                        shouldValidate: true,
                                    });
                                    form.setValue('assetIds', value.assetIds ?? [], {
                                        shouldDirty: true,
                                        shouldValidate: true,
                                    });
                                }}
                            />
                        </FieldSet>
                    )}
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="Product" control={form.control} />
                {entity && entity.variantList.totalItems > 0 && (
                    <PageBlock column="main" blockId="product-variants-table" layout="bare">
                        <ProductVariantsTable
                            productId={params.id}
                            registerRefresher={refresher => {
                                refreshRef.current = refresher;
                            }}
                            title={<Trans>Product variants</Trans>}
                            actions={
                                <Button render={<Link to="./variants" />} variant="outline">
                                    <PlusIcon />
                                    <Trans>Manage variants</Trans>
                                </Button>
                            }
                        />
                    </PageBlock>
                )}
                {entity && entity.variantList.totalItems === 0 && (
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
                                        onRemoved={() => refreshEntity()}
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
                        <AddOptionGroupDialog
                            productId={entity.id}
                            existingGroupIds={entity.optionGroups.map(g => g.id)}
                            onSuccess={() => refreshEntity()}
                        />
                    </PageBlock>
                )}
                <PageBlock column="side" blockId="facet-values" title={<Trans>Facet Values</Trans>}>
                    <FormFieldWrapper
                        control={form.control}
                        name="facetValueIds"
                        render={({ field }) => (
                            <AssignedFacetValues facetValues={entity?.facetValues ?? []} {...field} />
                        )}
                    />
                </PageBlock>
                {channels.length > 1 && entity && (
                    <PageBlock column="side" blockId="channels" title={<Trans>Channels</Trans>}>
                        <AssignedChannels
                            channels={entity.channels}
                            entityId={entity.id}
                            entityType="product"
                            canUpdate={!creatingNewEntity}
                            assignMutationFn={api.mutate(assignProductsToChannelDocument)}
                            removeMutationFn={api.mutate(removeProductsFromChannelDocument)}
                            buildRemoveInput={(eid, channelId) => ({
                                productIds: [eid],
                                channelId,
                            })}
                            buildAssignInput={(eid, channelId) => ({
                                productIds: [eid],
                                channelId,
                                priceFactor,
                                enabledInChannel,
                            })}
                            additionalAssignFields={
                                <>
                                    {priceFactorField}
                                    {channelAvailabilityField}
                                </>
                            }
                            queryKeyScope={['DetailPage', 'product']}
                        />
                    </PageBlock>
                )}

                <BlockAnchor column="side" blockId="assets" />
            </PageLayout>
        </Page>
    );
}
