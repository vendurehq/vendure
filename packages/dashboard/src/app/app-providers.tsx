import { resolveDisplayLanguage } from '@/vdb/lib/resolve-display-language.js';
import { AlertsProvider } from '@/vdb/providers/alerts-provider.js';
import { AuthProvider } from '@/vdb/providers/auth.js';
import { ChannelProvider } from '@/vdb/providers/channel-provider.js';
import { FormatBridge } from '@/vdb/providers/format-bridge.js';
import { I18nProvider } from '@/vdb/providers/i18n-provider.js';
import { ServerConfigProvider } from '@/vdb/providers/server-config.js';
import { ThemeProvider } from '@/vdb/providers/theme-provider.js';
import { UserSettingsProvider } from '@/vdb/providers/user-settings.js';
import { CustomProviders } from '@/vdb/framework/extension-api/custom-providers.js';
import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

export const queryClient = new QueryClient({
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
        },
    },
});

export function AppProviders({ children }: { children: React.ReactNode }) {
    // Before sign-in, use the browser's preferred language when this browser
    // has no saved Dashboard language. The UserSettingsProvider applies the
    // precedence: saved language, then this detection, with authenticated
    // server settings taking precedence once they load.
    const initialDisplayLanguage = resolveDisplayLanguage({
        preferredLanguages: globalThis.navigator?.languages,
        fallbackLanguage: globalThis.navigator?.language,
        availableLanguages: uiConfig.i18n.availableLanguages,
        defaultLanguage: uiConfig.i18n.defaultLanguage,
    });
    return (
        <I18nProvider>
            <QueryClientProvider client={queryClient}>
                <UserSettingsProvider
                    queryClient={queryClient}
                    initialDisplayLanguage={initialDisplayLanguage}
                >
                    <ThemeProvider defaultTheme="system">
                        <AuthProvider>
                            <ServerConfigProvider>
                                <FormatBridge>
                                    <ChannelProvider>
                                        <AlertsProvider>
                                            <CustomProviders location={'app'}>
                                                {children}
                                            </CustomProviders>
                                        </AlertsProvider>
                                    </ChannelProvider>
                                </FormatBridge>
                            </ServerConfigProvider>
                        </AuthProvider>
                    </ThemeProvider>
                </UserSettingsProvider>
            </QueryClientProvider>
        </I18nProvider>
    );
}
