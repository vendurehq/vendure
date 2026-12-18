import { PriceListEntryType } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import {
    assertPriceListEntryRules,
    assertPriceListRules,
    PriceListEntryRuleInput,
    PriceListRuleInput,
} from './price-list-rules';

const publicTarget = [{ type: 'public', targetId: '' }];

function storeList(overrides: Partial<PriceListRuleInput> = {}): PriceListRuleInput {
    return {
        isGlobal: false,
        isBase: false,
        marketCount: 0,
        pricesIncludeTax: null,
        priority: 0,
        validFrom: null,
        validUntil: null,
        enabled: true,
        percentageAdjustment: null,
        targets: publicTarget,
        targetTypes: ['public', 'customerGroup', 'customer', 'salesChannel'],
        ...overrides,
    };
}

const baseList = (overrides: Partial<PriceListRuleInput> = {}) =>
    storeList({ isBase: true, pricesIncludeTax: false, ...overrides });
const globalList = (overrides: Partial<PriceListRuleInput> = {}) =>
    storeList({ isGlobal: true, pricesIncludeTax: true, ...overrides });

function expectError(fn: () => void, message: string) {
    expect(fn).toThrowError(expect.objectContaining({ message }));
}

describe('assertPriceListRules()', () => {
    it('accepts a Store list with targets, validity, Markets, priority and a percentage', () => {
        expect(() =>
            assertPriceListRules(
                storeList({
                    targets: [
                        { type: 'customerGroup', targetId: '1' },
                        { type: 'customer', targetId: '2' },
                    ],
                    validFrom: new Date('2026-01-01'),
                    validUntil: new Date('2026-02-01'),
                    marketCount: 2,
                    priority: 5,
                    percentageAdjustment: 20,
                    enabled: false,
                }),
            ),
        ).not.toThrow();
    });

    it('accepts a base list and a global list', () => {
        expect(() => assertPriceListRules(baseList())).not.toThrow();
        expect(() => assertPriceListRules(globalList({ priority: 10, marketCount: 1 }))).not.toThrow();
    });

    describe('targets', () => {
        it('needs at least one', () => {
            expectError(
                () => assertPriceListRules(storeList({ targets: [] })),
                'error.price-list-needs-a-target',
            );
        });

        it('rejects an unknown type', () => {
            expectError(
                () => assertPriceListRules(storeList({ targets: [{ type: 'planet', targetId: '1' }] })),
                'error.price-list-unknown-target-type',
            );
        });

        it('needs an id for every type but public, and none for public', () => {
            expectError(
                () => assertPriceListRules(storeList({ targets: [{ type: 'customerGroup', targetId: '' }] })),
                'error.price-list-target-id',
            );
            expectError(
                () => assertPriceListRules(storeList({ targets: [{ type: 'public', targetId: '3' }] })),
                'error.price-list-target-id',
            );
        });

        it('rejects a repeated target', () => {
            const target = { type: 'customer', targetId: '1' };
            expectError(
                () => assertPriceListRules(storeList({ targets: [target, { ...target }] })),
                'error.price-list-duplicate-target',
            );
        });

        it('keeps the public target alone', () => {
            expectError(
                () =>
                    assertPriceListRules(
                        storeList({ targets: [...publicTarget, { type: 'customer', targetId: '1' }] }),
                    ),
                'error.price-list-public-target-alone',
            );
        });
    });

    // A base list that expired or was disabled would leave every variant without a price.
    describe('a base list', () => {
        it('is public', () => {
            expectError(
                () => assertPriceListRules(baseList({ targets: [{ type: 'customerGroup', targetId: '1' }] })),
                'error.price-list-base-must-be-public',
            );
        });

        it('has no validity dates and is always enabled', () => {
            for (const overrides of [
                { validFrom: new Date() },
                { validUntil: new Date() },
                { enabled: false },
            ]) {
                expectError(
                    () => assertPriceListRules(baseList(overrides)),
                    'error.price-list-base-always-applies',
                );
            }
        });

        it('names no Markets', () => {
            expectError(
                () => assertPriceListRules(baseList({ marketCount: 1 })),
                'error.price-list-base-has-no-markets',
            );
        });

        it('has priority 0', () => {
            expectError(
                () => assertPriceListRules(baseList({ priority: 1 })),
                'error.price-list-base-priority',
            );
        });

        it('has no percentage adjustment', () => {
            expectError(
                () => assertPriceListRules(baseList({ percentageAdjustment: 10 })),
                'error.price-list-base-has-no-percentage',
            );
        });

        it('sets pricesIncludeTax', () => {
            expectError(
                () => assertPriceListRules(baseList({ pricesIncludeTax: null })),
                'error.price-list-must-set-prices-include-tax',
            );
        });
    });

    describe('a global list', () => {
        it('is public', () => {
            expectError(
                () => assertPriceListRules(globalList({ targets: [{ type: 'customer', targetId: '1' }] })),
                'error.price-list-global-must-be-public',
            );
        });

        it('has no percentage adjustment', () => {
            expectError(
                () => assertPriceListRules(globalList({ percentageAdjustment: 5 })),
                'error.price-list-global-has-no-percentage',
            );
        });

        it('sets pricesIncludeTax', () => {
            expectError(
                () => assertPriceListRules(globalList({ pricesIncludeTax: null })),
                'error.price-list-must-set-prices-include-tax',
            );
        });
    });

    describe('a global default list', () => {
        const globalDefaultList = (overrides: Partial<PriceListRuleInput> = {}): PriceListRuleInput =>
            globalList({ isGlobalDefault: true, ...overrides });

        it('accepts an enabled global default list with no validity dates or Markets', () => {
            expect(() => assertPriceListRules(globalDefaultList())).not.toThrow();
        });

        it('has no validity dates and is always enabled', () => {
            for (const overrides of [
                { validFrom: new Date() },
                { validUntil: new Date() },
                { enabled: false },
            ]) {
                expectError(
                    () => assertPriceListRules(globalDefaultList(overrides)),
                    'error.price-list-global-default-always-applies',
                );
            }
        });

        it('names no Markets', () => {
            expectError(
                () => assertPriceListRules(globalDefaultList({ marketCount: 1 })),
                'error.price-list-global-default-has-no-markets',
            );
        });
    });

    it('needs a validity which ends after it starts', () => {
        const at = new Date('2026-01-01');
        expectError(
            () => assertPriceListRules(storeList({ validFrom: at, validUntil: at })),
            'error.price-list-validity-ends-before-start',
        );
    });

    it('limits the percentage adjustment to -1000..100', () => {
        expect(() => assertPriceListRules(storeList({ percentageAdjustment: 100 }))).not.toThrow();
        expect(() => assertPriceListRules(storeList({ percentageAdjustment: -1000 }))).not.toThrow();
        for (const percentageAdjustment of [100.5, -1000.5]) {
            expectError(
                () => assertPriceListRules(storeList({ percentageAdjustment })),
                'error.price-list-percentage-adjustment-out-of-range',
            );
        }
    });
});

describe('assertPriceListEntryRules()', () => {
    const fixed = (overrides: Partial<PriceListEntryRuleInput> = {}): PriceListEntryRuleInput => ({
        productVariantId: 1,
        type: PriceListEntryType.FIXED_PRICE,
        price: 1000,
        minQuantity: 1,
        ...overrides,
    });
    const discount = (overrides: Partial<PriceListEntryRuleInput> = {}): PriceListEntryRuleInput => ({
        productVariantId: 1,
        type: PriceListEntryType.PERCENTAGE_DISCOUNT,
        percentage: 20,
        minQuantity: 1,
        ...overrides,
    });
    const store = { isGlobal: false, isBase: false };

    it('accepts fixed prices and discounts, also tiers of one variant', () => {
        expect(() =>
            assertPriceListEntryRules(store, [
                fixed(),
                fixed({ minQuantity: 10, price: 0 }),
                discount({ productVariantId: 2, percentage: 100 }),
                discount({ productVariantId: 2, minQuantity: 5, percentage: 0.5 }),
            ]),
        ).not.toThrow();
    });

    it('needs a positive integer minQuantity', () => {
        for (const minQuantity of [0, -1, 1.5]) {
            expectError(
                () => assertPriceListEntryRules(store, [fixed({ minQuantity })]),
                'error.price-list-entry-min-quantity',
            );
        }
    });

    it('needs a non-negative integer price and no percentage on a FIXED_PRICE entry', () => {
        for (const overrides of [{ price: null }, { price: -1 }, { price: 9.5 }, { percentage: 10 }]) {
            expectError(
                () => assertPriceListEntryRules(store, [fixed(overrides)]),
                'error.price-list-entry-fixed-price',
            );
        }
    });

    it('needs a percentage in (0, 100] and no price on a PERCENTAGE_DISCOUNT entry', () => {
        for (const overrides of [
            { percentage: null },
            { percentage: 0 },
            { percentage: 101 },
            { price: 100 },
        ]) {
            expectError(
                () => assertPriceListEntryRules(store, [discount(overrides)]),
                'error.price-list-entry-percentage',
            );
        }
    });

    // The base price is what a percentage applies to, so a percentage there would be relative to itself.
    it('allows no PERCENTAGE_DISCOUNT entry in a base list or a global list', () => {
        for (const list of [
            { isGlobal: false, isBase: true },
            { isGlobal: true, isBase: false },
        ]) {
            expect(() => assertPriceListEntryRules(list, [fixed()])).not.toThrow();
            expectError(
                () => assertPriceListEntryRules(list, [discount()]),
                'error.price-list-entry-no-percentage-in-base',
            );
        }
    });

    it('rejects two entries for the same variant and minQuantity', () => {
        expectError(
            () => assertPriceListEntryRules(store, [fixed(), discount()]),
            'error.price-list-entry-duplicate',
        );
    });
});
