import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { RoleCodeLabel } from '@/vdb/components/shared/role-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ROLE_EDITOR_ROLE_CODE, SUPER_ADMIN_ROLE_CODE } from '@/vdb/constants.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { Trans } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { RoleOwnerLabel } from '../../../common/owner/role-owner-label.js';

import { ExpandablePermissions } from './components/expandable-permissions.js';
import { DeleteRolesBulkAction } from './components/role-bulk-actions.js';
import { useNewRoleOwner } from './hooks/use-new-role-owner.js';
import { roleListQuery } from './roles.graphql.js';

export const Route = createFileRoute('/_authenticated/_roles/roles')({
    component: RoleListPage,
    loader: () => ({ breadcrumb: () => <Trans>Roles</Trans> }),
});

const SYSTEM_ROLES = [SUPER_ADMIN_ROLE_CODE, ROLE_EDITOR_ROLE_CODE];

function RoleListPage() {
    // Shown when the user holds CreateRole anywhere, not only in the Dashboard's scope
    const { canCreate } = useNewRoleOwner();
    return (
        <ListPage
            pageId="role-list"
            title={<Trans>Roles</Trans>}
            listQuery={roleListQuery}
            route={Route}
            defaultVisibility={{
                description: true,
                code: true,
                owner: true,
                permissions: true,
            }}
            customizeColumns={{
                code: {
                    cell: ({ row }) => {
                        return (
                            <DetailPageButton
                                id={row.original.id}
                                label={<RoleCodeLabel code={row.original.code} />}
                                disabled={SYSTEM_ROLES.includes(row.original.code)}
                            />
                        );
                    },
                },
                owner: {
                    header: () => <Trans>Owner</Trans>,
                    cell: ({ row }) => <RoleOwnerLabel owner={row.original.owner} />,
                },
                permissions: {
                    meta: { width: '20rem' },
                    cell: ({ row }) => {
                        if (SYSTEM_ROLES.includes(row.original.code)) {
                            return (
                                <span className="text-muted-foreground">
                                    <Trans>This is a default Role and cannot be modified</Trans>
                                </span>
                            );
                        }

                        return <ExpandablePermissions role={row.original} />;
                    },
                },
            }}
            bulkActions={[
                {
                    component: DeleteRolesBulkAction,
                },
            ]}
        >
            {canCreate && (
                <ActionBarItem itemId="create-button">
                    <Button render={<Link to="./new" />}>
                        <PlusIcon className="mr-2 h-4 w-4" />
                        <Trans>New Role</Trans>
                    </Button>
                </ActionBarItem>
            )}
        </ListPage>
    );
}
