import { ScopeContext, type ScopeContextValue } from '@/vdb/providers/scope-provider.js';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    setDefaultContentLanguage: vi.fn(),
    defaultContentLanguage: 'en',
}));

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
    useSearch: ({ select }: { select: (search: Record<string, unknown>) => unknown }) => select({}),
    useNavigate: () => vi.fn(),
}));

import { useContentLanguages } from './use-content-languages.js';
import { useDefaultContentLanguageReset } from './use-default-content-language-reset.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const englishMarket = { code: 'uk', availableLanguageCodes: ['en'], defaultLanguageCode: 'en' };
const swissMarket = { code: 'ch', availableLanguageCodes: ['de', 'fr'], defaultLanguageCode: 'de' };

/** A scope context as the ScopeProvider, or a LocalScopeProvider inside it, gives it. */
function scopeContext(
    market: typeof englishMarket,
    scope: ScopeContextValue['scope'] = { kind: 'STORE', storeId: '1' },
): ScopeContextValue {
    return { scope, market } as unknown as ScopeContextValue;
}

function Reset() {
    useDefaultContentLanguageReset();
    return null;
}

let pageLanguage: string | undefined;

function Page() {
    pageLanguage = useContentLanguages().contentLanguage;
    return null;
}

describe('useDefaultContentLanguageReset()', () => {
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        root = createRoot(document.createElement('div'));
        mocks.setDefaultContentLanguage.mockReset();
        mocks.defaultContentLanguage = 'en';
        pageLanguage = undefined;
    });

    afterEach(() => {
        act(() => root.unmount());
    });

    async function render(children: ReactNode) {
        await act(async () => {
            root.render(children);
        });
    }

    it("resets the default to the Market's default language when the Dashboard's Market doesn't offer it", async () => {
        await render(
            <ScopeContext.Provider value={scopeContext(swissMarket)}>
                <Reset />
            </ScopeContext.Provider>,
        );
        expect(mocks.setDefaultContentLanguage).toHaveBeenCalledWith('de');
    });

    // With a single Store, the server gives All Stores the default Market of that Store
    it("resets the default to the Market's default language in a global scope with a Market", async () => {
        mocks.defaultContentLanguage = 'es';
        await render(
            <ScopeContext.Provider value={scopeContext(swissMarket, { kind: 'GLOBAL' })}>
                <Reset />
            </ScopeContext.Provider>,
        );
        // The first language of the GlobalSettings is English
        expect(mocks.setDefaultContentLanguage).toHaveBeenCalledWith('de');
    });

    it("keeps a language of the GlobalSettings in a global scope, also when its Market doesn't offer it", async () => {
        await render(
            <ScopeContext.Provider value={scopeContext(swissMarket, { kind: 'GLOBAL' })}>
                <Reset />
            </ScopeContext.Provider>,
        );
        expect(mocks.setDefaultContentLanguage).not.toHaveBeenCalled();
    });

    it("keeps a default which the Dashboard's Market offers", async () => {
        await render(
            <ScopeContext.Provider value={scopeContext(englishMarket)}>
                <Reset />
            </ScopeContext.Provider>,
        );
        expect(mocks.setDefaultContentLanguage).not.toHaveBeenCalled();
    });

    it("never changes the default for the Market of a page's own scope", async () => {
        await render(
            <ScopeContext.Provider value={scopeContext(englishMarket)}>
                <Reset />
                {/* As a LocalScopeProvider re-provides the scope context with the page's Market */}
                <ScopeContext.Provider value={scopeContext(swissMarket)}>
                    <Page />
                </ScopeContext.Provider>
            </ScopeContext.Provider>,
        );
        expect(mocks.setDefaultContentLanguage).not.toHaveBeenCalled();
        // The page still edits one of its own Market's languages
        expect(pageLanguage).toBe('de');
    });
});
