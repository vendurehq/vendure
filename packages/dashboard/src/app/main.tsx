import { RoutePending } from '@/vdb/components/layout/route-pending.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { DirectionProvider } from '@/vdb/components/ui/direction.js';
import { Toaster } from '@/vdb/components/ui/sonner.js';
import { Spinner } from '@/vdb/components/ui/spinner.js';
import { ErrorState } from '@/vdb/components/ui/state-views.js';
import { getDashboardWidgetFilters } from '@/vdb/framework/dashboard-widget/widget-extensions.js';
import { registerDefaults } from '@/vdb/framework/defaults.js';
import {
    clearCustomFieldsMap,
    setCustomFieldsMap,
} from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { executeDashboardExtensionCallbacks } from '@/vdb/framework/extension-api/define-dashboard-extension.js';
import { useDashboardExtensions } from '@/vdb/framework/extension-api/use-dashboard-extensions.js';
import { useExtendedRouter } from '@/vdb/framework/page/use-extended-router.js';
import { installCopyForAgentToasts } from '@/vdb/graphql/copy-for-agent.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useDisplayLocale } from '@/vdb/hooks/use-display-locale.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { useUiLanguageLoader } from '@/vdb/hooks/use-ui-language-loader.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { toBcp47Tag } from '@/vdb/lib/utils.js';
import { defaultLocale, dynamicActivate } from '@/vdb/providers/i18n-provider.js';
import { refreshScope, SCOPE_MAX_AGE_MS } from '@/vdb/providers/scope-provider.js';
import { canSwitchScope } from '@/vdb/utils/scope.js';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { AnyRoute, createRouter, RouterOptions, RouterProvider } from '@tanstack/react-router';
import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { AppProviders, queryClient } from './app-providers.js';
import { rememberBootShell, removeBootSplash, removeBootSplashWhenResolved } from './boot-splash.js';
import { setDocumentDirection } from './common/set-document-direction.js';
import { deriveBaseUrl } from './derive-base-url.js';
import { routeTree } from './routeTree.gen.js';
import './styles.css';

installCopyForAgentToasts();

const processedBaseUrl = deriveBaseUrl(
    typeof import.meta?.url === 'string' ? import.meta.url : '',
    import.meta.env.BASE_URL,
);

const routerOptions: RouterOptions<AnyRoute, any> = {
    defaultPreload: 'intent' as const,
    scrollRestoration: true,
    basepath: processedBaseUrl,
    // Wait a short moment before showing the pending UI on navigation, so
    // fast transitions (cached / preloaded routes) show nothing.
    // After 200ms the route hasn't resolved → show a skeleton of the next page.
    defaultPendingMs: 200,
    defaultPendingMinMs: 300,
    defaultPendingComponent: RoutePending,
    context: {
        auth: undefined!, // This will be set after we wrap the app in an AuthProvider
        queryClient,
    },
    defaultErrorComponent: ({ error }: { error: Error }) => (
        <ErrorState title={`An error occurred: ${error.message}`} />
    ),
    // For a loader that throws `notFound()`. A path that no route matches has its own route,
    // `routes/_authenticated/$.tsx`.
    defaultNotFoundComponent: () => <ErrorPage kind="not-found" />,
};

// Create a type-only router instance for TypeScript type registration
// The actual runtime router is created in InnerApp component
const typeRouter = createRouter({
    ...routerOptions,
    routeTree,
});

// Register the router type for TypeScript
declare module '@tanstack/react-router' {
    interface Register {
        router: typeof typeRouter;
    }
}

function InnerApp() {
    const auth = useAuth();
    const router = useExtendedRouter(routeTree, routerOptions);
    const serverConfig = useServerConfig();
    const { isRTL } = useDisplayLocale();
    const [hasSetCustomFieldsMap, setHasSetCustomFieldsMap] = React.useState(false);
    const { settings } = useUserSettings();
    const { loadAndActivateLocale } = useUiLanguageLoader();

    useEffect(() => {
        void loadAndActivateLocale(settings.displayLanguage);
    }, [settings.displayLanguage]);

    useEffect(() => {
        if (!serverConfig) {
            // serverConfig clears on logout. Reset the global map and the
            // local flag so a subsequent login as a different administrator
            // re-derives queries against fresh custom-field config rather
            // than reusing the previous user's map.
            clearCustomFieldsMap();
            setHasSetCustomFieldsMap(false);
            return;
        }
        setCustomFieldsMap(serverConfig.entityCustomFields);
        setHasSetCustomFieldsMap(true);
    }, [serverConfig]);

    useEffect(() => {
        setDocumentDirection(isRTL ? 'rtl' : 'ltr');
        document.documentElement.lang = toBcp47Tag(settings.displayLanguage);
    }, [isRTL, settings.displayLanguage]);

    // The first page waits for the first answer about the scope: what a page shows, such as the
    // Owner column of a list, depends on it. Later changes of scope keep the page on screen.
    const { isLoading: scopeLoading, coverage } = useScope();
    const [scopeResolved, setScopeResolved] = React.useState(false);
    useEffect(() => {
        if (!auth.isAuthenticated) {
            setScopeResolved(false);
        } else if (!scopeLoading) {
            setScopeResolved(true);
        }
    }, [auth.isAuthenticated, scopeLoading]);

    // As soon as the navigation starts, so that the answer is usually there before the page shows
    useEffect(
        () =>
            router.subscribe('onBeforeNavigate', ({ pathChanged }) => {
                if (pathChanged) {
                    refreshScope(queryClient, SCOPE_MAX_AGE_MS);
                }
            }),
        [router],
    );

    const switcher = canSwitchScope(coverage);
    useEffect(() => {
        // Until the scope is known, the hint of the last load stays
        if (auth.isAuthenticated && !scopeResolved) {
            return;
        }
        rememberBootShell(auth.status, router.basepath, {
            dir: isRTL ? 'rtl' : 'ltr',
            filters: getDashboardWidgetFilters().length,
            switcher,
        });
    }, [auth.status, auth.isAuthenticated, scopeResolved, router, isRTL, switcher]);

    const isReady = (hasSetCustomFieldsMap && scopeResolved) || auth.status === 'unauthenticated';

    useEffect(() => {
        if (!isReady) {
            return;
        }
        return removeBootSplashWhenResolved(router);
    }, [isReady, router]);

    return (
        <>
            <DirectionProvider direction={isRTL ? 'rtl' : 'ltr'}>
                {isReady ? (
                    <RouterProvider router={router} context={{ auth, queryClient }} />
                ) : (
                    <BootSplash />
                )}
                {settings.devMode ? <ReactQueryDevtools /> : null}
            </DirectionProvider>
        </>
    );
}

/**
 * Lightweight full-screen splash shown while auth + server config are still
 * resolving, e.g. after a sign-in. It looks like the boot screen of
 * `index.html`, which covers it on a cold load.
 */
function BootSplash() {
    return (
        <div className="fixed inset-0 flex items-center justify-center bg-background">
            <Spinner className="text-muted-foreground" />
        </div>
    );
}

function App() {
    const [i18nLoaded, setI18nLoaded] = React.useState(false);
    const [extensionsRegistered, setExtensionsRegistered] = React.useState(false);
    const { extensionsLoaded } = useDashboardExtensions();
    useEffect(() => {
        // With this method we dynamically load the catalogs
        void dynamicActivate(defaultLocale, () => {
            setI18nLoaded(true);
        });
        registerDefaults();
    }, []);

    useEffect(() => {
        if (extensionsLoaded) {
            executeDashboardExtensionCallbacks();
            // InnerApp builds the router once, on its first render. The extension
            // routes must be registered before that render.
            setExtensionsRegistered(true);
        }
    }, [extensionsLoaded]);

    if (!i18nLoaded || !extensionsRegistered) {
        // The boot screen of index.html covers the app until the first page
        // has rendered, while the i18n catalogs and dashboard extensions resolve.
        return null;
    }
    return (
        <AppProviders>
            <InnerApp />
            {createPortal(<Toaster />, document.body)}
        </AppProviders>
    );
}

const rootElement = document.getElementById('app')!;

if (!rootElement.innerHTML) {
    // An error that unmounts the app before the first page would leave the boot
    // screen spinning. React reports uncaught errors to the window.
    window.addEventListener('error', removeBootSplash, { once: true });
    const root = createRoot(rootElement);
    root.render(
        <React.StrictMode>
            <App />
        </React.StrictMode>,
    );
}
