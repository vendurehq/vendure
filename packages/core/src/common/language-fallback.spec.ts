import { LanguageCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import { RequestContext } from '../api/common/request-context';

import { getContextDefaultLanguageCode, getFallbackLanguageCodes } from './language-fallback';

function ctx(languageCode: LanguageCode, storeLanguageCode?: LanguageCode): RequestContext {
    return {
        languageCode,
        store: storeLanguageCode ? { defaultLanguageCode: storeLanguageCode } : undefined,
    } as unknown as RequestContext;
}

describe('getContextDefaultLanguageCode()', () => {
    it("is the Store's default language when the context has a Store", () => {
        expect(getContextDefaultLanguageCode(ctx(LanguageCode.fr, LanguageCode.de), LanguageCode.en)).toBe(
            LanguageCode.de,
        );
    });

    it("is the config's default language when the context has no Store", () => {
        expect(getContextDefaultLanguageCode(ctx(LanguageCode.fr), LanguageCode.en)).toBe(LanguageCode.en);
    });
});

describe('getFallbackLanguageCodes()', () => {
    it('tries the context language, then the Store default, then the config default', () => {
        expect(getFallbackLanguageCodes(ctx(LanguageCode.fr, LanguageCode.de), LanguageCode.en)).toEqual([
            LanguageCode.fr,
            LanguageCode.de,
            LanguageCode.en,
        ]);
    });

    it('tries the context language, then the config default, without a Store', () => {
        expect(getFallbackLanguageCodes(ctx(LanguageCode.fr), LanguageCode.en)).toEqual([
            LanguageCode.fr,
            LanguageCode.en,
        ]);
    });

    it('removes duplicates', () => {
        expect(getFallbackLanguageCodes(ctx(LanguageCode.en, LanguageCode.en), LanguageCode.en)).toEqual([
            LanguageCode.en,
        ]);
        expect(getFallbackLanguageCodes(ctx(LanguageCode.de, LanguageCode.en), LanguageCode.en)).toEqual([
            LanguageCode.de,
            LanguageCode.en,
        ]);
    });

    it('starts with the given language instead of the context language', () => {
        expect(
            getFallbackLanguageCodes(ctx(LanguageCode.fr, LanguageCode.de), LanguageCode.en, LanguageCode.es),
        ).toEqual([LanguageCode.es, LanguageCode.de, LanguageCode.en]);
    });

    // The Store default is kept when the context language equals it
    it('keeps the context defaults when the context language is one of them', () => {
        expect(
            getFallbackLanguageCodes(ctx(LanguageCode.de, LanguageCode.de), LanguageCode.en, LanguageCode.fr),
        ).toEqual([LanguageCode.fr, LanguageCode.de, LanguageCode.en]);
    });
});
