import { describe, expect, it } from 'vitest';

import { Job } from '../../../job-queue/job';
import {
    emptySearchIndexScope,
    resolveMarketSelection,
    SearchIndexScope,
} from '../indexer/search-index-scope';

import { SearchIndexJobBuffer } from './search-index-job-buffer';

function job(data: any) {
    return new Job({ queueName: 'update-search-index', data });
}

function inMarket(marketId: number, variantIds: number[]): SearchIndexScope {
    return {
        ...emptySearchIndexScope(),
        markets: [{ marketId, storeId: 1, variants: { productIds: [], variantIds } }],
    };
}

describe('SearchIndexJobBuffer', () => {
    const buffer = new SearchIndexJobBuffer();

    it('collects only the update-scope jobs of the search index queue', () => {
        expect(buffer.collect(job({ type: 'update-scope', ctx: {}, scope: emptySearchIndexScope() }))).toBe(
            true,
        );
        expect(buffer.collect(job({ type: 'reindex', ctx: {} }))).toBe(false);
        expect(buffer.collect(new Job({ queueName: 'other', data: { type: 'update-scope' } as any }))).toBe(
            false,
        );
    });

    it('merges the scopes per Market and variant into one job', () => {
        const reduced = buffer.reduce([
            job({ type: 'update-scope', ctx: { a: 1 }, scope: inMarket(11, [1, 2]) }),
            job({ type: 'update-asset', ctx: {}, asset: {} }),
            job({ type: 'update-scope', ctx: { a: 2 }, scope: inMarket(11, [2, 3]) }),
            job({ type: 'update-scope', ctx: { a: 3 }, scope: inMarket(12, [1]) }),
        ]);
        expect(reduced.map(j => j.data.type)).toEqual(['update-asset', 'update-scope']);
        const merged: { ctx: unknown; scope: SearchIndexScope } = reduced[1].data;
        expect(merged.ctx).toEqual({ a: 1 });
        expect(
            merged.scope.markets.map(m => ({ ...m, variants: resolveMarketSelection(merged.scope, m) })),
        ).toEqual([
            { marketId: 11, storeId: 1, variants: { productIds: [], variantIds: [1, 2, 3] } },
            { marketId: 12, storeId: 1, variants: { productIds: [], variantIds: [1] } },
        ]);
    });
});
