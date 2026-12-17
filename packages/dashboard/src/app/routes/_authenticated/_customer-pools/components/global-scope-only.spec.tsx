import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    canUseGlobal: true,
    isLoading: false,
    // The scope of the LocalScopeProvider around the children
    providerScope: 'no LocalScopeProvider' as unknown,
}));

vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ canUseGlobal: mocks.canUseGlobal, isLoading: mocks.isLoading }),
}));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({ scope, children }: { scope?: unknown; children: unknown }) => {
        mocks.providerScope = scope;
        return children;
    },
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));

import { GlobalScopeOnly } from './global-scope-only.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render() {
    const container = document.createElement('div');
    const root = createRoot(container);
    act(() =>
        root.render(
            <GlobalScopeOnly>
                <span data-testid="pools" />
            </GlobalScopeOnly>,
        ),
    );
    const result = {
        pools: container.querySelector('[data-testid="pools"]'),
        note: container.querySelector('[data-testid="global-scope-only"]'),
    };
    act(() => root.unmount());
    return result;
}

// OSS-2005 — customer pools work in All Stores, whatever the Dashboard's scope
describe('GlobalScopeOnly', () => {
    beforeEach(() => {
        mocks.canUseGlobal = true;
        mocks.isLoading = false;
        mocks.providerScope = 'no LocalScopeProvider';
    });

    it('shows the pools of an administrator with a global role in the global scope', () => {
        const { pools, note } = render();
        expect(pools).not.toBeNull();
        expect(note).toBeNull();
        expect(mocks.providerScope).toEqual({ kind: 'GLOBAL' });
    });

    it('shows a note to an administrator without a global role', () => {
        mocks.canUseGlobal = false;
        const { pools, note } = render();
        expect(pools).toBeNull();
        expect(note).not.toBeNull();
    });

    it('shows nothing while the scope loads', () => {
        mocks.isLoading = true;
        const { pools, note } = render();
        expect(pools).toBeNull();
        expect(note).toBeNull();
    });
});
