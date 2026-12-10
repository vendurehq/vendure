import { BanknoteIcon, CircleSlashIcon, ClockIcon, TruckIcon } from 'lucide-react';
import { isValidElement } from 'react';
import { describe, expect, it } from 'vitest';

import { orderStateDictionary } from './state-type.js';

/** The lucide component of a state's own icon, or `undefined` when it takes the icon of its tone. */
function iconComponentOf(state: string) {
    const icon = orderStateDictionary.iconFor(state);
    return isValidElement(icon) ? icon.type : icon;
}

describe('orderStateDictionary', () => {
    it.each([
        ['Created', 'neutral', undefined],
        ['Draft', 'neutral', undefined],
        ['AddingItems', 'neutral', undefined],
        ['ArrangingPayment', 'neutral', undefined],
        ['PaymentAuthorized', 'warning', ClockIcon],
        ['PaymentSettled', 'info', BanknoteIcon],
        ['PartiallyShipped', 'neutral', TruckIcon],
        ['Shipped', 'neutral', TruckIcon],
        ['PartiallyDelivered', 'neutral', TruckIcon],
        ['Delivered', 'success', undefined],
        ['Modifying', 'warning', undefined],
        ['ArrangingAdditionalPayment', 'warning', undefined],
        ['Cancelled', 'neutral', CircleSlashIcon],
        ['Authorized', 'warning', ClockIcon],
        ['Settled', 'info', BanknoteIcon],
        ['Declined', 'critical', undefined],
        ['Error', 'critical', undefined],
        ['Pending', 'warning', undefined],
        ['Completed', 'neutral', undefined],
    ] as const)('maps the default process state %s to %s', (state, tone, icon) => {
        expect(orderStateDictionary.toneFor(state)).toBe(tone);
        expect(iconComponentOf(state)).toBe(icon);
    });

    // OSS-1672 — an authorized payment still waits for settlement, so it must not look settled
    it('tells an authorized payment apart from a settled one by tone and icon', () => {
        for (const [authorized, settled] of [
            ['PaymentAuthorized', 'PaymentSettled'],
            ['Authorized', 'Settled'],
        ]) {
            expect(orderStateDictionary.toneFor(authorized)).not.toBe(orderStateDictionary.toneFor(settled));
            expect(iconComponentOf(authorized)).not.toBe(iconComponentOf(settled));
        }
    });

    it('keeps routine states neutral to avoid unnecessary visual noise', () => {
        const quietStates = ['Created', 'Draft', 'ArrangingPayment', 'Shipped', 'Cancelled'];

        expect(quietStates.every(state => orderStateDictionary.toneFor(state) === 'neutral')).toBe(true);
    });

    it('gives a state it does not know the neutral tone and the icon of that tone', () => {
        expect(orderStateDictionary.toneFor('ValidatingCustomer')).toBe('neutral');
        expect(orderStateDictionary.iconFor('ValidatingCustomer')).toBeUndefined();
    });
});
