import { describe, expect, it } from 'vitest';

import type { VariantPriceList } from '../hooks/use-variant-price-lists.js';

import type { EditorStores } from './price-editor-cells.js';
import { cellKey, type Draft } from './price-editor-drafts.js';
import {
    concurrencyLimit,
    reviewCounts,
    reviewPlan,
    reviewRequests,
    rowBlocker,
    rowOutcome,
    rowsByVariant,
    type PreviewResult,
    type PreviewRow,
    type ReviewSalesChannel,
    type ReviewRow,
    type StoreSalesChannels,
} from './price-editor-review.js';

function list(id: string, overrides: Partial<VariantPriceList> = {}): VariantPriceList {
    return {
        id,
        name: id,
        code: id,
        currencyCode: 'EUR',
        createdAt: '',
        updatedAt: '',
        owner: { kind: 'GLOBAL', storeId: null, sellerId: null },
        isBase: false,
        marketIds: [],
        priority: 0,
        pricesIncludeTax: null,
        targets: [{ type: 'public', targetId: null }],
        enabled: true,
        validFrom: null,
        validUntil: null,
        percentageAdjustment: null,
        ...overrides,
    };
}

const market = (id: string, currencyCode = 'EUR') => ({
    id,
    code: id.toUpperCase(),
    currencyCode,
    pricesIncludeTax: true,
});

const stores: EditorStores = {
    totalItems: 2,
    items: [
        {
            id: 'eu',
            code: 'eu',
            markets: { totalItems: 3, items: [market('de'), market('at'), market('ch', 'CHF')] },
        },
        { id: 'b2b', code: 'b2b', markets: { totalItems: 1, items: [market('b2b-de')] } },
    ],
};

const channel = (id: string, defaultMarket?: string, allowed: string[] = []): ReviewSalesChannel => ({
    id,
    code: id,
    defaultMarket: defaultMarket ? { id: defaultMarket } : null,
    allowedMarkets: allowed.map(marketId => ({ id: marketId })),
});

const loaded = (...channels: ReviewSalesChannel[]): StoreSalesChannels => ({ kind: 'loaded', channels });
const channels = new Map<string, StoreSalesChannels>([
    ['eu', loaded(channel('web'), channel('at-shop', 'at'))],
    ['b2b', loaded(channel('portal'))],
]);

function draft(variantId: string, priceList: VariantPriceList, storeIds = ['eu'], price = '12.50'): Draft {
    return {
        key: cellKey(priceList.id, variantId),
        list: priceList,
        variant: { id: variantId, name: variantId, storeIds },
        minQuantity: 1,
        read: undefined,
        change: { kind: 'set', type: 'FIXED_PRICE', value: price },
    };
}

const globalList = list('eur-base');
const euBase = list('eu-base', { owner: { kind: 'STORE', storeId: 'eu', sellerId: null }, isBase: true });
const austria = list('austria', {
    owner: { kind: 'STORE', storeId: 'eu', sellerId: null },
    marketIds: ['at'],
});

describe('reviewPlan()', () => {
    it('checks each changed variant in the Markets its lists reach, in the Stores that sell it', () => {
        const plan = reviewPlan([draft('v1', globalList, ['eu'])], stores, channels, true);

        expect(plan.rows.map(row => [row.storeId, row.marketCode, row.channel?.id])).toEqual([
            ['eu', 'DE', 'web'],
            // The channel that uses the Market by default comes first.
            ['eu', 'AT', 'at-shop'],
        ]);
        expect(plan.rows[0].key).toBe('v1:eu:de:1');
    });

    it('reaches only the Markets of a Store list, and only those of its Market filter', () => {
        const plan = reviewPlan(
            [draft('v1', euBase, ['eu', 'b2b']), draft('v2', austria, ['eu'])],
            stores,
            channels,
            true,
        );

        expect(plan.rows.map(row => `${row.variant.id}:${row.marketCode}`)).toEqual([
            'v1:DE',
            'v1:AT',
            'v2:AT',
        ]);
    });

    it('puts the changes of a variant that reach the same Market in one row', () => {
        const plan = reviewPlan([draft('v1', globalList), draft('v1', austria)], stores, channels, true);

        const at = plan.rows.find(row => row.marketId === 'at')!;
        expect(at.drafts.map(item => item.list.id)).toEqual(['eur-base', 'austria']);
        expect(plan.rows.find(row => row.marketId === 'de')!.drafts).toHaveLength(1);
    });

    it("keeps Seller lists and lists that reach none of the variant's Stores out of the rows", () => {
        const seller = list('seller', { owner: { kind: 'SELLER', storeId: null, sellerId: 's1' } });
        const elsewhere = draft('v2', euBase, ['b2b']);
        const plan = reviewPlan([draft('v1', seller), elsewhere], stores, channels, true);

        expect(plan.rows).toEqual([]);
        expect(plan.sellerDrafts.map(item => item.list.id)).toEqual(['seller']);
        expect(plan.unreached).toEqual([elsewhere]);
        expect(plan.notFullyChecked).toEqual([]);
    });

    // OSS-2003 — a list whose Markets were not all loaded is never reported as reaching no Market
    it('says which changes may reach Markets that are not loaded, and checks the loaded ones', () => {
        const cutOff: EditorStores = {
            ...stores,
            items: stores.items.map(store =>
                store.id === 'eu' ? { ...store, markets: { ...store.markets, totalItems: 120 } } : store,
            ),
        };
        const loadedMarkets = draft('v1', euBase, ['eu']);
        const unloadedStore = draft('v2', globalList, ['elsewhere']);

        const plan = reviewPlan([loadedMarkets, unloadedStore], cutOff, channels, true);

        expect(plan.rows.map(row => `${row.variant.id}:${row.marketCode}`)).toEqual(['v1:DE', 'v1:AT']);
        expect(plan.notFullyChecked).toEqual([loadedMarkets, unloadedStore]);
        expect(plan.unreached).toEqual([]);
    });

    it('reports a change as reaching no Market only when every Market of its list is loaded', () => {
        const elsewhere = draft('v2', globalList, ['elsewhere']);

        const plan = reviewPlan([elsewhere], stores, channels, true);

        expect(plan.unreached).toEqual([elsewhere]);
        expect(plan.notFullyChecked).toEqual([]);
    });
});

describe('rowBlocker()', () => {
    const [row] = reviewPlan([draft('v1', austria)], stores, channels, true).rows;

    it('waits for the sales channels, and says when the role may not read them', () => {
        expect(rowBlocker(row, undefined)).toBe('loading');
        expect(rowBlocker(row, { kind: 'loading' })).toBe('loading');
        expect(rowBlocker(row, { kind: 'forbidden' })).toBe('forbidden');
        expect(rowBlocker(row, { kind: 'error' })).toBe('error');
        expect(rowBlocker(row, channels.get('eu'))).toBeUndefined();
    });

    it('says when no sales channel sells in the Market', () => {
        const none = new Map([['eu', loaded(channel('de-only', 'de', ['de']))]]);
        const [blocked] = reviewPlan([draft('v1', austria)], stores, none, true).rows;

        expect(rowBlocker(blocked, none.get('eu'))).toBe('noChannel');
    });
});

describe('reviewRequests()', () => {
    const rowsOf = (drafts: Draft[], known = channels) => reviewPlan(drafts, stores, known, true).rows;

    it('sends at most 100 selections in a request, with the changes of their variants only', () => {
        const rows = rowsOf(Array.from({ length: 60 }, (_, index) => draft(`v${index}`, globalList)));

        const requests = reviewRequests(rows, 2);

        expect(requests.map(request => request.input.selections.length)).toEqual([100, 20]);
        expect(requests[0].input.upserts).toHaveLength(50);
        expect(requests[1].input.upserts).toHaveLength(10);
        expect(requests[1].input.upserts?.[0]).toEqual({
            priceListId: 'eur-base',
            entry: { productVariantId: 'v50', minQuantity: 1, type: 'FIXED_PRICE', price: 1250 },
        });
        expect(requests[0].input.selections[0]).toEqual({
            productVariantId: 'v0',
            storeId: 'eu',
            marketId: 'de',
            salesChannelId: 'web',
            quantity: 1,
        });
    });

    it('starts a new request past 50 changes, and keeps each Store in requests of its own', () => {
        const rows = rowsOf([
            ...Array.from({ length: 51 }, (_, index) =>
                draft('v1', list(`l${index}`, { marketIds: ['de'] })),
            ),
            draft('v2', globalList, ['eu', 'b2b']),
        ]);

        const requests = reviewRequests(rows, 2);

        expect(requests.map(request => [request.storeId, request.input.upserts?.length])).toEqual([
            // The 51 changes of v1 reach one row, which goes alone.
            ['eu', 51],
            ['eu', 1],
            ['b2b', 1],
        ]);
    });

    it('starts a new request past 10 contexts', () => {
        const many: EditorStores = {
            totalItems: 1,
            items: [
                {
                    id: 'eu',
                    code: 'eu',
                    markets: {
                        totalItems: 12,
                        items: Array.from({ length: 12 }, (_, index) => market(`m${index}`)),
                    },
                },
            ],
        };
        const rows = reviewPlan([draft('v1', globalList)], many, channels, true).rows;

        expect(reviewRequests(rows, 2).map(request => request.input.selections.length)).toEqual([10, 2]);
    });

    it('sends a removal without the entry it expects', () => {
        const removal: Draft = { ...draft('v1', austria), change: { kind: 'remove' } };

        const [request] = reviewRequests(rowsOf([removal]), 2);

        expect(request.input.removals).toEqual([
            { priceListId: 'austria', productVariantId: 'v1', minQuantity: 1 },
        ]);
        expect(request.input.upserts).toEqual([]);
    });
});

describe('rowOutcome() and reviewCounts()', () => {
    const priced = (price: number, priceListId: string): PreviewResult => ({
        status: 'PRICED',
        isPurchasable: true,
        reason: null,
        source: 'PRICE_LIST_ENTRY',
        priceListId,
        minQuantity: 1,
        amount: price,
        pricesIncludeTax: true,
        price,
        taxStatus: 'ESTIMATED',
        taxCountryCode: 'DE',
        includedTaxRate: 19,
        applicableTaxRate: 19,
        estimatedPriceWithTax: price,
    });
    const result = (row: ReviewRow, current: PreviewResult, proposed: PreviewResult | null): PreviewRow => ({
        productVariantId: row.variant.id,
        storeId: row.storeId,
        marketId: row.marketId,
        quantity: row.quantity,
        currencyCode: row.currencyCode,
        current,
        proposed,
    });
    const [de, at] = reviewPlan([draft('v1', globalList)], stores, channels, true).rows;

    it('names the list that keeps the price when another list wins', () => {
        expect(rowOutcome(de, result(de, priced(100, 'eur-base'), priced(120, 'eur-base')))).toEqual({
            kind: 'changed',
        });
        expect(rowOutcome(at, result(at, priced(109, 'austria'), priced(109, 'austria')))).toEqual({
            kind: 'otherListWins',
            priceListId: 'austria',
        });
        expect(rowOutcome(de, result(de, priced(100, 'eur-base'), priced(100, 'eur-base')))).toEqual({
            kind: 'unchanged',
        });
    });

    it('counts the checked prices, their Markets, and the prices another list keeps', () => {
        const results = new Map([
            [de.key, result(de, priced(100, 'eur-base'), priced(120, 'eur-base'))],
            [at.key, result(at, priced(109, 'austria'), priced(109, 'austria'))],
        ]);

        expect(reviewCounts([de, at], results)).toEqual({ checked: 2, markets: 2, otherListWins: 1 });
        expect(reviewCounts([de, at], new Map())).toEqual({ checked: 0, markets: 0, otherListWins: 0 });
    });
});

describe('rowsByVariant()', () => {
    const row = (variantId: string, quantity: number) => ({
        key: `${variantId}:${quantity}`,
        variant: { id: variantId },
        quantity,
    });
    const keys = (groups: Array<Array<{ key: string }>>) => groups.map(group => group.map(item => item.key));

    // #6467 review — a variant that changes only a tier price keeps its place in the editor's order
    it('keeps the editor order of the variants, and sorts each variant by quantity', () => {
        const rows = [row('a', 50), row('c', 1), row('b', 10), row('a', 1)];
        expect(keys(rowsByVariant(rows, ['a', 'b', 'c']))).toEqual([['a:1', 'a:50'], ['b:10'], ['c:1']]);
    });

    it('puts a variant that is not on the page last, in the order of its first row', () => {
        const rows = [row('x', 10), row('b', 1), row('y', 1), row('a', 1)];
        expect(keys(rowsByVariant(rows, ['a', 'b']))).toEqual([['a:1'], ['b:1'], ['x:10'], ['y:1']]);
    });
});

describe('concurrencyLimit()', () => {
    it('runs at most the given number of tasks at the same time, in order', async () => {
        const limit = concurrencyLimit(3);
        let running = 0;
        let most = 0;
        const started: number[] = [];
        const task = (index: number) => async () => {
            started.push(index);
            running++;
            most = Math.max(most, running);
            await new Promise(resolve => setTimeout(resolve, 1));
            running--;
            return index;
        };

        const results = await Promise.all(Array.from({ length: 8 }, (_, index) => limit(task(index))));

        expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        expect(most).toBe(3);
    });

    // OSS-2003 — the limit holds when a new task arrives just as another finishes and one is waiting
    it('holds the limit when a new task arrives as a task finishes', async () => {
        for (let ticks = 0; ticks < 10; ticks++) {
            const limit = concurrencyLimit(1);
            let running = 0;
            let most = 0;
            const task = (gate: Promise<unknown>) => async () => {
                running++;
                most = Math.max(most, running);
                await gate;
                running--;
            };
            let finish!: () => void;
            const first = limit(task(new Promise<void>(resolve => (finish = resolve))));
            const waiting = limit(task(Promise.resolve()));

            finish();
            for (let tick = 0; tick < ticks; tick++) {
                await Promise.resolve();
            }
            const late = limit(task(Promise.resolve()));
            await Promise.all([first, waiting, late]);

            expect({ ticks, most }).toEqual({ ticks, most: 1 });
        }
    });

    it('frees the slot of a task that fails', async () => {
        const limit = concurrencyLimit(1);

        await expect(limit(() => Promise.reject(new Error('Failed to fetch')))).rejects.toThrow();

        await expect(limit(() => Promise.resolve('next'))).resolves.toBe('next');
    });
});
