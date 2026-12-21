import type { ResultOf, VariablesOf } from '@/vdb/graphql/graphql.js';

import { MAX_PREVIEW_CONTEXTS } from '../../../../common/prices/market-price/market-price.js';
import { previewSalesChannel } from '../../../../common/prices/missing-prices.js';
import { MAX_ENTRY_CHANGES } from '../../../../common/prices/price-list-input.js';
import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';
import type { priceEditorPreviewDocument } from '../components/price-editor/price-editor.graphql.js';

import { columnReach, type EditorStores } from './price-editor-cells.js';
import type { Draft } from './price-editor-drafts.js';
import { entryChanges } from './price-editor-save.js';

/** The selections one buyer price preview takes. */
export const MAX_PREVIEW_SELECTIONS = 100;

/** The quantities one buyer price preview takes. */
export const MAX_PREVIEW_QUANTITIES = 20;

/** How many preview requests run at the same time. */
export const PREVIEW_CONCURRENCY = 3;

export type PreviewInput = VariablesOf<typeof priceEditorPreviewDocument>['input'];
export type PreviewRow = ResultOf<typeof priceEditorPreviewDocument>['previewBuyerPrices'][number];
export type PreviewResult = PreviewRow['current'];

/** A sales channel, as far as the review picks one. */
export interface ReviewSalesChannel {
    id: string;
    code: string;
    defaultMarket?: { id: string } | null;
    allowedMarkets: Array<{ id: string }>;
}

/** What the review knows about the sales channels of a Store. */
export type StoreSalesChannels =
    | { kind: 'loaded'; channels: ReviewSalesChannel[] }
    | { kind: 'loading' }
    | { kind: 'forbidden' }
    | { kind: 'error' };

/** A buyer price the review checks: a changed variant in a Market that a changed list reaches. */
export interface ReviewRow {
    key: string;
    variant: Draft['variant'];
    storeId: string;
    storeCode: string;
    marketId: string;
    marketCode: string;
    currencyCode: string;
    quantity: number;
    /** The drafts of the variant in lists that reach the Market. Only these change its price there. */
    drafts: Draft[];
    /** The sales channel to preview in. None when no channel sells in the Market, or while they load. */
    channel?: ReviewSalesChannel;
}

/** One preview request: selections of one Store, with the changes of their variants that reach them. */
export interface ReviewRequest {
    storeId: string;
    rows: ReviewRow[];
    input: PreviewInput;
}

/** Why a row has no result. */
export type NotChecked = 'loading' | 'noChannel' | 'forbidden' | 'error';

/** The rows to check, and the drafts that no row checks. */
export interface ReviewPlan {
    rows: ReviewRow[];
    /** Drafts in a Seller's list. Where they apply depends on the Seller's offers. */
    sellerDrafts: Draft[];
    /** Drafts whose list reaches no Market of a Store that sells the variant, with every Market loaded. */
    unreached: Draft[];
    /**
     * Drafts whose list may reach Markets that are not loaded: one page of Stores or of a Store's
     * Markets was read, or the scope hides other Stores. The loaded Markets they reach are checked.
     */
    notFullyChecked: Draft[];
}

export function rowKey(row: { variantId: string; storeId: string; marketId: string; quantity: number }) {
    return [row.variantId, row.storeId, row.marketId, row.quantity].join(':');
}

/**
 * The buyer prices that the drafts change: each changed variant in each Market that a changed list
 * reaches, in the Stores that sell the variant, at the quantity of the changed tier. A list that
 * reaches a Market can change the price there, also when another list wins: the review shows that.
 * The sales channel is the one that uses the Market by default, else the first that allows it.
 */
export function reviewPlan(
    drafts: Draft[],
    stores: EditorStores | undefined,
    channels: ReadonlyMap<string, StoreSalesChannels>,
    global: boolean,
): ReviewPlan {
    const storeOfMarket = new Map(
        stores?.items.flatMap(store => store.markets.items.map(market => [market.id, store] as const)),
    );
    const reaches = new Map<string, ReturnType<typeof columnReach>>();
    const reachOf = (list: VariantPriceList) => {
        const known = reaches.get(list.id) ?? columnReach(list, stores, global);
        reaches.set(list.id, known);
        return known;
    };
    const rows = new Map<string, ReviewRow>();
    const sellerDrafts: Draft[] = [];
    const unreached: Draft[] = [];
    const notFullyChecked: Draft[] = [];
    for (const draft of drafts) {
        if (draft.list.owner?.kind === 'SELLER') {
            sellerDrafts.push(draft);
            continue;
        }
        const reach = reachOf(draft.list);
        const markets = reach.markets.filter(market => {
            const store = storeOfMarket.get(market.id);
            return !!store && draft.variant.storeIds.includes(store.id);
        });
        // As in the column header, an incomplete reach is unknown rather than empty.
        if (!reach.complete) {
            notFullyChecked.push(draft);
        } else if (!markets.length) {
            unreached.push(draft);
            continue;
        }
        for (const market of markets) {
            const store = storeOfMarket.get(market.id)!;
            const key = rowKey({
                variantId: draft.variant.id,
                storeId: store.id,
                marketId: market.id,
                quantity: draft.minQuantity,
            });
            const known = channels.get(store.id);
            const row = rows.get(key) ?? {
                key,
                variant: draft.variant,
                storeId: store.id,
                storeCode: store.code,
                marketId: market.id,
                marketCode: market.code,
                currencyCode: market.currencyCode,
                quantity: draft.minQuantity,
                drafts: [],
                channel:
                    known?.kind === 'loaded' ? previewSalesChannel(known.channels, market.id) : undefined,
            };
            row.drafts.push(draft);
            rows.set(key, row);
        }
    }
    return { rows: [...rows.values()], sellerDrafts, unreached, notFullyChecked };
}

/**
 * The review's rows grouped by variant. The variants follow the editor's order, and a variant
 * that isn't on the page follows them in the order of its first row. Each variant's rows go from
 * quantity 1 up, so a variant that changes only a tier keeps its place.
 */
export function rowsByVariant<R extends { variant: { id: string }; quantity: number }>(
    rows: readonly R[],
    variantIds: readonly string[],
): R[][] {
    const groups = new Map<string, R[]>();
    for (const row of rows) {
        const group = groups.get(row.variant.id) ?? [];
        group.push(row);
        groups.set(row.variant.id, group);
    }
    const position = new Map(variantIds.map((id, index) => [id, index]));
    const rank = (id: string) => position.get(id) ?? variantIds.length;
    return [...groups.entries()]
        .sort(([a], [b]) => rank(a) - rank(b))
        .map(([, group]) => group.sort((a, b) => a.quantity - b.quantity));
}

/** Why a row can't be checked before any request runs, if so. */
export function rowBlocker(row: ReviewRow, channels: StoreSalesChannels | undefined): NotChecked | undefined {
    if (!channels || channels.kind === 'loading') {
        return 'loading';
    }
    if (channels.kind !== 'loaded') {
        return channels.kind;
    }
    return row.channel ? undefined : 'noChannel';
}

/**
 * Packs rows that have a sales channel into preview requests within the server's limits: at most 100 selections, 10
 * contexts, 20 quantities and 50 changes each. A request holds the rows of one Store, so a Store the
 * role can't preview fails on its own. It carries the changes of its rows' variants that reach
 * them: a variant's price in a Market depends only on its own entries in lists that reach it.
 */
export function reviewRequests(rows: ReviewRow[], precision: number): ReviewRequest[] {
    const byStore = new Map<string, ReviewRow[]>();
    for (const row of rows) {
        byStore.set(row.storeId, [...(byStore.get(row.storeId) ?? []), row]);
    }
    const requests: ReviewRequest[] = [];
    for (const [storeId, storeRows] of byStore) {
        let current: ReviewRow[] = [];
        let drafts = new Map<string, Draft>();
        let contexts = new Set<string>();
        let quantities = new Set<number>();
        const flush = () => {
            if (current.length) {
                requests.push(request(storeId, current, [...drafts.values()], precision));
            }
            current = [];
            drafts = new Map();
            contexts = new Set();
            quantities = new Set();
        };
        for (const row of storeRows) {
            const context = `${row.marketId}:${row.channel?.id}`;
            const added = row.drafts.filter(draft => !drafts.has(draft.key)).length;
            const fits =
                current.length < MAX_PREVIEW_SELECTIONS &&
                contexts.size + (contexts.has(context) ? 0 : 1) <= MAX_PREVIEW_CONTEXTS &&
                quantities.size + (quantities.has(row.quantity) ? 0 : 1) <= MAX_PREVIEW_QUANTITIES &&
                drafts.size + added <= MAX_ENTRY_CHANGES;
            // A row that fits no request on its own goes alone, and the server says why.
            if (!fits && current.length) {
                flush();
            }
            current.push(row);
            row.drafts.forEach(draft => drafts.set(draft.key, draft));
            contexts.add(context);
            quantities.add(row.quantity);
        }
        flush();
    }
    return requests;
}

function request(storeId: string, rows: ReviewRow[], drafts: Draft[], precision: number): ReviewRequest {
    const { upserts, removals } = entryChanges(drafts, precision);
    return {
        storeId,
        rows,
        input: {
            selections: rows.map(row => ({
                productVariantId: row.variant.id,
                storeId: row.storeId,
                marketId: row.marketId,
                salesChannelId: row.channel!.id,
                quantity: row.quantity,
            })),
            upserts: upserts.map(({ upsert }) => upsert),
            removals: removals.map(({ removal }) => removal),
        },
    };
}

/** Whether two results give the buyer the same price from the same source. */
export function samePrice(a: PreviewResult, b: PreviewResult) {
    return (
        a.status === b.status &&
        a.reason === b.reason &&
        a.source === b.source &&
        a.priceListId === b.priceListId &&
        a.amount === b.amount &&
        a.price === b.price &&
        a.estimatedPriceWithTax === b.estimatedPriceWithTax
    );
}

/** What a checked row says beside its prices. */
export type RowOutcome =
    | { kind: 'changed' }
    /** The price stays, because a list that the changes don't touch wins. */
    | { kind: 'otherListWins'; priceListId: string }
    /** The price stays for another reason, such as an unchanged value. */
    | { kind: 'unchanged' };

export function rowOutcome(row: ReviewRow, result: PreviewRow): RowOutcome {
    const proposed = result.proposed;
    if (!proposed || !samePrice(result.current, proposed)) {
        return { kind: 'changed' };
    }
    const winner = proposed.priceListId;
    if (winner && !row.drafts.some(draft => draft.list.id === winner)) {
        return { kind: 'otherListWins', priceListId: winner };
    }
    return { kind: 'unchanged' };
}

/** The counts above the review. */
export function reviewCounts(rows: ReviewRow[], results: ReadonlyMap<string, PreviewRow>) {
    let checked = 0;
    let otherListWins = 0;
    const markets = new Set<string>();
    for (const row of rows) {
        const result = results.get(row.key);
        if (!result) {
            continue;
        }
        checked++;
        markets.add(`${row.storeId}:${row.marketId}`);
        if (rowOutcome(row, result).kind === 'otherListWins') {
            otherListWins++;
        }
    }
    return { checked, markets: markets.size, otherListWins };
}

/** Runs the tasks it is given with at most `max` of them at the same time, in the order given. */
export function concurrencyLimit(max: number) {
    let active = 0;
    const waiting: Array<() => void> = [];
    return async <T>(task: () => Promise<T>): Promise<T> => {
        if (active < max) {
            active++;
        } else {
            // A finishing task hands its slot to the next waiting one, so a task that arrives in
            // between can't take it.
            await new Promise<void>(resolve => waiting.push(resolve));
        }
        try {
            return await task();
        } finally {
            const next = waiting.shift();
            if (next) {
                next();
            } else {
                active--;
            }
        }
    };
}
