import { api } from '@/vdb/graphql/api.js';
import {
    getSettingsStoreValueDocument,
    setSettingsStoreValueDocument,
} from '@/vdb/graphql/settings-store-operations.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { AuthContext, AuthProvider } from '@/vdb/providers/auth.js';
import { I18nProvider } from '@/vdb/providers/i18n-provider.js';
import { ScopeProvider } from '@/vdb/providers/scope-provider.js';
import { ThemeProvider } from '@/vdb/providers/theme-provider.js';
import { UserSettingsProvider } from '@/vdb/providers/user-settings.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    AnyRoute,
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    RouterProvider,
} from '@tanstack/react-router';
import type { DocumentNode } from 'graphql';
import { PropsWithChildren, useEffect, useLayoutEffect, useState } from 'react';

/**
 * Answers a query from sample data, or returns undefined for a query it has no data for.
 */
export type SampleData = (document: DocumentNode, variables?: Record<string, any>) => object | undefined;

// The sample data of the stories on screen. While there is any, no query or mutation goes to a server.
const activeSampleData: SampleData[] = [];

// Initialize API mocks for Storybook
mockUserSettingsApi();
mockSampleDataApi();

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 1000 * 60 * 5,
            networkMode: 'offlineFirst',
        },
    },
});

/**
 * Whether Storybook was started or built with an API to connect to. These are the variables from
 * which vite.config.mts sets the API host and port, and an empty port means no port there too.
 */
function isApiConfigured() {
    return import.meta.env.VITE_ADMIN_API_HOST !== undefined || !!import.meta.env.VITE_ADMIN_API_PORT;
}

/**
 * These providers are required for all stories and are set in the preview.tsx file.
 *
 * A story with `sampleData` shows that data when no API is configured. With an API configured it
 * uses the API, also when the API fails.
 */
export function CommonProviders({
    children,
    sampleData,
}: {
    children: React.ReactNode;
    sampleData?: SampleData;
}) {
    if (sampleData && !isApiConfigured()) {
        return <SampleDataProviders sampleData={sampleData}>{children}</SampleDataProviders>;
    }
    return (
        <I18nProvider>
            <QueryClientProvider client={queryClient}>
                <UserSettingsProvider queryClient={queryClient}>
                    <AuthProvider>
                        <DemoAuthProvider>
                            <ThemeProvider defaultTheme="light">
                                <ScopeProvider>{children}</ScopeProvider>
                            </ThemeProvider>
                        </DemoAuthProvider>
                    </AuthProvider>
                </UserSettingsProvider>
            </QueryClientProvider>
        </I18nProvider>
    );
}

// Without a session, the ScopeProvider sends no queries
const signedOut: AuthContext = {
    status: 'unauthenticated',
    isAuthenticated: false,
    user: undefined,
    scopes: undefined,
    login: () => undefined,
    logout: () => Promise.resolve(),
    refreshCurrentUser: () => undefined,
};

/**
 * The providers of a story which shows sample data. They don't sign in, and the query cache is the
 * story's own, so that its data does not show up in another story.
 */
function SampleDataProviders({ children, sampleData }: PropsWithChildren<{ sampleData: SampleData }>) {
    const [sampleQueryClient] = useState(
        () => new QueryClient({ defaultOptions: { queries: { retry: false, networkMode: 'always' } } }),
    );
    const [isActive, setIsActive] = useState(false);

    // The story renders after the sample data is active, so its first query is already answered from it
    useLayoutEffect(() => {
        activeSampleData.push(sampleData);
        setIsActive(true);
        return () => {
            activeSampleData.splice(activeSampleData.indexOf(sampleData), 1);
        };
    }, [sampleData]);

    if (!isActive) {
        return null;
    }
    return (
        <I18nProvider>
            <QueryClientProvider client={sampleQueryClient}>
                <UserSettingsProvider queryClient={sampleQueryClient}>
                    <AuthContext.Provider value={signedOut}>
                        <ThemeProvider defaultTheme="light">
                            <ScopeProvider>{children}</ScopeProvider>
                        </ThemeProvider>
                    </AuthContext.Provider>
                </UserSettingsProvider>
            </QueryClientProvider>
        </I18nProvider>
    );
}

/**
 * Required by some stories that need a Tanstack Router Route object
 */
export function createDemoRoute(path?: string, initialPath?: string) {
    const rootRoute = createRootRoute();
    const route = createRoute({
        getParentRoute: () => rootRoute,
        path: path ?? 'test',
        component: () => <div>Test Route</div>,
        loader: () => ({ breadcrumb: 'Test' }),
    });
    const router = createRouter({
        routeTree: rootRoute.addChildren([route]),
        history: createMemoryHistory({
            initialEntries: [initialPath ?? '/test'],
        }),
    });
    return { route, router };
}

/**
 * A wrapper around components that need a Tanstack Router context
 */
export function DemoRouterProvider(props: {
    path?: string;
    initialPath?: string;
    component: (route: AnyRoute) => React.ReactNode;
}) {
    const rootRoute = createRootRoute();
    const route = createRoute({
        getParentRoute: () => rootRoute,
        path: props.path ?? 'test',
        component: () => props.component(route),
        loader: () => ({ breadcrumb: 'Test' }),
    });

    const router = createRouter({
        routeTree: rootRoute.addChildren([route]),
        history: createMemoryHistory({
            initialEntries: [props.initialPath ?? '/test'],
        }),
    });

    return <RouterProvider router={router} />;
}

/**
 * Provides a logged in superadmin user
 */
export function DemoAuthProvider({ children }: PropsWithChildren) {
    const { login, isAuthenticated } = useAuth();

    const username = import.meta.env.VITE_ADMIN_USERNAME ?? 'admin';
    const password = import.meta.env.VITE_ADMIN_PASSWORD ?? 'admin';

    useEffect(() => {
        if (!isAuthenticated) {
            login(username, password);
        }
    }, [isAuthenticated]);
    return children;
}

/**
 * Mocks the user settings API calls to prevent unnecessary network requests in Storybook.
 *
 * This function intercepts GraphQL queries and mutations for user settings by monkey-patching
 * the `api.query` and `api.mutate` functions. It provides instant mock responses for:
 *
 * 1. **GetSettingsStoreValue query**: Returns mock user settings data
 * 2. **SetSettingsStoreValue mutation**: Returns a mock success response
 *
 * All other GraphQL operations are passed through to the original implementation unchanged.
 *
 * @remarks
 * This is necessary because the UserSettingsProvider uses `staleTime: 0` in its useQuery,
 * which would cause the query to refetch on every story render. By mocking at the API level,
 * we avoid these unnecessary network calls while still allowing the provider to function
 * normally for demonstration purposes.
 */
function mockUserSettingsApi() {
    // Mock user settings data
    const mockUserSettings = {
        displayLanguage: 'en',
        contentLanguage: 'en',
        theme: 'system',
        displayUiExtensionPoints: false,
        mainNavExpanded: true,
        activeScope: { kind: 'STORE', storeId: '1' },
        devMode: false,
        hasSeenOnboarding: false,
        tableSettings: {},
    };

    // Mock the query function to intercept GetSettingsStoreValue
    const originalQuery = api.query.bind(api);
    api.query = ((document: any, variables?: any, requestHeaders?: HeadersInit) => {
        // Intercept the user settings query and return mock data immediately
        if (
            document === getSettingsStoreValueDocument &&
            variables?.key === 'vendure.dashboard.userSettings'
        ) {
            return Promise.resolve({ getSettingsStoreValue: mockUserSettings });
        }
        // Pass through all other queries to the original implementation
        return originalQuery(document, variables, requestHeaders);
    }) as typeof api.query;

    // Mock the mutate function to intercept SetSettingsStoreValue
    const originalMutate = api.mutate.bind(api);
    api.mutate = ((document: any, variables?: any) => {
        // Intercept the user settings mutation and return mock success response
        if (
            document === setSettingsStoreValueDocument &&
            variables?.input?.key === 'vendure.dashboard.userSettings'
        ) {
            return Promise.resolve({
                setSettingsStoreValue: {
                    key: 'vendure.dashboard.userSettings',
                    result: true,
                    error: null,
                },
            });
        }
        // Pass through all other mutations to the original implementation
        return originalMutate(document, variables);
    }) as typeof api.mutate;
}

/**
 * Answers the API calls of the stories which show sample data. A call which the sample data does not
 * answer fails instead of going to a server, and so does every mutation.
 */
function mockSampleDataApi() {
    const originalQuery = api.query.bind(api);
    api.query = ((document: any, variables?: any, requestHeaders?: HeadersInit) => {
        if (!activeSampleData.length) {
            return originalQuery(document, variables, requestHeaders);
        }
        if (document === getSettingsStoreValueDocument) {
            return variables?.key === 'vendure.dashboard.userSettings'
                ? originalQuery(document, variables)
                : Promise.resolve({ getSettingsStoreValue: null });
        }
        for (const sampleData of activeSampleData) {
            const result = sampleData(document, variables);
            if (result) {
                return Promise.resolve(result);
            }
        }
        return Promise.reject(new Error('This story has no sample data for the query'));
    }) as typeof api.query;

    const originalMutate = api.mutate.bind(api) as (...args: any[]) => any;
    api.mutate = ((document: any, variables?: any, ...rest: any[]) => {
        const isUserSettings =
            document === setSettingsStoreValueDocument &&
            variables?.input?.key === 'vendure.dashboard.userSettings';
        if (!activeSampleData.length || isUserSettings) {
            return originalMutate(document, variables, ...rest);
        }
        const refuse = () => Promise.reject(new Error('The sample data is read-only'));
        // Without variables, api.mutate() returns a function which sends the mutation
        return variables ? refuse() : refuse;
    }) as typeof api.mutate;
}
