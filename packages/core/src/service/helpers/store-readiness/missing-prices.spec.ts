import { CurrencyCode, Permission, SortOrder } from '@vendure/common/lib/generated-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EntityNotFoundError, ForbiddenError, UserInputError } from '../../../common/error/errors';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';

import { findMissingPrices, MISSING_PRICES_MAX_TAKE } from './missing-prices';
import { unpricedVariants } from './variant-queries';

// The query itself is the one the finding counts. The e2e tests cover its SQL.
vi.mock('./variant-queries', () => ({ unpricedVariants: vi.fn() }));

const market = { id: 5, storeId: 2, code: 'switzerland', currencyCode: CurrencyCode.CHF };

/** The list query of variants, which records the options it was built with and its conditions. */
function page(total: number, ids: number[]) {
    const calls: { build?: unknown[]; andWhere?: unknown[]; parameters?: unknown } = {};
    const qb = {
        alias: 'productvariant',
        andWhere: (...args: unknown[]) => {
            calls.andWhere = args;
            return qb;
        },
        setParameters: (parameters: unknown) => {
            calls.parameters = parameters;
            return qb;
        },
        getCount: () => Promise.resolve(total),
        getManyAndCount: () => Promise.resolve([ids.map(id => ({ id })), total]),
    };
    const listQueryBuilder = {
        build: vi.fn((...args: unknown[]) => {
            calls.build = args;
            return qb;
        }),
    };
    const unpriced = {
        select: () => unpriced,
        getQuery: () => 'SELECT unpriced',
        getParameters: () => ({ marketId: market.id }),
    };
    vi.mocked(unpricedVariants).mockReturnValue(unpriced as any);
    return { calls, listQueryBuilder };
}

function deps(
    permissions: Permission[] = [Permission.ReadSettings, Permission.ReadCatalog],
    listQueryBuilder?: unknown,
) {
    const holds = (wanted: Permission[]) => wanted.some(p => permissions.includes(p));
    return {
        connection: {
            getRepository: () => ({
                findOne: ({ where }: { where: { id: number } }) =>
                    Promise.resolve(where.id === market.id ? market : null),
            }),
        },
        roleService: {
            userHasPermissionOn: vi.fn((_ctx, _target, permission: Permission) =>
                Promise.resolve(holds([permission])),
            ),
            userHasAnyPermissionsOn: vi.fn((_ctx, _target, wanted: Permission[]) =>
                Promise.resolve(holds(wanted)),
            ),
        },
        productVariantService: {
            getListFilterMapping: vi.fn(() => ({ relations: [], customPropertyMap: {} })),
            // In another order than asked, as the database returns them
            findByIds: vi.fn((_ctx, ids: number[]) =>
                Promise.resolve([...ids].reverse().map(id => ({ id, name: `Variant ${id}` }))),
            ),
        },
        listQueryBuilder,
    } as any;
}

const globalCtx = { isGlobal: true, isSellerContext: false } as any;

describe('findMissingPrices', () => {
    beforeEach(() => {
        vi.mocked(unpricedVariants).mockReset();
    });

    it('returns a page of the variants the finding counts, in the order of the query', async () => {
        const { calls, listQueryBuilder } = page(30, [11, 12, 13]);
        const result = await findMissingPrices(globalCtx, deps(undefined, listQueryBuilder), {
            marketId: 5,
            options: { skip: 25, take: 25 },
        });
        expect(result).toMatchObject({
            totalItems: 30,
            storeId: 2,
            marketId: 5,
            marketCode: 'switzerland',
            currencyCode: CurrencyCode.CHF,
        });
        expect(result.items.map(item => item.id)).toEqual([11, 12, 13]);
        // The Market names the Store and decides the currency
        expect(vi.mocked(unpricedVariants)).toHaveBeenCalledWith(globalCtx, expect.anything(), {
            storeId: 2,
            marketId: 5,
            currencyCode: CurrencyCode.CHF,
        });
        expect(calls.build).toEqual([
            ProductVariant,
            { skip: 25, take: 25 },
            {
                ctx: globalCtx,
                relations: [],
                customPropertyMap: {},
                orderBy: { productId: 'ASC', id: 'ASC' },
            },
        ]);
        expect(calls.andWhere).toEqual(['productvariant.id IN (SELECT unpriced)']);
        expect(calls.parameters).toEqual({ marketId: 5 });
    });

    it('sorts as the options say, then by ID', async () => {
        const { calls, listQueryBuilder } = page(30, [13, 12, 11]);
        const sort = { name: SortOrder.DESC };
        const result = await findMissingPrices(globalCtx, deps(undefined, listQueryBuilder), {
            marketId: 5,
            options: { sort },
        });
        expect(result.items.map(item => item.id)).toEqual([13, 12, 11]);
        expect(calls.build).toEqual([
            ProductVariant,
            { sort, take: 25 },
            { ctx: globalCtx, relations: [], customPropertyMap: {}, orderBy: { id: 'ASC' } },
        ]);
    });

    it('takes 25 variants by default and refuses more than 100', async () => {
        const { calls, listQueryBuilder } = page(0, []);
        await findMissingPrices(globalCtx, deps(undefined, listQueryBuilder), { marketId: 5 });
        expect(calls.build?.[1]).toEqual({ take: 25 });
        await expect(
            findMissingPrices(globalCtx, deps(undefined, listQueryBuilder), {
                marketId: 5,
                options: { take: MISSING_PRICES_MAX_TAKE + 1 },
            }),
        ).rejects.toBeInstanceOf(UserInputError);
    });

    it('only counts for a take of 0', async () => {
        const { listQueryBuilder } = page(30, [11]);
        const result = await findMissingPrices(globalCtx, deps(undefined, listQueryBuilder), {
            marketId: 5,
            options: { take: 0 },
        });
        expect(result).toMatchObject({ items: [], totalItems: 30 });
    });

    it('accepts a Store administrator who reads the Market only through the Store', async () => {
        const { listQueryBuilder } = page(1, [11]);
        const storeCtx = { isGlobal: false, isSellerContext: false, store: { id: 2 } } as any;
        const d = deps([Permission.ReadSettings, Permission.ReadProduct], listQueryBuilder);
        const result = await findMissingPrices(storeCtx, d, { marketId: 5 });
        expect(result.items.map(item => item.id)).toEqual([11]);
        expect(d.roleService.userHasPermissionOn).toHaveBeenCalledWith(
            storeCtx,
            { storeId: 2 },
            Permission.ReadSettings,
        );
    });

    it('refuses a caller without ReadSettings or without catalog access on the Store', async () => {
        page(1, [11]);
        await expect(
            findMissingPrices(globalCtx, deps([Permission.ReadCatalog]), { marketId: 5 }),
        ).rejects.toBeInstanceOf(ForbiddenError);
        await expect(
            findMissingPrices(globalCtx, deps([Permission.ReadSettings]), { marketId: 5 }),
        ).rejects.toBeInstanceOf(ForbiddenError);
        expect(vi.mocked(unpricedVariants)).not.toHaveBeenCalled();
    });

    it("refuses the context of another Store, and a Seller's context", async () => {
        page(1, [11]);
        const otherStoreCtx = { isGlobal: false, isSellerContext: false, store: { id: 1 } } as any;
        await expect(findMissingPrices(otherStoreCtx, deps(), { marketId: 5 })).rejects.toBeInstanceOf(
            ForbiddenError,
        );
        const sellerCtx = { isGlobal: true, isSellerContext: true } as any;
        await expect(findMissingPrices(sellerCtx, deps(), { marketId: 5 })).rejects.toBeInstanceOf(
            ForbiddenError,
        );
    });

    it('refuses an unknown Market', async () => {
        page(1, [11]);
        await expect(findMissingPrices(globalCtx, deps(), { marketId: 6 })).rejects.toBeInstanceOf(
            EntityNotFoundError,
        );
        expect(vi.mocked(unpricedVariants)).not.toHaveBeenCalled();
    });
});
