import { useScope } from '@/vdb/hooks/use-scope.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { useSortedLanguages } from '@/vdb/hooks/use-sorted-languages.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { useEffect } from 'react';

/**
 * @description
 * The content languages the user can edit in, without rendering: those of the active Market, or
 * the languages of the GlobalSettings in a global scope. When the content language is not one of
 * them, it is set to the Market's default language.
 *
 * @docsCategory hooks
 * @docsPage useContentLanguages
 * @since 4.0.0
 */
export function useContentLanguages() {
    const { scope, market } = useScope();
    const serverConfig = useServerConfig();
    const {
        settings: { contentLanguage },
        setContentLanguage,
    } = useUserSettings();
    const isGlobal = scope?.kind === 'GLOBAL';
    const codes = isGlobal ? serverConfig?.availableLanguages : market?.availableLanguageCodes;
    const languages = useSortedLanguages(codes);
    const fallback = isGlobal ? codes?.[0] : market?.defaultLanguageCode;

    useEffect(() => {
        if (codes?.length && fallback && !codes.includes(contentLanguage)) {
            setContentLanguage(fallback);
        }
    }, [codes, fallback, contentLanguage]);

    return { languages, contentLanguage, setContentLanguage };
}
