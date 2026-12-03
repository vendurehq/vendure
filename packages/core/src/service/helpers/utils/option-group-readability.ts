import { RequestContext } from '../../../api/common/request-context';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { Product } from '../../../entity/product/product.entity';

import { isReadableOwned } from './owner-scope';

/**
 * @description
 * True if the option group can be read in the context. A group is readable where its owner is
 * readable, and also wherever a Product which uses it is readable: a Store which lists another
 * Store's Product reads that Product's option groups. Edits still follow the group's owner.
 *
 * @internal
 */
export async function isOptionGroupReadable(
    ctx: RequestContext,
    connection: TransactionalConnection,
    group: ProductOptionGroup,
): Promise<boolean> {
    if (isReadableOwned(ctx, group)) {
        return true;
    }
    const storeId = ctx.store?.id;
    if (storeId == null) {
        return false;
    }
    // TODO(v4-channels P1-2): the Products of the Store come from its ProductStore rows and its globalCatalog setting.
    const productCount = await connection
        .getRepository(ctx, Product)
        .createQueryBuilder('product')
        .innerJoin('product.optionGroups', 'optionGroup', 'optionGroup.id = :optionGroupId', {
            optionGroupId: group.id,
        })
        .innerJoin('product.channels', 'channel', 'channel.id = :channelId', { channelId: storeId })
        .where('product.deletedAt IS NULL')
        .getCount();
    return productCount > 0;
}
