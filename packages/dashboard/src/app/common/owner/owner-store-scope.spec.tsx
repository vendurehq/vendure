import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ pageScope: undefined as unknown, providerScope: undefined as unknown }));

vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ scope: mocks.pageScope }) }));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({ scope, children }: { scope: unknown; children: ReactNode }) => {
        mocks.providerScope = scope;
        return children;
    },
}));

import { OwnerStoreScope } from './owner-store-scope.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GLOBAL = { kind: 'GLOBAL' };
const storeOwner = { kind: 'STORE', storeId: '3' };

describe('OwnerStoreScope', () => {
    beforeEach(() => {
        mocks.providerScope = 'not rendered';
    });

    it.each([
        ['a record of a Store in All Stores', GLOBAL, storeOwner, { kind: 'STORE', storeId: '3' }],
        [
            "a record of a Seller's Store in the scope of the Seller",
            { kind: 'SELLER', sellerId: '2' },
            storeOwner,
            { kind: 'STORE', storeId: '3' },
        ],
        // The page keeps the Market picked in the Store, whose currency the amounts show
        [
            'a record of the Store the page works in',
            { kind: 'STORE', storeId: '3', marketCode: 'eu' },
            storeOwner,
            undefined,
        ],
        ['a record of a Store without an id', GLOBAL, { kind: 'STORE', storeId: null }, undefined],
        ['a record of a Seller', GLOBAL, { kind: 'SELLER', storeId: null }, undefined],
        ['a record of every Store', GLOBAL, { kind: 'GLOBAL', storeId: null }, undefined],
        ['a new record', GLOBAL, undefined, undefined],
    ])('gives %s the scope of its amounts', (_, pageScope, owner, expected) => {
        mocks.pageScope = pageScope;
        const host = document.createElement('div');
        const root = createRoot(host);
        act(() => root.render(<OwnerStoreScope owner={owner}>content</OwnerStoreScope>));

        expect(host.textContent).toBe('content');
        expect(mocks.providerScope).toEqual(expected);
        act(() => root.unmount());
    });
});
