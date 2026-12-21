import { CurrencyCode, Permission } from '@vendure/common/lib/generated-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EntityNotFoundError, ForbiddenError, UserInputError } from '../../../common/error/errors';

import { findMissingPrices, MISSING_PRICES_MAX_TAKE } from './missing-prices';
import { unpricedVariants } from './variant-queries';

// The query itself is the one the finding counts. The e2e tests cover its SQL.
vi.mock('./variant-queries', () => ({ unpricedVariants: vi.fn() }));

const market = { id: 5, storeId: 2, code: 'switzerland', currencyCode: CurrencyCode.CHF };

/** A query builder that records the page it was asked for. */
function page(total: number, ids: number[]) {
    const calls: Record<string, unknown[]> = {};
    const builder: any = new Proxy(
        {},
        {
            get: (_target, prop: string) => {
                if (prop === 'getCount') return () => Promise.resolve(total);
                if (prop === 'getRawMany') return () => Promise.resolve(ids.map(id => ({ id })));
                return (...args: unknown[]) => {
                    calls[prop] = args;
                    return builder;
                };
            },
        },
    );
    vi.mocked(unpricedVariants).mockReturnValue(builder);
    return calls;
}

function deps(permissions: Permission[] = [Permission.ReadSettings, Permission.ReadCatalog]) {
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
            // In another order than asked, as the database returns them
            findByIds: vi.fn((_ctx, ids: number[]) =>
                Promise.resolve([...ids].reverse().map(id => ({ id, name: `Variant ${id}` }))),
            ),
        },
    } as any;
}

const globalCtx = { isGlobal: true, isSellerContext: false } as any;

describe('findMissingPrices', () => {
    beforeEach(() => {
        vi.mocked(unpricedVariants).mockReset();
    });

    it('returns a page of the variants the finding counts, in the order of the query', async () => {
        const calls = page(30, [11, 12, 13]);
        const result = await findMissingPrices(globalCtx, deps(), {
            marketId: 5,
            skip: 25,
            take: 25,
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
        expect(calls.orderBy).toEqual(['variant.productId', 'ASC']);
        expect(calls.addOrderBy).toEqual(['variant.id', 'ASC']);
        expect(calls.offset).toEqual([25]);
        expect(calls.limit).toEqual([25]);
    });

    it('takes 25 variants by default and refuses more than 100', async () => {
        const calls = page(0, []);
        await findMissingPrices(globalCtx, deps(), { marketId: 5 });
        expect(calls.limit).toEqual([25]);
        expect(calls.offset).toEqual([0]);
        await expect(
            findMissingPrices(globalCtx, deps(), {
                marketId: 5,
                take: MISSING_PRICES_MAX_TAKE + 1,
            }),
        ).rejects.toBeInstanceOf(UserInputError);
    });

    it('accepts a Store administrator who reads the Market only through the Store', async () => {
        page(1, [11]);
        const storeCtx = { isGlobal: false, isSellerContext: false, store: { id: 2 } } as any;
        const d = deps([Permission.ReadSettings, Permission.ReadProduct]);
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
