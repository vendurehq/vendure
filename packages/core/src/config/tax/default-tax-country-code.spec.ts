import { describe, expect, it } from 'vitest';

import { Market, Order, Zone } from '../../entity';

import { defaultTaxCountryCode } from './default-tax-country-code';

describe('defaultTaxCountryCode()', () => {
    const defaultZone = { id: 'zone-1', name: 'Default Zone' } as Zone;
    const market = { defaultTaxZone: defaultZone } as Market;

    it('returns the shipping country', () => {
        const order = { shippingAddress: { countryCode: 'DE' }, billingAddress: { countryCode: 'FR' } };
        expect(defaultTaxCountryCode(market, defaultZone, order as Order)).toBe('DE');
    });

    it('returns undefined with no shipping country', () => {
        expect(defaultTaxCountryCode(market, defaultZone, { shippingAddress: {} } as Order)).toBeUndefined();
        expect(
            defaultTaxCountryCode(market, defaultZone, { shippingAddress: { countryCode: '' } } as Order),
        ).toBeUndefined();
    });

    it('returns undefined with no order', () => {
        expect(defaultTaxCountryCode(market, defaultZone)).toBeUndefined();
    });

    describe('with a tax country', () => {
        const otherZone = { id: 'zone-2', name: 'Other Zone' } as Zone;
        const marketWithTaxCountry = { defaultTaxZone: defaultZone, taxCountryCode: 'DE' } as Market;

        it('the shipping country still wins', () => {
            const order = { shippingAddress: { countryCode: 'FR' } } as Order;
            expect(defaultTaxCountryCode(marketWithTaxCountry, defaultZone, order)).toBe('FR');
        });

        it('returns the tax country with no shipping country, in the default tax zone', () => {
            expect(defaultTaxCountryCode(marketWithTaxCountry, defaultZone)).toBe('DE');
            expect(
                defaultTaxCountryCode(marketWithTaxCountry, defaultZone, { shippingAddress: {} } as Order),
            ).toBe('DE');
        });

        it('returns undefined with no shipping country, in another zone', () => {
            expect(defaultTaxCountryCode(marketWithTaxCountry, otherZone)).toBeUndefined();
        });
    });
});
