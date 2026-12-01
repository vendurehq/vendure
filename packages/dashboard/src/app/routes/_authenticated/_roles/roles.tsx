import { ChannelCodeLabel } from '@/vdb/components/shared/channel-code-label.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { RoleCodeLabel } from '@/vdb/components/shared/role-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import { DEFAULT_CHANNEL_CODE, ROLE_EDITOR_ROLE_CODE, SUPER_ADMIN_ROLE_CODE } from '@/vdb/constants.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { Trans } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';
import { ExpandablePermissions } from './components/expandable-permissions.js';
import { DeleteRolesBulkAction } from './components/role-bulk-actions.js';
import { roleListQuery } from './roles.graphql.js';

export const Route = createFileRoute('/_authenticated/_roles/roles')({
    component: RoleListPage,
    loader: () => ({ breadcrumb: () => <Trans>Roles</Trans> }),
});

const SYSTEM_ROLES = [SUPER_ADMIN_ROLE_CODE, ROLE_EDITOR_ROLE_CODE];

function RoleListPage() {
    return (
        <ListPage
            pageId="role-list"
            title={<Trans>Roles</Trans>}
            listQuery={roleListQuery}
            route={Route}
            defaultVisibility={{
                description: true,
                code: true,
                channel: true,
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
                channel: {
                    header: () => <Trans>Owner</Trans>,
                    cell: ({ row }) => {
                        const channel = row.original.channel;
                        if (!channel) {
                            return null;
                        }
                        // A Role owned by the default channel can be assigned on every channel
                        return channel.code === DEFAULT_CHANNEL_CODE ? (
                            <Trans>Shared</Trans>
                        ) : (
                            <ChannelCodeLabel code={channel.code} />
                        );
                    },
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
            <ActionBarItem itemId="create-button" requiresPermission={['CreateRole']}>
                <Button render={<Link to="./new" />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Role</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
