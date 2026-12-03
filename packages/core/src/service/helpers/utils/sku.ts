import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { Owned } from '../../../common/types/common-types';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';

/**
 * True if a non-deleted ProductVariant of a Product with the same owner uses the SKU. An empty SKU
 * is never taken.
 *
 * @internal
 */
export async function isSkuTaken(
    connection: TransactionalConnection,
    ctx: RequestContext,
    owner: Pick<Owned, 'ownerStoreId' | 'ownerSellerId'>,
    sku: string,
    excludeVariantId?: ID,
): Promise<boolean> {
    if (!sku) {
        return false;
    }
    const qb = connection
        .getRepository(ctx, ProductVariant)
        .createQueryBuilder('variant')
        .innerJoin('variant.product', 'product')
        .where('variant.sku = :sku', { sku })
        .andWhere('variant.deletedAt IS NULL')
        .andWhere('product.deletedAt IS NULL');
    for (const column of ['ownerStoreId', 'ownerSellerId'] as const) {
        if (owner[column] == null) {
            qb.andWhere(`product.${column} IS NULL`);
        } else {
            qb.andWhere(`product.${column} = :${column}`, { [column]: owner[column] });
        }
    }
    if (excludeVariantId != null) {
        qb.andWhere('variant.id != :excludeVariantId', { excludeVariantId });
    }
    return (await qb.getCount()) > 0;
}
