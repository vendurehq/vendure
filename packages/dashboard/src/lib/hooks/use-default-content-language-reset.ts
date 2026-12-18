import { useDefaultLanguageCode } from '@/vdb/hooks/use-default-language-code.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { useEffect } from 'react';

/**
 * The content language codes of the scope it is called in: the languages of its Market, or the
 * languages of the GlobalSettings without one, as in a global scope or a Seller scope outside a
 * Store. `fallback` is the scope's default language. With a single Store, the server gives a global
 * scope that Store's Market: the languages are still those of the GlobalSettings, and the fallback is
 * the Market's default language, which is always one of them.
 */
export function useScopeContentLanguageCodes() {
    const { scope, market } = useScope();
    const serverConfig = useServerConfig();
    const fallback = useDefaultLanguageCode();
    const marketLanguages = scope?.kind === 'GLOBAL' ? undefined : market?.availableLanguageCodes;
    return {
        codes: marketLanguages ?? serverConfig?.availableLanguages,
        fallback,
    };
}

/**
 * Keeps the user's default content language one of the languages of the Dashboard's own scope.
 * When it is not, it becomes the default language of that scope. Lists and pages
 * without a language of their own then ask for a language which their Market has.
 *
 * Call it once, outside every `LocalScopeProvider`: the Market of a page's own scope must never
 * change the user's default.
 */
export function useDefaultContentLanguageReset() {
    const { codes, fallback } = useScopeContentLanguageCodes();
    const {
        settings: { contentLanguage },
        setContentLanguage,
    } = useUserSettings();
    useEffect(() => {
        if (codes?.length && fallback && !codes.includes(contentLanguage)) {
            setContentLanguage(fallback);
        }
    }, [codes, fallback, contentLanguage, setContentLanguage]);
}
