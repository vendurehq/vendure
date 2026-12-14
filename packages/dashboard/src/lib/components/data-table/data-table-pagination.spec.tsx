import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import {
    getCoreRowModel,
    getPaginationRowModel,
    type PaginationState,
    type TableOptions,
    useReactTable,
} from '@tanstack/react-table';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DataTablePagination } from './data-table-pagination.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const rows = Array.from({ length: 54 }, (_, i) => ({ id: String(i + 1) }));

type Row = (typeof rows)[number];

function Harness({ options }: { options: Partial<TableOptions<Row>> & { data: Row[] } }) {
    const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 });
    const table = useReactTable({
        columns: [{ accessorKey: 'id' }],
        getCoreRowModel: getCoreRowModel(),
        getPaginationRowModel: getPaginationRowModel(),
        state: { pagination },
        onPaginationChange: setPagination,
        ...options,
    });
    return (
        <I18nProvider i18n={i18n}>
            <DataTablePagination table={table} />
        </I18nProvider>
    );
}

describe('DataTablePagination', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });

    const range = () => container.querySelector('[data-slot="table-pagination-range"]')?.textContent;
    const button = (slot: 'previous' | 'next') =>
        container.querySelector<HTMLButtonElement>(`[data-slot="table-pagination-${slot}"]`)!;

    it('shows the item range of a client-side table and pages through it', () => {
        act(() => root.render(<Harness options={{ data: rows }} />));
        expect(range()).toBe('1–10 of 54');
        expect(button('previous').disabled).toBe(true);

        act(() => button('next').click());
        expect(range()).toBe('11–20 of 54');
        expect(button('previous').disabled).toBe(false);
    });

    it('uses rowCount as the total of a server-paginated table', () => {
        act(() =>
            root.render(
                <Harness options={{ data: rows.slice(0, 10), manualPagination: true, rowCount: 54 }} />,
            ),
        );
        expect(range()).toBe('1–10 of 54');
        act(() => button('next').click());
        expect(range()).toBe('11–20 of 54');
    });

    it('shows the page number when a server-paginated table has only a page count', () => {
        act(() =>
            root.render(
                <Harness options={{ data: rows.slice(0, 10), manualPagination: true, pageCount: 6 }} />,
            ),
        );
        expect(range()).toBe('Page 1 of 6');
        expect(button('next').disabled).toBe(false);

        act(() => button('next').click());
        expect(range()).toBe('Page 2 of 6');
    });

    it('keeps the next page reachable when the page count is unknown', () => {
        act(() =>
            root.render(
                <Harness options={{ data: rows.slice(0, 10), manualPagination: true, pageCount: -1 }} />,
            ),
        );
        expect(button('next').disabled).toBe(false);
        act(() => button('next').click());
        expect(button('previous').disabled).toBe(false);
        expect(button('next').disabled).toBe(false);
    });
});
