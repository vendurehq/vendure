import { describe, expect, it } from 'vitest';

import { Market, Order, RequestContext, Zone } from '../../';

import { AddressBasedTaxZoneStrategy } from './address-based-tax-zone-strategy';

describe('AddressBasedTaxZoneStrategy', () => {
    const strategy = new AddressBasedTaxZoneStrategy();

    const ctx = {} as RequestContext;
    const defaultZone = { name: 'Default Zone' } as Zone;
    const market = { code: 'default', defaultTaxZone: defaultZone } as Market;

    const zones: Zone[] = [
        defaultZone,
        { name: 'US Zone', members: [{ code: 'US' }] } as Zone,
        { name: 'DE Zone', members: [{ code: 'DE' }] } as Zone,
    ];

    it('Determines zone based on shipping address country', () => {
        const order = {
            billingAddress: { countryCode: 'US' },
            shippingAddress: { countryCode: 'DE' },
        } as Order;
        const result = strategy.determineTaxZone(ctx, zones, market, order);
        expect(result?.name).toBe('DE Zone');
    });

    it('Returns the default zone if no matching zone is found', () => {
        const order = { billingAddress: { countryCode: 'FR' } } as Order;
        const result = strategy.determineTaxZone(ctx, zones, market, order);
        expect(result?.name).toBe('Default Zone');
    });

    it('Returns the default zone if no order is provided', () => {
        const result = strategy.determineTaxZone(ctx, zones, market);
        expect(result?.name).toBe('Default Zone');
    });

    it('Returns the default zone if no address is set on order', () => {
        const order = {} as Order;
        const result = strategy.determineTaxZone(ctx, zones, market, order);
        expect(result?.name).toBe('Default Zone');
    });
});
