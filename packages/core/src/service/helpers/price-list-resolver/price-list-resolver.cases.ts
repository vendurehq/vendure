/**
 * Test support only, not exported from the package: one small world of price lists and the
 * prices it must resolve to, shared by the resolver's unit spec (against the reference resolver)
 * and its e2e spec (against the SQL on a real database).
 *
 * The Store `store` has the Markets `de` and `at`, both in EUR. The Store `other` has the Market
 * `other`. Variants `S*` are owned by `store`, `G*` are global. `g1` is a customer group and `c1`
 * a customer.
 */
import { ReferenceData, ReferenceList } from './price-list-resolver.reference';

export const RESOLUTION_NOW = new Date('2027-06-01T00:00:00.000Z');
export const RESOLUTION_PAST = new Date('2025-06-01T00:00:00.000Z');
const SALE_FROM = new Date('2026-01-01T00:00:00.000Z');
const FAR_FUTURE = new Date('2100-01-01T00:00:00.000Z');

export type WorldOwner = 'global' | 'store' | 'other';
export type WorldMarket = 'de' | 'at' | 'other';
export type WorldVariant = 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'G1' | 'G2' | 'G3' | 'G4' | 'G5';

export const WORLD_VARIANTS: Record<WorldVariant, 'store' | 'global'> = {
    S1: 'store',
    S2: 'store',
    S3: 'store',
    S4: 'store',
    S5: 'store',
    S6: 'store',
    G1: 'global',
    G2: 'global',
    G3: 'global',
    G4: 'global',
    G5: 'global',
};

/** [variant, amount, minQuantity]; the amount is a price, or a percentage for `%` entries. */
export type WorldEntry = [WorldVariant, number, number?] | [WorldVariant, '%', number, number?];

export interface WorldList {
    code: string;
    owner: WorldOwner;
    currencyCode?: 'EUR' | 'USD';
    priority?: number;
    isBase?: boolean;
    enabled?: boolean;
    validFrom?: Date;
    validUntil?: Date;
    percentageAdjustment?: number;
    pricesIncludeTax?: boolean | null;
    markets?: WorldMarket[];
    targets?: Array<{ type: 'customerGroup' | 'customer'; targetId: 'g1' | 'c1' }>;
    entries?: WorldEntry[];
}

/** In creation order, which decides ties. `s-base` is the Store's base list. */
export const WORLD_LISTS: WorldList[] = [
    {
        code: 's-base',
        owner: 'store',
        isBase: true,
        pricesIncludeTax: false,
        entries: [
            ['S1', 500],
            ['S1', 450, 10],
            ['S2', 600],
            ['G2', 1900],
            ['S4', 700, 10],
            ['S5', 1010],
            ['S6', 999],
        ],
    },
    {
        code: 'g-base',
        owner: 'global',
        pricesIncludeTax: true,
        entries: [
            ['G1', 1000],
            ['G2', 2000],
            ['G3', 3000],
            ['G3', 2500, 10],
            ['G5', 5000],
        ],
    },
    {
        code: 'g-sale',
        owner: 'global',
        priority: 10,
        validFrom: SALE_FROM,
        validUntil: FAR_FUTURE,
        pricesIncludeTax: true,
        entries: [['G1', 800]],
    },
    {
        code: 'g-expired',
        owner: 'global',
        priority: 20,
        validUntil: SALE_FROM,
        pricesIncludeTax: true,
        entries: [['G2', 100]],
    },
    { code: 'g-at', owner: 'global', markets: ['at'], pricesIncludeTax: true, entries: [['G3', 2900]] },
    {
        code: 's-sale',
        owner: 'store',
        entries: [
            ['S1', 480],
            ['S2', '%', 10],
            ['S6', '%', 12.5],
        ],
    },
    { code: 's-pct', owner: 'store', markets: ['at'], percentageAdjustment: 5 },
    { code: 's-at', owner: 'store', priority: 1, markets: ['at'], entries: [['G1', 1200]] },
    {
        code: 's-fallback',
        owner: 'store',
        priority: -1,
        entries: [
            ['S3', 999],
            ['S1', 1],
        ],
    },
    {
        code: 's-group',
        owner: 'store',
        priority: 2,
        percentageAdjustment: 20,
        targets: [{ type: 'customerGroup', targetId: 'g1' }],
    },
    {
        code: 's-customer',
        owner: 'store',
        priority: 5,
        targets: [{ type: 'customer', targetId: 'c1' }],
        entries: [['S1', 300]],
    },
    { code: 's-disabled', owner: 'store', priority: 50, enabled: false, entries: [['S1', 1]] },
    { code: 's-future', owner: 'store', priority: 50, validFrom: FAR_FUTURE, entries: [['S1', 2]] },
    { code: 'o-sale', owner: 'other', priority: 50, entries: [['G1', 3]] },
    { code: 's-usd', owner: 'store', currencyCode: 'USD', priority: 50, entries: [['S1', 5]] },
    { code: 's-tie', owner: 'store', entries: [['S2', 540]] },
    { code: 's-tier', owner: 'store', entries: [['S1', 400, 10]] },
];

export interface ResolutionCase {
    name: string;
    market: WorldMarket;
    variant: WorldVariant;
    quantity?: number;
    targets?: Array<'g1' | 'c1'>;
    currencyCode?: 'EUR' | 'USD';
    now?: Date;
    /** `undefined`: no price. Otherwise the price and the code of the list it comes from. */
    expected: { price: number; list: string; pricesIncludeTax?: boolean | null } | undefined;
}

export const RESOLUTION_CASES: ResolutionCase[] = [
    // Store variants, catalog prices in DE.
    {
        name: 'equal priority: the lowest price wins over the base',
        market: 'de',
        variant: 'S1',
        expected: { price: 480, list: 's-sale', pricesIncludeTax: null },
    },
    {
        name: 'equal priority and price: the list created first',
        market: 'de',
        variant: 'S2',
        expected: { price: 540, list: 's-sale', pricesIncludeTax: false },
    },
    {
        name: 'a negative priority list is a fallback where there is no base',
        market: 'de',
        variant: 'S3',
        expected: { price: 999, list: 's-fallback' },
    },
    {
        name: 'a base entry only at a higher tier is no price',
        market: 'de',
        variant: 'S4',
        expected: undefined,
    },
    {
        name: 'the base entry at the tier',
        market: 'de',
        variant: 'S4',
        quantity: 10,
        expected: { price: 700, list: 's-base', pricesIncludeTax: false },
    },
    {
        name: 'a percentage entry rounds half up',
        market: 'de',
        variant: 'S6',
        expected: { price: 874, list: 's-sale' },
    },
    { name: 'the base price', market: 'de', variant: 'S5', expected: { price: 1010, list: 's-base' } },
    // Store variants in AT, where the Store's 5% list applies.
    {
        name: 'a percentage adjustment competes at priority 0, on the base price and its tax basis',
        market: 'at',
        variant: 'S1',
        expected: { price: 475, list: 's-pct', pricesIncludeTax: false },
    },
    {
        name: 'a percentage adjustment rounds half up',
        market: 'at',
        variant: 'S5',
        expected: { price: 960, list: 's-pct' },
    },
    {
        name: 'a percentage needs a base',
        market: 'at',
        variant: 'S3',
        expected: { price: 999, list: 's-fallback' },
    },
    // Global variants.
    {
        name: 'an active global sale is the global price',
        market: 'de',
        variant: 'G1',
        expected: { price: 800, list: 'g-sale', pricesIncludeTax: true },
    },
    {
        name: 'before the sale, the global base',
        market: 'de',
        variant: 'G1',
        now: RESOLUTION_PAST,
        expected: { price: 1000, list: 'g-base' },
    },
    {
        name: 'an AT-only Store list above priority 0 beats the global sale',
        market: 'at',
        variant: 'G1',
        expected: { price: 1200, list: 's-at' },
    },
    {
        name: 'a Store base entry replaces the global price',
        market: 'de',
        variant: 'G2',
        expected: { price: 1900, list: 's-base', pricesIncludeTax: false },
    },
    {
        name: 'a Store base entry replaces the global price, also a global sale above it',
        market: 'de',
        variant: 'G2',
        now: RESOLUTION_PAST,
        expected: { price: 1900, list: 's-base' },
    },
    {
        name: 'a Store percentage applies to a Store base entry of a global variant',
        market: 'at',
        variant: 'G2',
        expected: { price: 1805, list: 's-pct' },
    },
    {
        name: 'a global list that names another Market does not apply',
        market: 'de',
        variant: 'G3',
        expected: { price: 3000, list: 'g-base' },
    },
    {
        name: 'a Store percentage applies on the global price, from a Market-only global list',
        market: 'at',
        variant: 'G3',
        expected: { price: 2755, list: 's-pct' },
    },
    {
        name: 'a Store percentage applies on the global price, and keeps its tax basis',
        market: 'at',
        variant: 'G5',
        expected: { price: 4750, list: 's-pct', pricesIncludeTax: true },
    },
    { name: 'no price anywhere', market: 'de', variant: 'G4', expected: undefined },
    {
        name: "another Store's list prices its own offer",
        market: 'other',
        variant: 'G1',
        expected: { price: 3, list: 'o-sale' },
    },
    {
        name: "another Store's offer has no Store variant price",
        market: 'other',
        variant: 'S1',
        expected: undefined,
    },
    {
        name: 'the currency decides the lists',
        market: 'de',
        variant: 'S1',
        currencyCode: 'USD',
        expected: { price: 5, list: 's-usd' },
    },
    // Buyer prices and tiers.
    {
        name: 'a tier entry of a priority-0 list',
        market: 'de',
        variant: 'S1',
        quantity: 10,
        expected: { price: 400, list: 's-tier' },
    },
    {
        name: "a group's percentage applies to the base at the line's quantity",
        market: 'de',
        variant: 'S1',
        quantity: 10,
        targets: ['g1'],
        expected: { price: 360, list: 's-group' },
    },
    {
        name: "a group's percentage at quantity 1",
        market: 'de',
        variant: 'S1',
        targets: ['g1'],
        expected: { price: 400, list: 's-group' },
    },
    {
        name: 'the highest priority wins, the customer above the group',
        market: 'de',
        variant: 'S1',
        quantity: 10,
        targets: ['g1', 'c1'],
        expected: { price: 300, list: 's-customer' },
    },
    {
        name: 'a global tier',
        market: 'de',
        variant: 'G3',
        quantity: 10,
        expected: { price: 2500, list: 'g-base' },
    },
    {
        name: "a group's percentage on a global tier",
        market: 'de',
        variant: 'G3',
        quantity: 10,
        targets: ['g1'],
        expected: { price: 2000, list: 's-group' },
    },
    {
        name: "a group's percentage needs a base",
        market: 'de',
        variant: 'G4',
        targets: ['g1'],
        expected: undefined,
    },
    {
        name: 'a fallback where the group has no base',
        market: 'de',
        variant: 'S3',
        targets: ['g1'],
        expected: { price: 999, list: 's-fallback' },
    },
];

/**
 * The world as reference data, with ids equal to the codes, list i created at second i, and the
 * Markets and Stores named as in the world.
 */
export function worldAsReferenceData(): ReferenceData {
    const lists: ReferenceList[] = WORLD_LISTS.map((list, i) => ({
        id: list.code,
        code: list.code,
        ownerStoreId: list.owner === 'global' ? null : list.owner,
        ownerSellerId: null,
        currencyCode: list.currencyCode ?? 'EUR',
        priority: list.priority ?? 0,
        validFrom: list.validFrom ?? null,
        validUntil: list.validUntil ?? null,
        enabled: list.enabled ?? true,
        isBase: list.isBase ?? false,
        percentageAdjustment: list.percentageAdjustment ?? null,
        pricesIncludeTax: list.pricesIncludeTax ?? null,
        createdAt: new Date(Date.UTC(2025, 0, 1, 0, 0, i)),
        marketIds: list.markets ?? [],
        targets: list.targets ?? [{ type: 'public', targetId: '' }],
    }));
    const entries = WORLD_LISTS.flatMap(list =>
        (list.entries ?? []).map(entry => {
            const isPercentage = entry[1] === '%';
            return {
                priceListId: list.code,
                productVariantId: entry[0],
                type: isPercentage ? ('PERCENTAGE_DISCOUNT' as const) : ('FIXED_PRICE' as const),
                price: isPercentage ? null : entry[1],
                percentage: isPercentage ? entry[2] : null,
                minQuantity: (isPercentage ? entry[3] : entry[2]) ?? 1,
            };
        }),
    );
    const globalVariants = new Map(
        Object.entries(WORLD_VARIANTS).map(([variant, owner]) => [variant, owner === 'global']),
    );
    return { lists, entries, globalVariants };
}

/** The Store of each Market in the world. */
export const WORLD_MARKET_STORE: Record<WorldMarket, 'store' | 'other'> = {
    de: 'store',
    at: 'store',
    other: 'other',
};
