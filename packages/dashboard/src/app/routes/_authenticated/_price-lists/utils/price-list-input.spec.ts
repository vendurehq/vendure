import { describe, expect, it } from 'vitest';

import {
    canEditPriceList,
    DuplicatableList,
    duplicateCurrencies,
    duplicateInCurrencyInput,
    newListFormPatch,
    priceListFieldRules,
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
    it('lists the other currencies once', () => {
        expect(
            duplicateCurrencies(
                'USD',
                markets.map(m => m.currencyCode),
            ),
        ).toEqual(['CHF', 'EUR']);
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

describe('priceListFieldRules', () => {
    it('lets a Store list set everything', () => {
        expect(priceListFieldRules({ ownerKind: 'STORE', isBase: false, code: 'wholesale' })).toEqual({
            markets: true,
            validity: true,
            enabled: true,
            priority: true,
            percentageAdjustment: true,
            targets: true,
            pricesIncludeTax: true,
            requiresPricesIncludeTax: false,
            code: true,
            percentageEntries: true,
            duplicate: true,
        });
    });

    it('fixes what a base list always has', () => {
        const rules = priceListFieldRules({ ownerKind: 'STORE', isBase: true, code: 'base-usd' });
        expect(rules).toMatchObject({
            markets: false,
            validity: false,
            enabled: false,
            priority: false,
            percentageAdjustment: false,
            targets: false,
            pricesIncludeTax: false,
            requiresPricesIncludeTax: true,
            percentageEntries: false,
            duplicate: false,
        });
        // A Seller's base list sets its own pricesIncludeTax
        expect(priceListFieldRules({ ownerKind: 'SELLER', isBase: true }).pricesIncludeTax).toBe(true);
    });

    it('keeps a global list public, without percentages, and the default lists their code', () => {
        expect(priceListFieldRules({ ownerKind: 'GLOBAL', isBase: false, code: 'b2b' })).toMatchObject({
            targets: false,
            percentageAdjustment: false,
            percentageEntries: false,
            requiresPricesIncludeTax: true,
            code: true,
            duplicate: true,
            markets: true,
        });
        expect(
            priceListFieldRules({ ownerKind: 'GLOBAL', isBase: false, code: 'default-usd' }),
        ).toMatchObject({
            code: false,
            duplicate: false,
        });
        // Only a global list's code is reserved
        expect(
            priceListFieldRules({ ownerKind: 'STORE', isBase: false, code: 'default-usd' }).duplicate,
        ).toBe(true);
    });
});

describe('newListFormPatch', () => {
    const storeRules = priceListFieldRules({ ownerKind: 'STORE', isBase: false });
    const globalRules = priceListFieldRules({ ownerKind: 'GLOBAL', isBase: false });
    const values = {
        currencyCode: 'USD',
        pricesIncludeTax: null,
        percentageAdjustment: 5,
        targets: [{ type: 'customerGroup', targetId: '3' }],
    };

    it('changes nothing which the owner allows', () => {
        expect(newListFormPatch(values, storeRules, ['EUR', 'USD'])).toEqual({});
        expect(newListFormPatch(values, storeRules, [])).toEqual({});
    });

    it("picks one of the owner's currencies", () => {
        expect(newListFormPatch(values, storeRules, ['CHF', 'EUR'])).toEqual({ currencyCode: 'CHF' });
    });

    it('makes a global list public, without a percentage, and sets pricesIncludeTax', () => {
        expect(newListFormPatch(values, globalRules, ['USD'])).toEqual({
            pricesIncludeTax: false,
            percentageAdjustment: null,
            targets: [{ type: 'public', targetId: null }],
        });
        expect(
            newListFormPatch(
                {
                    ...values,
                    pricesIncludeTax: true,
                    percentageAdjustment: null,
                    targets: [{ type: 'public' }],
                },
                globalRules,
                ['USD'],
            ),
        ).toEqual({});
    });
});

describe('canEditPriceList', () => {
    const storeList = { kind: 'STORE' as const, storeId: '2' };
    const sellerList = { kind: 'SELLER' as const, sellerId: '7' };
    const globalList = { kind: 'GLOBAL' as const };

    it("lets a Store scope edit its Store's lists, and others only with a global assignment", () => {
        expect(canEditPriceList(storeList, { kind: 'STORE', storeId: '2' }, false)).toBe(true);
        expect(canEditPriceList(storeList, { kind: 'STORE', storeId: '3' }, false)).toBe(false);
        expect(canEditPriceList(globalList, { kind: 'STORE', storeId: '2' }, false)).toBe(false);
        expect(canEditPriceList(globalList, { kind: 'STORE', storeId: '2' }, true)).toBe(true);
        expect(canEditPriceList(storeList, { kind: 'GLOBAL' }, true)).toBe(true);
    });

    it("lets a Seller scope edit only its Seller's lists, also for a global admin", () => {
        expect(canEditPriceList(sellerList, { kind: 'SELLER', sellerId: '7' }, false)).toBe(true);
        expect(canEditPriceList(sellerList, { kind: 'SELLER', sellerId: '8' }, true)).toBe(false);
        expect(canEditPriceList(globalList, { kind: 'SELLER', sellerId: '7' }, true)).toBe(false);
    });

    it('edits nothing without an owner or a scope', () => {
        expect(canEditPriceList(undefined, { kind: 'GLOBAL' }, true)).toBe(false);
        expect(canEditPriceList(storeList, undefined, true)).toBe(false);
    });
});
