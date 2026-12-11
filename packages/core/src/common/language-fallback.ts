import { LanguageCode } from '@vendure/common/lib/generated-types';

import type { RequestContext } from '../api/common/request-context';

/**
 * @description
 * The default language of the given context: the default language of its Store, or the default
 * language in the config when the context has no Store.
 *
 * A global context in an installation with a single Store has that Store, so it uses the Store's
 * language. Only a global context without a Store, as in an installation with several Stores,
 * uses the config's language.
 *
 * @internal
 */
export function getContextDefaultLanguageCode(
    ctx: RequestContext,
    configDefaultLanguageCode: LanguageCode,
): LanguageCode {
    // TODO(v4-channels P5-6): provisional: the Store's language applies whenever there is a Store, also in a global context.
    return ctx.store?.defaultLanguageCode ?? configDefaultLanguageCode;
}

/**
 * @description
 * The languages to try, in order, when reading a translated value in the given context: the
 * requested language (the language of the context unless another is given), then
 * {@link getContextDefaultLanguageCode}, then the default language in the config. Duplicates are
 * removed.
 *
 * @internal
 */
export function getFallbackLanguageCodes(
    ctx: RequestContext,
    configDefaultLanguageCode: LanguageCode,
    languageCode: LanguageCode = ctx.languageCode,
): [LanguageCode, ...LanguageCode[]] {
    const codes = [
        languageCode,
        getContextDefaultLanguageCode(ctx, configDefaultLanguageCode),
        configDefaultLanguageCode,
    ];
    return codes.filter((code, index) => code != null && codes.indexOf(code) === index) as [
        LanguageCode,
        ...LanguageCode[],
    ];
}
