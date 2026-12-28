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

import type { PriceEditorSource } from '../../../../common/prices/price-editor-search.js';
import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';
import { missingPricesDocument } from '../../_markets/markets.graphql.js';
import {
    priceEditorListVariantsDocument,
    priceEditorStoresDocument,
    priceEditorVariantIdsDocument,
    priceEditorVariantsDocument,
} from '../components/price-editor/price-editor.graphql.js';
import { priceListDetailDocument, priceListListDocument } from '../price-lists.graphql.js';
import { columnCells, columnReach } from '../utils/price-editor-cells.js';
import {
    FILTER_READ_SIZE,
    MAX_FILTERED_ENTRIES,
    MAX_FILTERED_VARIANTS,
} from '../utils/price-editor-filters.js';
import { rowKey } from '../utils/price-editor-tiers.js';

import { usePriceEditorData, type PriceEditorView } from './use-price-editor-data.js';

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
        productId: 'p1',
        total: undefined as number | undefined,
        entries: [entry('base', 1000), entry('contract', 900)],
    },
    { id: 'v2', productId: 'p2', total: undefined as number | undefined, entries: [entry('base', 2000)] },
];

/** The entries of a price list, one per tier of each variant, as the API pages them. */
function listEntries(variantIds: string[], tiers = 1) {
    const all = variantIds.flatMap(variantId =>
        Array.from({ length: tiers }, (_, tier) => ({
            id: `${variantId}-${tier}`,
            productVariantId: variantId,
        })),
    );
    return ({ options }: Variables) => ({
        priceListEntries: {
            totalItems: all.length,
            items: all.slice(options.skip, options.skip + options.take),
        },
    });
}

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
        [
            priceEditorVariantIdsDocument,
            ({ options }) => {
                // Variants by id or by product, with or without a search. A variant's id is also its
                // name and SKU.
                const parts: Variables[] = options.filter._and ?? [options.filter];
                const scope = parts.find(part => !part._or) ?? {};
                const term: string | undefined = parts.find(part => part._or)?._or[0].name.contains;
                const found = catalog.filter(
                    variant =>
                        (scope.id
                            ? scope.id.in.includes(variant.id)
                            : scope.productId.in.includes(variant.productId)) &&
                        (!term || variant.id.includes(term)),
                );
                const skip = options.skip ?? 0;
                const items = found
                    .slice(skip, skip + (options.take ?? found.length))
                    .map(variant => ({ id: variant.id }));
                return { productVariants: { totalItems: found.length, items } };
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
    view,
    onResult,
}: Readonly<{
    source: PriceEditorSource;
    columnIds?: string[];
    view?: PriceEditorView;
    onResult: (data: Data) => void;
}>) {
    onResult(usePriceEditorData(source, columnIds, 1, view));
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
        catalog[0].entries = [entry('base', 1000), entry('contract', 900)];
        catalog[1].entries = [entry('base', 2000)];
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
    });

    async function render(source: PriceEditorSource, columnIds?: string[], view?: PriceEditorView) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <Harness
                        source={source}
                        columnIds={columnIds}
                        view={view}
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

    // OSS-2003 — Changed shows the variants with drafts, from any page, without reading a selection
    it('shows only the drafted variants under Changed', async () => {
        serve();
        await render({ kind: 'variants', ids: ['v1', 'v2'] }, ['base'], {
            filter: 'changed',
            draftedIds: ['v2'],
        });
        await vi.waitFor(() => expect(result.variants.map(variant => variant.id)).toEqual(['v2']));

        expect(result.totalItems).toBe(1);
        expect(result.narrowed).toBe(true);
        expect(calls(priceEditorVariantIdsDocument)).toHaveLength(0);
    });

    // OSS-2003 — Missing reads the stored prices of the whole source, not the drafts
    it('finds the variants of the source that miss a base price', async () => {
        catalog[1].entries = [];
        serve();
        await render({ kind: 'variants', ids: ['v1', 'v2'] }, ['base'], { filter: 'missing' });
        await vi.waitFor(() => expect(result.variants.map(variant => variant.id)).toEqual(['v2']));

        expect(result.totalItems).toBe(1);
        expect(result.filtersPage).toBe(false);
    });

    // OSS-2003 — a source too large to read whole is filtered one page at a time
    it('filters the page on screen when the source is too large to read whole', async () => {
        catalog[1].entries = [];
        serve(
            new Map([
                [
                    priceEditorListVariantsDocument,
                    () => ({
                        priceListEntries: {
                            totalItems: MAX_FILTERED_ENTRIES + 1,
                            items: [
                                { id: 'e1', productVariantId: 'v2' },
                                { id: 'e2', productVariantId: 'v1' },
                            ],
                        },
                    }),
                ],
            ]),
        );
        await render({ kind: 'list', id: 'contract' }, undefined, { filter: 'missing' });
        await vi.waitFor(() => expect(result.filtersPage).toBe(true));
        await vi.waitFor(() => expect(result.variants.map(variant => variant.id)).toEqual(['v2']));

        // The total and the pages stay those of the list's entries
        expect(result.totalItems).toBe(MAX_FILTERED_ENTRIES + 1);
        expect(result.pagesByEntry).toBe(true);
        // One read of the entries says the list is over the limit: the next is the page on screen
        expect(calls(priceEditorListVariantsDocument)).toHaveLength(2);
    });

    // OSS-2003 — a list is read by its entries, so tiers do not cut a list of fewer variants short
    it('reads every entry of a list with several tiers per variant', async () => {
        catalog[1].entries = [];
        const others = Array.from({ length: 398 }, (_, index) => `x${index}`);
        serve(new Map([[priceEditorListVariantsDocument, listEntries(['v1', 'v2', ...others], 3)]]));
        await render({ kind: 'list', id: 'contract' }, ['base'], { filter: 'missing' });
        await vi.waitFor(() => expect(result.variants.map(variant => variant.id)).toEqual(['v2']));

        expect(result.filtersPage).toBe(false);
        // 400 variants with 3 tiers each are 1,200 entries: 12 reads of 100, besides the page on screen
        const reads = calls(priceEditorListVariantsDocument)
            .filter(([, variables]) => variables.options.take === FILTER_READ_SIZE)
            .map(([, variables]) => variables.options.skip);
        expect(reads).toEqual(Array.from({ length: 12 }, (_, index) => index * FILTER_READ_SIZE));
    });

    it('filters the page on screen when a list has more variants than a filter reads', async () => {
        catalog[1].entries = [];
        const others = Array.from({ length: MAX_FILTERED_VARIANTS - 1 }, (_, index) => `x${index}`);
        serve(new Map([[priceEditorListVariantsDocument, listEntries(['v1', 'v2', ...others])]]));
        await render({ kind: 'list', id: 'contract' }, ['base'], { filter: 'missing' });
        await vi.waitFor(() => expect(result.filtersPage).toBe(true));

        // The read stops at the variant over the limit
        const reads = calls(priceEditorListVariantsDocument).filter(
            ([, variables]) => variables.options.take === FILTER_READ_SIZE,
        );
        expect(reads).toHaveLength(Math.ceil((MAX_FILTERED_VARIANTS + 1) / FILTER_READ_SIZE));
    });

    // OSS-2003 — the search of selected variants keeps their order
    it('searches the selected variants by name or SKU', async () => {
        serve();
        await render({ kind: 'variants', ids: ['v2', 'v1'] }, ['base'], { q: 'v' });
        await vi.waitFor(() => expect(result.variants.map(variant => variant.id)).toEqual(['v2', 'v1']));
        expect(result.totalItems).toBe(2);

        await render({ kind: 'variants', ids: ['v2', 'v1'] }, ['base'], { q: '1' });
        await vi.waitFor(() => expect(result.variants.map(variant => variant.id)).toEqual(['v1']));
    });

    // OSS-2003 — Missing and Overrides read every variant of the selected products
    it('filters the stored prices of selected products', async () => {
        catalog[1].entries = [];
        serve();
        await render({ kind: 'products', ids: ['p1', 'p2'] }, ['base'], { filter: 'missing' });
        await vi.waitFor(() => expect(result.variants.map(variant => variant.id)).toEqual(['v2']));
        const [ids] = calls(priceEditorVariantIdsDocument);
        expect(ids[1].options.filter).toEqual({ productId: { in: ['p1', 'p2'] } });

        // v1 has a base price where the shared default has one too
        catalog[0].entries = [entry('base', 1000), entry('shared', 1100)];
        await render({ kind: 'products', ids: ['p1', 'p2'] }, ['base'], { filter: 'overrides' });
        await vi.waitFor(() => expect(result.variants.map(variant => variant.id)).toEqual(['v1']));
        expect(result.filtersPage).toBe(false);
    });

    // OSS-2003 — a filter of stored prices and a search narrow the rows together
    it('combines a filter of stored prices with a search', async () => {
        catalog[0].entries = [];
        catalog[1].entries = [];
        serve();
        await render({ kind: 'products', ids: ['p1', 'p2'] }, ['base'], { filter: 'missing' });
        await vi.waitFor(() => expect(result.variants.map(variant => variant.id)).toEqual(['v1', 'v2']));

        await render({ kind: 'products', ids: ['p1', 'p2'] }, ['base'], { filter: 'missing', q: '2' });
        await vi.waitFor(() => expect(result.variants.map(variant => variant.id)).toEqual(['v2']));
        const [searchedIds] = calls(priceEditorVariantIdsDocument).slice(-1);
        expect(searchedIds[1].options.filter._and[1]).toEqual({
            _or: [{ name: { contains: '2' } }, { sku: { contains: '2' } }],
        });
    });

    it('searches selected products on the server, page by page', async () => {
        serve();
        await render({ kind: 'products', ids: ['p1'] }, ['base'], { q: 'v1' });
        await vi.waitFor(() => expect(result.isPending).toBe(false));

        const [variants] = calls(priceEditorVariantsDocument).slice(-1);
        expect(variants[1].options).toMatchObject({
            filter: {
                _and: [
                    { productId: { in: ['p1'] } },
                    { _or: [{ name: { contains: 'v1' } }, { sku: { contains: 'v1' } }] },
                ],
            },
            skip: 0,
        });
        expect(calls(priceEditorVariantIdsDocument)).toHaveLength(0);
    });

    // OSS-2003 — a saved selection of a deleted price list opens without an error
    it('says that a deleted source is gone instead of failing', async () => {
        serve(
            new Map([
                [
                    priceEditorListVariantsDocument,
                    () => {
                        throw Object.assign(new Error('Not found'), {
                            extensions: { code: 'ENTITY_NOT_FOUND' },
                        });
                    },
                ],
            ]),
        );
        await render({ kind: 'list', id: 'deleted' });
        await vi.waitFor(() => expect(result.gone).toBe(true));
        expect(result.error).toBeUndefined();
        expect(result.isPending).toBe(false);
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
