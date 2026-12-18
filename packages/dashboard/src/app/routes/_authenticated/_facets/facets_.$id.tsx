import { requireGeneratedCode, SlugInput } from '@/vdb/components/data-input/index.js';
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
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import type { UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import { PageStoreLabel } from '../../../common/page-store-label.js';
import { StoreSearchScope, useLocalStoreSearch } from '../../../common/store-search-scope.js';
import { getLocationStoreScope, storeSearchRouteOptions } from '../../../common/store-search.js';

import { FacetValuesTable } from './components/facet-values-table.js';
import { createFacetDocument, facetDetailDocument, updateFacetDocument } from './facets.graphql.js';

const pageId = 'facet-detail';

export const Route = createFileRoute('/_authenticated/_facets/facets_/$id')({
    component: FacetDetailRoute,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'side', blockId: 'privacy', content: 'list', rows: 3 },
                { column: 'main', blockId: 'main-form', translated: true },
                { column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'Facet' },
                { column: 'main', blockId: 'facet-values', content: 'table' },
            ],
        },
    },
    ...storeSearchRouteOptions,
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: facetDetailDocument,
        localScope: getLocationStoreScope,
        breadcrumb(isNew, entity) {
            return [
                { path: '/facets', label: <Trans>Facets</Trans> },
                isNew ? <Trans>New facet</Trans> : entity?.name,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

/** The facet page reads and saves the facet in the Store of its `store` search param. */
function FacetDetailRoute() {
    return (
        <StoreSearchScope>
            <FacetDetailPage />
        </StoreSearchScope>
    );
}

function FacetDetailPage() {
    const params = Route.useParams();
    const navigate = useNavigate();
    const storeSearch = useLocalStoreSearch();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();

    const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
        pageId,
        queryDocument: facetDetailDocument,
        createDocument: createFacetDocument,
        updateDocument: updateFacetDocument,
        transformUpdateInput: dropUnchangedTranslationRows((): UseFormReturn<any> => form),
        extendSchema: creatingNewEntity ? requireGeneratedCode : undefined,
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                isPrivate: entity.isPrivate,
                code: entity.code,
                translations: entity.translations.map(translation => ({
                    id: translation.id,
                    languageCode: translation.languageCode,
                    name: translation.name,
                    customFields: (translation as any).customFields,
                })),
                values: [],
                customFields: entity.customFields,
            };
        },
        transformCreateInput: values => {
            return {
                ...values,
                values: [],
            };
        },
        params: { id: params.id },
        onSuccess: async data => {
            toast(creatingNewEntity ? t`Successfully created facet` : t`Successfully updated facet`);
            resetForm();
            if (creatingNewEntity) {
                await navigate({ to: `../$id`, params: { id: data.id }, search: storeSearch ?? {} });
            }
        },
        onError: err => {
            toast(creatingNewEntity ? t`Failed to create facet` : t`Failed to update facet`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });
    // Only the owner, or a global admin, may edit it
    const { isReadOnly, owner } = useEditableBaseData(entity?.owner, ['UpdateCatalog', 'UpdateFacet']);

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{creatingNewEntity ? <Trans>New facet</Trans> : (entity?.name ?? '')}</PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="store-label">
                    <PageStoreLabel />
                </ActionBarItem>
                <ActionBarItem itemId="save-button" requiresPermission={['UpdateProduct', 'UpdateCatalog']}>
                    <Button
                        type="submit"
                        disabled={
                            isReadOnly || !form.formState.isDirty || !form.formState.isValid || isPending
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
                        description={<Trans>Private facets are not visible in the shop</Trans>}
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
                        <FormFieldWrapper
                            control={form.control}
                            name="code"
                            label={<Trans>Code</Trans>}
                            render={({ field }) => (
                                <SlugInput
                                    fieldName="code"
                                    watchFieldName="name"
                                    entityName="Facet"
                                    entityId={entity?.id}
                                    {...field}
                                    disabled={isReadOnly}
                                />
                            )}
                        />
                    </DetailFormGrid>
                </PageBlock>
                <CustomFieldsPageBlock
                    column="main"
                    entityType="Facet"
                    control={form.control}
                    disabled={isReadOnly}
                />
                {entity && (
                    <PageBlock column="main" blockId="facet-values" layout="bare">
                        <FacetValuesTable
                            facetId={entity?.id}
                            title={<Trans>Facet values</Trans>}
                            readOnly={isReadOnly}
                        />
                    </PageBlock>
                )}
            </PageLayout>
        </Page>
    );
}
