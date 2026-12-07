import { describe, expect, it } from 'vitest';

import {
    classifySellerChannel,
    resolveSellerChannelKind,
    SellerChannelSignals,
} from './v4_0_seller_channels';

// A Seller of a marketplace: its own Seller, every variant in it and the default Channel only,
// seller Orders, and no storefront of its own
const seller: SellerChannelSignals = {
    ownSeller: true,
    variants: 3,
    twoChannelShape: true,
    sellerOrders: 2,
    storefrontOrders: 0,
    ownCustomers: 0,
};

describe('classifySellerChannel()', () => {
    it('detects a pure Seller', () => {
        expect(classifySellerChannel(seller)).toBe('seller');
    });

    it('detects a Seller with storefront Orders of its own as a "Seller + Store"', () => {
        expect(classifySellerChannel({ ...seller, storefrontOrders: 1, ownCustomers: 1 })).toBe(
            'seller-and-store',
        );
    });

    it('detects a Channel with the two-Channel shape but Customers of its own as a Store', () => {
        expect(classifySellerChannel({ ...seller, ownCustomers: 4 })).toBe('store');
    });

    it('detects a Channel whose Seller differs from the default but has no seller Orders as a Store', () => {
        expect(classifySellerChannel({ ...seller, sellerOrders: 0 })).toBe('store');
    });

    it('never makes a Seller of a Channel with the Seller of the default Channel', () => {
        expect(classifySellerChannel({ ...seller, ownSeller: false })).toBe('store');
    });

    it('detects a Channel whose variants are also in other Channels as a Store', () => {
        expect(classifySellerChannel({ ...seller, twoChannelShape: false })).toBe('store');
    });
});

describe('resolveSellerChannelKind()', () => {
    const base = { code: 'bobs-parts', detectedKind: 'seller' as const, ownSeller: true };

    it('takes the detected kind without an override', () => {
        expect(resolveSellerChannelKind(base)).toBe('seller');
    });

    it('takes the override of the sellerChannels option', () => {
        expect(resolveSellerChannelKind({ ...base, override: 'store' })).toBe('store');
        expect(
            resolveSellerChannelKind({ ...base, detectedKind: 'store', override: 'seller-and-store' }),
        ).toBe('seller-and-store');
    });

    it('keeps the kind which an earlier run converted the Channel to', () => {
        expect(resolveSellerChannelKind({ ...base, detectedKind: 'store', recorded: 'seller' })).toBe(
            'seller',
        );
        expect(resolveSellerChannelKind({ ...base, override: 'seller', recorded: 'seller' })).toBe('seller');
    });

    it('refuses an override of the kind which an earlier run converted the Channel to', () => {
        expect(() => resolveSellerChannelKind({ ...base, override: 'store', recorded: 'seller' })).toThrow(
            "an earlier run converted it to 'seller', which can't be changed",
        );
    });

    it('refuses to make a Seller once the v3 tables are gone', () => {
        expect(() =>
            resolveSellerChannelKind({
                ...base,
                detectedKind: 'store',
                override: 'seller',
                detectable: false,
            }),
        ).toThrow('the v3 table product_variant_channels_channel, which the conversion reads, is gone');
        expect(
            resolveSellerChannelKind({
                ...base,
                detectedKind: 'store',
                override: 'store',
                detectable: false,
            }),
        ).toBe('store');
    });

    it('refuses to make a Seller of a Channel without a Seller of its own', () => {
        expect(() =>
            resolveSellerChannelKind({
                ...base,
                detectedKind: 'store',
                override: 'seller',
                ownSeller: false,
            }),
        ).toThrow('"bobs-parts" can\'t be a Seller');
        expect(
            resolveSellerChannelKind({ ...base, detectedKind: 'store', override: 'store', ownSeller: false }),
        ).toBe('store');
    });
});
