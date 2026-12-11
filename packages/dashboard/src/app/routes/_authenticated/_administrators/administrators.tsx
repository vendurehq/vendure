import { DataTableCellComponent } from '@/vdb/components/data-table/types.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { RoleCodeLabel } from '@/vdb/components/shared/role-code-label.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { NoMembersIllustration } from '@/vdb/components/ui/illustrations.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';
import { administratorListDocument } from './administrators.graphql.js';
import { DeleteAdministratorsBulkAction } from './components/administrator-bulk-actions.js';
import {
    AdministratorInviteActions,
    AdministratorInviteValue,
    AdministratorStatusBadge,
    useAdministratorSignInOptions,
} from './components/administrator-invite.js';

export const Route = createFileRoute('/_authenticated/_administrators/administrators')({
    component: AdministratorListPage,
    loader: () => ({ breadcrumb: () => <Trans>Administrators</Trans> }),
});

type AdministratorInviteRow = { id: string; invite?: AdministratorInviteValue | null };

function StatusHeader() {
    return <Trans>Status</Trans>;
}

function EmptyHeader() {
    return null;
}

const StatusCell: DataTableCellComponent<AdministratorInviteRow> = ({ row }) => (
    <AdministratorStatusBadge invite={row.original.invite} />
);

const InviteActionsCell: DataTableCellComponent<AdministratorInviteRow> = ({ row }) => {
    const { refetchPaginatedList } = usePaginatedList();
    if (!row.original.invite) {
        return null;
    }
    return (
        <AdministratorInviteActions
            administratorId={row.original.id}
            onResent={refetchPaginatedList}
            onRevoked={refetchPaginatedList}
        />
    );
};

function AdministratorListPage() {
    const { t } = useLingui();
    const { canCreate } = useAdministratorSignInOptions();
    return (
        <ListPage
            pageId="administrator-list"
            emptyStateIllustration={<NoMembersIllustration />}
            title={<Trans>Administrators</Trans>}
            listQuery={administratorListDocument}
            route={Route}
            searchPlaceholder={t`Search administrators...`}
            onSearchTermChange={searchTerm => {
                return searchTerm
                    ? {
                          _or: [
                              { firstName: { contains: searchTerm } },
                              { lastName: { contains: searchTerm } },
                              { emailAddress: { contains: searchTerm } },
                          ],
                      }
                    : {};
            }}
            additionalColumns={{
                name: {
                    meta: { dependencies: ['id', 'firstName', 'lastName'] },
                    header: () => <Trans>Name</Trans>,
                    cell: ({ row }) => (
                        <DetailPageButton
                            id={row.original.id}
                            label={`${row.original.firstName} ${row.original.lastName}`}
                        />
                    ),
                },
                roles: {
                    meta: { dependencies: ['user'] },
                    header: () => <Trans>Roles</Trans>,
                    cell: ({ row }) => {
                        return (
                            <div className="flex flex-wrap gap-2">
                                {row.original.user?.roles.map(role => {
                                    return (
                                        <Badge variant="default" key={role.id}>
                                            <RoleCodeLabel code={role.code} />
                                        </Badge>
                                    );
                                })}
                            </div>
                        );
                    },
                },
                status: {
                    meta: { dependencies: ['invite'] },
                    header: StatusHeader,
                    cell: StatusCell,
                },
                inviteActions: {
                    meta: { dependencies: ['id', 'invite'] },
                    header: EmptyHeader,
                    cell: InviteActionsCell,
                },
            }}
            customizeColumns={{
                emailAddress: {
                    header: () => <Trans>Identifier</Trans>,
                    cell: ({ row }) => {
                        return <div>{row.original.emailAddress}</div>;
                    },
                },
            }}
            defaultVisibility={{
                emailAddress: true,
                name: true,
                status: true,
                inviteActions: true,
            }}
            defaultColumnOrder={['name', 'emailAddress', 'roles', 'status', 'inviteActions']}
            bulkActions={[
                {
                    component: DeleteAdministratorsBulkAction,
                },
            ]}
        >
            {canCreate && (
                <ActionBarItem itemId="create-button" requiresPermission={['CreateAdministrator']}>
                    <Button render={<Link to="./new" />}>
                        <PlusIcon />
                        <Trans>New Administrator</Trans>
                    </Button>
                </ActionBarItem>
            )}
        </ListPage>
    );
}
