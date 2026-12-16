import { PriceListEntryType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../../config/config-helpers';

describe('buyer price preview limits', () => {
    let groupSelections: typeof import('./price-preview').groupSelections;

    beforeAll(async () => {
        // The default strategies reference services which themselves load the config.
        await ensureConfigLoaded();
        ({ groupSelections } = await import('./price-preview.js'));
    });

    const selection = {
        productVariantId: 'v:1',
        storeId: 's:1',
        marketId: 'm:1',
        salesChannelId: 'c:1',
        quantity: 1,
    };

    it('counts duplicates before grouping, including each quantity variation', () => {
        expect(() => groupSelections({ selections: [] })).toThrow('error.buyer-price-preview-no-selections');
        expect(() => groupSelections({ selections: Array(101).fill(selection) })).toThrow(
            'error.buyer-price-preview-too-many-selections',
        );
        const selections = Array.from({ length: 20 }, (_, i) => ({ ...selection, quantity: i + 1 }));
        expect(groupSelections({ selections }).size).toBe(1);
        for (const quantity of [0, -1, 0.1]) {
            expect(() =>
                groupSelections({ selections: [...selections, { ...selection, quantity }] }),
            ).toThrow('error.buyer-price-quantity-must-be-positive');
        }
        expect(() =>
            groupSelections({ selections: [...selections, { ...selection, quantity: 21 }] }),
        ).toThrow('error.buyer-price-preview-too-many-quantities');
    });

    it('separates buyers, offers and destinations without concatenating opaque IDs', () => {
        const selections = [
            selection,
            { ...selection, storeId: 's', marketId: '1:m:1' },
            { ...selection, salesChannelId: 'pos' },
            { ...selection, sellerId: 'seller' },
            { ...selection, buyer: { customerId: 'c' } },
            { ...selection, buyer: { customerId: 'c', companyId: 'co' } },
            { ...selection, destinationCountryCode: 'AT' },
            { ...selection, destinationCountryCode: 'DE' },
        ];
        expect(groupSelections({ selections }).size).toBe(selections.length);
        expect(() =>
            groupSelections({
                selections: Array.from({ length: 11 }, (_, i) => ({ ...selection, marketId: i })),
            }),
        ).toThrow('error.buyer-price-preview-too-many-contexts');
    });

    it('caps the combined changes before any database lookup', () => {
        const input = {
            selections: [selection],
            upserts: Array.from({ length: 49 }, (_, i) => ({
                priceListId: i,
                entry: { productVariantId: 'v:1', type: PriceListEntryType.FIXED_PRICE, price: 0 },
            })),
            removals: [{ priceListId: 50, productVariantId: 'v:1', minQuantity: 1 }],
        };
        expect(groupSelections(input).size).toBe(1);
        expect(() =>
            groupSelections({
                ...input,
                newMarketPrices: [{ ...selection, price: 0, pricesIncludeTax: true }],
            }),
        ).toThrow('error.buyer-price-preview-too-many-changes');
    });
});
