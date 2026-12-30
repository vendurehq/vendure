import {
    ActionBarItem,
    AnyRoute,
    DashboardScope,
    LocalScopeProvider,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
    PickAStorePrompt,
    ScopeStorePicker,
    useScope,
} from '@vendure/dashboard';

/** The example of "Pages that work in one Store" in the "Creating Pages" guide. */
export function StorePage({ route }: Readonly<{ route: AnyRoute }>) {
    // The Store is kept in the URL, such as `?store=2`, so a link or a reload opens the page in it
    const search = route.useSearch();
    const navigate = route.useNavigate();
    const setPageScope = (scope: DashboardScope) => navigate({ search: { ...search, store: scope.storeId } });

    return (
        <LocalScopeProvider
            scope={search.store ? { kind: 'STORE', storeId: String(search.store) } : undefined}
            onScopeChange={setPageScope}
        >
            <Page pageId="store-page">
                <PageTitle>Store page</PageTitle>
                <PageActionBar>
                    <ActionBarItem itemId="store-picker">
                        <ScopeStorePicker />
                    </ActionBarItem>
                </PageActionBar>
                <PageLayout>
                    <PageBlock column="main" blockId="store-currency">
                        <StoreCurrency />
                    </PageBlock>
                </PageLayout>
            </Page>
        </LocalScopeProvider>
    );
}

function StoreCurrency() {
    const { store, market } = useScope();
    if (!store) {
        return <PickAStorePrompt message="Pick a Store to see its currency" />;
    }
    return (
        <p>
            {store.code} sells in {market?.currencyCode}
        </p>
    );
}
