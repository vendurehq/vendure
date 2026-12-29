import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ storeCount: 1 }));

vi.mock('@lingui/react', () => ({ Trans: ({ message }: { message?: string }) => message ?? '' }));
vi.mock('@/vdb/components/ui/status-badge.js', () => ({ StatusBadge: () => null }));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({ useLocalFormat: () => ({}) }));
vi.mock('@/vdb/hooks/use-store-count.js', () => ({ useStoreCount: () => mocks.storeCount }));

import { useBasePricesColumn } from './use-base-prices-column.js';

function getHeader() {
    function Header() {
        const { basePriceSummaries } = useBasePricesColumn({ isShown: true }).customizeColumns;
        return (basePriceSummaries as { header: () => ReactNode }).header();
    }
    return renderToStaticMarkup(<Header />);
}

describe('useBasePricesColumn', () => {
    beforeEach(() => {
        mocks.storeCount = 1;
    });

    it('names the column by the number of Stores and not by the rows', () => {
        expect(getHeader()).toBe('Price');
        mocks.storeCount = 3;
        expect(getHeader()).toBe('Prices');
    });

    it('has no column when it is not shown', () => {
        let columns: unknown;
        function Hidden() {
            columns = useBasePricesColumn({ isShown: false });
            return null;
        }
        renderToStaticMarkup(<Hidden />);
        expect(columns).toEqual({
            customizeColumns: { basePriceSummaries: { meta: { disabled: true } } },
            defaultVisibility: {},
        });
    });
});
