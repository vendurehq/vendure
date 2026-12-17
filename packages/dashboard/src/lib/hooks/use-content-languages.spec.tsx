import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    useScope: vi.fn(),
    setDefaultContentLanguage: vi.fn(),
    navigate: vi.fn(),
    defaultContentLanguage: 'en',
    search: {} as Record<string, unknown>,
}));

vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: mocks.useScope }));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({
    useServerConfig: () => ({ availableLanguages: ['en', 'de', 'fr'] }),
}));
vi.mock('@/vdb/hooks/use-sorted-languages.js', () => ({
    useSortedLanguages: (codes?: string[]) => (codes ?? []).map(code => ({ code, label: code })),
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({
        settings: { contentLanguage: mocks.defaultContentLanguage },
        setContentLanguage: mocks.setDefaultContentLanguage,
    }),
}));
vi.mock('@tanstack/react-router', () => ({
    useSearch: ({ select }: { select: (search: Record<string, unknown>) => unknown }) => select(mocks.search),
    useNavigate: () => mocks.navigate,
}));

import { resolveContentLanguage, useContentLanguages } from './use-content-languages.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const market = { code: 'ch', availableLanguageCodes: ['de', 'fr'], defaultLanguageCode: 'de' };

describe('useContentLanguages()', () => {
    let root: ReturnType<typeof createRoot>;
    let result: ReturnType<typeof useContentLanguages> | undefined;

    beforeEach(() => {
        root = createRoot(document.createElement('div'));
        mocks.setDefaultContentLanguage.mockReset();
        mocks.navigate.mockReset();
        mocks.defaultContentLanguage = 'en';
        mocks.search = {};
    });

    afterEach(() => {
        act(() => root.unmount());
    });

    async function render(scope: unknown, scopeMarket?: typeof market) {
        mocks.useScope.mockReturnValue({ scope, market: scopeMarket });
        function Probe() {
            result = useContentLanguages();
            return null;
        }
        await act(async () => {
            root.render(<Probe />);
        });
    }

    it("offers the Market's languages, and uses its default language without changing the user's", async () => {
        await render({ kind: 'STORE', storeId: '2' }, market);
        expect(result?.languages.map(l => l.code)).toEqual(['de', 'fr']);
        expect(result?.contentLanguage).toBe('de');
        expect(result?.defaultContentLanguage).toBe('en');
        expect(mocks.setDefaultContentLanguage).not.toHaveBeenCalled();
    });

    it('uses the language of the URL when it is one of the languages', async () => {
        mocks.search = { lang: 'fr' };
        await render({ kind: 'STORE', storeId: '2' }, market);
        expect(result?.contentLanguage).toBe('fr');
    });

    it('ignores a language of the URL which is not one of the languages', async () => {
        mocks.search = { lang: 'ja' };
        mocks.defaultContentLanguage = 'fr';
        await render({ kind: 'STORE', storeId: '2' }, market);
        expect(result?.contentLanguage).toBe('fr');
    });

    it('offers the GlobalSettings languages in a global scope', async () => {
        await render({ kind: 'GLOBAL' }, market);
        expect(result?.languages.map(l => l.code)).toEqual(['en', 'de', 'fr']);
        expect(result?.contentLanguage).toBe('en');
    });

    it('offers the GlobalSettings languages to a Seller outside a Store, which has no Market', async () => {
        mocks.defaultContentLanguage = 'xx';
        await render({ kind: 'SELLER', sellerId: '7' }, undefined);
        expect(result?.languages.map(l => l.code)).toEqual(['en', 'de', 'fr']);
        expect(result?.contentLanguage).toBe('en');
        expect(mocks.setDefaultContentLanguage).not.toHaveBeenCalled();
    });

    it('puts a picked language in the URL, replacing the history entry', async () => {
        mocks.search = { lang: 'de', store: '2' };
        await render({ kind: 'STORE', storeId: '2' }, market);
        act(() => result?.setContentLanguage('fr'));
        const options = mocks.navigate.mock.calls[0][0];
        expect(options.replace).toBe(true);
        // The unsaved-changes guard of a detail page must not stop a language switch
        expect(options.ignoreBlocker).toBe(true);
        expect(options.search({ lang: 'de', store: '2' })).toEqual({ lang: 'fr', store: '2' });
        expect(mocks.setDefaultContentLanguage).not.toHaveBeenCalled();
    });
});

describe('resolveContentLanguage()', () => {
    const languageCodes = ['de', 'fr'];

    it('takes the URL language, then the default, then the fallback', () => {
        const input = { defaultLanguage: 'fr', languageCodes, fallbackLanguage: 'de' };
        expect(resolveContentLanguage({ ...input, urlLanguage: 'de' })).toBe('de');
        expect(resolveContentLanguage({ ...input, urlLanguage: undefined })).toBe('fr');
        expect(resolveContentLanguage({ ...input, urlLanguage: 'en', defaultLanguage: 'en' })).toBe('de');
    });

    it('takes the first language without a fallback', () => {
        expect(
            resolveContentLanguage({
                urlLanguage: undefined,
                defaultLanguage: 'en',
                languageCodes,
                fallbackLanguage: undefined,
            }),
        ).toBe('de');
    });

    it('takes the URL language, else the default, while the languages are unknown', () => {
        const input = { defaultLanguage: 'en', languageCodes: undefined, fallbackLanguage: undefined };
        expect(resolveContentLanguage({ ...input, urlLanguage: 'de' })).toBe('de');
        expect(resolveContentLanguage({ ...input, urlLanguage: undefined })).toBe('en');
    });
});
