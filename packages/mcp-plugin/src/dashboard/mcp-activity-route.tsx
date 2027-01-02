import { Trans } from '@lingui/react/macro';
import {
    DashboardRouteDefinition,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
    PermissionGuard,
} from '@vendure/dashboard';

import { ActivityBlock } from './components/activity-block';
import { StorePickerItem, StoreScope } from './components/store-scope';

export const mcpActivityRoute: DashboardRouteDefinition = {
    navMenuItem: {
        sectionId: 'mcp-server',
        id: 'mcp-server-activity',
        url: '/mcp-server/activity',
        title: /* i18n*/ 'Activity',
        order: 300,
        requiresPermission: 'ReadMcpServer',
    },
    path: '/mcp-server/activity',
    loader: () => ({ breadcrumb: () => <Trans>Activity</Trans> }),
    component: route => (
        <StoreScope route={route}>
            <Page pageId="mcp-server-activity">
                <PageTitle>
                    <Trans>Activity</Trans>
                </PageTitle>
                <PageActionBar>
                    <StorePickerItem />
                </PageActionBar>
                <PermissionGuard requires={['ReadMcpServer']}>
                    <PageLayout>
                        <PageBlock column="full" blockId="mcp-activity">
                            <ActivityBlock />
                        </PageBlock>
                    </PageLayout>
                </PermissionGuard>
            </Page>
        </StoreScope>
    ),
};
