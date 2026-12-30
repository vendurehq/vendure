import { Trans } from '@lingui/react/macro';
import {
    ActionBarItem,
    DashboardRouteDefinition,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
    PermissionGuard,
} from '@vendure/dashboard';

import { ConnectionDialog } from './components/connection-dialog';
import { StatsBlock } from './components/stats-block';
import { StoreScope } from './components/store-scope';

export const mcpOverviewRoute: DashboardRouteDefinition = {
    navMenuItem: {
        sectionId: 'mcp-server',
        id: 'mcp-server-overview',
        url: '/mcp-server/overview',
        title: /* i18n*/ 'Overview',
        order: 100,
        requiresPermission: 'ReadMcpServer',
    },
    path: '/mcp-server/overview',
    loader: () => ({ breadcrumb: () => <Trans>Overview</Trans> }),
    component: route => (
        <StoreScope route={route}>
            <Page pageId="mcp-server-overview">
                <PageTitle>
                    <Trans>MCP Server</Trans>
                </PageTitle>
                <PageActionBar>
                    <ActionBarItem itemId="mcp-connect-client">
                        <ConnectionDialog />
                    </ActionBarItem>
                </PageActionBar>
                <PermissionGuard requires={['ReadMcpServer']}>
                    <PageLayout>
                        <PageBlock column="full" blockId="mcp-stats" title={<Trans>Health & usage</Trans>}>
                            <StatsBlock />
                        </PageBlock>
                    </PageLayout>
                </PermissionGuard>
            </Page>
        </StoreScope>
    ),
};
