import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    type AnyRoute,
    createMemoryHistory,
    createRootRouteWithContext,
    createRoute,
    createRouter,
    Outlet,
    RouterProvider,
    useLoaderData,
} from '@tanstack/react-router';
import { fireEvent } from '@testing-library/dom';
import React, { useContext, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useForm } from 'react-hook-form';
import { afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { queryClient as appQueryClient } from '../../app/app-providers.js';
import { Route as AuthenticatedRoute } from '../../app/routes/_authenticated.js';
import { Route as LoginRoute } from '../../app/routes/login.js';
import { NavigationConfirmation } from '../components/shared/navigation-confirmation.js';
import { getRememberedTerms } from '../framework/page/remembered-search-terms.js';
import { useAuth } from '../hooks/use-auth.js';
import { useUserSettings } from '../hooks/use-user-settings.js';
import { LS_KEY_SESSION_TOKEN } from '../storage-keys.js';

import { AuthContext, AuthProvider, CURRENT_USER_QUERY_KEY } from './auth.js';
import { UserSettingsProvider } from './user-settings.js';

// What the Dashboard shows after a logout: the login form, without the former administrator.
// Real: AuthProvider, UserSettingsProvider, NavUser, the `_authenticated` and `login` routes and the
// router. Synthetic: the GraphQL client and the layout parts that need the whole app.

const apiMock = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
vi.mock('../graphql/api.js', () => ({ api: apiMock, WITHOUT_SCOPE_HEADERS: {} }));

// The account menu renders inline, with the shared stand-ins. The Log out item keeps its onClick.
vi.mock(
    '@/vdb/components/ui/dropdown-menu.js',
    async () => (await import('./nav-user-test-fixture.js')).dropdownMenu,
);
vi.mock('@/vdb/components/ui/sidebar.js', async () => (await import('./nav-user-test-fixture.js')).sidebar);
vi.mock('@vendure-io/ui/components/atoms/sidebar', async importOriginal => ({
    ...(await importOriginal()),
    SidebarIdentityButton: (await import('./nav-user-test-fixture.js')).Passthrough,
}));
// NavigationConfirmation's dialog shows only while a navigation is blocked
vi.mock('@/vdb/components/ui/dialog.js', async () => {
    const { dialog, Passthrough } = await import('./nav-user-test-fixture.js');
    return {
        ...dialog,
        Dialog: ({ open, children }: { open?: boolean; children?: React.ReactNode }) =>
            open === false ? null : <Passthrough>{children}</Passthrough>,
        DialogContent: Passthrough,
        DialogHeader: Passthrough,
        DialogTitle: Passthrough,
        DialogDescription: Passthrough,
        DialogFooter: Passthrough,
    };
});
vi.mock('@/vdb/components/layout/language-dialog.js', () => ({ LanguageDialog: () => null }));
vi.mock('@/vdb/components/shared/powered-by-vendure.js', () => ({
    MenuBranding: () => null,
    LoginBranding: () => null,
}));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ hasPermissions: () => false }),
}));
vi.mock('@/vdb/hooks/use-display-locale.js', () => ({
    useDisplayLocale: () => ({ humanReadableLanguage: 'English' }),
}));
// The `_authenticated` route renders AppLayout. Here it holds only the real NavUser.
vi.mock('@/vdb/components/layout/app-layout.js', async () => {
    const { NavUser } = await import('@/vdb/components/layout/nav-user.js');
    return {
        AppLayout: () => (
            <div>
                <NavUser />
                <Outlet />
            </div>
        ),
    };
});

// Attached as routeTree.gen.ts does. The root renders an Outlet, as __root.tsx does; it leaves out
// only the document title and HeadContent, which do not take part in routing.
const rootRoute = createRootRouteWithContext<{ auth: AuthContext; queryClient: QueryClient }>()({
    component: Outlet,
});
// What the pages below loaded and showed: the administrator in the router context, and the
// number of loads of the public page
const loaded = {
    profile: [] as Array<string | undefined>,
    shown: [] as Array<string | undefined>,
    status: 0,
};

// A protected page whose loader keeps the administrator it ran for. It stays fresh, so the router
// reuses a cached match of it instead of loading it again.
function Profile() {
    const { adminId } = useLoaderData({ from: '/_authenticated/profile' } as any) as {
        adminId?: string;
    };
    loaded.shown.push(adminId);
    return <h1>Profile of {adminId}</h1>;
}

// A form with unsaved changes, guarded by the Dashboard's navigation blocker
function Draft() {
    const form = useForm({ defaultValues: { name: '' } });
    useEffect(() => form.setValue('name', 'Unsaved', { shouldDirty: true }), [form]);
    // Read in render, as the detail pages do, so that the form state reports the change
    const { isDirty } = form.formState;
    return (
        <>
            <h1>Draft{isDirty ? ' (unsaved)' : ''}</h1>
            <NavigationConfirmation form={form} />
        </>
    );
}

// The same options and casts as routeTree.gen.ts
const authenticatedRoute = AuthenticatedRoute.update({
    id: '/_authenticated',
    getParentRoute: () => rootRoute,
} as any);
const routeTree = rootRoute.addChildren([
    LoginRoute.update({ id: '/login', path: '/login', getParentRoute: () => rootRoute } as any),
    authenticatedRoute.addChildren([
        createRoute({ getParentRoute: () => authenticatedRoute, path: '/', component: () => <h1>Home</h1> }),
        createRoute({
            getParentRoute: () => authenticatedRoute,
            path: '/orders',
            component: () => <h1>Orders</h1>,
        }),
        createRoute({
            getParentRoute: () => authenticatedRoute,
            path: '/profile',
            staleTime: Infinity,
            loader: ({ context }) => {
                const adminId = (context as { auth: AuthContext }).auth.user?.id;
                loaded.profile.push(adminId);
                return { adminId };
            },
            component: Profile,
        }),
        createRoute({ getParentRoute: () => authenticatedRoute, path: '/draft', component: Draft }),
    ]),
    // A public page with a fresh cached loader, which a logout leaves alone
    createRoute({
        getParentRoute: () => rootRoute,
        path: '/status',
        staleTime: Infinity,
        loader: () => {
            loaded.status++;
            return {};
        },
        component: () => <h1>Status</h1>,
    }),
] as AnyRoute[]);
// As main.tsx: the auth context is set by RouterProvider
const context = { auth: undefined!, queryClient: undefined! };

// The router plugin splits each route component into a chunk. The first load of a chunk
// transforms its module graph, the design system included, which can outlast a wait below. So
// load them all once here, with the time use-extended-router-render.spec.tsx gives the same work.
beforeAll(async () => {
    const router = createRouter({ routeTree, context });
    await Promise.all(Object.values(router.routesById).map(route => router.loadRouteChunk(route)));
}, 60_000);

// `nostore` has no role assignment, so no access to the Dashboard
type User = 'first' | 'second' | 'nostore';
type Session = User | null;
const names: Record<User, string> = {
    first: 'Synthetic FirstUser',
    second: 'Synthetic SecondUser',
    nostore: 'Synthetic NoStoreUser',
};

function currentUserReply(session: Session) {
    if (!session) {
        return { me: null, activeAdministrator: null };
    }
    const [firstName, lastName] = names[session].split(' ');
    const identifier = `${session}@example.test`;
    return {
        me: {
            id: session,
            identifier,
            scopes: {
                global: [],
                stores: session === 'nostore' ? [] : [{ storeId: '1', permissions: ['ReadCatalog'] }],
                sellers: [],
            },
        },
        activeAdministrator: {
            id: session,
            firstName,
            lastName,
            emailAddress: identifier,
            user: { id: session, identifier, roleAssignments: [] },
        },
    };
}

const operationName = (document: any): string =>
    typeof document === 'string'
        ? (/(?:query|mutation)\s+(\w+)/.exec(document)?.[1] ?? '')
        : (document?.definitions?.[0]?.name?.value ?? '');

/** A current-user request, with the session when it was sent. A held request waits for release. */
interface CurrentUserRequest {
    sentFor: Session;
    sentAfterLogout: boolean;
    answer?: Session;
    release?: (answer: Session) => void;
}

// The stored user settings of each administrator. Signed out, the server refuses the read.
const storedLanguage: Record<User, string> = { first: 'de', second: 'fr', nostore: 'nl' };
const forbidden = () =>
    Object.assign(new Error('Synthetic forbidden'), { extensions: { code: 'FORBIDDEN' } });

describe('Dashboard logout', () => {
    let container: HTMLDivElement;
    let root: Root;
    let queryClient: QueryClient;
    let router: ReturnType<typeof createRouter>;
    let auth: AuthContext;
    let settings: ReturnType<typeof useUserSettings>['settings'];
    let session: Session;
    // 'throws-signed-out': the server signed out, but the answer was lost
    let logout: 'success' | 'failure' | 'throws' | 'throws-signed-out';
    let logoutCalls: number;
    let logoutSucceeded: boolean;
    let requests: CurrentUserRequest[];
    let savedSettings: Array<{ session: Session; displayLanguage: string }>;
    // The session token that api.ts would send with each request, in the order of the requests
    let sentTokens: Array<{ operation: string; token: string | null }>;
    let hold: (request: CurrentUserRequest) => boolean;
    // Router events after the first page: `navigate:<path>` and `resolved:<path>`
    let routerEvents: string[];
    // The auth status of each render
    let statuses: Array<AuthContext['status']>;
    // Passes every call through to stderr. React gives each warning once per file, so the first
    // test that triggers it is the one that fails.
    let consoleError: MockInstance<typeof console.error>;

    // Stands in for InnerApp in main.tsx, which mounts the router once the server config and the
    // scope are loaded, or when the status is 'unauthenticated'. Both follow isAuthenticated, and
    // their providers are not part of this test, so this gate reads isAuthenticated. It does not
    // wait for the server config, so it does not reproduce how the app starts. These tests show
    // the auth state, the cache and the routes after a logout; they are not a replay of the app.
    function App() {
        auth = useContext(AuthContext)!;
        settings = useUserSettings().settings;
        const { status, isAuthenticated } = useAuth();
        statuses.push(status);
        const ready = isAuthenticated || status === 'unauthenticated';
        return ready ? <RouterProvider router={router} context={{ auth, queryClient }} /> : null;
    }

    // The router and the queries settle asynchronously, as in the browser, so the tests wait for
    // what is on screen rather than wrapping each update in act().
    const waitUntil = (check: () => void) => vi.waitFor(check);

    const text = () => container.textContent ?? '';
    const input = (placeholder: string) => container.querySelector(`input[placeholder="${placeholder}"]`)!;
    const button = (label: string) =>
        [...container.querySelectorAll('button')].find(el => el.textContent?.trim() === label)!;
    const requestsAfterLogout = () => requests.filter(request => request.sentAfterLogout);

    function signIn(user: User) {
        fireEvent.input(input('Email'), { target: { value: `${user}@example.test` } });
        fireEvent.input(input('Password'), { target: { value: 'synthetic' } });
        fireEvent.click(button('Sign in'));
    }

    function expectPageOf(user: User, pathname: string, heading: string) {
        expect(router.state.location.pathname).toBe(pathname);
        expect(text()).toContain(heading);
        expect(text()).toContain(names[user]);
        expect(input('Email')).toBeNull();
    }

    const expectHomeOf = (user: User) => expectPageOf(user, '/', 'Home');

    // A refused or failed logout has ended: a render showed it in progress and then the
    // administrator signed in again, and nothing is running
    function expectLogoutSettled() {
        expect(logoutCalls).toBe(1);
        expect(statuses).toContain('verifying');
        expect(statuses.at(-1)).toBe('authenticated');
        expect(queryClient.isFetching()).toBe(0);
        expect(router.state.status).toBe('idle');
    }

    // OSS-2012: one trip to the login page, which does not send the next administrator back to the
    // former one's page, and no navigation during a render
    function expectOneLogoutNavigation() {
        expect(navigations()).toEqual(['navigate:/login']);
        expect(router.state.location.search).toEqual({});
        expectNoUpdateDuringRender();
    }

    function expectNoUpdateDuringRender() {
        const warnings = consoleError.mock.calls.filter(args =>
            String(args[0]).includes('Cannot update a component'),
        );
        expect(warnings).toEqual([]);
    }

    const navigations = () => routerEvents.filter(event => event.startsWith('navigate:'));

    // Goes to `path` as the signed-in administrator, and waits until the router is idle there
    async function visit(path: string, heading: string) {
        await router.navigate({ to: path });
        await waitUntil(() => {
            expect(router.state.location.pathname).toBe(path);
            expect(text()).toContain(heading);
            expect(router.state.status).toBe('idle');
        });
        routerEvents = [];
    }

    // The login form must be on screen, so a blank page does not pass
    function expectLoginForm() {
        expect(router.state.location.pathname).toBe('/login');
        expect(input('Email')).not.toBeNull();
        expect(text()).not.toContain('Home');
        Object.values(names).forEach(name => expect(text()).not.toContain(name));
    }

    // Signed out, with nothing left running: the form, the auth state and the cache agree
    function expectSignedOut() {
        expect(queryClient.isFetching()).toBe(0);
        expect(router.state.status).toBe('idle');
        expect(auth.status).toBe('unauthenticated');
        expect(auth.isAuthenticated).toBe(false);
        expect(auth.user).toBeUndefined();
        expect(queryClient.getQueryData(CURRENT_USER_QUERY_KEY)).toEqual(currentUserReply(null));
        expectLoginForm();
    }

    function recordToken(document: any) {
        const token = localStorage.getItem(LS_KEY_SESSION_TOKEN);
        sentTokens.push({ operation: operationName(document), token });
    }

    function mutate(document: any, variables: any) {
        recordToken(document);
        switch (operationName(document)) {
            case 'Login':
                session = variables.username.split('@')[0];
                // As api.ts does with the token of the answer
                localStorage.setItem(LS_KEY_SESSION_TOKEN, `token-of-${session}`);
                return Promise.resolve({
                    login: { __typename: 'CurrentUser', id: session, identifier: variables.username },
                });
            case 'LogOut':
                logoutCalls++;
                if (logout === 'throws-signed-out') {
                    session = null;
                    logoutSucceeded = true;
                }
                if (logout === 'throws' || logout === 'throws-signed-out') {
                    return Promise.reject(new Error('Synthetic network failure'));
                }
                if (logout === 'failure') {
                    return Promise.resolve({ logout: { success: false } });
                }
                session = null;
                logoutSucceeded = true;
                return Promise.resolve({ logout: { success: true } });
            default:
                savedSettings.push({ session, displayLanguage: variables?.input?.value?.displayLanguage });
                return Promise.resolve({ setSettingsStoreValue: { result: true } });
        }
    }

    function query(document: any) {
        recordToken(document);
        switch (operationName(document)) {
            case 'CurrentUserInformation': {
                const request: CurrentUserRequest = { sentFor: session, sentAfterLogout: logoutSucceeded };
                requests.push(request);
                const answer = hold(request)
                    ? new Promise<Session>(resolve => (request.release = resolve))
                    : Promise.resolve(request.sentFor);
                return answer.then(value => {
                    request.answer = value;
                    return currentUserReply(value);
                });
            }
            case 'GetSettingsStoreValue':
                return session
                    ? Promise.resolve({ getSettingsStoreValue: { displayLanguage: storedLanguage[session] } })
                    : Promise.reject(forbidden());
            default:
                return Promise.resolve({ activeAdministrator: null });
        }
    }

    // Mounts the app on `path`, with the session as it is. main.tsx renders in StrictMode.
    function mount(path: string, strict = false) {
        router = createRouter({
            routeTree,
            context,
            history: createMemoryHistory({ initialEntries: [path] }),
        });
        router.subscribe('onBeforeNavigate', e => routerEvents.push(`navigate:${e.toLocation.pathname}`));
        router.subscribe('onResolved', e => routerEvents.push(`resolved:${e.toLocation.pathname}`));
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        const app = (
            <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                <QueryClientProvider client={queryClient}>
                    <UserSettingsProvider queryClient={queryClient}>
                        <AuthProvider>
                            <App />
                        </AuthProvider>
                    </UserSettingsProvider>
                </QueryClientProvider>
            </I18nProvider>
        );
        root.render(strict ? <React.StrictMode>{app}</React.StrictMode> : app);
    }

    // Starts the app again on `path`, with the session as it is and nothing cached
    function remount(path: string, strict = false) {
        root.unmount();
        container.remove();
        queryClient.clear();
        routerEvents = [];
        mount(path, strict);
    }

    beforeEach(async () => {
        localStorage.clear();
        session = 'first';
        logout = 'success';
        logoutCalls = 0;
        logoutSucceeded = false;
        requests = [];
        savedSettings = [];
        sentTokens = [];
        routerEvents = [];
        statuses = [];
        hold = () => false;
        loaded.profile = [];
        loaded.shown = [];
        loaded.status = 0;
        apiMock.query.mockReset().mockImplementation(query);
        apiMock.mutate
            .mockReset()
            .mockImplementation((document: any, variables?: any) =>
                variables === undefined ? (vars: any) => mutate(document, vars) : mutate(document, variables),
            );
        // A new client for each test, with the defaults of the app's client, which stays unused
        const { queries, mutations } = appQueryClient.getDefaultOptions();
        queryClient = new QueryClient({
            defaultOptions: { queries: { ...queries }, mutations: { ...mutations } },
        });
        consoleError = vi.spyOn(console, 'error');
        mount('/');
        await waitUntil(() => {
            expectHomeOf('first');
            expect(settings.displayLanguage).toBe('de');
            expect(router.state.status).toBe('idle');
        });
        routerEvents = [];
    });

    afterEach(() => {
        requests.forEach(request => request.answer === undefined && request.release?.(null));
        root.unmount();
        container.remove();
        queryClient.clear();
        consoleError.mockRestore();
    });

    it('shows the login form after a logout, and signs in the next administrator with their own data', async () => {
        fireEvent.click(button('Log out'));
        await waitUntil(() => {
            expectSignedOut();
        });
        expect(logoutCalls).toBe(1);
        expectOneLogoutNavigation();

        signIn('second');
        await waitUntil(() => {
            expectHomeOf('second');
            expect(settings.displayLanguage).toBe('fr');
            expect(queryClient.isFetching()).toBe(0);
        });
        expect(text()).not.toContain(names.first);
        expect(queryClient.getQueryData(CURRENT_USER_QUERY_KEY)).toEqual(currentUserReply('second'));
        expect(auth.user?.id).toBe('second');
        expect(savedSettings.filter(saved => saved.displayLanguage === 'de')).toEqual([]);
        expectNoUpdateDuringRender();
    });

    it('sends the token of the ended session with no request after the logout', async () => {
        localStorage.setItem(LS_KEY_SESSION_TOKEN, 'token-of-first');
        fireEvent.click(button('Log out'));
        await waitUntil(expectSignedOut);
        expect(localStorage.getItem(LS_KEY_SESSION_TOKEN)).toBeNull();

        signIn('second');
        await waitUntil(() => {
            expectHomeOf('second');
            expect(settings.displayLanguage).toBe('fr');
            expect(queryClient.isFetching()).toBe(0);
        });
        const logoutIndex = sentTokens.findIndex(({ operation }) => operation === 'LogOut');
        const loginIndex = sentTokens.findIndex(({ operation }) => operation === 'Login');
        // The logout itself needs the token, to say which session ends
        expect(sentTokens[logoutIndex].token).toBe('token-of-first');
        // The sign-in page reads the user settings again
        expect(sentTokens.slice(logoutIndex + 1, loginIndex + 1)).toEqual([
            { operation: 'GetSettingsStoreValue', token: null },
            { operation: 'Login', token: null },
        ]);
        const tokensAfterLogin = new Set(sentTokens.slice(loginIndex + 1).map(({ token }) => token));
        expect([...tokensAfterLogin]).toEqual(['token-of-second']);
    });

    // AuthLayout stays mounted through the logout, so StrictMode shows no regression here
    it.each([false, true])(
        'shows the login form once after a logout below Home (strict: %s)',
        async strict => {
            remount('/orders', strict);
            await waitUntil(() => {
                expectPageOf('first', '/orders', 'Orders');
                expect(router.state.status).toBe('idle');
            });
            routerEvents = [];

            fireEvent.click(button('Log out'));
            await waitUntil(() => {
                expectSignedOut();
            });
            expectOneLogoutNavigation();

            signIn('second');
            await waitUntil(() => expectHomeOf('second'));
            expect(text()).not.toContain(names.first);
        },
    );

    it('sends a signed-out visit to a protected page to the login form, and back after the sign-in', async () => {
        session = null;
        remount('/orders');
        await waitUntil(() => {
            expectSignedOut();
            expect(router.state.location.search).toEqual({ redirect: '/orders' });
        });
        expect(text()).not.toContain('Orders');

        signIn('first');
        await waitUntil(() => {
            expectPageOf('first', '/orders', 'Orders');
            expect(router.state.status).toBe('idle');
        });
        expectNoUpdateDuringRender();
    });

    it('loads a protected page again for the next administrator and keeps the public page cache', async () => {
        // Both loaders stay fresh: a second visit in the same session reuses the cached match
        await visit('/status', 'Status');
        await visit('/profile', 'Profile of first');
        await visit('/status', 'Status');
        await visit('/profile', 'Profile of first');
        expect(loaded).toMatchObject({ profile: ['first'], status: 1 });
        // The session ends on another protected page, with /profile cached for the first administrator
        await visit('/orders', 'Orders');

        fireEvent.click(button('Log out'));
        await waitUntil(expectSignedOut);
        // From here on, any render of the profile counts, also a brief one
        loaded.shown = [];
        signIn('second');
        await waitUntil(() => expectHomeOf('second'));

        await visit('/profile', 'Profile of second');
        expect(loaded.profile).toEqual(['first', 'second']);
        expect(loaded.shown).toEqual(expect.arrayContaining(['second']));
        expect(loaded.shown).not.toContain('first');
        expect(text()).not.toContain(names.first);
        await visit('/status', 'Status');
        expect(loaded.status).toBe(1);
    });

    it('shows the login form after a logout from a form with unsaved changes', async () => {
        await visit('/draft', 'Draft (unsaved)');
        // The blocker is armed: it holds a navigation until the administrator answers
        void router.navigate({ to: '/orders' });
        await waitUntil(() => expect(text()).toContain('Confirm navigation'));
        expect(router.state.location.pathname).toBe('/draft');
        fireEvent.click(button('Cancel'));
        await waitUntil(() => expect(text()).not.toContain('Confirm navigation'));
        expect(router.state.location.pathname).toBe('/draft');
        routerEvents = [];

        fireEvent.click(button('Log out'));
        await waitUntil(expectSignedOut);
        expectOneLogoutNavigation();
        expect(text()).not.toContain('Draft');
    });

    it('does not ask for the current user after a logout until something asks for it', async () => {
        hold = request => request.sentAfterLogout;
        fireEvent.click(button('Log out'));
        await waitUntil(expectLoginForm);
        // A request the logout set off by itself would answer with the former administrator
        requestsAfterLogout().forEach(request => request.release!('first'));
        await waitUntil(() => expect(queryClient.isFetching()).toBe(0));
        expect(requestsAfterLogout()).toEqual([]);
        expectSignedOut();

        // An explicit refresh still asks the server, and the form stays while it waits
        auth.refreshCurrentUser();
        await waitUntil(() => expect(requestsAfterLogout()).toHaveLength(1));
        const refresh = requestsAfterLogout()[0];
        expect(refresh.sentFor).toBeNull();
        expect(refresh.answer).toBeUndefined();
        expect(queryClient.getQueryState(CURRENT_USER_QUERY_KEY)?.fetchStatus).toBe('fetching');
        expectLoginForm();

        refresh.release!(null);
        await waitUntil(expectSignedOut);
        expect(refresh.answer).toBeNull();
    });

    it('keeps the login form when a request sent before the logout answers late', async () => {
        hold = request => !request.sentAfterLogout;
        auth.refreshCurrentUser();
        await waitUntil(() => expect(requests).toHaveLength(2));
        const earlier = requests[1];
        expect(earlier).toMatchObject({ sentFor: 'first', sentAfterLogout: false });
        expect(earlier.answer).toBeUndefined();

        fireEvent.click(button('Log out'));
        await waitUntil(expectLoginForm);
        earlier.release!('first');
        await waitUntil(() => {
            expect(earlier.answer).toBe('first');
            expectSignedOut();
        });
    });

    it('keeps the next administrator when a request sent before the logout answers after the sign-in', async () => {
        hold = request => !request.sentAfterLogout;
        auth.refreshCurrentUser();
        await waitUntil(() => expect(requests).toHaveLength(2));
        const earlier = requests[1];

        fireEvent.click(button('Log out'));
        await waitUntil(expectLoginForm);
        signIn('second');
        await waitUntil(() => expectHomeOf('second'));
        earlier.release!('first');
        await waitUntil(() => {
            expect(earlier.answer).toBe('first');
            expect(queryClient.isFetching()).toBe(0);
            expect(router.state.status).toBe('idle');
        });
        expectHomeOf('second');
        expect(text()).not.toContain(names.first);
        expect(queryClient.getQueryData(CURRENT_USER_QUERY_KEY)).toEqual(currentUserReply('second'));
        expect(settings.displayLanguage).toBe('fr');
    });

    it('forgets the search terms at the end of the session, when no list is open', async () => {
        const terms = getRememberedTerms('first');
        terms.set('entry', { term: 'ann@example.com', scopeKey: 'global' });
        logout = 'failure';
        fireEvent.click(button('Log out'));
        await waitUntil(expectLogoutSettled);
        expect(terms.size).toBe(1);

        logout = 'success';
        fireEvent.click(button('Log out'));
        await waitUntil(expectSignedOut);
        expect(terms.size).toBe(0);
    });

    it.each([
        ['another administrator', () => currentUserReply('second')],
        ['no administrator', () => ({ me: null, activeAdministrator: null })],
    ])('forgets the search terms when the session turns out to have %s', async (_, reply) => {
        const terms = getRememberedTerms('first');
        terms.set('entry', { term: 'ann@example.com', scopeKey: 'global' });
        // As after a sign-in or a sign-out in another tab
        queryClient.setQueryData(CURRENT_USER_QUERY_KEY, reply());
        await waitUntil(() => expect(terms.size).toBe(0));
    });

    it('ends a session without Store access and shows no administrator while it is signed out', async () => {
        fireEvent.click(button('Log out'));
        await waitUntil(expectSignedOut);
        // The requests from the no-Store sign-in on. One sent without a session waits, and then
        // answers with the no-Store administrator.
        const noStoreSignIn = requests.length;
        const sinceNoStoreSignIn = () => requests.slice(noStoreSignIn);
        hold = request => request.sentFor === null;
        signIn('nostore');
        await waitUntil(() => {
            expect(logoutCalls).toBe(2);
            expect(auth.authenticationError).toBe('You do not have access to any Store');
            expect(auth.status).toBe('unauthenticated');
            expectLoginForm();
        });
        expect(auth.isAuthenticated).toBe(false);
        expect(auth.user).toBeUndefined();
        // The logout carried the token of the session it ended, and nothing keeps it
        expect(sentTokens.findLast(({ operation }) => operation === 'LogOut')?.token).toBe(
            'token-of-nostore',
        );
        expect(localStorage.getItem(LS_KEY_SESSION_TOKEN)).toBeNull();

        sinceNoStoreSignIn()
            .filter(request => request.sentFor === null)
            .forEach(request => request.release!('nostore'));
        await waitUntil(() => {
            expect(queryClient.isFetching()).toBe(0);
            expect(router.state.status).toBe('idle');
        });
        // Only the sign-in asked for the current user
        expect(sinceNoStoreSignIn().map(request => request.sentFor)).toEqual(['nostore']);
        expectSignedOut();
        expect(auth.authenticationError).toBe('You do not have access to any Store');
    });

    const pages = [
        ['/', 'Home'],
        ['/orders', 'Orders'],
    ] as const;

    it.each(pages)(
        'keeps the administrator on %s when the server refuses the logout',
        async (path, title) => {
            await visit(path, title);
            logout = 'failure';
            statuses = [];
            fireEvent.click(button('Log out'));
            await waitUntil(expectLogoutSettled);
            // A navigation started when the logout ended would already be recorded here
            expect(navigations()).toEqual([]);
            expectPageOf('first', path, title);
            expect(auth.authenticationError).toBeUndefined();
            expectNoUpdateDuringRender();
        },
    );

    it.each(pages)(
        'keeps the error and the administrator on %s if the logout request fails',
        async (path, title) => {
            await visit(path, title);
            logout = 'throws';
            statuses = [];
            fireEvent.click(button('Log out'));
            await waitUntil(() => {
                expect(auth.authenticationError).toBe('Synthetic network failure');
                expectLogoutSettled();
            });
            // A navigation started when the logout ended would already be recorded here
            expect(navigations()).toEqual([]);
            expectPageOf('first', path, title);
            expectNoUpdateDuringRender();
        },
    );

    it('shows the login form once, with the error, when a failed logout request did sign out', async () => {
        await visit('/orders', 'Orders');
        logout = 'throws-signed-out';
        fireEvent.click(button('Log out'));
        await waitUntil(expectSignedOut);
        expect(logoutCalls).toBe(1);
        // The login page hands this error to the login form
        expect(auth.authenticationError).toBe('Synthetic network failure');
        expectOneLogoutNavigation();
    });
});
