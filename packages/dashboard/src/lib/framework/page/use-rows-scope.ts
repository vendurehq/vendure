import type { LocalScopeRequest } from '@/vdb/components/shared/local-scope-provider.js';
import { getContentLanguageHeaders, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { getScopeHeaders, getScopeKey } from '@/vdb/utils/scope.js';
import { uiConfig } from 'virtual:vendure-ui-config';

/**
 * How a list asks for the rows of the scope the page works in, its own or the Dashboard's, and of
 * the content language. The headers name the same scope and language as the key. Without them the
 * API client reads both from localStorage, which can differ during a switch and with another tab.
 */
export function useRowsScope(enabled: boolean): LocalScopeRequest | undefined {
    const { scope } = useScope();
    const { contentLanguage } = useUserSettings().settings;
    if (!enabled) {
        return undefined;
    }
    const scopeHeaders =
        scope && scope.kind !== 'GLOBAL' ? getScopeHeaders(scope, uiConfig.api) : WITHOUT_SCOPE_HEADERS;
    return {
        queryKey: `rows-scope:${getScopeKey(scope)}:${contentLanguage}`,
        requestHeaders: { ...scopeHeaders, ...getContentLanguageHeaders(contentLanguage) },
    };
}
