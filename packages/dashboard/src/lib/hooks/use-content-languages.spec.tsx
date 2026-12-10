import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const useScopeMock = vi.hoisted(() => vi.fn());
const setContentLanguage = vi.hoisted(() => vi.fn());
let contentLanguage = 'en';

vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: useScopeMock }));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({
    useServerConfig: () => ({ availableLanguages: ['en', 'de', 'fr'] }),
}));
vi.mock('@/vdb/hooks/use-sorted-languages.js', () => ({
    useSortedLanguages: (codes?: string[]) => (codes ?? []).map(code => ({ code, label: code })),
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { contentLanguage }, setContentLanguage }),
}));

import { useContentLanguages } from './use-content-languages.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const market = { code: 'ch', availableLanguageCodes: ['de', 'fr'], defaultLanguageCode: 'de' };

describe('useContentLanguages()', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let result: ReturnType<typeof useContentLanguages> | undefined;

    beforeEach(() => {
        container = document.createElement('div');
        root = createRoot(container);
        setContentLanguage.mockReset();
        contentLanguage = 'en';
    });

    afterEach(() => {
        act(() => root.unmount());
    });

    async function render(scope: unknown, scopeMarket?: typeof market) {
        useScopeMock.mockReturnValue({ scope, market: scopeMarket });
        function Probe() {
            result = useContentLanguages();
            return null;
        }
        await act(async () => {
            root.render(<Probe />);
        });
    }

    it("offers the active Market's languages and moves to its default language", async () => {
        await render({ kind: 'STORE', storeId: '2' }, market);
        expect(result?.languages.map(l => l.code)).toEqual(['de', 'fr']);
        expect(setContentLanguage).toHaveBeenCalledWith('de');
    });

    it('offers the GlobalSettings languages in a global scope', async () => {
        await render({ kind: 'GLOBAL' }, market);
        expect(result?.languages.map(l => l.code)).toEqual(['en', 'de', 'fr']);
        expect(setContentLanguage).not.toHaveBeenCalled();
    });

    it('offers the GlobalSettings languages to a Seller outside a Store, which has no Market', async () => {
        contentLanguage = 'xx';
        await render({ kind: 'SELLER', sellerId: '7' }, undefined);
        expect(result?.languages.map(l => l.code)).toEqual(['en', 'de', 'fr']);
        expect(setContentLanguage).toHaveBeenCalledWith('en');
    });
});
