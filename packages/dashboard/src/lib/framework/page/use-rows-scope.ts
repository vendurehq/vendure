import type { LocalScopeRequest } from '@/vdb/components/shared/local-scope-provider.js';
import { getContentLanguageHeaders } from '@/vdb/graphql/content-language-headers.js';
import { getScopeRequestHeaders } from '@/vdb/graphql/scope-request-headers.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { getScopeKey } from '@/vdb/utils/scope.js';

import { useAccessKey } from './use-access-key.js';

/**
 * How a list asks for the rows of the scope the page works in, its own or the Dashboard's, and of
 * the content language. The headers name the same scope and language as the key. Without them the
 * API client reads both from localStorage, which can differ during a switch and with another tab.
 * The key also names the administrator and their role assignments, because the cache can outlive them.
 */
export function useRowsScope(enabled: boolean): LocalScopeRequest | undefined {
    const { scope } = useScope();
    const accessKey = useAccessKey();
    const { contentLanguage } = useUserSettings().settings;
    if (!enabled) {
        return undefined;
    }
    return {
        queryKey: `rows-scope:${accessKey}:${getScopeKey(scope)}:${contentLanguage}`,
        requestHeaders: { ...getScopeRequestHeaders(scope), ...getContentLanguageHeaders(contentLanguage) },
    };
}
