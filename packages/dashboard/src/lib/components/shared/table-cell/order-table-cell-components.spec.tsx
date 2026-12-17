import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { OrderCodeCell } from './order-table-cell-components.js';

const mocks = vi.hoisted(() => ({ links: [] as Array<{ href?: string; search?: Record<string, string> }> }));

vi.mock('@lingui/react', () => ({ useLingui: () => ({ _: (d: { message?: string }) => d.message ?? '' }) }));
vi.mock('@/vdb/components/shared/detail-page-button.js', () => ({
    DetailPageButton: (props: { href?: string; search?: Record<string, string> }) => {
        mocks.links.push(props);
        return null;
    },
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function linkOf(order: { id: string; code: string; storeId?: string | null }) {
    mocks.links = [];
    const Cell = OrderCodeCell as unknown as React.ComponentType<{ row: { original: typeof order } }>;
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Cell row={{ original: order }} />));
    act(() => root.unmount());
    return mocks.links[0];
}

// OSS-2005 — an order opens in its own Store from a list in another Store or in All Stores
describe('OrderCodeCell', () => {
    it("opens the order in the order's Store", async () => {
        expect(await linkOf({ id: '1', code: 'A1', storeId: '2' })).toMatchObject({
            href: '/orders/1',
            search: { store: '2' },
        });
    });

    it('opens an order without a Store in the Dashboard scope', async () => {
        expect((await linkOf({ id: '1', code: 'A1', storeId: null })).search).toBeUndefined();
        expect((await linkOf({ id: '1', code: 'A1' })).search).toBeUndefined();
    });
});
