import {
    ActionBarItem,
    Button,
    defineDashboardExtension,
    Page,
    PageActionBar,
    PageTitle,
} from '@vendure/dashboard';

const PAGE_ID = 'action-bar-test';

/** A page with a wide item that stays on mobile, and the buttons of an extension beside its own. */
export function ActionBarTestPage() {
    return (
        <Page pageId={PAGE_ID}>
            <PageTitle>Action bar test</PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="store-picker" showOnMobile>
                    <Button variant="outline">Store a-store-with-a-long-name</Button>
                </ActionBarItem>
                <ActionBarItem itemId="create-button">
                    <Button>New record</Button>
                </ActionBarItem>
            </PageActionBar>
        </Page>
    );
}

defineDashboardExtension({
    actionBarItems: [
        {
            pageId: PAGE_ID,
            id: 'sync-inventory',
            component: () => <Button variant="outline">Sync inventory</Button>,
        },
        {
            pageId: PAGE_ID,
            id: 'export-records',
            component: () => <Button variant="outline">Export records</Button>,
        },
        {
            pageId: PAGE_ID,
            id: 'store-help',
            position: { itemId: 'store-picker', order: 'after' },
            component: () => <Button variant="outline">Help</Button>,
        },
    ],
});
