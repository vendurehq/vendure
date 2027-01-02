import { uiConfig } from 'virtual:vendure-ui-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS } from '../storage-keys.js';

import { api, WITHOUT_SCOPE_HEADERS } from './api.js';
import { getContentLanguageHeaders } from './content-language-headers.js';

const { storeHeaderKey, sellerHeaderKey, marketCodeKey } = uiConfig.api;

describe('api request headers', () => {
    const fetchMock = vi.fn();

    beforeEach(() => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ data: { ok: true } }), {
                headers: { 'Content-Type': 'application/json' },
            }),
        );
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        localStorage.clear();
        fetchMock.mockReset();
    });

    function sentHeaders(): Headers {
        return fetchMock.mock.calls[0][1].headers as Headers;
    }

    it('sends the Store of the stored scope, without a Market that was saved with it, and no Channel token', async () => {
        localStorage.setItem(
            LS_KEY_ACTIVE_SCOPE,
            JSON.stringify({ kind: 'STORE', storeId: '2', marketCode: 'ch' }),
        );
        localStorage.setItem('vendure-selected-channel-token', 'old-token');
        await api.query('query { ok }');
        const headers = sentHeaders();
        expect(headers.get(storeHeaderKey)).toBe('2');
        expect(headers.get(marketCodeKey)).toBeNull();
        expect(headers.get(sellerHeaderKey)).toBeNull();
        expect(headers.get('vendure-token')).toBeNull();
    });

    it('sends no scope header, and not the marker, with WITHOUT_SCOPE_HEADERS', async () => {
        localStorage.setItem(LS_KEY_ACTIVE_SCOPE, JSON.stringify({ kind: 'STORE', storeId: '2' }));
        await api.query('query { ok }', undefined, WITHOUT_SCOPE_HEADERS);
        const headers = sentHeaders();
        expect(headers.get(storeHeaderKey)).toBeNull();
        for (const key of Object.keys(WITHOUT_SCOPE_HEADERS)) {
            expect(headers.get(key)).toBeNull();
        }
    });

    it("sends a request's own scope header instead of the stored scope", async () => {
        localStorage.setItem(
            LS_KEY_ACTIVE_SCOPE,
            JSON.stringify({ kind: 'STORE', storeId: '2', marketCode: 'ch' }),
        );
        await api.query('query { ok }', undefined, { [sellerHeaderKey]: '7' });
        const headers = sentHeaders();
        expect(headers.get(sellerHeaderKey)).toBe('7');
        expect(headers.get(storeHeaderKey)).toBeNull();
        expect(headers.get(marketCodeKey)).toBeNull();
    });

    it.each([
        { name: 'the saved content language', saved: { contentLanguage: 'fr' }, expected: 'fr' },
        { name: 'no language without a saved one', saved: undefined, expected: null },
    ])('sends $name with an ordinary request', async ({ saved, expected }) => {
        if (saved) {
            localStorage.setItem(LS_KEY_USER_SETTINGS, JSON.stringify(saved));
        }
        await api.query('query { ok }');
        expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get('languageCode')).toBe(expected);
    });

    it("sends a request's own content language instead of the saved one, and not the marker", async () => {
        localStorage.setItem(LS_KEY_ACTIVE_SCOPE, JSON.stringify({ kind: 'STORE', storeId: '2' }));
        localStorage.setItem(LS_KEY_USER_SETTINGS, JSON.stringify({ contentLanguage: 'en' }));
        const languageHeaders = getContentLanguageHeaders('de');
        await api.query('query { ok }', undefined, languageHeaders);
        expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get('languageCode')).toBe('de');
        const headers = sentHeaders();
        expect(headers.get(storeHeaderKey)).toBe('2');
        for (const key of Object.keys(languageHeaders)) {
            expect(headers.get(key)).toBeNull();
        }
    });
});
