import { requireGeneratedCode, SlugInput } from '@/vdb/components/data-input/index.js';
import { PageBreadcrumb } from '@/vdb/components/layout/generated-breadcrumbs.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { TranslatableFormFieldWrapper } from '@/vdb/components/shared/translatable-form-field.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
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
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import type { UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import { PageStoreLabel } from '../../../common/page-store-label.js';
import { StoreSearchScope, useLocalStoreSearch } from '../../../common/store-search-scope.js';
import {
    getLocationStoreScope,
    getLocationStoreSearch,
    storeSearchRouteOptions,
} from '../../../common/store-search.js';

import {
    createFacetValueDocument,
    facetValueDetailDocument,
    updateFacetValueDocument,
} from './facets.graphql.js';

const pageId = 'facet-value-detail';

export const Route = createFileRoute('/_authenticated/_facets/facets_/$facetId/values_/$id')({
    component: FacetValueDetailRoute,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'main-form', translated: true },
                {
                    column: 'main',
                    blockId: 'custom-fields',
                    content: 'custom-fields',
                    entityType: 'FacetValue',
                },
            ],
        },
    },
    ...storeSearchRouteOptions,
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: facetValueDetailDocument,
        localScope: getLocationStoreScope,
        breadcrumb(isNew, entity, location) {
            const facetName = entity?.facet.name ?? 'Facet Value';
            const breadcrumb: PageBreadcrumb[] = [{ path: '/facets', label: <Trans>Facets</Trans> }];
            if (isNew) {
                breadcrumb.push(<Trans>New facet value</Trans>);
            } else if (entity) {
                breadcrumb.push(
                    {
                        path: `/facets/${entity?.facet.id}`,
                        label: facetName,
                        search: getLocationStoreSearch(location),
                    },
                    entity.name,
                );
            }
            return breadcrumb;
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

/** The facet value page reads and saves the facet value in the Store of its `store` search param. */
function FacetValueDetailRoute() {
    return (
        <StoreSearchScope>
            <FacetValueDetailPage />
        </StoreSearchScope>
    );
}

function FacetValueDetailPage() {
    const params = Route.useParams();
    const navigate = useNavigate();
    const storeSearch = useLocalStoreSearch();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();

    const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
        pageId,
        queryDocument: facetValueDetailDocument,
        createDocument: createFacetValueDocument,
        updateDocument: updateFacetValueDocument,
        transformUpdateInput: dropUnchangedTranslationRows((): UseFormReturn<any> => form),
        extendSchema: creatingNewEntity ? requireGeneratedCode : undefined,
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                code: entity.code,
                name: entity.name,
                translations: entity.translations.map(translation => ({
                    id: translation.id,
                    languageCode: translation.languageCode,
                    name: translation.name,
                    customFields: (translation as any).customFields,
                })),
                customFields: entity.customFields as any,
            };
        },
        transformCreateInput: (value): any => {
            return {
                ...value,
                facetId: params.facetId,
            };
        },
        params: { id: params.id },
        onSuccess: async data => {
            toast(
                creatingNewEntity ? t`Successfully created facet value` : t`Successfully updated facet value`,
            );
            resetForm();
            const created = Array.isArray(data) ? data[0] : data;
            if (creatingNewEntity && created) {
                await navigate({
                    to: `../$id`,
                    params: { id: (created as any).id },
                    search: storeSearch ?? {},
                });
            }
        },
        onError: err => {
            toast(creatingNewEntity ? t`Failed to create facet value` : t`Failed to update facet value`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>
                {creatingNewEntity ? <Trans>New facet value</Trans> : ((entity as any)?.name ?? '')}
            </PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="store-label">
                    <PageStoreLabel />
                </ActionBarItem>
                <ActionBarItem itemId="save-button" requiresPermission={['UpdateProduct', 'UpdateCatalog']}>
                    <Button
                        type="submit"
                        disabled={!form.formState.isDirty || !form.formState.isValid || isPending}
                    >
                        {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                <PageBlock column="main" blockId="main-form">
                    <DetailFormGrid>
                        <TranslatableFormFieldWrapper
                            control={form.control}
                            name="name"
                            label={<Trans>Name</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="code"
                            label={<Trans>Code</Trans>}
                            render={({ field }) => (
                                <SlugInput
                                    fieldName="code"
                                    watchFieldName="name"
                                    entityName="FacetValue"
                                    entityId={entity?.id}
                                    {...field}
                                />
                            )}
                        />
                    </DetailFormGrid>
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="FacetValue" control={form.control} />
            </PageLayout>
        </Page>
    );
}
