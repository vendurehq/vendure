import { TooltipProvider } from '@/vdb/components/ui/tooltip.js';
import { CustomProviders } from '@/vdb/framework/extension-api/custom-providers.js';
import { QUERY_RETRY_DELAY_MS, shouldRetryQuery } from '@/vdb/graphql/query-retry.js';
import { useDefaultContentLanguageReset } from '@/vdb/hooks/use-default-content-language-reset.js';
import { AuthProvider } from '@/vdb/providers/auth.js';
import { FormatBridge } from '@/vdb/providers/format-bridge.js';
import { I18nProvider } from '@/vdb/providers/i18n-provider.js';
import { changesScopeSummary, refreshScope, ScopeProvider } from '@/vdb/providers/scope-provider.js';
import { ServerConfigProvider } from '@/vdb/providers/server-config.js';
import { ThemeProvider } from '@/vdb/providers/theme-provider.js';
import { UserSettingsProvider } from '@/vdb/providers/user-settings.js';
import { isStoreRequiredError } from '@/vdb/utils/scope.js';
import { keepPreviousData, MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

export const queryClient: QueryClient = new QueryClient({
    mutationCache: new MutationCache({
        onSuccess: data => {
            // The sidebar shows Markets, for example, once there are two
            if (changesScopeSummary(data)) {
                void queryClient.invalidateQueries({ queryKey: ['scopeSummary'] });
            }
        },
        onError: error => {
            // The page still works in the only Store, and another session has created a second one.
            // With the scope read again, the next save on the same page is sent without that Store's values.
            if (isStoreRequiredError(error)) {
                refreshScope(queryClient);
            }
        },
    }),
    defaultOptions: {
        queries: {
            // Keep the previously fetched data on screen while a query refetches
            // (e.g. when paginating, sorting, filtering, or changing a debounced
            // search term that is part of the queryKey). Without this, list
            // tables and selectors blank out for ~1 frame on every key change.
            placeholderData: keepPreviousData,
            // Tab-switching and reconnects are noisy on a long-lived dashboard
            // session and cause visible flashes. Individual queries can opt-in
            // again where it matters (e.g. polling).
            refetchOnWindowFocus: false,
            retry: shouldRetryQuery,
            retryDelay: QUERY_RETRY_DELAY_MS,
        },
        // The server may have applied a mutation whose answer was lost, so never send it twice.
        mutations: { retry: false },
    },
});

/** Keeps the user's default content language in the Market of the Dashboard's own scope. */
function DefaultContentLanguageReset() {
    useDefaultContentLanguageReset();
    return null;
}

export function AppProviders({ children }: { children: React.ReactNode }) {
    return (
        <I18nProvider>
            <QueryClientProvider client={queryClient}>
                <UserSettingsProvider queryClient={queryClient}>
                    <ThemeProvider defaultTheme="system">
                        <AuthProvider>
                            <ServerConfigProvider>
                                <FormatBridge>
                                    <ScopeProvider>
                                        {/* Here, outside every page's own scope, which must not change the default */}
                                        <DefaultContentLanguageReset />
                                        {/* One provider, so moving between triggers opens the next tooltip at once. */}
                                        <TooltipProvider>
                                            <CustomProviders location={'app'}>{children}</CustomProviders>
                                        </TooltipProvider>
                                    </ScopeProvider>
                                </FormatBridge>
                            </ServerConfigProvider>
                        </AuthProvider>
                    </ThemeProvider>
                </UserSettingsProvider>
            </QueryClientProvider>
        </I18nProvider>
    );
}
