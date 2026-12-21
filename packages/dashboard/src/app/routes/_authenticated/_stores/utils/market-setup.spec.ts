import { describe, expect, it } from 'vitest';

import { allowsMarket, channelDefault, validateSetupSearch } from './market-setup.js';

describe('Market setup', () => {
    const germany = { id: '1', code: 'DE' };
    const austria = { id: '2', code: 'AT' };

    it('allows every Market when the channel has no restrictions', () => {
        const channel = { allowedMarkets: [], defaultMarket: germany };
        expect(allowsMarket(channel, austria.id)).toBe(true);
        // Making Austria available does not route an unqualified request to Austria.
        expect(channelDefault(channel, germany)).toEqual(germany);
    });

    it('can use an allowed channel default instead of the Store default', () => {
        const channel = { allowedMarkets: [austria], defaultMarket: austria };
        expect(allowsMarket(channel, germany.id)).toBe(false);
        expect(channelDefault(channel, germany)).toEqual(austria);
    });

    it('falls back to the Store default only if allowed and never guesses the server order', () => {
        expect(channelDefault({ allowedMarkets: [], defaultMarket: null }, germany)).toEqual(germany);
        expect(channelDefault({ allowedMarkets: [austria], defaultMarket: null }, germany)).toEqual(austria);
        expect(
            channelDefault(
                { allowedMarkets: [austria, { id: '3', code: 'CH' }], defaultMarket: null },
                germany,
            ),
        ).toBeUndefined();
    });

    it('accepts a numeric or encoded variant id alongside the Store id', () => {
        expect(validateSetupSearch({ storeId: 7, variantId: 21 })).toEqual({ storeId: '7', variantId: '21' });
        expect(validateSetupSearch({ variantId: 'a_b-123' }).variantId).toBe('a_b-123');
    });

    // The Store, Market and Sales Channel detail pages validate their search with it
    it('keeps the language of a setup page, such as the Store detail page', () => {
        expect(validateSetupSearch({ storeId: '7', lang: 'de' })).toEqual({ storeId: '7', lang: 'de' });
        expect(validateSetupSearch({ lang: 3 })).not.toHaveProperty('lang');
    });

    it.each(['', 'new', '../products', 'https://other.invalid', '//other.invalid', '%2F', '1?tab=2', {}])(
        'discards a non-id return target %j',
        variantId => {
            const search = validateSetupSearch({ variantId, returnTo: 'https://other.invalid' });
            expect(search.variantId).toBeUndefined();
            expect(search).not.toHaveProperty('returnTo');
        },
    );
});
