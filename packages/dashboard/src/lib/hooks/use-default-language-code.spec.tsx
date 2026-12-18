import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ useScope: vi.fn(), useServerConfig: vi.fn() }));

vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: mocks.useScope }));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({ useServerConfig: mocks.useServerConfig }));

import { useDefaultLanguageCode } from './use-default-language-code.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('useDefaultLanguageCode()', () => {
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        root = createRoot(document.createElement('div'));
        mocks.useServerConfig.mockReturnValue({ availableLanguages: ['de', 'fr'] });
    });

    afterEach(() => {
        act(() => root.unmount());
    });

    function languageIn(scope: { market?: object; store?: object }) {
        let result: string | undefined;
        function Probe() {
            result = useDefaultLanguageCode();
            return null;
        }
        mocks.useScope.mockReturnValue(scope);
        act(() => root.render(<Probe />));
        return result;
    }

    it("is the Market's default language before the Store's", () => {
        expect(
            languageIn({ market: { defaultLanguageCode: 'it' }, store: { defaultLanguageCode: 'es' } }),
        ).toBe('it');
        expect(languageIn({ store: { defaultLanguageCode: 'es' } })).toBe('es');
    });

    it('is the first available language without a Market or Store', () => {
        expect(languageIn({})).toBe('de');
    });

    it('is a language before the server config is loaded', () => {
        mocks.useServerConfig.mockReturnValue(null);
        expect(languageIn({})).toBe('en');
    });
});
