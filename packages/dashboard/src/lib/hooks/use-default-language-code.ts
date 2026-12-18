import { type ScopeMarket, useScope } from '@/vdb/hooks/use-scope.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';

/**
 * The default language of translated content in the scope it is called in: the default language of
 * its Market, or of its Store. A page without either, as in All Stores, uses the first available
 * language of the GlobalSettings. A translated field shows this language's value as its fallback,
 * and a record which is created with one translation gets it in this language.
 *
 * Without a Market or Store, the server falls back to the `defaultLanguageCode` of the Vendure
 * config. The Admin API doesn't expose it, so the first available language stands in for it.
 */
export function useDefaultLanguageCode(): ScopeMarket['defaultLanguageCode'] {
    const { market, store } = useScope();
    // The server config has the codes as plain strings
    const firstLanguage = useServerConfig()?.availableLanguages[0] as
        | ScopeMarket['defaultLanguageCode']
        | undefined;
    return (
        market?.defaultLanguageCode ??
        store?.defaultLanguageCode ??
        firstLanguage ??
        // Only until the server config is loaded: the GlobalSettings always have a language
        'en'
    );
}
