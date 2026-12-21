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
import { usePermissionScopesByName } from '@/vdb/hooks/use-permission-scopes-by-name.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';

import { RoleOwnerLabel } from '../../../common/owner/role-owner-label.js';
import { RoleOwnerPicker } from '../../../common/owner/role-owner-picker.js';
import { permissionsForOwner } from '../../../common/owner/role-owner.js';

import { PermissionsTableGrid } from './components/permissions-table-grid.js';
import { useNewRoleOwner } from './hooks/use-new-role-owner.js';
import { createRoleDocument, roleDetailDocument, updateRoleDocument } from './roles.graphql.js';

const pageId = 'role-detail';

export const Route = createFileRoute('/_authenticated/_roles/roles_/$id')({
    component: RoleDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'main-form' },
                { column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'Role' },
                { column: 'main', blockId: 'permissions', content: 'list', rows: 6 },
            ],
        },
    },
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: roleDetailDocument,
        breadcrumb(isNew, entity) {
            return [
                { path: '/roles', label: <Trans>Roles</Trans> },
                isNew ? <Trans>New role</Trans> : entity?.description,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function RoleDetailPage() {
    const params = Route.useParams();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();
    const newOwner = useNewRoleOwner();
    const scopesByName = usePermissionScopesByName();

    const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
        pageId,
        queryDocument: roleDetailDocument,
        createDocument: createRoleDocument,
        createRequestHeaders: newOwner.requestHeaders,
        // The grid hides the permissions which don't apply for the owner, but keeps those ticked
        // before the owner changed, which the server would refuse
        transformCreateInput: input => ({
            ...input,
            permissions: permissionsForOwner(
                input.permissions,
                newOwner.owner?.kind ?? 'GLOBAL',
                scopesByName,
            ) as typeof input.permissions,
        }),
        updateDocument: updateRoleDocument,
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                code: entity.code,
                description: entity.description,
                permissions: entity.permissions,
                customFields: entity.customFields,
            };
        },
        params: { id: params.id },
        onSuccess: async data => {
            toast.success(creatingNewEntity ? t`Successfully created role` : t`Successfully updated role`);
            resetForm();
            if (creatingNewEntity) {
                await navigate({ to: `../$id`, params: { id: data.id } });
            }
        },
        onError: err => {
            toast.error(creatingNewEntity ? t`Failed to create role` : t`Failed to update role`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });

    // A new Role gets the owner picked on the page (see `useNewRoleOwner`); an existing one keeps
    // its owner
    const owner: RoleScope | undefined = creatingNewEntity ? newOwner.owner : entity?.owner;
    const ownerKind = owner?.kind ?? 'GLOBAL';

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{creatingNewEntity ? <Trans>New role</Trans> : (entity?.description ?? '')}</PageTitle>
            <PageActionBar>
                {/* A new Role needs CreateRole for one of the owners offered, not in the Dashboard's scope */}
                {(!creatingNewEntity || newOwner.canCreate) && (
                    <ActionBarItem
                        itemId="save-button"
                        requiresPermission={creatingNewEntity ? undefined : ['UpdateRole']}
                    >
                        <Button
                            type="submit"
                            disabled={
                                !form.formState.isDirty ||
                                !form.formState.isValid ||
                                isPending ||
                                (creatingNewEntity && !newOwner.isComplete)
                            }
                        >
                            {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                        </Button>
                    </ActionBarItem>
                )}
            </PageActionBar>
            <PageLayout>
                <PageBlock column="main" blockId="main-form">
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="description"
                            label={<Trans>Description</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="code"
                            label={<Trans>Code</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                    </DetailFormGrid>
                    {creatingNewEntity && newOwner.canPickOwner && (
                        <div className="mt-4 max-w-md">
                            <RoleOwnerPicker
                                owner={newOwner.owner}
                                onKindChange={newOwner.setOwnerKind}
                                onChange={newOwner.setOwner}
                                kinds={newOwner.kinds}
                                storeIds={newOwner.storeIds}
                                sellerIds={newOwner.sellerIds}
                            />
                        </div>
                    )}
                    {owner && (!creatingNewEntity || newOwner.isComplete) && (
                        <p className="text-sm text-muted-foreground mt-4" data-testid="role-owner-note">
                            {owner.kind === 'GLOBAL' ? (
                                creatingNewEntity ? (
                                    <Trans>
                                        This role will be shared, so it can be assigned in every Store and for
                                        every Seller.
                                    </Trans>
                                ) : (
                                    <Trans>
                                        This is a shared role. It can be assigned in every Store and for every
                                        Seller.
                                    </Trans>
                                )
                            ) : creatingNewEntity ? (
                                <Trans>
                                    This role will be owned by <RoleOwnerLabel owner={owner} /> and can only
                                    be assigned there.
                                </Trans>
                            ) : (
                                <Trans>
                                    This role is owned by <RoleOwnerLabel owner={owner} /> and can only be
                                    assigned there.
                                </Trans>
                            )}
                        </p>
                    )}
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="Role" control={form.control} />
                <PageBlock column="main" blockId="permissions">
                    <FormFieldWrapper
                        control={form.control}
                        name="permissions"
                        label={<Trans>Permissions</Trans>}
                        render={({ field }) => (
                            <PermissionsTableGrid
                                value={field.value ?? []}
                                onChange={value => field.onChange(value)}
                                ownerKind={ownerKind}
                            />
                        )}
                    />
                </PageBlock>
            </PageLayout>
        </Page>
    );
}
