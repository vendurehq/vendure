import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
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
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';

import { NewEntityOwnerPicker } from '../../../common/owner/new-entity-owner-picker.js';
import { NewEntityOwnerScope } from '../../../common/owner/new-entity-owner-scope.js';
import { NewEntityOwner } from '../../../common/owner/use-new-entity-owner.js';
import { getLocationStoreScope, storeSearchRouteOptions } from '../../../common/store-search.js';

import { CustomerGroupMembersTable } from './components/customer-group-members-table.js';
import {
    createCustomerGroupDocument,
    customerGroupDetailDocument,
    updateCustomerGroupDocument,
} from './customer-groups.graphql.js';

const pageId = 'customer-group-detail';

export const Route = createFileRoute('/_authenticated/_customer-groups/customer-groups_/$id')({
    component: CustomerGroupDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'main-form' },
                {
                    column: 'main',
                    blockId: 'custom-fields',
                    content: 'custom-fields',
                    entityType: 'CustomerGroup',
                },
                { column: 'main', blockId: 'customers', content: 'table' },
            ],
        },
    },
    // A group is in the customer pool of a Store. A new group opens in the Store it was created in,
    // so that the page reads the group, and finds the customers to add, in that pool.
    ...storeSearchRouteOptions,
    loader: detailPageRouteLoader({
        pageId,
        localScope: getLocationStoreScope,
        queryDocument: customerGroupDetailDocument,
        breadcrumb: (isNew, entity) => [
            { path: '/customer-groups', label: <Trans>Customer Groups</Trans> },
            isNew ? <Trans>New customer group</Trans> : entity?.name,
        ],
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

/** A new group joins the customer pool of a Store. */
const GROUP_STORE_KINDS = ['STORE'] as const;

function CustomerGroupDetailPage() {
    // With one pool, the server finds it without a Store
    const hasSeveralCustomerPools = (useServerConfig()?.customerPoolCount ?? 1) > 1;
    return (
        <NewEntityOwnerScope kinds={GROUP_STORE_KINDS} needsOwner={hasSeveralCustomerPools}>
            {newOwner => <CustomerGroupDetail newOwner={newOwner} />}
        </NewEntityOwnerScope>
    );
}

function CustomerGroupDetail({ newOwner }: Readonly<{ newOwner: NewEntityOwner }>) {
    const params = Route.useParams();
    const search = Route.useSearch();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();

    const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
        pageId,
        queryDocument: customerGroupDetailDocument,
        createDocument: createCustomerGroupDocument,
        updateDocument: updateCustomerGroupDocument,
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                name: entity.name,
                customFields: entity.customFields,
            };
        },
        params: { id: params.id },
        onSuccess: async data => {
            toast.success(
                creatingNewEntity
                    ? t`Successfully created customer group`
                    : t`Successfully updated customer group`,
            );
            resetForm();
            if (creatingNewEntity && data?.id) {
                await navigate({
                    to: `../$id`,
                    params: { id: data.id },
                    search: newOwner.createdSearch ?? search,
                });
            }
        },
        onError: err => {
            toast.error(
                creatingNewEntity ? t`Failed to create customer group` : t`Failed to update customer group`,
                {
                    description: err instanceof Error ? err.message : 'Unknown error',
                },
            );
        },
    });

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>
                {creatingNewEntity ? <Trans>New customer group</Trans> : (entity?.name ?? '')}
            </PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="save-button" requiresPermission={['UpdateCustomerGroup']}>
                    <Button
                        type="submit"
                        disabled={
                            !newOwner.isComplete ||
                            !form.formState.isDirty ||
                            !form.formState.isValid ||
                            isPending
                        }
                    >
                        {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                {newOwner.canPickOwner && (
                    <PageBlock column="side" blockId="store" title={<Trans>Store</Trans>}>
                        <NewEntityOwnerPicker newOwner={newOwner} />
                        <p className="text-sm text-muted-foreground mt-2">
                            <Trans>The customer group joins the customer pool of this Store.</Trans>
                        </p>
                    </PageBlock>
                )}
                <PageBlock column="main" blockId="main-form">
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="name"
                            label={<Trans>Name</Trans>}
                            render={({ field }) => <Input placeholder="" {...field} />}
                        />
                    </DetailFormGrid>
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="CustomerGroup" control={form.control} />
                {entity && (
                    <PageBlock column="main" blockId="customers" layout="bare">
                        <CustomerGroupMembersTable
                            customerGroupId={entity?.id}
                            title={<Trans>Customers</Trans>}
                        />
                    </PageBlock>
                )}
            </PageLayout>
        </Page>
    );
}
