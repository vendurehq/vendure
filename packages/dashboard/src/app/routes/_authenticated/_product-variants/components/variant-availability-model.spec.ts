import { describe, expect, it } from 'vitest';

import {
    availabilityRows,
    hasMoreMarkets,
    limitPreview,
    MAX_INITIAL_STORE_CHECKS,
    previewSelections,
    storesToCheck,
    type AvailabilityChannel,
    type AvailabilityStore,
    type PreviewResult,
} from './variant-availability-model.js';

const market = (id: string, currencyCode = 'EUR') => ({ id, code: id, currencyCode });
const channel = (id: string, allowed: string[] = [], isDefault = false): AvailabilityChannel => ({
    id,
    code: id,
    isDefault,
    allowedMarkets: allowed.map(m => ({ id: m, code: m })),
});
const store = (overrides: Partial<AvailabilityStore> = {}): AvailabilityStore => ({
    id: 'eu',
    code: 'europe',
    status: 'LISTED',
    markets: { items: [market('fr'), market('ch', 'CHF')], totalItems: 2 },
    salesChannels: { items: [channel('web', [], true)], totalItems: 1 },
    ...overrides,
});
const result = (
    marketId: string,
    salesChannelId: string,
    current: PreviewResult['current'],
): PreviewResult => ({ marketId, salesChannelId, current });
const priced = { status: 'PRICED', isPurchasable: true } as const;

// OSS-2004: the variant page explains why a variant cannot sell in each Market
describe('previewSelections', () => {
    it('previews each Market through each sales channel that allows it', () => {
        const eu = store({
            salesChannels: { items: [channel('web', [], true), channel('pos', ['ch'])], totalItems: 2 },
        });
        expect(previewSelections('v1', eu).flat()).toEqual([
            { productVariantId: 'v1', storeId: 'eu', marketId: 'fr', salesChannelId: 'web' },
            { productVariantId: 'v1', storeId: 'eu', marketId: 'ch', salesChannelId: 'web' },
            { productVariantId: 'v1', storeId: 'eu', marketId: 'ch', salesChannelId: 'pos' },
        ]);
    });

    it('sends at most 10 contexts in one request', () => {
        const markets = Array.from({ length: 23 }, (_, i) => market(`m${i}`));
        const chunks = previewSelections('v1', store({ markets: { items: markets, totalItems: 23 } }));
        expect(chunks.map(chunk => chunk.length)).toEqual([10, 10, 3]);
    });

    it('previews nothing in a Store that does not have the variant', () => {
        expect(previewSelections('v1', store({ status: 'NOT_LISTED' }))).toEqual([]);
    });
});

describe('limitPreview', () => {
    const channels = (count: number, markets: string[]) =>
        Array.from({ length: count }, (_, i) => channel(`c${i}`, markets, i === 0));
    const markets = (codes: string[]) => ({
        items: codes.map(code => market(code)),
        totalItems: codes.length,
    });

    it('previews the first Markets whose sales channels fit in 50 contexts, and says it left some out', () => {
        const eu = store({
            markets: markets(['a', 'b', 'c', 'd']),
            salesChannels: { items: channels(20, ['a', 'b', 'c', 'd']), totalItems: 20 },
        });
        const limited = limitPreview(eu);
        expect(limited.markets.items.map(m => m.code)).toEqual(['a', 'b']);
        expect(limited.markets.totalItems).toBe(4);
        expect(hasMoreMarkets(limited)).toBe(true);
        expect(previewSelections('v1', limited).flat()).toHaveLength(40);
    });

    it('always previews the first Market', () => {
        const eu = store({
            markets: markets(['a', 'b']),
            salesChannels: { items: channels(60, ['a', 'b']), totalItems: 60 },
        });
        expect(limitPreview(eu).markets.items.map(m => m.code)).toEqual(['a']);
    });

    it('keeps every Market of a Store that fits, and those no sales channel sells into', () => {
        const eu = store({
            markets: markets(['a', 'b', 'c']),
            salesChannels: { items: channels(25, ['a', 'b']), totalItems: 25 },
        });
        const limited = limitPreview(eu);
        expect(limited.markets.items.map(m => m.code)).toEqual(['a', 'b', 'c']);
        expect(hasMoreMarkets(limited)).toBe(false);
    });
});

describe('availabilityRows', () => {
    it('shows the server reason of each Market', () => {
        const rows = availabilityRows(store(), [
            result('fr', 'web', priced),
            result('ch', 'web', { status: 'MISSING', isPurchasable: false, reason: 'PRICE_MISSING' }),
        ]);
        expect(rows.map(row => [row.market?.code, row.outcome])).toEqual([
            ['fr', { kind: 'purchasable' }],
            ['ch', { kind: 'reason', reason: 'PRICE_MISSING' }],
        ]);
    });

    it('names a paused listing as the fix for NOT_LISTED', () => {
        const rows = availabilityRows(store({ status: 'PAUSED' }), [
            result('fr', 'web', { status: 'UNAVAILABLE', isPurchasable: false, reason: 'NOT_LISTED' }),
            result('ch', 'web', { status: 'UNAVAILABLE', isPurchasable: false, reason: 'NOT_LISTED' }),
        ]);
        expect(rows.map(row => row.outcome)).toEqual([{ kind: 'paused' }, { kind: 'paused' }]);
    });

    it('keeps NOT_LISTED in a listed Store', () => {
        const [row] = availabilityRows(store(), [
            result('fr', 'web', { status: 'UNAVAILABLE', isPurchasable: false, reason: 'NOT_LISTED' }),
        ]);
        expect(row.outcome).toEqual({ kind: 'reason', reason: 'NOT_LISTED' });
    });

    it('shows a Market that no sales channel sells into, without a preview', () => {
        const eu = store({ salesChannels: { items: [channel('web', ['fr'], true)], totalItems: 1 } });
        const rows = availabilityRows(eu, [result('fr', 'web', priced)]);
        expect(rows.map(row => [row.market?.code, row.outcome.kind])).toEqual([
            ['fr', 'purchasable'],
            ['ch', 'no-sales-channel'],
        ]);
    });

    // NGL-1: a sales channel past the loaded page may sell into the Market, so "no sales channel" would be false
    it('does not know whether a Market sells when the Store has sales channels it did not load', () => {
        const eu = store({ salesChannels: { items: [channel('web', ['fr'], true)], totalItems: 60 } });
        const rows = availabilityRows(eu, [result('fr', 'web', priced)]);
        expect(rows.map(row => [row.market?.code, row.outcome])).toEqual([
            ['fr', { kind: 'purchasable' }],
            ['ch', { kind: 'unknown', cause: 'sales-channels-not-loaded' }],
        ]);
    });

    it('splits a Market whose sales channels disagree, one row for each channel that lacks it', () => {
        const eu = store({
            markets: { items: [market('fr')], totalItems: 1 },
            salesChannels: {
                items: [channel('web', [], true), channel('app'), channel('pos')],
                totalItems: 3,
            },
        });
        const notOffered = {
            status: 'UNAVAILABLE',
            isPurchasable: false,
            reason: 'NOT_IN_SALES_CHANNEL',
        } as const;
        const rows = availabilityRows(eu, [
            result('fr', 'web', priced),
            result('fr', 'app', notOffered),
            result('fr', 'pos', notOffered),
        ]);
        expect(rows.map(row => [row.outcome.kind, row.channels.map(c => c.code)])).toEqual([
            ['purchasable', ['web']],
            ['reason', ['app']],
            ['reason', ['pos']],
        ]);
    });

    it('groups sales channels that give the same answer', () => {
        const eu = store({
            markets: { items: [market('fr')], totalItems: 1 },
            salesChannels: { items: [channel('web', [], true), channel('app')], totalItems: 2 },
        });
        const rows = availabilityRows(eu, [result('fr', 'web', priced), result('fr', 'app', priced)]);
        expect(rows).toHaveLength(1);
        expect(rows[0].channels.map(c => c.code)).toEqual(['web', 'app']);
    });

    it('never reads an answer it did not get as purchasable', () => {
        const rows = availabilityRows(store(), [
            result('fr', 'web', { status: 'UNKNOWN', isPurchasable: null }),
        ]);
        expect(rows.map(row => row.outcome.kind)).toEqual(['unknown', 'unknown']);
    });

    // NGL-3: only a result with the UNKNOWN status blames the price calculation
    it('blames the price calculation only for an UNKNOWN status, and a missing answer for nothing', () => {
        const eu = store({
            markets: { items: [market('fr'), market('ch', 'CHF'), market('at')], totalItems: 3 },
        });
        const rows = availabilityRows(eu, [
            result('fr', 'web', { status: 'UNKNOWN', isPurchasable: null }),
            result('ch', 'web', { status: 'PRICED', isPurchasable: null }),
        ]);
        expect(rows.map(row => [row.market?.code, row.outcome])).toEqual([
            ['fr', { kind: 'unknown', cause: 'price-calculation' }],
            ['ch', { kind: 'unknown' }],
            ['at', { kind: 'unknown' }],
        ]);
    });

    it('does not join two unknown answers that have different causes', () => {
        const eu = store({
            markets: { items: [market('fr')], totalItems: 1 },
            salesChannels: { items: [channel('web', [], true), channel('app')], totalItems: 2 },
        });
        const rows = availabilityRows(eu, [
            result('fr', 'web', { status: 'UNKNOWN', isPurchasable: null }),
            result('fr', 'app', { status: 'PRICED', isPurchasable: null }),
        ]);
        expect(rows.map(row => [row.channels.map(c => c.code), row.outcome])).toEqual([
            [['web'], { kind: 'unknown', cause: 'price-calculation' }],
            [['app'], { kind: 'unknown' }],
        ]);
    });

    it('shows one row for a Store that has no Market', () => {
        expect(
            availabilityRows(store({ markets: { items: [], totalItems: 0 } }), []).map(row => row.outcome),
        ).toEqual([{ kind: 'no-market' }]);
    });
});

describe('storesToCheck', () => {
    const stores = Array.from({ length: 21 }, (_, i) => ({
        id: `s${i}`,
        status:
            i % 4 === 3 ? ('NOT_LISTED' as const) : i % 4 === 2 ? ('PAUSED' as const) : ('LISTED' as const),
    }));

    it('checks at most 5 Stores that have the variant when the card opens', () => {
        expect(MAX_INITIAL_STORE_CHECKS).toBe(5);
        expect([...storesToCheck(stores, new Set())]).toEqual(['s0', 's1', 's2', 's4', 's5']);
    });

    it('checks a further Store once the merchant opens it, and never one without the variant', () => {
        expect([...storesToCheck(stores, new Set(['s20', 's3']))]).toEqual([
            's0',
            's1',
            's2',
            's4',
            's5',
            's20',
        ]);
    });

    it('checks the one Store of a Store scope at once', () => {
        expect([...storesToCheck([{ id: 'eu', status: 'LISTED' }], new Set())]).toEqual(['eu']);
    });
});
