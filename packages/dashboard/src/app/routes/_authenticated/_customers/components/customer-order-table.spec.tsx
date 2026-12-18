import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ table: undefined as undefined | Record<string, any> }));

// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ useLingui: () => ({ _: () => '' }) }));
vi.mock('@/vdb/components/shared/paginated-list-data-table.js', () => ({
    PaginatedListDataTable: (props: Record<string, any>) => {
        mocks.table = props;
        return null;
    },
}));

import { CustomerOrderTable } from './customer-order-table.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(customerId: string) {
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<CustomerOrderTable customerId={customerId} />));
    act(() => root.unmount());
    return mocks.table!;
}

// OSS-2005 — a customer's orders open in their own Store
describe('CustomerOrderTable', () => {
    it('reads the Store of each order for its link, also with the Store column hidden', () => {
        const table = render('5');
        expect(table.defaultVisibility.storeId).toBe(false);
        expect(table.customizeColumns.code.meta.dependencies).toEqual(['storeId']);
    });

    it('keeps the orders of each customer under their own key', () => {
        expect(render('5').transformQueryKey(['orders'])).toEqual(['orders', '5']);
        expect(render('6').transformQueryKey(['orders'])).toEqual(['orders', '6']);
    });

    it('remembers the number of orders of each customer', () => {
        expect(render('5').rowCountKey).toBeTruthy();
        expect(render('6').rowCountKey).not.toBe(render('5').rowCountKey);
    });
});
