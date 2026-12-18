import { requireGeneratedSlug, SlugInput } from '@/vdb/components/data-input/index.js';
import { RichTextInput } from '@/vdb/components/data-input/rich-text-input.js';
import { PageBreadcrumb } from '@/vdb/components/layout/generated-breadcrumbs.js';
import { BaseDataOwnerNotice } from '@/vdb/components/shared/base-data-owner-notice.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { TranslatableFormFieldWrapper } from '@/vdb/components/shared/translatable-form-field.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Switch } from '@/vdb/components/ui/switch.js';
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
import { useJobQueuePolling } from '@/vdb/hooks/use-job-queue-polling.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import { PageStoreLabel } from '../../../common/page-store-label.js';
import { StoreSearchScope, useLocalStoreSearch } from '../../../common/store-search-scope.js';
import {
    getLocationStoreScope,
    getLocationStoreSearch,
    storeSearchRouteOptions,
} from '../../../common/store-search.js';
import { AssetsBlockAnchor, MainFormAssetsField } from '../components/main-form-assets.js';

import {
    collectionDetailDocument,
    createCollectionDocument,
    updateCollectionDocument,
} from './collections.graphql.js';
import { CollectionContentsPreviewTable } from './components/collection-contents-preview-table.js';
import { CollectionContentsTable } from './components/collection-contents-table.js';
import { CollectionFiltersSelector } from './components/collection-filters-selector.js';

const pageId = 'collection-detail';

export const Route = createFileRoute('/_authenticated/_collections/collections_/$id')({
    component: CollectionDetailRoute,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'side', blockId: 'privacy', content: 'list', rows: 3 },
                { column: 'main', blockId: 'main-form', editor: true, media: true, translated: true },
                {
                    column: 'main',
                    blockId: 'custom-fields',
                    content: 'custom-fields',
                    entityType: 'Collection',
                },
                { column: 'main', blockId: 'filters', content: 'list', rows: 4, title: true },
                { column: 'main', blockId: 'contents', content: 'table' },
            ],
        },
    },
    ...storeSearchRouteOptions,
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: collectionDetailDocument,
        localScope: getLocationStoreScope,
        breadcrumb: (isNew, entity, location) => {
            const breadcrumb: PageBreadcrumb[] = [
                { path: '/collections', label: <Trans>Collections</Trans> },
            ];
            if (isNew) {
                breadcrumb.push(<Trans>New collection</Trans>);
            } else if (entity) {
                // Breadcrumbs are always [root, ...ancestors, self]; link each ancestor.
                const ancestors = (entity.breadcrumbs ?? []).slice(1, -1);
                breadcrumb.push(
                    ...ancestors.map(ancestor => ({
                        path: `/collections/${ancestor.id}`,
                        label: ancestor.name,
                        search: getLocationStoreSearch(location),
                    })),
                    entity.name,
                );
            }
            return breadcrumb;
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

/** The collection page reads and saves the collection in the Store of its `store` search param. */
function CollectionDetailRoute() {
    return (
        <StoreSearchScope>
            <CollectionDetailPage />
        </StoreSearchScope>
    );
}

function CollectionDetailPage() {
    const params = Route.useParams();
    const navigate = useNavigate();
    const storeSearch = useLocalStoreSearch();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();
    const queryClient = useQueryClient();

    const { isPolling: pendingFilterApplication, startPolling } = useJobQueuePolling(
        'apply-collection-filters',
        () => queryClient.invalidateQueries({ queryKey: ['PaginatedListDataTable'] }),
        // Scope persisted polling to this collection. While creating there is no stable id yet,
        // so pass no scope: polling stays in-memory and never persists onto a fresh create form.
        creatingNewEntity ? undefined : params.id,
    );

    const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
        pageId,
        queryDocument: collectionDetailDocument,
        createDocument: createCollectionDocument,
        transformCreateInput: values => {
            return {
                ...values,
                filters: values.filters.filter(f => f.code !== ''),
            };
        },
        updateDocument: updateCollectionDocument,
        transformUpdateInput: dropUnchangedTranslationRows((): UseFormReturn<any> => form),
        extendSchema: creatingNewEntity ? requireGeneratedSlug : undefined,
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                isPrivate: entity.isPrivate,
                featuredAssetId: entity.featuredAsset?.id,
                assets: entity.assets.map(asset => asset.id),
                parentId: entity.parent?.id,
                translations: entity.translations.map(translation => ({
                    id: translation.id,
                    languageCode: translation.languageCode,
                    name: translation.name,
                    slug: translation.slug,
                    description: translation.description,
                    customFields: (translation as any).customFields,
                })),
                filters: entity.filters.map(f => ({
                    code: f.code,
                    arguments: f.args.map(a => ({ name: a.name, value: a.value })),
                })),
                inheritFilters: entity.inheritFilters,
                customFields: entity.customFields,
            };
        },
        params: { id: params.id },
        onSuccess: async data => {
            const filtersWereDirty =
                form.getFieldState('inheritFilters').isDirty || form.getFieldState('filters').isDirty;
            toast(
                creatingNewEntity ? t`Successfully created collection` : t`Successfully updated collection`,
            );
            resetForm();
            if (filtersWereDirty) {
                startPolling();
            }
            if (creatingNewEntity) {
                await navigate({ to: `../$id`, params: { id: data.id }, search: storeSearch ?? {} });
            }
        },
        onError: err => {
            toast(creatingNewEntity ? t`Failed to create collection` : t`Failed to update collection`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });
    // Only the owner, or a global admin, may edit it
    const { isReadOnly, owner } = useEditableBaseData(entity?.owner, ['UpdateCatalog', 'UpdateCollection']);

    const shouldPreviewContents =
        form.getFieldState('inheritFilters').isDirty ||
        form.getFieldState('filters').isDirty ||
        pendingFilterApplication;

    const currentFiltersValue = form.watch('filters');
    const currentInheritFiltersValue = form.watch('inheritFilters');

    const [filtersArgsValid, setFiltersArgsValid] = useState(true);

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{creatingNewEntity ? <Trans>New collection</Trans> : (entity?.name ?? '')}</PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="store-label" showOnMobile>
                    <PageStoreLabel />
                </ActionBarItem>
                <ActionBarItem
                    itemId="save-button"
                    requiresPermission={['UpdateCollection', 'UpdateCatalog']}
                >
                    <Button
                        type="submit"
                        disabled={
                            isReadOnly ||
                            !form.formState.isDirty ||
                            !form.formState.isValid ||
                            isPending ||
                            !filtersArgsValid
                        }
                    >
                        {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                <PageBlock column="side" blockId="privacy">
                    <FormFieldWrapper
                        control={form.control}
                        name="isPrivate"
                        label={<Trans>Private</Trans>}
                        description={<Trans>Private collections are not visible in the shop</Trans>}
                        render={({ field }) => (
                            <Switch
                                checked={field.value}
                                onCheckedChange={field.onChange}
                                disabled={isReadOnly}
                            />
                        )}
                    />
                </PageBlock>
                <PageBlock column="main" blockId="main-form">
                    {isReadOnly && <BaseDataOwnerNotice owner={owner} />}
                    <DetailFormGrid>
                        <TranslatableFormFieldWrapper
                            control={form.control}
                            name="name"
                            label={<Trans>Name</Trans>}
                            render={({ field }) => <Input {...field} disabled={isReadOnly} />}
                        />
                        <TranslatableFormFieldWrapper
                            control={form.control}
                            name="slug"
                            label={<Trans>Slug</Trans>}
                            render={({ field }) => (
                                <SlugInput
                                    fieldName="slug"
                                    watchFieldName="name"
                                    entityName="Collection"
                                    entityId={entity?.id}
                                    {...field}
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
                    entityType="Collection"
                    control={form.control}
                    disabled={isReadOnly}
                />
                <PageBlock column="main" blockId="filters" title={<Trans>Filters</Trans>}>
                    <FormFieldWrapper
                        control={form.control}
                        name="inheritFilters"
                        label={<Trans>Inherit filters</Trans>}
                        description={
                            <Trans>
                                If enabled, the filters will be inherited from the parent collection and
                                combined with the filters set on this collection.
                            </Trans>
                        }
                        render={({ field }) => (
                            <Switch
                                checked={field.value}
                                onCheckedChange={field.onChange}
                                disabled={isReadOnly}
                            />
                        )}
                    />
                    <FormFieldWrapper
                        control={form.control}
                        name="filters"
                        render={({ field }) => (
                            <fieldset disabled={isReadOnly} className="contents">
                                <CollectionFiltersSelector
                                    value={field.value ?? []}
                                    onChange={field.onChange}
                                    onValidityChange={setFiltersArgsValid}
                                />
                            </fieldset>
                        )}
                    />
                </PageBlock>
                <AssetsBlockAnchor column="side" blockId="assets" />
                <PageBlock column="main" blockId="contents" layout="bare">
                    {shouldPreviewContents || creatingNewEntity ? (
                        <CollectionContentsPreviewTable
                            parentId={entity?.parent?.id}
                            filters={currentFiltersValue ?? []}
                            inheritFilters={currentInheritFiltersValue ?? false}
                            applying={pendingFilterApplication}
                            title={<Trans>Contents</Trans>}
                        />
                    ) : (
                        <CollectionContentsTable collectionId={entity?.id} title={<Trans>Contents</Trans>} />
                    )}
                </PageBlock>
            </PageLayout>
        </Page>
    );
}
