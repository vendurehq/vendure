import { ID, Type } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { getStoreValuesAssignment } from '../../../connection/scope/store-catalog-membership';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Asset } from '../../../entity/asset/asset.entity';
import { FacetValue } from '../../../entity/facet-value/facet-value.entity';
import { Facet } from '../../../entity/facet/facet.entity';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { ProductOption } from '../../../entity/product-option/product-option.entity';

import { isOptionGroupReadable } from './option-group-readability';
import { isReadableOwned } from './owner-scope';

/**
 * Whether the catalog entity is read by its owner, whatever Store rows it has: an entity whose Store
 * rows only hold its Store-scoped custom field values (see `getStoreValuesAssignment()`), such as an
 * Asset, Facet, FacetValue, ProductOptionGroup or ProductOption, or a class which extends one. An
 * Asset, Facet or FacetValue is readable as `isReadableOwned()` says; an option group as
 * `applyReadableOptionGroupFilter()` says, and an option as its group.
 *
 * @internal
 */
export function isCatalogEntityReadByOwner(entity: Type<any>): boolean {
    return !!getStoreValuesAssignment(entity);
}

/**
 * Whether the context can read the catalog entity with the given id, which must be one for which
 * {@link isCatalogEntityReadByOwner} is true. False if there is no such entity.
 *
 * @internal
 */
export async function isCatalogEntityReadable(
    ctx: RequestContext,
    connection: TransactionalConnection,
    entityType: Type<any>,
    id: ID,
): Promise<boolean> {
    if (entityType === ProductOption || entityType.prototype instanceof ProductOption) {
        const option = await connection.getRepository(ctx, ProductOption).findOne({
            where: { id },
            relations: { group: true },
            loadEagerRelations: false,
        });
        return !!option?.group && (await isOptionGroupReadable(ctx, connection, option.group));
    }
    if (entityType === ProductOptionGroup || entityType.prototype instanceof ProductOptionGroup) {
        const group = await connection.getRepository(ctx, ProductOptionGroup).findOne({
            where: { id },
            loadEagerRelations: false,
        });
        return !!group && (await isOptionGroupReadable(ctx, connection, group));
    }
    const entity: Asset | Facet | FacetValue | null = await connection
        .getRepository(ctx, entityType as Type<Asset | Facet | FacetValue>)
        .findOne({ where: { id }, loadEagerRelations: false });
    return !!entity && isReadableOwned(ctx, entity);
}
