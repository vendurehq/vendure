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

import { GrantsBlock } from './components/grants-block';
import { StorePickerItem, StoreScope } from './components/store-scope';

export const mcpGrantsRoute: DashboardRouteDefinition = {
    navMenuItem: {
        sectionId: 'mcp-server',
        id: 'mcp-server-grants',
        url: '/mcp-server/grants',
        title: /* i18n*/ 'Grants',
        order: 400,
        requiresPermission: 'ReadMcpServer',
    },
    path: '/mcp-server/grants',
    loader: () => ({ breadcrumb: () => <Trans>Grants</Trans> }),
    component: route => (
        <StoreScope route={route}>
            <Page pageId="mcp-server-grants">
                <PageTitle>
                    <Trans>Grants</Trans>
                </PageTitle>
                <PageActionBar>
                    <StorePickerItem />
                </PageActionBar>
                <PermissionGuard requires={['ReadMcpServer']}>
                    <PageLayout>
                        <PageBlock column="full" blockId="mcp-grants">
                            <GrantsBlock />
                        </PageBlock>
                    </PageLayout>
                </PermissionGuard>
            </Page>
        </StoreScope>
    ),
};
