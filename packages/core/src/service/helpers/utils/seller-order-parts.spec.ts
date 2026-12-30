import { describe, expect, it } from 'vitest';

import { combineFulfilledStates } from './seller-order-parts';

describe('combineFulfilledStates()', () => {
    it('is undefined while nothing is shipped, or everything is cancelled', () => {
        expect(combineFulfilledStates([])).toBeUndefined();
        expect(combineFulfilledStates(['PaymentSettled', undefined])).toBeUndefined();
        expect(combineFulfilledStates(['Cancelled', 'Cancelled'])).toBeUndefined();
    });

    it('is a full state only when every open part has it', () => {
        expect(combineFulfilledStates(['Shipped', 'Shipped'])).toBe('Shipped');
        expect(combineFulfilledStates(['Shipped', undefined])).toBe('PartiallyShipped');
        expect(combineFulfilledStates(['PartiallyShipped', 'PaymentSettled'])).toBe('PartiallyShipped');
        expect(combineFulfilledStates(['Delivered', 'Delivered'])).toBe('Delivered');
        expect(combineFulfilledStates(['Delivered', 'Shipped'])).toBe('PartiallyDelivered');
        expect(combineFulfilledStates(['PartiallyDelivered', undefined])).toBe('PartiallyDelivered');
    });

    it('leaves out a cancelled part', () => {
        expect(combineFulfilledStates(['Shipped', 'Cancelled'])).toBe('Shipped');
        expect(combineFulfilledStates(['Delivered', 'Cancelled'])).toBe('Delivered');
    });
});
