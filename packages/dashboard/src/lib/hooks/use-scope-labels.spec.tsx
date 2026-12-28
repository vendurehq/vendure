import { V3_DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import type { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { writePageStore } from '@/vdb/utils/scope.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useScopeLabels } from './use-scope-labels.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    scope: { store: undefined, stores: { items: [] } } as {
        store: { id: string; code: string } | undefined;
        stores: { items: Array<{ id: string; code: string }> };
    },
}));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: mocks.query } }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => mocks.scope }));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const storeScope = (storeId: string): RoleScope => ({ kind: 'STORE', storeId });

describe('useScopeLabels', () => {
    let root: Root;
    /** The labels of each render, so that a name which arrives late shows. */
    let renders: string[][];

    beforeEach(() => {
        root = createRoot(document.createElement('div'));
        renders = [];
        mocks.query.mockReset().mockResolvedValue({ stores: { items: [{ id: '9', code: 'vienna' }] } });
        mocks.scope = { store: undefined, stores: { items: [] } };
    });

    afterEach(() => {
        act(() => root.unmount());
        localStorage.clear();
    });

    async function renderLabels(scopes: RoleScope[]) {
        function Probe() {
            const { labelFor } = useScopeLabels(scopes);
            renders.push(scopes.map(labelFor));
            return null;
        }
        await act(async () => {
            root.render(
                <QueryClientProvider client={new QueryClient()}>
                    <I18nProvider i18n={i18n}>
                        <Probe />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
        await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 0));
        });
    }

    it('names the Store of the scope and the listed Stores from the first render, without a query', async () => {
        mocks.scope = {
            store: { id: '30', code: 'berlin' },
            stores: { items: [{ id: '1', code: V3_DEFAULT_CHANNEL_CODE }] },
        };

        await renderLabels([storeScope('30'), storeScope('1')]);

        expect(renders[0]).toEqual(['berlin', 'Default Store']);
        expect(mocks.query).not.toHaveBeenCalled();
    });

    it('looks up only the Stores which are not loaded, and names them by id until then', async () => {
        mocks.scope = { store: { id: '30', code: 'berlin' }, stores: { items: [] } };

        await renderLabels([storeScope('30'), storeScope('9')]);

        expect(renders[0]).toEqual(['berlin', 'Store 9']);
        expect(renders.at(-1)).toEqual(['berlin', 'vienna']);
        expect(mocks.query).toHaveBeenCalledTimes(1);
        expect(mocks.query.mock.calls[0][1]).toEqual({ options: { take: 1, filter: { id: { in: ['9'] } } } });
    });

    it('names the Store a page last worked in from the first render, and then by its current code', async () => {
        writePageStore({ id: '9', code: 'wien' });

        await renderLabels([storeScope('9'), storeScope('8')]);

        expect(renders[0]).toEqual(['wien', 'Store 8']);
        expect(renders.at(-1)).toEqual(['vienna', 'Store 8']);
    });
});
