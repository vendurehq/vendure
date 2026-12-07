import { describe, expect, it } from 'vitest';

import {
    DuplicatableList,
    duplicateCurrencies,
    duplicateInCurrencyInput,
    targetTypeOptions,
    toEntryInput,
    toTargetInputs,
} from './price-list-input.js';

const list: DuplicatableList = {
    name: 'Wholesale',
    code: 'wholesale',
    currencyCode: 'USD',
    marketIds: ['1'],
    pricesIncludeTax: false,
    priority: 10,
    validFrom: '2026-01-01T00:00:00.000Z',
    validUntil: null,
    enabled: true,
    percentageAdjustment: 5,
    owner: { kind: 'STORE', storeId: '2', sellerId: null },
    targets: [{ type: 'customerGroup', targetId: '3' }],
};

const markets = [
    { id: '1', currencyCode: 'USD' },
    { id: '4', currencyCode: 'EUR' },
    { id: '5', currencyCode: 'EUR' },
    { id: '6', currencyCode: 'CHF' },
];

describe('duplicateInCurrencyInput', () => {
    it('copies the settings, targets and owner, and names the Markets of the new currency', () => {
        expect(duplicateInCurrencyInput(list, 'EUR', markets)).toEqual({
            name: 'Wholesale (EUR)',
            code: 'wholesale-eur',
            currencyCode: 'EUR',
            marketIds: ['4', '5'],
            pricesIncludeTax: false,
            priority: 10,
            validFrom: '2026-01-01T00:00:00.000Z',
            validUntil: null,
            enabled: true,
            percentageAdjustment: 5,
            targets: [{ type: 'customerGroup', targetId: '3' }],
            owner: { kind: 'STORE', storeId: '2' },
        });
    });

    it('names no Markets when the list names none', () => {
        expect(duplicateInCurrencyInput({ ...list, marketIds: [] }, 'CHF', markets).marketIds).toEqual([]);
    });

    it('leaves the owner to the server when the list has none', () => {
        expect(duplicateInCurrencyInput({ ...list, owner: null }, 'CHF', markets)).not.toHaveProperty(
            'owner',
        );
    });
});

describe('duplicateCurrencies', () => {
    it("lists the other currencies of the owner's Markets once", () => {
        expect(duplicateCurrencies('USD', markets)).toEqual(['CHF', 'EUR']);
    });
});

describe('targetTypeOptions', () => {
    it('offers the built-in types, then registered and existing types once', () => {
        expect(targetTypeOptions(['loyaltyTier'], ['loyaltyTier', 'region', 'customer'])).toEqual([
            'public',
            'customerGroup',
            'customer',
            'salesChannel',
            'loyaltyTier',
            'region',
        ]);
    });
});

describe('toTargetInputs', () => {
    it('drops incomplete targets and the targetId of public', () => {
        expect(
            toTargetInputs([
                { type: 'public', targetId: 'x' },
                { type: 'customer', targetId: '' },
                { type: 'customer', targetId: '7' },
            ]),
        ).toEqual([
            { type: 'public', targetId: null },
            { type: 'customer', targetId: '7' },
        ]);
    });
});

describe('toEntryInput', () => {
    it('sends only the amount of the type, and a minimum quantity of 1 by default', () => {
        expect(
            toEntryInput({ productVariantId: '1', type: 'FIXED_PRICE', price: 500, percentage: 3 }),
        ).toEqual({ productVariantId: '1', type: 'FIXED_PRICE', price: 500, minQuantity: 1 });
        expect(
            toEntryInput({
                productVariantId: '1',
                type: 'PERCENTAGE_DISCOUNT',
                percentage: 15,
                minQuantity: 10,
            }),
        ).toEqual({ productVariantId: '1', type: 'PERCENTAGE_DISCOUNT', percentage: 15, minQuantity: 10 });
    });
});
