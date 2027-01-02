import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sortByStore, useStoreGroups } from './use-store-groups.js';

const mocks = vi.hoisted(() => ({
    scope: undefined as any,
    localScope: undefined as any,
    storeCount: 4,
    lookedUp: [] as string[],
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ scope: mocks.scope }) }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => mocks.localScope }));
vi.mock('@/vdb/hooks/use-store-count.js', () => ({ useStoreCount: () => mocks.storeCount }));
vi.mock('@/vdb/hooks/use-scope-labels.js', () => ({
    useScopeLabels: (scopes: Array<{ storeId: string }>) => {
        mocks.lookedUp = scopes.map(scope => scope.storeId);
        return { labelFor: ({ storeId }: { storeId: string }) => `store-${storeId}` };
    },
}));

function getStoreGroups() {
    let storeGroups: ReturnType<typeof useStoreGroups> | undefined;
    function Probe() {
        storeGroups = useStoreGroups({
            loadTotals: () => Promise.resolve({}),
            renderTotal: total => `${total} Markets`,
        });
        return null;
    }
    renderToStaticMarkup(<Probe />);
    return storeGroups!;
}

describe('sortByStore', () => {
    it('sorts by Store first, and by code within a Store', () => {
        expect(Object.entries(sortByStore({}).options.sort)).toEqual([
            ['storeId', 'ASC'],
            ['code', 'ASC'],
        ]);
    });

    it("keeps the list's own sort within a Store", () => {
        const variables = { options: { take: 10, sort: { code: 'DESC' as const } } };
        expect(sortByStore(variables)).toEqual({
            options: { take: 10, sort: { storeId: 'ASC', code: 'DESC' } },
        });
    });

    // The server sorts by these before `storeId`, whatever their place in the request
    it('drops a sort which would mix the rows of the Stores', () => {
        expect(sortByStore({ options: { sort: { createdAt: 'DESC' } } }).options.sort).toEqual({
            storeId: 'ASC',
            code: 'ASC',
        });
    });
});

describe('useStoreGroups', () => {
    beforeEach(() => {
        mocks.scope = { kind: 'GLOBAL' };
        mocks.localScope = undefined;
        mocks.storeCount = 4;
    });

    it('lists the rows of all Stores by Store', () => {
        const { listProps, transformVariables, customizeColumns, newRecordSearch } = getStoreGroups();
        expect(listProps.rowGroups?.field).toBe('storeId');
        expect(transformVariables({ options: {} })).toEqual({
            allStores: true,
            options: { sort: { storeId: 'ASC', code: 'ASC' } },
        });
        expect(customizeColumns).toHaveProperty('createdAt', { enableSorting: false });
        expect(newRecordSearch).toEqual({ store: undefined });
    });

    it("lists the rows of the only Store with the list's own sort, without headings", () => {
        mocks.storeCount = 1;
        const { listProps, transformVariables, customizeColumns } = getStoreGroups();
        expect(listProps.rowGroups).toBeUndefined();
        const variables = { options: { sort: { createdAt: 'DESC' as const } } };
        expect(transformVariables(variables)).toEqual({ ...variables, allStores: true });
        expect(customizeColumns).not.toHaveProperty('createdAt');
    });

    // `allStores` fails outside the global scope
    it('lists the rows of one Store in the scope of that Store', () => {
        mocks.scope = { kind: 'STORE', storeId: '2' };
        const { listProps, transformVariables } = getStoreGroups();
        expect(listProps.rowGroups).toBeUndefined();
        expect(transformVariables({})).toEqual({ allStores: false });
    });

    it('starts a new record in the Store by which the list is filtered', () => {
        mocks.localScope = { scope: { kind: 'STORE', storeId: '3' } };
        expect(getStoreGroups().newRecordSearch).toEqual({ store: '3' });
    });

    it('waits for the scope before it asks for rows', () => {
        mocks.scope = undefined;
        expect(getStoreGroups().listProps).toMatchObject({ queryEnabled: false, isLoading: true });
    });

    it('names the Store and the number of its rows, and looks up all Stores of the page at once', () => {
        const heading = (total: number | undefined) =>
            renderToStaticMarkup(
                <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                    {getStoreGroups().listProps.rowGroups?.renderHeading({
                        groupId: '2',
                        groupIds: ['2', '5'],
                        total,
                    })}
                </I18nProvider>,
            );
        expect(heading(3)).toBe('store-2 · 3 Markets');
        expect(mocks.lookedUp).toEqual(['2', '5']);
        expect(heading(undefined)).toBe('store-2');
    });
});
