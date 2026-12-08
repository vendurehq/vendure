import { OwnerInput, Permission } from '@vendure/common/lib/generated-types';
import { Type } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { Owned } from '../../../common/types/common-types';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import { OwnerAccessChecker, STORE_OR_SELLER_OWNED } from '../owner-access-checker/owner-access-checker';

import { hasSameOwner, OwnerColumnValues } from './owner-scope';

/**
 * Moves an entity which a Store or Seller owns to the owner given in an update input.
 * Returns the previous owner if it changed, and `undefined` otherwise.
 *
 * @internal
 */
export async function changeOwner<T extends Owned & VendureEntity>(
    ctx: RequestContext,
    deps: {
        connection: TransactionalConnection;
        ownerAccessChecker: OwnerAccessChecker;
    },
    entityType: Type<T>,
    entity: T,
    input: OwnerInput | null | undefined,
    permissions: Permission[],
): Promise<OwnerColumnValues | undefined> {
    if (!input) {
        return;
    }
    const previous = { ownerStoreId: entity.ownerStoreId, ownerSellerId: entity.ownerSellerId };
    const owner = await deps.ownerAccessChecker.resolveCreateOwner(
        ctx,
        input,
        permissions,
        STORE_OR_SELLER_OWNED,
    );
    if (hasSameOwner(previous, owner)) {
        return;
    }
    await deps.connection.getRepository(ctx, entityType).update(entity.id, owner as any);
    return previous;
}
