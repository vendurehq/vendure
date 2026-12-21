import { CurrencyCode, Permission } from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError, ForbiddenError, UserInputError } from '../../../common/error/errors';
import { Translated } from '../../../common/types/locale-types';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { EntityOwner } from '../../../connection/types';
import { Market } from '../../../entity/market/market.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import type { ProductVariantService } from '../../services/product-variant.service';
import type { RoleService } from '../../services/role.service';
import { canAccessStore } from '../utils/store-of-input';

import { unpricedVariants } from './prices.check';

/** How many variants a page of missing prices has when the caller does not say. */
export const MISSING_PRICES_DEFAULT_TAKE = 25;
/** The most variants one page of missing prices may have. */
export const MISSING_PRICES_MAX_TAKE = 100;

export interface MissingPricesInput {
    marketId: ID;
    skip?: number | null;
    take?: number | null;
}

/** A page of the variants without a catalog price in a Market, and the Market. */
export interface MissingPricesPage extends PaginatedList<Translated<ProductVariant>> {
    storeId: ID;
    marketId: ID;
    marketCode: string;
    currencyCode: CurrencyCode;
}

export interface MissingPricesDeps {
    connection: TransactionalConnection;
    roleService: RoleService;
    productVariantService: ProductVariantService;
}

/**
 * @description
 * A page of the variants which the Store lists without a catalog price in the Market: the ones the
 * `store.market.missing-prices` finding counts, from the same query. Ordered by Product, then by
 * ID, so that the variants of a Product stay together and a page does not shift between requests.
 *
 * The Market names the Store. Every page checks the access again: the context must be global or
 * in that Store, and the user needs `ReadSettings` and `ReadCatalog` or `ReadProduct` on it. A
 * Market is read through its Store, so no `ReadMarket` is needed.
 *
 * @internal
 */
export async function findMissingPrices(
    ctx: RequestContext,
    { connection, roleService, productVariantService }: MissingPricesDeps,
    { marketId, skip, take }: MissingPricesInput,
): Promise<MissingPricesPage> {
    const pageSkip = Math.max(skip ?? 0, 0);
    const pageTake = Math.max(take ?? MISSING_PRICES_DEFAULT_TAKE, 0);
    if (pageTake > MISSING_PRICES_MAX_TAKE) {
        throw new UserInputError('error.list-query-limit-exceeded', { limit: MISSING_PRICES_MAX_TAKE });
    }
    // A Seller's context reads the Seller's own rows, not the Store's offer
    if (ctx.isSellerContext) {
        throw new ForbiddenError();
    }
    const market = await connection.getRepository(ctx, Market).findOne({ where: { id: marketId } });
    if (!market) {
        throw new EntityNotFoundError('Market', marketId);
    }
    const target: EntityOwner = { kind: 'store', storeId: market.storeId };
    const allowed =
        // A Store's context reads its own Store only
        canAccessStore(ctx, market.storeId) &&
        (await roleService.userHasPermissionsFresh(ctx, [Permission.ReadSettings], target)) &&
        (await roleService.userHasPermissionsFresh(
            ctx,
            [Permission.ReadCatalog, Permission.ReadProduct],
            target,
        ));
    if (!allowed) {
        throw new ForbiddenError();
    }
    const scope = { storeId: market.storeId, marketId: market.id, currencyCode: market.currencyCode };
    const [totalItems, rows] = await Promise.all([
        unpricedVariants(ctx, connection, scope).getCount(),
        pageTake === 0
            ? Promise.resolve([])
            : unpricedVariants(ctx, connection, scope)
                  .select('variant.id', 'id')
                  .orderBy('variant.productId', 'ASC')
                  .addOrderBy('variant.id', 'ASC')
                  .offset(pageSkip)
                  .limit(pageTake)
                  .getRawMany<{ id: ID }>(),
    ]);
    const ids = rows.map(row => row.id);
    const variants = ids.length ? await productVariantService.findByIds(ctx, ids) : [];
    // `findByIds()` keeps no order
    const items = ids
        .map(id => variants.find(variant => idsAreEqual(variant.id, id)))
        .filter((variant): variant is Translated<ProductVariant> => variant != null);
    return {
        items,
        totalItems,
        storeId: market.storeId,
        marketId: market.id,
        marketCode: market.code,
        currencyCode: market.currencyCode,
    };
}
