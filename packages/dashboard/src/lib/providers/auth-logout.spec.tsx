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
} from '@tanstack/react-router';
import { fireEvent } from '@testing-library/dom';
import React, { useContext } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { queryClient as appQueryClient } from '../../app/app-providers.js';
import { Route as AuthenticatedRoute } from '../../app/routes/_authenticated.js';
import { Route as LoginRoute } from '../../app/routes/login.js';
import { useAuth } from '../hooks/use-auth.js';
import { useUserSettings } from '../hooks/use-user-settings.js';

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
vi.mock('@/vdb/components/ui/dialog.js', async () => (await import('./nav-user-test-fixture.js')).dialog);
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
// The same options and casts as routeTree.gen.ts
const authenticatedRoute = AuthenticatedRoute.update({
    id: '/_authenticated',
    getParentRoute: () => rootRoute,
} as any);
const routeTree = rootRoute.addChildren([
    LoginRoute.update({ id: '/login', path: '/login', getParentRoute: () => rootRoute } as any),
    authenticatedRoute.addChildren([
        createRoute({ getParentRoute: () => authenticatedRoute, path: '/', component: () => <h1>Home</h1> }),
    ]),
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
    let logout: 'success' | 'failure' | 'throws';
    let logoutCalls: number;
    let logoutSucceeded: boolean;
    let requests: CurrentUserRequest[];
    let savedSettings: Array<{ session: Session; displayLanguage: string }>;
    let hold: (request: CurrentUserRequest) => boolean;
    // Router events after the first page: `navigate:<path>` and `resolved:<path>`
    let routerEvents: string[];

    // Stands in for InnerApp in main.tsx, which mounts the router once the server config and the
    // scope are loaded, or when the status is 'unauthenticated'. Both follow isAuthenticated, and
    // their providers are not part of this test, so this gate reads isAuthenticated. It does not
    // wait for the server config, so it does not reproduce how the app starts. These tests show
    // the auth state, the cache and the routes after a logout; they are not a replay of the app.
    function App() {
        auth = useContext(AuthContext)!;
        settings = useUserSettings().settings;
        const { status, isAuthenticated } = useAuth();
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

    function expectHomeOf(user: User) {
        expect(router.state.location.pathname).toBe('/');
        expect(text()).toContain('Home');
        expect(text()).toContain(names[user]);
        expect(input('Email')).toBeNull();
    }

    // nav-user navigates to the login page after every logout. With an administrator still signed
    // in, the login route sends the router back to Home. Wait until that navigation has resolved.
    function expectLogoutNavigationSettled() {
        expect(routerEvents).toContain('navigate:/login');
        expect(routerEvents.at(-1)).toBe('resolved:/');
        expect(router.state.status).toBe('idle');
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

    function mutate(document: any, variables: any) {
        switch (operationName(document)) {
            case 'Login':
                session = variables.username.split('@')[0];
                return Promise.resolve({
                    login: { __typename: 'CurrentUser', id: session, identifier: variables.username },
                });
            case 'LogOut':
                logoutCalls++;
                if (logout === 'throws') {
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

    beforeEach(async () => {
        localStorage.clear();
        session = 'first';
        logout = 'success';
        logoutCalls = 0;
        logoutSucceeded = false;
        requests = [];
        savedSettings = [];
        routerEvents = [];
        hold = () => false;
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
        router = createRouter({
            routeTree,
            context,
            history: createMemoryHistory({ initialEntries: ['/'] }),
        });
        router.subscribe('onBeforeNavigate', e => routerEvents.push(`navigate:${e.toLocation.pathname}`));
        router.subscribe('onResolved', e => routerEvents.push(`resolved:${e.toLocation.pathname}`));
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        root.render(
            <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                <QueryClientProvider client={queryClient}>
                    <UserSettingsProvider queryClient={queryClient}>
                        <AuthProvider>
                            <App />
                        </AuthProvider>
                    </UserSettingsProvider>
                </QueryClientProvider>
            </I18nProvider>,
        );
        await waitUntil(() => {
            expectHomeOf('first');
            expect(settings.displayLanguage).toBe('de');
        });
        routerEvents = [];
    });

    afterEach(() => {
        requests.forEach(request => request.answer === undefined && request.release?.(null));
        root.unmount();
        container.remove();
        queryClient.clear();
    });

    it('shows the login form after a logout, and signs in the next administrator with their own data', async () => {
        fireEvent.click(button('Log out'));
        await waitUntil(expectSignedOut);
        expect(logoutCalls).toBe(1);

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

    it('keeps the administrator on Home when the server refuses the logout', async () => {
        logout = 'failure';
        fireEvent.click(button('Log out'));
        await waitUntil(() => {
            expect(logoutCalls).toBe(1);
            expect(auth.status).toBe('authenticated');
            expectLogoutNavigationSettled();
        });
        expectHomeOf('first');
        expect(auth.authenticationError).toBeUndefined();
    });

    it('keeps the error and the administrator on Home when the logout request fails', async () => {
        logout = 'throws';
        fireEvent.click(button('Log out'));
        await waitUntil(() => {
            expect(logoutCalls).toBe(1);
            expect(auth.authenticationError).toBe('Synthetic network failure');
            expect(auth.status).toBe('authenticated');
            expectLogoutNavigationSettled();
        });
        expectHomeOf('first');
    });
});
