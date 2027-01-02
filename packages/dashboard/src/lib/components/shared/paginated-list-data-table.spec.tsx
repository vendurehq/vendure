import { CURRENT_USER_QUERY_KEY } from '@/vdb/providers/auth.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { VisibilityState } from '@tanstack/table-core';
import { DocumentNode, parse, print } from 'graphql';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PaginatedListDataTable, PaginatedListDataTableKey } from './paginated-list-data-table.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('virtual:admin-api-schema', () => {
    return import('../../framework/document-introspection/testing-utils.js').then(m => m.getMockSchemaInfo());
});

const query = vi.hoisted(() => vi.fn());
const checkSession = vi.hoisted(() => vi.fn());
vi.mock('@/vdb/graphql/api.js', () => ({
    api: {
        query: (document: DocumentNode, ...args: unknown[]) =>
            print(document).includes('query SessionCheck') ? checkSession() : query(document, ...args),
    },
    WITHOUT_SCOPE_HEADERS: {},
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({}) }));
const localScope = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => localScope.value }));
vi.mock('@/vdb/hooks/use-page.js', () => ({ usePage: () => ({}) }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: () => ({}) }));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({ useLocalFormat: () => ({}) }));
vi.mock('@/vdb/components/data-table/data-table-settings-menu.js', () => ({
    DataTableSettingsMenu: () => null,
}));
vi.mock('@/vdb/components/data-table/data-table-views-tabs.js', () => ({ DataTableViewsTabs: () => null }));

vi.mock('@/vdb/hooks/use-extended-list-query.js', () => ({
    useExtendedListQuery: (listQuery: DocumentNode) => listQuery,
}));

vi.mock('@/vdb/framework/document-introspection/add-custom-fields.js', () => ({
    addCustomFields: (listQuery: DocumentNode) => listQuery,
}));

vi.mock('@/vdb/framework/document-introspection/hooks.js', () => ({
    useListQueryFields: () => [],
}));

vi.mock('@/vdb/hooks/use-view-option-defaults.js', () => ({
    useViewOptionDefaults: (defaultColumnVisibility: VisibilityState) => ({
        defaultColumnVisibility: defaultColumnVisibility ?? {},
        defaultColumnOrder: [],
    }),
}));

vi.mock('../data-table/use-generated-columns.js', () => ({
    useGeneratedColumns: () => ({
        columns: ['id', 'name', 'sku'].map(id => ({ id, accessorKey: id })),
        customFieldColumnNames: [],
    }),
}));

const listQuery = parse(`
    query ProductList($options: ProductListOptions) {
        products(options: $options) {
            items {
                id
                name
                sku
            }
            totalItems
        }
    }
`);

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const empty = { products: { items: [], totalItems: 0 } };
const cactus = { products: { items: [{ id: '1', name: 'Spiky Cactus' }], totalItems: 1 } };
const failure = new Error('Internal server details');
const onPageChange = vi.fn();
type TableProps = Partial<Parameters<typeof PaginatedListDataTable>[0]>;

function ProductTable({ page: initialPage = 1, ...props }: TableProps) {
    const [page, setPage] = useState(initialPage);
    return (
        <PaginatedListDataTable
            listQuery={listQuery}
            defaultVisibility={{ name: true, sku: false }}
            page={page}
            itemsPerPage={10}
            sorting={[{ id: 'name', desc: true }]}
            onSearchTermChange={term => ({ name: { contains: term } })}
            onPageChange={(table, nextPage) => {
                onPageChange(table, nextPage);
                setPage(nextPage);
            }}
            onSortChange={() => undefined}
            {...props}
        />
    );
}

describe('PaginatedListDataTable', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        query.mockReset().mockResolvedValue(empty);
        checkSession.mockReset().mockResolvedValue({ me: { id: '1' } });
        localScope.value = undefined;
        onPageChange.mockClear();
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        queryClient.setQueryData(CURRENT_USER_QUERY_KEY, { me: { id: '1' } });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
        vi.useRealTimers();
        container.remove();
    });

    async function renderTable(props: TableProps = {}) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <I18nProvider i18n={i18n}>
                        <ProductTable {...props} />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
    }

    function lastQuery() {
        return print(query.mock.lastCall![0]);
    }

    async function search(term: string) {
        const input = container.querySelector<HTMLInputElement>('input[placeholder]')!;
        act(() => {
            input.focus();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, term);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await advance(500); // Search debounce
        return input;
    }

    function retry() {
        const button = container.querySelector<HTMLButtonElement>('[role="alert"] button')!;
        expect(button.textContent).toBe('Retry');
        act(() => button.click());
    }

    const pagination = () => container.querySelector('[data-slot="table-pagination"]');
    const advance = (ms: number) =>
        act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
        });

    async function expectText(text: string) {
        // React Query delivers the settled result on the next timer tick.
        await advance(1);
        expect(container.textContent).toContain(text);
    }

    // #5619 — a column shown via the column settings rendered empty cells when the caller
    // did not persist column visibility, because its field was never selected
    it('selects the field of a column shown in the DataTable without onColumnVisibilityChange', async () => {
        await renderTable();
        const [table] = onPageChange.mock.calls[0];
        act(() => table.getColumn('sku').toggleVisibility(true));

        expect(lastQuery()).toMatch(/\bsku\b/);
    });

    it('does not select the field of a column that stays hidden', async () => {
        await renderTable();

        expect(lastQuery()).toMatch(/\bname\b/);
        expect(lastQuery()).not.toMatch(/\bsku\b/);
    });

    // OSS-2005 — a list inside a LocalScopeProvider is read in the page's scope
    it("sends the page scope's headers and keeps a cache entry per scope", async () => {
        await renderTable();
        expect(query.mock.lastCall![2]).toBeUndefined();

        localScope.value = { requestHeaders: { 'vendure-store': '2' }, queryKey: 'local-scope:STORE:2::' };
        await renderTable();
        expect(query).toHaveBeenCalledTimes(2);
        expect(query.mock.lastCall![2]).toEqual({ 'vendure-store': '2' });

        localScope.value = { requestHeaders: { 'vendure-store': '3' }, queryKey: 'local-scope:STORE:3::' };
        await renderTable();
        expect(query).toHaveBeenCalledTimes(3);
        expect(query.mock.lastCall![2]).toEqual({ 'vendure-store': '3' });

        // One entry for the Dashboard's scope and one for each page scope, each under its own key
        const scopeKeyParts = queryClient
            .getQueryCache()
            .findAll({ queryKey: [PaginatedListDataTableKey] })
            .map(entry => entry.queryKey.at(-1));
        expect(scopeKeyParts).toHaveLength(3);
        expect(scopeKeyParts).toEqual(
            expect.arrayContaining(['local-scope:STORE:2::', 'local-scope:STORE:3::']),
        );
        expect(scopeKeyParts.filter(part => String(part).startsWith('local-scope:'))).toHaveLength(2);
    });

    // OSS-2005 — the rows of the Store picked before never show under the Store picked now
    it("drops the rows of the page's previous scope while the new scope's rows load", async () => {
        localScope.value = { requestHeaders: { 'vendure-store': '2' }, queryKey: 'local-scope:STORE:2::' };
        query.mockResolvedValue(cactus);
        await renderTable();
        await expectText('Spiky Cactus');

        localScope.value = { requestHeaders: { 'vendure-store': '3' }, queryKey: 'local-scope:STORE:3::' };
        query.mockReturnValue(new Promise(() => undefined));
        await renderTable();
        await advance(1);
        expect(query.mock.lastCall![2]).toEqual({ 'vendure-store': '3' });
        expect(container.textContent).not.toContain('Spiky Cactus');
    });

    // OSS-1960 — only a successful search can say there are no matches.
    it('keeps the loading rows and pagination until the first request settles', async () => {
        query.mockReturnValueOnce(new Promise(() => {}));
        await renderTable();
        expect(container.querySelector('tbody[aria-busy="true"]')).not.toBeNull();
        expect(pagination()).not.toBeNull();
        expect(container.textContent).not.toContain('No results');
        expect(container.querySelector('[role="alert"]')).toBeNull();
    });

    it('retries the failed search with the same filters and sort, keeping the input mounted', async () => {
        query
            .mockResolvedValueOnce({ products: { items: [{ id: '2', name: 'Fern' }], totalItems: 1 } })
            .mockRejectedValueOnce(failure)
            .mockResolvedValueOnce(cactus);
        await renderTable({ columnFilters: [{ id: 'sku', value: { contains: 'plant' } }] });
        await expectText('Fern');

        const input = await search('Cactus');
        await expectText('Could not load search results');
        expect(document.activeElement).toBe(input);
        expect(container.textContent).not.toContain('No results');
        expect(container.textContent).not.toContain('Fern');
        expect(container.textContent).not.toContain(failure.message);
        expect(pagination()).toBeNull();
        const request = query.mock.lastCall!;
        expect(request[1].options).toMatchObject({
            sort: { name: 'DESC' },
            filter: { _and: [{ sku: { contains: 'plant' } }], name: { contains: 'Cactus' } },
        });

        retry();
        await expectText('Spiky Cactus');
        expect(query.mock.lastCall).toEqual(request);
        expect(container.querySelector('input[placeholder]')).toBe(input);
        expect(input.value).toBe('Cactus');
        expect(container.querySelector('[role="alert"]')).toBeNull();
        expect(pagination()).not.toBeNull();

        await search('No such product');
        await expectText('No results');
        expect(container.textContent).toContain('No items match your current filters');
        expect(container.textContent).toContain('Clear filters');
        expect(container.querySelector('[role="alert"]')).toBeNull();
    });

    it('keeps the previous total on a failed later page and starts a new search on page one', async () => {
        const key = 'vendure-ui:data-table:list-total:products';
        localStorage.setItem(key, '14');
        try {
            query.mockRejectedValue(failure);
            await renderTable({ page: 2, rowCountKey: 'products' });
            await expectText("We couldn't load this list");
            expect(query.mock.lastCall![1].options.skip).toBe(10);
            expect(localStorage.getItem(key)).toBe('14');
            expect(pagination()).toBeNull();

            retry();
            await expectText("We couldn't load this list");
            expect(query.mock.calls.map(([, variables]) => variables.options.skip)).toEqual([10, 10]);

            await search('Cactus');
            await expectText('Could not load search results');
            expect(query.mock.lastCall![1].options.skip).toBe(0);

            query.mockResolvedValue(cactus);
            await search('Spiky');
            await expectText('Spiky Cactus');
            expect(query.mock.lastCall![1].options.filter.name.contains).toBe('Spiky');
            expect(pagination()).not.toBeNull();
        } finally {
            localStorage.removeItem(key);
        }
    });

    it('replaces a cached empty result when the refresh fails', async () => {
        await renderTable();
        await expectText('No results');
        query.mockRejectedValueOnce(failure);
        await act(async () => queryClient.refetchQueries());
        await expectText("We couldn't load this list");
        expect(container.textContent).not.toContain('No results');
        retry();
        await expectText('No results');
        expect(container.querySelector('[role="alert"]')).toBeNull();
    });

    it('keeps cached rows visible with a warning and retry after a failed refresh', async () => {
        query.mockResolvedValueOnce(cactus).mockRejectedValueOnce(failure);
        await renderTable();
        await expectText('Spiky Cactus');
        const input = container.querySelector('input[placeholder]');
        await act(async () => queryClient.refetchQueries());
        await expectText('Showing the previous results');
        expect(container.querySelector('[role="alert"]')?.getAttribute('data-tone')).toBe('warning');
        expect(container.textContent).toContain('Spiky Cactus');
        expect(container.querySelector('input[placeholder]')).toBe(input);
        expect(pagination()).not.toBeNull();
        retry();
        await expectText('No results');
        expect(container.querySelector('[role="alert"]')).toBeNull();
    });

    describe('with rows that are kept apart by scope', () => {
        const rowsScope = { requestHeaders: {}, queryKey: 'rows-scope:1' };
        const forbidden = Object.assign(new Error('Forbidden'), { extensions: { code: 'FORBIDDEN' } });
        const fern = { products: { items: [{ id: '2', name: 'Fern' }], totalItems: 30 } };
        const ivy = { products: { items: [{ id: '3', name: 'Ivy' }], totalItems: 30 } };
        const unauthorized = Object.assign(new Error('Unauthorized'), {
            extensions: { code: 'UNAUTHORIZED' },
        });
        const variantQuery = parse(`
            query VariantList($options: ProductVariantListOptions) {
                product(id: "1") { variantList(options: $options) { items { id name } totalItems } }
            }
        `);
        const oak = { product: { variantList: { items: [{ id: '9', name: 'Oak' }], totalItems: 1 } } };
        const held = () => {
            let resolve!: (value: unknown) => void;
            let reject!: (error: unknown) => void;
            const promise = new Promise((res, rej) => ([resolve, reject] = [res, rej]));
            return { promise, resolve, reject };
        };
        /** Another page than the list, and the list again, as Back does. */
        const leave = () => act(async () => root.render(null));

        /** Shows page 1, then page 2, whose refresh the server refuses. */
        async function refusePageTwo() {
            query.mockResolvedValueOnce(fern);
            await renderTable({ rowsScope, page: 1 });
            await expectText('Fern');
            await leave();
            query.mockResolvedValueOnce(ivy);
            await renderTable({ rowsScope, page: 2 });
            await expectText('Ivy');
            query.mockRejectedValueOnce(forbidden);
            await act(async () => queryClient.refetchQueries({ type: 'active' }));
            await expectText("We couldn't load this list");
        }

        it('hides the rows after a refused refresh, and shows them again after a retry', async () => {
            await refusePageTwo();
            expect(container.textContent).not.toContain('Ivy');
            query.mockResolvedValueOnce(ivy);
            retry();
            await expectText('Ivy');
        });

        it.each([1, 2])('shows no cached rows on a slow visit to page %i after a refusal', async page => {
            await refusePageTwo();
            await leave();
            const answer = held();
            query.mockReturnValueOnce(answer.promise);
            await renderTable({ rowsScope, page });
            await advance(1);
            expect(container.textContent).not.toMatch(/Ivy|Fern/);
            expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull();
            answer.resolve(cactus);
            await expectText('Spiky Cactus');
        });

        it('shows no rows from before a refusal as the placeholder of a new search', async () => {
            await refusePageTwo();
            query.mockReturnValue(new Promise(() => undefined));
            await search('fern');
            expect(container.textContent).not.toMatch(/Ivy|Fern/);
        });

        it('forgets the rows when the refusal comes after the user left the list', async () => {
            query.mockResolvedValueOnce(fern);
            await renderTable({ rowsScope });
            await expectText('Fern');
            const answer = held();
            query.mockReturnValueOnce(answer.promise);
            act(() => void queryClient.refetchQueries({ type: 'active' }));
            await advance(1);
            await leave();
            answer.reject(forbidden);
            await advance(1);
            query.mockReturnValue(new Promise(() => undefined));
            await renderTable({ rowsScope });
            await advance(1);
            expect(container.textContent).not.toContain('Fern');
        });

        /** Shows the variant list, then lets the server refuse the product list with `error`. */
        async function refuseProductsAfterVariants(error: Error) {
            query.mockResolvedValueOnce(oak);
            await renderTable({ rowsScope, listQuery: variantQuery });
            await expectText('Oak');
            await leave();
            query.mockResolvedValueOnce(fern);
            await renderTable({ rowsScope });
            await expectText('Fern');
            query.mockRejectedValueOnce(error);
            await act(async () => queryClient.refetchQueries({ type: 'active' }));
            await expectText("We couldn't load this list");
            await leave();
            query.mockReturnValue(new Promise(() => undefined));
        }

        it('keeps the rows of another list in the scope when one list is forbidden', async () => {
            await refuseProductsAfterVariants(forbidden);
            await renderTable({ rowsScope, listQuery: variantQuery });
            await advance(1);
            expect(container.textContent).toContain('Oak');
            await leave();
            await renderTable({ rowsScope });
            await advance(1);
            expect(container.textContent).not.toContain('Fern');
        });

        it.each([
            ['the session has expired', { error: forbidden }],
            ['the session has no user', { value: { me: null } }],
            ['another user is signed in', { value: { me: { id: '2' } } }],
            ['the check has no answer', { error: failure }],
        ])('forgets the rows of every list after a forbidden reply when %s', async (_, reply) => {
            if ('error' in reply) checkSession.mockRejectedValue(reply.error);
            else checkSession.mockResolvedValue(reply.value);
            await refuseProductsAfterVariants(forbidden);
            await renderTable({ rowsScope, listQuery: variantQuery });
            await advance(1);
            expect(container.textContent).not.toContain('Oak');
        });

        // React Query calls a paused query inactive, but its open table keeps the last rows
        it('shows no rows of a paused table as the placeholder after the session has expired', async () => {
            const check = held();
            checkSession.mockReturnValue(check.promise);
            await refuseProductsAfterVariants(forbidden);
            const variants = { rowsScope, listQuery: variantQuery };
            await renderTable({ ...variants, queryEnabled: false, isLoading: true });
            check.reject(forbidden);
            await advance(1);
            await renderTable({ ...variants, debouncedSearchTerm: 'other' });
            await advance(1);
            expect(container.textContent).not.toContain('Oak');
            expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull();
        });

        it.each([
            ['a forbidden', forbidden],
            ['an unauthorized', unauthorized],
        ])('forgets each filter and column selection of the list after %s reply', async (_, error) => {
            const views: TableProps[] = [
                { defaultVisibility: { name: true, sku: true } },
                { columnFilters: [{ id: 'name', value: { contains: 'F' } }] },
            ];
            for (const view of views) {
                query.mockResolvedValueOnce(fern);
                await renderTable({ rowsScope, ...view });
                await expectText('Fern');
                await leave();
            }
            query.mockRejectedValueOnce(error);
            await renderTable({ rowsScope, page: 2 });
            await expectText("We couldn't load this list");
            query.mockReturnValue(new Promise(() => undefined));
            for (const view of views) {
                await leave();
                await renderTable({ rowsScope, ...view });
                await advance(1);
                expect(container.textContent).not.toContain('Fern');
            }
        });

        // The server has no session for the request, so no list may show its rows
        it('forgets the rows of every list and scope after an unauthorized reply', async () => {
            const otherScope = { ...rowsScope, queryKey: 'rows-scope:2' };
            query.mockResolvedValueOnce(ivy);
            await renderTable({ rowsScope: otherScope });
            await expectText('Ivy');
            await leave();
            await refuseProductsAfterVariants(unauthorized);
            for (const props of [
                { rowsScope, listQuery: variantQuery },
                { rowsScope },
                { rowsScope: otherScope },
            ]) {
                await renderTable(props);
                await advance(1);
                expect(container.textContent).not.toMatch(/Oak|Fern|Ivy/);
                await leave();
            }
        });

        it('ignores a late answer from before the refusal', async () => {
            const late = held();
            query.mockReturnValueOnce(late.promise);
            await renderTable({ rowsScope });
            await leave();
            query.mockRejectedValueOnce(forbidden);
            await renderTable({ rowsScope, page: 2 });
            await expectText("We couldn't load this list");
            late.resolve(fern);
            await advance(1);
            await leave();
            query.mockReturnValue(new Promise(() => undefined));
            await renderTable({ rowsScope });
            await advance(1);
            expect(container.textContent).not.toContain('Fern');
        });

        it('keeps the rows of another scope and of a refresh that failed for another reason', async () => {
            query.mockResolvedValueOnce(cactus);
            await renderTable({ rowsScope: { ...rowsScope, queryKey: 'rows-scope:2' } });
            await expectText('Spiky Cactus');
            await leave();
            await refusePageTwo();
            await leave();
            query.mockRejectedValueOnce(failure);
            await renderTable({ rowsScope: { ...rowsScope, queryKey: 'rows-scope:2' } });
            await expectText('Showing the previous results');
            expect(container.textContent).toContain('Spiky Cactus');
        });
    });

    it('lets an explicit error renderer replace the table and retry', async () => {
        query.mockRejectedValueOnce(failure).mockResolvedValueOnce(cactus);
        const errorState = vi.fn<NonNullable<TableProps['errorState']>>(() => 'Custom error');
        await renderTable({ errorState });
        await expectText('Custom error');
        expect(container.querySelector('table')).toBeNull();
        const [params] = errorState.mock.lastCall!;
        expect(params.error).toBe(failure);
        await act(async () => params.retry());
        await expectText('Spiky Cactus');
    });

    describe('with rowGroups', () => {
        const products = (items: Array<[name: string, sku: string]>, totalItems: number) => ({
            products: { items: items.map(([name, sku]) => ({ id: name, name, sku })), totalItems },
        });
        const loadTotals = vi.fn();
        const rowGroups: TableProps['rowGroups'] = {
            field: 'sku',
            loadTotals,
            renderHeading: ({ groupId, groupIds, total }) =>
                `${groupId} of ${groupIds.join('+')}: ${total ?? 'unknown'}`,
        };
        const rows = () => Array.from(container.querySelectorAll('tbody tr'), row => row.textContent);

        beforeEach(() => loadTotals.mockReset());

        it('puts a heading above the first row of each group, and loads the field of the groups', async () => {
            query.mockResolvedValueOnce(
                products(
                    [
                        ['Aloe', 'a'],
                        ['Agave', 'a'],
                        ['Bonsai', 'b'],
                    ],
                    3,
                ),
            );
            await renderTable({ rowGroups });
            await expectText('Aloe');
            expect(rows()).toEqual([
                'a of a+b: 2',
                expect.stringContaining('Aloe'),
                expect.stringContaining('Agave'),
                'b of a+b: 1',
                expect.stringContaining('Bonsai'),
            ]);
            expect(print(query.mock.calls[0][0])).toContain('sku');
            // The page shows all rows, so their number is known
            expect(loadTotals).not.toHaveBeenCalled();
        });

        it('shows the number of rows on all pages, for the filter of the list', async () => {
            query.mockResolvedValueOnce(products([['Aloe', 'a']], 30));
            loadTotals.mockResolvedValueOnce({ a: 12 });
            const filter = { name: { contains: 'a' } };
            await renderTable({
                rowGroups,
                transformVariables: variables => ({
                    ...variables,
                    options: { ...variables.options, filter },
                }),
            });
            await expectText('a of a: 12');
            expect(loadTotals).toHaveBeenCalledWith(['a'], filter);
        });

        it('keeps the rows and the headings when the numbers cannot be loaded', async () => {
            query.mockResolvedValueOnce(products([['Aloe', 'a']], 30));
            loadTotals.mockRejectedValueOnce(failure);
            await renderTable({ rowGroups });
            await expectText('a of a: unknown');
            expect(container.textContent).toContain('Aloe');
        });
    });
});
