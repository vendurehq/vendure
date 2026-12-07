import { uiConfig } from 'virtual:vendure-ui-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LS_KEY_ACTIVE_SCOPE } from '../storage-keys.js';

import { api, WITHOUT_SCOPE_HEADERS } from './api.js';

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

    it('sends the Store and Market of the stored scope, and no Channel token', async () => {
        localStorage.setItem(
            LS_KEY_ACTIVE_SCOPE,
            JSON.stringify({ kind: 'STORE', storeId: '2', marketCode: 'ch' }),
        );
        localStorage.setItem('vendure-selected-channel-token', 'old-token');
        await api.query('query { ok }');
        const headers = sentHeaders();
        expect(headers.get(storeHeaderKey)).toBe('2');
        expect(headers.get(marketCodeKey)).toBe('ch');
        expect(headers.get(sellerHeaderKey)).toBeNull();
        expect(headers.get(uiConfig.api.channelTokenKey)).toBeNull();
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
});
