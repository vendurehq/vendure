import { Trans } from '@lingui/react/macro';
import {
    ActionBarItem,
    type AnyRoute,
    api,
    DashboardRouteDefinition,
    type DashboardScope,
    LocalScopeProvider,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
    PermissionGuard,
    ScopeStorePicker,
    useQuery,
} from '@vendure/dashboard';
import { useState } from 'react';

import { defaultEmailEditorView, EmailEditorBlock, EmailEditorView } from './components/email-editor-block';
import { EmailListBlock } from './components/email-list-block';
import { EmailOutboxBlock } from './components/email-outbox-block';
import { emailOverviewQuery, EmailOverviewResult } from './email.graphql';

function initialParam(name: string) {
    return new URLSearchParams(window.location.search).get(name) ?? undefined;
}

/** The scope of the `store` search param: the id of a Store, or `all` for all Stores. */
function getPageScope(store: unknown): DashboardScope | undefined {
    if (!store) {
        return undefined;
    }
    return store === 'all' ? { kind: 'GLOBAL' } : { kind: 'STORE', storeId: String(store) };
}

/** The page works in the Store of its `store` search param, or where the administrator works. */
function EmailsPageScope({ route }: Readonly<{ route: AnyRoute }>) {
    const search = route.useSearch();
    const navigate = route.useNavigate();
    return (
        <LocalScopeProvider
            scope={getPageScope(search.store)}
            onScopeChange={(scope: DashboardScope) =>
                void navigate({
                    search: { ...search, store: scope.kind === 'GLOBAL' ? 'all' : scope.storeId },
                })
            }
        >
            <EmailsPage />
        </LocalScopeProvider>
    );
}

function EmailsPage() {
    const [selectedType, setSelectedType] = useState<string | undefined>(() => initialParam('type'));
    // Kept here, not in the editor, which remounts for each email.
    const [editorView, setEditorView] = useState<EmailEditorView>(defaultEmailEditorView);
    const { data } = useQuery<EmailOverviewResult>({
        queryKey: ['emailOverview'],
        queryFn: () => api.query(emailOverviewQuery),
    });
    const emails = data?.emailOverview.emails ?? [];
    const selected = emails.find(e => e.type === selectedType) ?? emails[0];

    const select = (type: string) => {
        setSelectedType(type);
        const url = new URL(window.location.href);
        url.searchParams.set('type', type);
        window.history.replaceState(window.history.state, '', url);
    };

    return (
        <Page pageId="emails">
            <PageTitle>
                <Trans>Emails</Trans>
            </PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="store-picker">
                    <ScopeStorePicker />
                </ActionBarItem>
            </PageActionBar>
            <PermissionGuard requires={['ReadSettings']}>
                <PageLayout>
                    <PageBlock column="side" blockId="email-list" title={<Trans>Emails</Trans>}>
                        <EmailListBlock emails={emails} selectedType={selected?.type} onSelect={select} />
                    </PageBlock>
                    <PageBlock
                        column="main"
                        blockId="email-editor"
                        title={selected ? selected.label : <Trans>Email</Trans>}
                        description={
                            <Trans>Change the wording of this email. The design stays the same.</Trans>
                        }
                    >
                        {selected ? (
                            <EmailEditorBlock
                                key={selected.type}
                                email={selected}
                                initialOrderCode={initialParam('order')}
                                view={editorView}
                                onViewChange={setEditorView}
                            />
                        ) : null}
                    </PageBlock>
                    {data?.emailOverview.devMode ? (
                        <PageBlock
                            column="main"
                            blockId="email-outbox"
                            title={<Trans>Outbox</Trans>}
                            description={<Trans>Emails written by dev mode instead of being sent.</Trans>}
                        >
                            <EmailOutboxBlock />
                        </PageBlock>
                    ) : null}
                </PageLayout>
            </PermissionGuard>
        </Page>
    );
}

export const emailsRoute: DashboardRouteDefinition = {
    navMenuItem: {
        sectionId: 'system',
        id: 'emails',
        url: '/emails',
        title: /* i18n*/ 'Emails',
        order: 450,
        requiresPermission: 'ReadSettings',
    },
    path: '/emails',
    loader: () => ({ breadcrumb: () => <Trans>Emails</Trans> }),
    component: route => <EmailsPageScope route={route} />,
};
