import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ providerScope: undefined as unknown }));

vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({ scope, children }: { scope?: unknown; children: unknown }) => {
        mocks.providerScope = scope;
        return children;
    },
}));

import { StoreScope } from './store-scope.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// OSS-2005 — the Store page reads the Markets and sales channels of the Store it shows, also while
// the Dashboard works in another Store
describe('StoreScope', () => {
    it('runs its blocks in the Store the page shows', () => {
        const container = document.createElement('div');
        const root = createRoot(container);
        act(() =>
            root.render(
                <StoreScope storeId="5">
                    <span>Markets</span>
                </StoreScope>,
            ),
        );
        expect(mocks.providerScope).toEqual({ kind: 'STORE', storeId: '5' });
        expect(container.textContent).toBe('Markets');
        act(() => root.unmount());
    });
});
