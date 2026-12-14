import { BooleanDisplayBadge } from '@/vdb/components/data-display/boolean.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { RoleCodeLabel } from '@/vdb/components/shared/role-code-label.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { NoMembersIllustration } from '@/vdb/components/ui/illustrations.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { administratorListDocument } from './administrators.graphql.js';
import { DeleteAdministratorsBulkAction } from './components/administrator-bulk-actions.js';

export const Route = createFileRoute('/_authenticated/_administrators/administrators')({
    component: AdministratorListPage,
    loader: () => ({ breadcrumb: () => <Trans>Administrators</Trans> }),
});

function AdministratorListPage() {
    const { t } = useLingui();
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
                enabled: {
                    meta: { dependencies: ['user'] },
                    header: () => <Trans>Enabled</Trans>,
                    cell: ({ row }) => <BooleanDisplayBadge value={row.original.user.enabled} />,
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
                enabled: true,
            }}
            defaultColumnOrder={['name', 'emailAddress', 'enabled', 'roles']}
            bulkActions={[
                {
                    component: DeleteAdministratorsBulkAction,
                },
            ]}
        >
            <ActionBarItem itemId="create-button" requiresPermission={['CreateAdministrator']}>
                <Button render={<Link to="./new" />}>
                    <PlusIcon />
                    New Administrator
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
