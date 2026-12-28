import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useStoresColumn } from './use-stores-column.js';

const mocks = vi.hoisted(() => ({ scope: undefined as any, storeCount: 4, lookedUp: [] as string[] }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ scope: mocks.scope }) }));
vi.mock('@/vdb/hooks/use-store-count.js', () => ({ useStoreCount: () => mocks.storeCount }));
vi.mock('@/vdb/hooks/use-scope-labels.js', () => ({
    useScopeLabels: (scopes: Array<{ storeId: string }>) => {
        mocks.lookedUp = scopes.map(scope => scope.storeId);
        return { labelFor: ({ storeId }: { storeId: string }) => `store-${storeId}` };
    },
}));

describe('useStoresColumn', () => {
    beforeEach(() => {
        mocks.scope = { kind: 'GLOBAL' };
        mocks.storeCount = 4;
    });

    /** Renders the cell of the first row of a list. */
    function renderCell(...rows: Array<string[] | undefined>) {
        function Cell() {
            const Column = (useStoresColumn().customizeColumns.storeIds as { cell?: any }).cell;
            const items = rows.map(storeIds => ({ original: { storeIds } }));
            return <Column row={items[0]} table={{ getRowModel: () => ({ rows: items }) }} />;
        }
        const html = renderToStaticMarkup(
            <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                <Cell />
            </I18nProvider>,
        );
        return html.replace(/<[^>]+>/g, '');
    }
    function getColumn() {
        let column: ReturnType<typeof useStoresColumn> | undefined;
        function Probe() {
            column = useStoresColumn();
            return null;
        }
        renderToStaticMarkup(<Probe />);
        return column!;
    }

    it('names up to two Stores, and counts more', () => {
        expect(renderCell(['1'])).toBe('store-1');
        expect(renderCell(['1', '2'])).toBe('store-1, store-2');
        expect(renderCell(['1', '2', '3'])).toBe('3 Stores');
        expect(renderCell(['1', '2', '3', '4'])).toBe('All Stores');
        expect(renderCell([])).toBe('No Store');
    });

    it('shows nothing until the list has loaded with the column', () => {
        expect(renderCell(undefined)).toBe('');
    });

    it('looks up the names of all rows at once, without those it does not show', () => {
        renderCell(['10', '2'], ['2'], ['5', '6', '7']);
        expect(mocks.lookedUp).toEqual(['2', '10']);
    });

    it('shows in a list of several Stores only', () => {
        expect(getColumn().defaultVisibility).toEqual({ storeIds: true });

        mocks.storeCount = 1;
        expect(getColumn()).toEqual({
            customizeColumns: { storeIds: { meta: { disabled: true } } },
            defaultVisibility: {},
        });

        mocks.storeCount = 4;
        mocks.scope = { kind: 'STORE', storeId: '1' };
        expect(getColumn().defaultVisibility).toEqual({});
    });
});
