import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { CollectionVariantLink } from './collection-variant-link.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ localScope: undefined as unknown }));
vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal<object>()),
    Link: ({ to, search, children }: { to: string; search: object; children?: ReactNode }) => (
        <a href={`${to}?${new URLSearchParams({ ...search })}`}>{children}</a>
    ),
}));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => mocks.localScope }));

describe('CollectionVariantLink', () => {
    function getHref(localScope: unknown) {
        mocks.localScope = localScope;
        const container = document.createElement('div');
        const root = createRoot(container);
        act(() => root.render(<CollectionVariantLink variant={{ id: '7', name: 'Laptop 13 inch' }} />));
        const href = container.querySelector('a')?.getAttribute('href');
        act(() => root.unmount());
        return href;
    }

    it('opens the variant in the Store of the collection page', () => {
        expect(getHref({ scope: { kind: 'STORE', storeId: '2' } })).toBe('../../product-variants/7?store=2');
    });

    it("opens the variant in the Dashboard's scope without a Store of the page", () => {
        expect(getHref(undefined)).toBe('../../product-variants/7?');
    });
});
