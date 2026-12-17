import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());
const hasPermissions = vi.hoisted(() => vi.fn());

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query }, WITHOUT_SCOPE_HEADERS: { global: '1' } }));
vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: () => ({ user: { id: '1' }, scopes: [] }) }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ scope: { kind: 'GLOBAL' }, isLoading: false }),
}));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ hasPermissions, hasGlobalPermissions: () => true, permissionsLoaded: true }),
}));

import { missingPricesDocument } from '../../_markets/markets.graphql.js';
import {
    priceEditorListVariantsDocument,
    priceEditorStoresDocument,
    priceEditorVariantsDocument,
} from '../components/price-editor/price-editor.graphql.js';
import { priceListDetailDocument, priceListListDocument } from '../price-lists.graphql.js';
import { columnCells, columnReach } from '../utils/price-editor-cells.js';
import type { PriceEditorSource } from '../utils/price-editor-search.js';
import { rowKey } from '../utils/price-editor-tiers.js';

import { usePriceEditorData } from './use-price-editor-data.js';
import type { VariantPriceList } from './use-variant-price-lists.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Data = ReturnType<typeof usePriceEditorData>;
// The handlers read loosely typed variables, as the API would.
type Variables = Record<string, any>;

function list(id: string, extra: Partial<VariantPriceList> = {}): VariantPriceList {
    return {
        id,
        name: id,
        code: id,
        currencyCode: 'EUR',
        createdAt: '',
        updatedAt: '',
        owner: { kind: 'STORE', storeId: 'eu', sellerId: null },
        isBase: false,
        marketIds: [],
        priority: 0,
        pricesIncludeTax: null,
        targets: [{ type: 'public', targetId: null }],
        enabled: true,
        validFrom: null,
        validUntil: null,
        percentageAdjustment: null,
        ...extra,
    };
}

const base = list('base', { isBase: true });
const shared = list('shared', {
    code: 'default-eur',
    owner: { kind: 'GLOBAL', storeId: null, sellerId: null },
});
const contract = list('contract');
const extra = list('extra');
const lists = [base, shared, contract, extra];

function entry(priceListId: string, price: number) {
    const id = `${priceListId}-entry`;
    return { id, updatedAt: '', type: 'FIXED_PRICE', price, percentage: null, minQuantity: 1, priceListId };
}

const catalog = [
    {
        id: 'v1',
        total: undefined as number | undefined,
        entries: [entry('base', 1000), entry('contract', 900)],
    },
    { id: 'v2', total: undefined as number | undefined, entries: [entry('base', 2000)] },
];

const stores = {
    totalItems: 1,
    items: [
        {
            id: 'eu',
            code: 'europe',
            markets: {
                totalItems: 1,
                items: [{ id: '1', code: 'DE', currencyCode: 'EUR', pricesIncludeTax: true }],
            },
        },
    ],
};

/** Answers each query of the hook from the catalog above, or with the override given for it. */
function serve(overrides: Map<unknown, (variables: Variables) => unknown> = new Map()) {
    const handlers = new Map<unknown, (variables: Variables) => unknown>([
        [
            priceListListDocument,
            ({ options }) => {
                const filter = options?.filter ?? {};
                const items = filter.id
                    ? lists.filter(item => filter.id.in.includes(item.id))
                    : filter.code
                      ? lists.filter(item => filter.code.in.includes(item.code))
                      : lists.filter(item => item.isBase || filter._or[1].code.in.includes(item.code));
                return { priceLists: { totalItems: items.length, items } };
            },
        ],
        [priceListDetailDocument, ({ id }) => ({ priceList: lists.find(item => item.id === id) })],
        [
            priceEditorListVariantsDocument,
            () => ({
                priceListEntries: {
                    totalItems: 3,
                    items: [
                        { id: 'e1', productVariantId: 'v2' },
                        { id: 'e2', productVariantId: 'v2' },
                        { id: 'e3', productVariantId: 'v1' },
                    ],
                },
            }),
        ],
        [
            priceEditorVariantsDocument,
            ({ options, entries }) => {
                const ids: string[] | undefined = options.filter?.id?.in;
                const listIds: string[] | undefined = entries.filter?.priceListId?.in;
                const items = catalog
                    .filter(variant => !ids || ids.includes(variant.id))
                    .map(variant => {
                        const read = variant.entries.filter(
                            item => !listIds || listIds.includes(item.priceListId),
                        );
                        return {
                            id: variant.id,
                            name: variant.id,
                            sku: variant.id,
                            storeIds: ['eu'],
                            priceListEntries: { totalItems: variant.total ?? read.length, items: read },
                        };
                    });
                return { productVariants: { totalItems: items.length, items } };
            },
        ],
        [priceEditorStoresDocument, () => ({ stores })],
        [missingPricesDocument, () => ({})],
        ...overrides,
    ]);
    const read = async (document: unknown, variables: Variables) => {
        const handler = handlers.get(document);
        if (!handler) {
            throw new Error('An unexpected query');
        }
        return handler(variables);
    };
    query.mockImplementation(read);
    return read;
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => {
        resolve = done;
    });
    return { promise, resolve };
}

/** The cell of a variant in a column, as the editor computes it from the hook's data. */
function cell(data: Data, column: VariantPriceList, variantId: string) {
    const reach = columnReach(column, data.stores, data.global);
    const rows = data.variants.map(variant => ({ key: rowKey(variant.id, 1), minQuantity: 1, variant }));
    return columnCells(rows, column, reach, data.sharedDefaults, data.loadedListIds).get(
        rowKey(variantId, 1),
    );
}

function Harness({
    source,
    columnIds,
    onResult,
}: Readonly<{ source: PriceEditorSource; columnIds?: string[]; onResult: (data: Data) => void }>) {
    onResult(usePriceEditorData(source, columnIds, 1));
    return null;
}

describe('usePriceEditorData()', () => {
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;
    let result: Data;

    beforeEach(() => {
        root = createRoot(document.createElement('div'));
        // The Dashboard keeps the previous data of every query while the next loads.
        queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false, placeholderData: keepPreviousData } },
        });
        query.mockReset();
        hasPermissions.mockReset().mockReturnValue(true);
        catalog[0].total = undefined;
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
    });

    async function render(source: PriceEditorSource, columnIds?: string[]) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <Harness
                        source={source}
                        columnIds={columnIds}
                        onResult={data => {
                            result = data;
                        }}
                    />
                </QueryClientProvider>,
            );
        });
    }

    const calls = (document: unknown) => query.mock.calls.filter(([called]) => called === document);

    it("reads a list's variants in the order of its entries, then their entries in its columns", async () => {
        serve();
        await render({ kind: 'list', id: 'contract' });
        await vi.waitFor(() => expect(result.isPending).toBe(false));

        expect(result.variants.map(variant => variant.id)).toEqual(['v2', 'v1']);
        expect(result.columns.map(column => column.id)).toEqual(['contract', 'base', 'shared']);
        expect(result.totalItems).toBe(3);
        expect(result.pagesByEntry).toBe(true);
        // The entries are read once the columns are known, and only for the columns
        const [variants] = calls(priceEditorVariantsDocument);
        expect(variants[1].entries.filter.priceListId.in).toEqual(['contract', 'base', 'shared']);
        const order = query.mock.calls.map(([document]) => document);
        expect(order.indexOf(priceEditorVariantsDocument)).toBeGreaterThan(
            order.indexOf(priceEditorListVariantsDocument),
        );
    });

    // OSS-2003 — a column added in the picker never shows the previous columns' entries as its own
    it('shows a new column as loading until its entries arrive', async () => {
        const read = serve();
        await render({ kind: 'variants', ids: ['v1'] }, ['base']);
        await vi.waitFor(() => expect(result.isPending).toBe(false));
        expect(cell(result, base, 'v1')?.kind).toBe('price');

        const pending = deferred<unknown>();
        query.mockImplementation((document: unknown, variables: Variables) =>
            document === priceEditorVariantsDocument &&
            variables.entries.filter?.priceListId?.in.includes('contract')
                ? pending.promise.then(() => read(document, variables))
                : read(document, variables),
        );
        await render({ kind: 'variants', ids: ['v1'] }, ['base', 'contract']);
        await vi.waitFor(() => expect(result.columns.map(column => column.id)).toEqual(['base', 'contract']));

        // The page stays, and the new column waits for its own entries
        expect(result.isPending).toBe(false);
        expect(cell(result, base, 'v1')?.kind).toBe('price');
        expect(cell(result, contract, 'v1')?.kind).toBe('loading');

        await act(async () => pending.resolve(undefined));
        await vi.waitFor(() =>
            expect(cell(result, contract, 'v1')).toMatchObject({ kind: 'price', amount: 900 }),
        );
    });

    it('keeps the rows of selected variants on screen at their first column change', async () => {
        const read = serve();
        await render({ kind: 'variants', ids: ['v1'] });
        await vi.waitFor(() => expect(result.isPending).toBe(false));
        expect(result.columns.map(column => column.id)).toEqual(['shared', 'base', 'contract']);

        query.mockImplementation((document: unknown, variables: Variables) =>
            document === priceEditorVariantsDocument && variables.entries.filter
                ? new Promise(() => undefined)
                : read(document, variables),
        );
        await render({ kind: 'variants', ids: ['v1'] }, ['contract']);
        await vi.waitFor(() => expect(result.columns.map(column => column.id)).toEqual(['contract']));

        // The entries of every list, read for the default columns, hold the new column's entries
        expect(result.isPending).toBe(false);
        expect(cell(result, contract, 'v1')).toMatchObject({ kind: 'price', amount: 900 });
    });

    it('shows no prices of a variant with more entries than it reads', async () => {
        catalog[0].total = 300;
        serve();
        await render({ kind: 'variants', ids: ['v1'] }, ['base']);
        await vi.waitFor(() => expect(result.isPending).toBe(false));

        expect(result.variants[0].overflow).toBe(true);
        expect(cell(result, base, 'v1')?.kind).toBe('overflow');
    });

    it('reports a failed read, and retries only the reads that failed', async () => {
        let fail = true;
        serve(
            new Map([
                [
                    priceListListDocument,
                    ({ options }: Variables) => {
                        if (fail) {
                            throw new Error('The API is down');
                        }
                        const items = lists.filter(item =>
                            (options.filter.id?.in ?? options.filter.code?.in).includes(
                                options.filter.id ? item.id : item.code,
                            ),
                        );
                        return { priceLists: { totalItems: items.length, items } };
                    },
                ],
            ]),
        );
        await render({ kind: 'variants', ids: ['v1'] }, ['base']);
        await vi.waitFor(() => expect(result.error).toBeDefined());
        expect(result.forbidden).toBe(false);
        expect(result.isPending).toBe(false);

        fail = false;
        await act(async () => result.retry());
        await vi.waitFor(() => expect(result.columns.map(column => column.id)).toEqual(['base']));
        expect(result.error).toBeUndefined();
        expect(calls(priceEditorStoresDocument)).toHaveLength(1);
    });

    it('tells a forbidden read apart from other errors', async () => {
        serve(
            new Map([
                [
                    priceEditorStoresDocument,
                    () => {
                        throw Object.assign(new Error('Forbidden'), { extensions: { code: 'FORBIDDEN' } });
                    },
                ],
            ]),
        );
        await render({ kind: 'variants', ids: ['v1'] }, ['base']);
        await vi.waitFor(() => expect(result.forbidden).toBe(true));
    });

    it('reads nothing for a role that cannot read the variants', async () => {
        hasPermissions.mockImplementation((permissions: string[]) => !permissions.includes('ReadProduct'));
        serve();
        await render({ kind: 'variants', ids: ['v1'] }, ['base']);

        expect(result.canRead).toBe(false);
        expect(result.isPending).toBe(false);
        expect(query).not.toHaveBeenCalled();
    });
});
