import { describe, expect, it } from 'vitest';

import {
    chunkPairs,
    dialectOf,
    PRICE_LIST_RESOLUTION_CHUNK,
    PRICE_LIST_RESOLUTION_QUANTITIES,
} from './price-resolver';
import {
    buildMultiSellerCatalogPriceListResolutionSql,
    buildPriceListResolutionSql,
    PriceResolverDialect,
} from './price-resolver-sql';
import {
    RESOLUTION_CASES,
    RESOLUTION_NOW,
    WORLD_MARKET_STORE,
    worldAsReferenceData,
} from './price-resolver.cases';
import { applyPercentage, resolveReferencePrice } from './price-resolver.reference';

describe('price-list resolution reference', () => {
    const data = worldAsReferenceData();

    it.each(RESOLUTION_CASES.map(c => [c.name, c] as const))('%s', (_name, c) => {
        const result = resolveReferencePrice(
            data,
            {
                storeId: WORLD_MARKET_STORE[c.market],
                marketId: c.market,
                currencyCode: c.currencyCode ?? 'EUR',
                now: c.now ?? RESOLUTION_NOW,
                targetKeys: (c.targets ?? []).map(target => ({
                    type: target === 'g1' ? 'customerGroup' : 'customer',
                    targetId: target,
                })),
            },
            c.variant,
            c.quantity ?? 1,
        );
        if (!c.expected) {
            expect(result).toBeUndefined();
            return;
        }
        expect(result).toMatchObject({ price: c.expected.price, priceListId: c.expected.list });
        if (c.expected.pricesIncludeTax !== undefined) {
            expect(result?.pricesIncludeTax).toBe(c.expected.pricesIncludeTax);
        }
    });

    it('rounds percentages half up on 4 decimals', () => {
        expect(applyPercentage(1010, 5)).toBe(960);
        expect(applyPercentage(999, 12.5)).toBe(874);
        expect(applyPercentage(1000, -10)).toBe(1100);
        expect(applyPercentage(1, 50)).toBe(1);
        expect(applyPercentage(3, 50)).toBe(2);
        expect(applyPercentage(10_000, 0.0001)).toBe(10_000);
        expect(applyPercentage(1000, 100)).toBe(0);
    });
});

describe('buildPriceListResolutionSql()', () => {
    const names = {
        table: (table: string) => `"${table}"`,
        column: (_table: string, column: string) => `"${column}"`,
    };
    const build = (dialect: PriceResolverDialect, quantities = [1], targetCount = 1) =>
        buildPriceListResolutionSql({ dialect, names, quantities, targetCount });

    it('materialises the CTEs on Postgres and SQLite, which MySQL has no hint for', () => {
        expect(build('postgres')).toContain('pl AS MATERIALIZED (');
        expect(build('sqlite')).toContain('pl AS MATERIALIZED (');
        expect(build('mysql')).not.toContain('MATERIALIZED');
    });

    it('divides integers with DIV on MySQL, and casts to its integer type', () => {
        expect(build('mysql')).toContain(') DIV 1000000');
        expect(build('mysql')).toContain('AS SIGNED)');
        expect(build('postgres')).toContain(') / 1000000');
        expect(build('postgres')).toContain('AS BIGINT)');
        expect(build('postgres')).not.toContain(' DIV ');
    });

    it('adds a variant parameter per quantity and a condition per target key', () => {
        const sql = build('postgres', [1, 10], 3);
        expect(sql).toContain('SELECT 1 AS qty');
        expect(sql).toContain('SELECT 10 AS qty');
        expect(sql).toContain('(:...variantIds0)');
        expect(sql).toContain('(:...variantIds1)');
        expect(sql).toContain(':targetType2');
        expect(sql).not.toContain(':targetType3');
    });

    it('rejects a quantity that is not a positive integer, so that one is never inlined', () => {
        for (const quantity of [0, 1.5, -1, Number.NaN]) {
            expect(() => build('sqlite', [quantity])).toThrow('Invalid quantity');
        }
    });

    it('needs a quantity and a target key', () => {
        expect(() => build('sqlite', [])).toThrow();
        expect(() => build('sqlite', [1], 0)).toThrow();
    });

    it.each(['postgres', 'mysql', 'sqlite'] as const)(
        'binds changing entry keys before ranking on %s',
        dialect => {
            const sql = buildPriceListResolutionSql({
                dialect,
                names,
                quantities: [1, 5],
                targetCount: 2,
                changes: [false, true],
                newMarketPriceCount: 1,
            });
            expect(sql).toContain(':editList0');
            expect(sql).toContain(':editMin0');
            expect(sql).not.toContain(':editPrice0');
            expect(sql).toContain('i.qty >= :editMin1');
            expect(sql).toContain(':editPercentage1');
            expect(sql).toContain(':marketPrice0');
            expect(sql).toContain('CASE WHEN list_id IS NULL THEN 1 ELSE 0 END');
            expect(build(dialect)).not.toContain(':edit');
            expect(build(dialect)).not.toContain(':marketPrice');
        },
    );
});

describe('buildMultiSellerCatalogPriceListResolutionSql()', () => {
    const names = {
        table: (table: string) => `"${table}"`,
        column: (_table: string, column: string) => `"${column}"`,
    };
    const build = (dialect: PriceResolverDialect, targetCount = 1) =>
        buildMultiSellerCatalogPriceListResolutionSql({ dialect, names, targetCount });

    it('partitions window functions by seller_id and respects dialect syntax', () => {
        const pg = build('postgres');
        expect(pg).toContain('PARTITION BY seller_id, qty, variant_id');
        expect(pg).toContain('pl AS MATERIALIZED (');
        expect(pg).toContain('AS BIGINT)');

        const mysql = build('mysql');
        expect(mysql).toContain('PARTITION BY seller_id, qty, variant_id');
        expect(mysql).not.toContain('MATERIALIZED');
        expect(mysql).toContain(') DIV 1000000');
        expect(mysql).toContain('AS SIGNED)');
    });

    it('caps PRICE_LIST_RESOLUTION_CHUNK at <= 500', () => {
        expect(PRICE_LIST_RESOLUTION_CHUNK).toBeLessThanOrEqual(500);
    });
});

describe('chunkPairs()', () => {
    const pairs = (quantities: number[], perQuantity = 1) =>
        quantities.flatMap(quantity =>
            Array.from({ length: perQuantity }, (_, i) => ({ productVariantId: i + 1, quantity })),
        );
    const distinctQuantities = (chunk: Array<{ quantity: number }>) =>
        new Set(chunk.map(p => p.quantity)).size;

    it(`splits at ${PRICE_LIST_RESOLUTION_QUANTITIES} distinct quantities, keeping a quantity together`, () => {
        const quantities = Array.from({ length: 45 }, (_, i) => i + 1);
        const chunks = chunkPairs(pairs(quantities, 3));

        expect(chunks.map(distinctQuantities)).toEqual([20, 20, 5]);
        expect(chunks.map(c => c.length)).toEqual([60, 60, 15]);
        expect(chunks.flat()).toHaveLength(135);
        for (const quantity of quantities) {
            expect(chunks.filter(c => c.some(p => p.quantity === quantity))).toHaveLength(1);
        }
    });

    it(`splits at ${PRICE_LIST_RESOLUTION_CHUNK} pairs`, () => {
        const chunks = chunkPairs(pairs([1, 2], PRICE_LIST_RESOLUTION_CHUNK));

        expect(chunks.map(c => c.length)).toEqual([PRICE_LIST_RESOLUTION_CHUNK, PRICE_LIST_RESOLUTION_CHUNK]);
        expect(chunks.map(distinctQuantities)).toEqual([1, 1]);
    });
});

describe('dialectOf()', () => {
    const dialect = (type: string) => dialectOf({ options: { type } } as any);

    it('maps each driver family to its SQL dialect', () => {
        expect(['postgres', 'aurora-postgres', 'cockroachdb'].map(dialect)).toEqual([
            'postgres',
            'postgres',
            'postgres',
        ]);
        expect(['mysql', 'mariadb', 'aurora-mysql'].map(dialect)).toEqual(['mysql', 'mysql', 'mysql']);
        expect(['sqlite', 'sqljs', 'better-sqlite3', 'capacitor', 'cordova', 'expo'].map(dialect)).toEqual(
            Array(6).fill('sqlite'),
        );
    });

    it('throws for a database the resolver has no SQL for', () => {
        expect(() => dialect('mssql')).toThrow('does not support the database type mssql');
    });
});
