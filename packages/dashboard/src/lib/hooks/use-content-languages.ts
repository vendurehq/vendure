import { useScopeContentLanguageCodes } from '@/vdb/hooks/use-default-content-language-reset.js';
import { useSortedLanguages } from '@/vdb/hooks/use-sorted-languages.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useCallback } from 'react';

/** The search param of a page's content language. */
export const CONTENT_LANGUAGE_SEARCH_PARAM = 'lang';

/**
 * @description
 * The content language in a page's search params, for the `validateSearch` of a route. A route
 * without `validateSearch` keeps `lang` as it is. A route with one must keep it, or the language
 * select of the page's translated fields can't change the language: spread the result into what
 * its `validateSearch` returns.
 *
 * @example
 * ```ts
 * export const Route = createFileRoute('/_authenticated/_reviews/reviews_/$id')({
 *     validateSearch: search => ({
 *         ...validateReviewSearch(search),
 *         ...validateContentLanguageSearch(search),
 *     }),
 * });
 * ```
 *
 * @docsCategory hooks
 * @docsPage useContentLanguages
 * @since 4.0.0
 */
export function validateContentLanguageSearch(search: Record<string, unknown>): { lang?: string } {
    const language = search[CONTENT_LANGUAGE_SEARCH_PARAM];
    return typeof language === 'string' && language ? { lang: language } : {};
}

/**
 * The page's content language: the language of the URL, else the user's default, when either is
 * one of the page's languages. Otherwise the Market's default language, or the first language.
 * While the page's languages are unknown, the language of the URL, else the user's default.
 */
export function resolveContentLanguage(input: {
    urlLanguage: string | undefined;
    defaultLanguage: string;
    languageCodes: readonly string[] | undefined;
    fallbackLanguage: string | undefined;
}): string {
    const { urlLanguage, defaultLanguage, languageCodes, fallbackLanguage } = input;
    if (!languageCodes?.length) {
        return urlLanguage ?? defaultLanguage;
    }
    if (urlLanguage && languageCodes.includes(urlLanguage)) {
        return urlLanguage;
    }
    if (languageCodes.includes(defaultLanguage)) {
        return defaultLanguage;
    }
    return fallbackLanguage ?? languageCodes[0];
}

/**
 * @description
 * The content languages of the page, and the one its translated fields edit.
 *
 * The languages are those of the page's Market, or the languages of the GlobalSettings without
 * one, as in a global scope or a Seller scope outside a Store.
 *
 * The page's content language is kept in the URL as `lang`, so it stays on its page and a link
 * opens the page in it. Without one, the page uses the user's default content language
 * (`defaultContentLanguage`), or the Market's default language when the default is not one of
 * the page's languages. Picking a language on a page never changes the default. The default
 * follows the Market of the Dashboard's own scope only: when that Market doesn't offer it, it
 * becomes the Market's default language. The Market of a page's own scope never changes it.
 *
 * @docsCategory hooks
 * @docsPage useContentLanguages
 * @since 4.0.0
 */
export function useContentLanguages() {
    const { codes, fallback } = useScopeContentLanguageCodes();
    const {
        settings: { contentLanguage: defaultContentLanguage },
        setContentLanguage: setDefaultContentLanguage,
    } = useUserSettings();
    const urlLanguage = useSearch({
        strict: false,
        select: search => (search as Record<string, unknown>)[CONTENT_LANGUAGE_SEARCH_PARAM],
    });
    const navigate = useNavigate();
    const languages = useSortedLanguages(codes);
    const contentLanguage = resolveContentLanguage({
        urlLanguage: typeof urlLanguage === 'string' && urlLanguage ? urlLanguage : undefined,
        defaultLanguage: defaultContentLanguage,
        languageCodes: codes,
        fallbackLanguage: fallback,
    });

    /** Makes `language` the page's content language. The URL is replaced, not pushed. */
    const setContentLanguage = useCallback(
        (language: string) =>
            void navigate({
                to: '.',
                replace: true,
                // The page stays, and its form keeps the unsaved edits of every language
                ignoreBlocker: true,
                search: (prev: Record<string, unknown>) => ({
                    ...prev,
                    [CONTENT_LANGUAGE_SEARCH_PARAM]: language,
                }),
            }),
        [navigate],
    );

    return {
        /** The page's languages, sorted by name. */
        languages,
        /** The language the page's translated fields edit. */
        contentLanguage,
        /** Makes a language the page's content language, in the URL. */
        setContentLanguage,
        /** The user's default content language, which lists and pages without `lang` use. */
        defaultContentLanguage,
        /** Changes the user's default content language. */
        setDefaultContentLanguage,
    };
}
