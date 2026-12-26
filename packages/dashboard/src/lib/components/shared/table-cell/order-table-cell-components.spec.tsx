import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { CustomerCell, OrderCodeCell } from './order-table-cell-components.js';

const mocks = vi.hoisted(() => ({
    links: [] as Array<{ href?: string; search?: Record<string, string> }>,
    customerLinks: [] as Array<{ to?: string; search?: Record<string, string>; children?: React.ReactNode }>,
}));

vi.mock('@lingui/react', () => ({ useLingui: () => ({ _: (d: { message?: string }) => d.message ?? '' }) }));
vi.mock('@/vdb/components/shared/detail-page-button.js', () => ({
    DetailPageButton: (props: { href?: string; search?: Record<string, string> }) => {
        mocks.links.push(props);
        return null;
    },
}));
vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal()),
    Link: (props: { to?: string; search?: Record<string, string> }) => {
        mocks.customerLinks.push(props);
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

async function customerLinkOf(order: {
    customer: { id: string; firstName: string; lastName: string; emailAddress?: string };
    storeId?: string | null;
}) {
    mocks.customerLinks = [];
    const Cell = CustomerCell as unknown as React.ComponentType<{ row: { original: typeof order } }>;
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Cell row={{ original: order }} />));
    act(() => root.unmount());
    return mocks.customerLinks[0];
}

// OSS-2005 — a customer is in the customer pool of a Store, so it opens in its order's Store
describe('CustomerCell', () => {
    const customer = { id: '5', firstName: 'Terry', lastName: 'Trade' };

    it("opens the customer in the order's Store", async () => {
        expect(await customerLinkOf({ customer, storeId: '3' })).toMatchObject({
            to: '/customers/5',
            search: { store: '3' },
        });
    });

    it('opens the customer of an order without a Store in the Dashboard scope', async () => {
        expect((await customerLinkOf({ customer, storeId: null })).search).toBeUndefined();
        expect((await customerLinkOf({ customer })).search).toBeUndefined();
    });

    // OSS-2110 — the link of a customer without a name was blank
    it('shows the email address of a customer without a name', async () => {
        const nameless = { id: '5', firstName: '', lastName: '', emailAddress: 'terry@example.com' };
        expect((await customerLinkOf({ customer: nameless })).children).toBe('terry@example.com');
    });
});
