import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query } }));

import { marketPriceChannelsDocument } from '../../_product-variants/components/market-price/market-price.graphql.js';
import { priceEditorPreviewDocument } from '../components/price-editor/price-editor.graphql.js';
import type { EditorStores } from '../utils/price-editor-cells.js';
import { cellKey, type Draft } from '../utils/price-editor-drafts.js';
import type { PreviewInput, PreviewResult } from '../utils/price-editor-review.js';

import { usePriceEditorReview } from './use-price-editor-review.js';
import type { VariantPriceList } from './use-variant-price-lists.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Review = ReturnType<typeof usePriceEditorReview>;

const list: VariantPriceList = {
    id: 'eur-base',
    name: 'EUR base',
    code: 'eur-base',
    currencyCode: 'EUR',
    createdAt: '',
    updatedAt: '',
    owner: { kind: 'GLOBAL', storeId: null, sellerId: null },
    isBase: true,
    marketIds: [],
    priority: 0,
    pricesIncludeTax: null,
    targets: [{ type: 'public', targetId: null }],
    enabled: true,
    validFrom: null,
    validUntil: null,
    percentageAdjustment: null,
};
const stores: EditorStores = {
    totalItems: 2,
    items: [
        {
            id: 'eu',
            code: 'eu',
            markets: {
                totalItems: 1,
                items: [{ id: 'de', code: 'DE', currencyCode: 'EUR', pricesIncludeTax: true }],
            },
        },
        {
            id: 'b2b',
            code: 'b2b',
            markets: {
                totalItems: 1,
                items: [{ id: 'b2b-de', code: 'B2B-DE', currencyCode: 'EUR', pricesIncludeTax: false }],
            },
        },
    ],
};
const drafts: Draft[] = [
    {
        key: cellKey(list.id, 'v1'),
        list,
        variant: { id: 'v1', name: 'Jacket / S', storeIds: ['eu', 'b2b'] },
        minQuantity: 1,
        read: undefined,
        change: { kind: 'set', type: 'FIXED_PRICE', value: '120' },
    },
];
const forbidden = () => Object.assign(new Error('Forbidden'), { extensions: { code: 'FORBIDDEN' } });

function priced(price: number): PreviewResult {
    return {
        status: 'PRICED',
        isPurchasable: true,
        reason: null,
        source: 'PRICE_LIST_ENTRY',
        priceListId: list.id,
        minQuantity: 1,
        amount: price,
        pricesIncludeTax: true,
        price,
        taxStatus: 'UNKNOWN',
        taxCountryCode: null,
        includedTaxRate: null,
        applicableTaxRate: null,
        estimatedPriceWithTax: null,
    };
}

/** Answers the channel reads and the previews, with `fail` deciding which of them fail. */
function answer(fail: {
    channels?: (storeId: string) => Error | undefined;
    preview?: () => Error | undefined;
}) {
    query.mockImplementation(
        async (document: unknown, variables: { storeId?: string; input?: PreviewInput }) => {
            if (document === marketPriceChannelsDocument) {
                const error = fail.channels?.(variables.storeId!);
                if (error) throw error;
                return {
                    salesChannels: {
                        items: [
                            {
                                id: `${variables.storeId}-web`,
                                code: 'web',
                                defaultMarket: null,
                                allowedMarkets: [],
                            },
                        ],
                    },
                };
            }
            if (document === priceEditorPreviewDocument) {
                const error = fail.preview?.();
                if (error) throw error;
                return {
                    previewBuyerPrices: variables.input!.selections.map(selection => ({
                        productVariantId: selection.productVariantId,
                        storeId: selection.storeId,
                        marketId: selection.marketId,
                        quantity: selection.quantity,
                        currencyCode: 'EUR',
                        current: priced(10000),
                        proposed: priced(12000),
                    })),
                };
            }
            throw new Error('An unexpected query');
        },
    );
}

describe('usePriceEditorReview()', () => {
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;
    let result: Review;
    let errors: unknown[];
    let loaded: { stores: EditorStores | undefined; storesFailed: boolean };
    const retryStores = vi.fn();

    function Harness({ drafts }: Readonly<{ drafts: Draft[] }>) {
        result = usePriceEditorReview({
            drafts,
            ...loaded,
            retryStores,
            global: true,
            precision: 2,
            headers: {},
        });
        return null;
    }

    /** Shows the review, as the panel does while it is mounted. */
    async function render(current = drafts) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <Harness drafts={current} />
                </QueryClientProvider>,
            );
        });
    }

    /** Closes the review: the panel and its hook unmount, and the query cache stays. */
    async function close() {
        await act(async () => {
            root.render(<QueryClientProvider client={queryClient} />);
        });
    }

    const previews = () => query.mock.calls.filter(([document]) => document === priceEditorPreviewDocument);

    async function settle() {
        for (let attempt = 0; attempt < 20 && !result.settled; attempt++) {
            await act(async () => {
                await new Promise(resolve => setTimeout(resolve, 0));
            });
        }
    }

    beforeEach(() => {
        errors = [];
        loaded = { stores, storesFailed: false };
        retryStores.mockReset();
        root = createRoot(document.createElement('div'), { onUncaughtError: error => errors.push(error) });
        // The Dashboard's defaults: no retries here, and the previous data kept on a key change
        queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false, placeholderData: keepPreviousData } },
        });
        query.mockReset();
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
    });

    it("previews each reached Market in its Store's sales channel, one request per Store", async () => {
        answer({});
        await render();
        await settle();

        const previews = query.mock.calls.filter(([document]) => document === priceEditorPreviewDocument);
        expect(previews.map(([, variables]) => variables.input.selections[0].salesChannelId).sort()).toEqual([
            'b2b-web',
            'eu-web',
        ]);
        expect(previews[0][1].input.upserts).toEqual([
            {
                priceListId: 'eur-base',
                entry: { productVariantId: 'v1', minQuantity: 1, type: 'FIXED_PRICE', price: 12000 },
            },
        ]);
        expect(result.rows.map(row => [row.marketId, row.result?.proposed?.price])).toEqual([
            ['de', 12000],
            ['b2b-de', 12000],
        ]);
        expect(result.counts).toEqual({ checked: 2, markets: 2, otherListWins: 0 });
        expect(result.retry).toBeUndefined();
    });

    it("leaves a Store whose sales channels the role can't read unchecked, without retrying it", async () => {
        answer({ channels: storeId => (storeId === 'b2b' ? forbidden() : undefined) });
        await render();
        await settle();

        expect(result.settled).toBe(true);
        expect(result.rows.map(row => [row.storeId, row.notChecked])).toEqual([
            ['eu', undefined],
            ['b2b', 'forbidden'],
        ]);
        const previews = query.mock.calls.filter(([document]) => document === priceEditorPreviewDocument);
        expect(previews.map(([, variables]) => variables.input.selections[0].storeId)).toEqual(['eu']);
        expect(result.retry).toBeUndefined();
    });

    it('says when a preview fails, and checks again on retry', async () => {
        let failing = true;
        answer({ preview: () => (failing ? new Error('Failed to fetch') : undefined) });
        await render();
        await settle();

        expect(result.settled).toBe(true);
        expect(result.rows.every(row => row.notChecked === 'error')).toBe(true);
        expect(result.retry).toBeDefined();

        failing = false;
        await act(async () => {
            result.retry!();
        });
        await settle();
        for (let attempt = 0; attempt < 20 && result.rows.some(row => !row.result); attempt++) {
            await act(async () => {
                await new Promise(resolve => setTimeout(resolve, 0));
            });
        }

        expect(result.rows.every(row => row.result)).toBe(true);
        expect(result.retry).toBeUndefined();
    });

    // OSS-2003 — a value that is not a price is left out of the checks instead of breaking the page
    it('checks only the changes that are prices', async () => {
        answer({});
        const invalid: Draft = {
            ...drafts[0],
            key: cellKey(list.id, 'v2'),
            variant: { ...drafts[0].variant, id: 'v2' },
            change: { kind: 'set', type: 'FIXED_PRICE', value: 'abc' },
        };

        await render([drafts[0], invalid]);
        await settle();

        expect(errors).toEqual([]);
        expect(result.settled).toBe(true);
        expect(result.rows.map(row => row.variant.id)).toEqual(['v1', 'v1']);
        expect(
            previews().flatMap(([, variables]) =>
                variables.input.upserts.map(
                    (upsert: { entry: { productVariantId: string } }) => upsert.entry.productVariantId,
                ),
            ),
        ).toEqual(['v1', 'v1']);
    });

    // OSS-2003 — earlier results are not enough to save on: the checks run again when the review reopens
    it('holds Save while the checks run again after the review reopens', async () => {
        answer({});
        await render();
        await settle();
        expect(result.settled).toBe(true);
        await close();
        const answered = query.getMockImplementation()!;
        let release!: () => void;
        const held = new Promise<void>(resolve => (release = resolve));
        query.mockImplementation(async (document: unknown, variables: never) => {
            if (document === priceEditorPreviewDocument) {
                await held;
            }
            return answered(document, variables);
        });

        await render();

        const cached = queryClient.getQueryCache().findAll({ queryKey: ['priceEditorReview'] });
        expect(cached.length).toBeGreaterThan(0);
        expect(cached.every(entry => entry.state.data)).toBe(true);
        expect(result.settled).toBe(false);
        expect(result.rows.map(row => row.notChecked)).toEqual(['loading', 'loading']);

        await act(async () => release());
        await settle();
        expect(result.settled).toBe(true);
        expect(previews()).toHaveLength(4);
    });

    // OSS-2003 — nothing is checked or reported as reaching no Market before the Stores and Markets load
    it('waits for the Stores, and offers to load them again when they fail', async () => {
        answer({});
        loaded = { stores: undefined, storesFailed: false };
        await render();

        expect(result.stores).toBe('loading');
        expect(result.settled).toBe(false);
        expect(result.unreached).toEqual([]);
        expect(result.retry).toBeUndefined();

        loaded = { stores: undefined, storesFailed: true };
        await render();

        expect(result.stores).toBe('failed');
        expect(result.settled).toBe(false);
        expect(result.unreached).toEqual([]);
        result.retry!();
        expect(retryStores).toHaveBeenCalledOnce();

        loaded = { stores, storesFailed: false };
        await render();
        await settle();

        expect(result.stores).toBe('loaded');
        expect(result.settled).toBe(true);
        expect(result.rows.map(row => row.result?.proposed?.price)).toEqual([12000, 12000]);
    });
});
