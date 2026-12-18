import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PageStoreLabel } from './page-store-label.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ localScope: undefined as any }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => mocks.localScope }));
vi.mock('@/vdb/hooks/use-scope-labels.js', () => ({
    useScopeLabels: () => ({
        labelFor: (scope: { kind: string; storeId?: string }) =>
            scope.kind === 'GLOBAL' ? 'All Stores' : `store-${scope.storeId}`,
    }),
}));
vi.mock('@lingui/react', () => ({
    Trans: ({ message, id }: { message?: string; id: string }) => <>{message ?? id}</>,
}));

describe('PageStoreLabel', () => {
    let container: HTMLElement;
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => act(() => root.unmount()));

    const render = (localScope: unknown) => {
        mocks.localScope = localScope;
        act(() => root.render(<PageStoreLabel />));
        return container.textContent;
    };

    // OSS-2005 — the sidebar names the Dashboard's Store, not the Store which the page saves in
    it('names the Store of a page in its own scope, and nothing in the scope of the Dashboard', () => {
        expect(render({ scope: { kind: 'STORE', storeId: '2' }, isCovered: true })).toBe('Storestore-2');
        expect(render({ scope: { kind: 'GLOBAL' }, isCovered: true })).toBe('StoreAll Stores');
        expect(render({ scope: { kind: 'STORE', storeId: '2' }, isCovered: false })).toBe('');
        expect(render(undefined)).toBe('');
    });
});
