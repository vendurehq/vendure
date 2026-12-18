import { SETTINGS_STORE_KEY_USER_SETTINGS } from '@/vdb/constants.js';
import { api } from '@/vdb/graphql/api.js';
import {
    getSettingsStoreValueDocument,
    setSettingsStoreValueDocument,
} from '@/vdb/graphql/settings-store-operations.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { AuthContext, AuthProvider } from '@/vdb/providers/auth.js';
import { I18nProvider } from '@/vdb/providers/i18n-provider.js';
import { ScopeProvider } from '@/vdb/providers/scope-provider.js';
import { ThemeProvider } from '@/vdb/providers/theme-provider.js';
import { UserSettingsContext, UserSettingsProvider } from '@/vdb/providers/user-settings.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    AnyRoute,
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    RouterProvider,
} from '@tanstack/react-router';
import { createContext, PropsWithChildren, useContext, useEffect, useState } from 'react';

/**
 * Answers a list query from sample data, given the variables of the query.
 */
export type SampleData = (variables: any) => object;

// The variables of the queries to answer from sample data. Only a query sent with one of these exact
// objects is answered from it, so the calls of other stories on screen still go to the API.
const sampleVariables = new WeakMap<object, SampleData>();

// Initialize API mocks for Storybook
mockUserSettingsApi();
answerSampleQueries();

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
 * A story with `sampleData` can show that data when no API is configured, see `useSampleData()`. With
 * an API configured it uses the API, also when the API fails.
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

const SampleDataContext = createContext<SampleData | undefined>(undefined);

/**
 * For a story with `sampleData`: returns undefined when the story must use the API. Otherwise returns
 * a function to pass to a list as `transformVariables`, which has its queries answered from the sample
 * data. The data is read-only, so the story must not pass the list any mutations.
 */
export function useSampleData() {
    const sampleData = useContext(SampleDataContext);
    return (
        sampleData &&
        (<V extends object>(variables: V) => {
            sampleVariables.set(variables, sampleData);
            return variables;
        })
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
    return (
        <I18nProvider>
            <QueryClientProvider client={sampleQueryClient}>
                <UserSettingsProvider queryClient={sampleQueryClient}>
                    <WithoutSettingsStore>
                        <AuthContext.Provider value={signedOut}>
                            <ThemeProvider defaultTheme="light">
                                <ScopeProvider>
                                    <SampleDataContext.Provider value={sampleData}>
                                        {children}
                                    </SampleDataContext.Provider>
                                </ScopeProvider>
                            </ThemeProvider>
                        </AuthContext.Provider>
                    </WithoutSettingsStore>
                </UserSettingsProvider>
            </QueryClientProvider>
        </I18nProvider>
    );
}

/**
 * Saved views are kept in the server's settings store. Without it, lists don't load or offer them.
 */
function WithoutSettingsStore({ children }: PropsWithChildren) {
    const settings = useUserSettings();
    return (
        <UserSettingsContext.Provider value={{ ...settings, settingsStoreIsAvailable: false }}>
            {children}
        </UserSettingsContext.Provider>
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
            variables?.key === SETTINGS_STORE_KEY_USER_SETTINGS
        ) {
            return Promise.resolve({ getSettingsStoreValue: mockUserSettings });
        }
        // Pass through all other queries to the original implementation
        return originalQuery(document, variables, requestHeaders);
    }) as typeof api.query;

    // Mock the mutate function to intercept SetSettingsStoreValue
    const originalMutate = api.mutate.bind(api);
    api.mutate = ((document: any, variables?: any, requestHeaders?: HeadersInit) => {
        // Intercept the user settings mutation and return mock success response
        if (
            document === setSettingsStoreValueDocument &&
            variables?.input?.key === SETTINGS_STORE_KEY_USER_SETTINGS
        ) {
            return Promise.resolve({
                setSettingsStoreValue: {
                    key: SETTINGS_STORE_KEY_USER_SETTINGS,
                    result: true,
                    error: null,
                },
            });
        }
        // Pass through all other mutations to the original implementation
        return originalMutate(document, variables, requestHeaders);
    }) as typeof api.mutate;
}

/**
 * Answers the queries which `useSampleData()` marked. Every other query goes to the API as before.
 */
function answerSampleQueries() {
    const originalQuery = api.query.bind(api);
    api.query = (async (document: any, variables?: any, requestHeaders?: HeadersInit) => {
        const sampleData = variables && sampleVariables.get(variables);
        return sampleData ? sampleData(variables) : originalQuery(document, variables, requestHeaders);
    }) as typeof api.query;
}
