import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Textarea } from '@/vdb/components/ui/textarea.js';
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
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';

import { NewEntityOwnerPicker } from '../../../common/owner/new-entity-owner-picker.js';
import { NewEntityOwner, useNewEntityOwner } from '../../../common/owner/use-new-entity-owner.js';
import { getStoreSearchScope, validateStoreSearch } from '../../../common/store-search.js';
import { RoleOwnerKind } from '../_roles/utils/role-owner.js';

import {
    createStockLocationDocument,
    stockLocationDetailQuery,
    updateStockLocationDocument,
} from './stock-locations.graphql.js';

const pageId = 'stock-location-detail';

/** A StockLocation is owned by a Store or a Seller, never shared. */
const OWNER_KINDS: readonly RoleOwnerKind[] = ['STORE', 'SELLER'];

export const Route = createFileRoute('/_authenticated/_stock-locations/stock-locations_/$id')({
    component: StockLocationDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'main-form', editor: true },
                {
                    column: 'main',
                    blockId: 'custom-fields',
                    content: 'custom-fields',
                    entityType: 'StockLocation',
                },
            ],
        },
    },
    // A record created in another Store than the Dashboard's opens with that Store
    validateSearch: validateStoreSearch,
    loaderDeps: ({ search }) => ({ store: search.store }),
    loader: detailPageRouteLoader({
        pageId,
        localScope: location => getStoreSearchScope(validateStoreSearch(location.search).store),
        queryDocument: stockLocationDetailQuery,
        breadcrumb(isNew, entity) {
            return [
                { path: '/stock-locations', label: <Trans>Stock Locations</Trans> },
                isNew ? <Trans>New stock location</Trans> : entity?.name,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function StockLocationDetailPage() {
    const params = Route.useParams();
    const { store } = Route.useSearch();
    const newOwner = useNewEntityOwner({
        kinds: OWNER_KINDS,
        isNew: params.id === NEW_ENTITY_PATH,
        store,
    });
    return (
        <LocalScopeProvider scope={newOwner.pageScope}>
            <StockLocationDetail newOwner={newOwner} />
        </LocalScopeProvider>
    );
}

function StockLocationDetail({ newOwner }: Readonly<{ newOwner: NewEntityOwner }>) {
    const params = Route.useParams();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();

    const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
        pageId,
        queryDocument: stockLocationDetailQuery,
        createDocument: createStockLocationDocument,
        updateDocument: updateStockLocationDocument,
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                name: entity.name,
                description: entity.description,
                customFields: entity.customFields,
            };
        },
        // The generated form would send the first OwnerKind, GLOBAL, which a StockLocation can't
        // have. The owner is the one picked on the page. Without one, it is the active Store.
        transformCreateInput: values => {
            const { owner: _owner, ...input } = values as typeof values & { owner?: unknown };
            return { ...input, owner: newOwner.ownerInput };
        },
        params: { id: params.id },
        onSuccess: async data => {
            toast.success(
                creatingNewEntity
                    ? t`Successfully created stock location`
                    : t`Successfully updated stock location`,
            );
            resetForm();
            if (creatingNewEntity) {
                await navigate({ to: `../$id`, params: { id: data.id }, search: newOwner.createdSearch });
            }
        },
        onError: err => {
            toast.error(
                creatingNewEntity ? t`Failed to create stock location` : t`Failed to update stock location`,
                {
                    description: err instanceof Error ? err.message : 'Unknown error',
                },
            );
        },
    });

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>
                {creatingNewEntity ? <Trans>New stock location</Trans> : (entity?.name ?? '')}
            </PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="save-button" requiresPermission={['UpdateStockLocation']}>
                    <Button
                        type="submit"
                        disabled={
                            !form.formState.isDirty ||
                            !form.formState.isValid ||
                            isPending ||
                            !newOwner.isComplete
                        }
                    >
                        {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                {newOwner.canPickOwner && (
                    <PageBlock column="side" blockId="owner" title={<Trans>Owner</Trans>}>
                        <NewEntityOwnerPicker newOwner={newOwner} />
                    </PageBlock>
                )}
                <PageBlock column="main" blockId="main-form">
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            label={<Trans>Name</Trans>}
                            name="name"
                            render={({ field }) => <Input {...field} />}
                        />
                        <div></div>
                    </DetailFormGrid>
                    <FormFieldWrapper
                        control={form.control}
                        name="description"
                        label={<Trans>Description</Trans>}
                        render={({ field }) => <Textarea {...field} />}
                    />
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="StockLocation" control={form.control} />
            </PageLayout>
        </Page>
    );
}
