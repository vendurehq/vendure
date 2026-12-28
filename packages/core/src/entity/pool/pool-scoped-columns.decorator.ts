import { Type } from '@vendure/common/lib/shared-types';
import { Index, ManyToOne } from 'typeorm';

import { PoolScoped } from '../../common/types/common-types';
import { EntityId } from '../entity-id.decorator';
import { registerScopedEntity } from '../scoped-entity-registry';

/**
 * @description
 * Adds the columns of a {@link PoolScoped} entity: the non-null `poolId`, the `pool` relation and
 * an index on it.
 *
 * The entity declares the properties of the {@link PoolScoped} interface without decorators:
 *
 * ```ts
 * \@PoolScopedColumns()
 * \@Entity()
 * export class BuyerAccount extends VendureEntity implements PoolScoped {
 *     poolId: ID;
 *     pool?: CustomerPool;
 *
 *     \@Column() name: string;
 * }
 * ```
 *
 * A pool-scoped entity is not deleted with its pool: the foreign key uses RESTRICT, so a pool
 * which still holds accounts cannot be deleted.
 *
 * The `poolId` column gets an index of its own. An entity which declares a composite index that
 * starts with `poolId`, such as the Customer's index on `poolId` and `emailAddress`, passes
 * `{ index: false }` instead.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export function PoolScopedColumns(options: { index?: boolean } = {}) {
    return (target: Type<PoolScoped>) => {
        const proto = target.prototype;
        // The target is named, not imported, as in StoreRecordColumns: CustomerPool imports Store,
        // which imports entities which may use this decorator.
        ManyToOne('CustomerPool', { nullable: false, onDelete: 'RESTRICT' })(proto, 'pool');
        if (options.index !== false) {
            Index()(proto, 'pool');
        }
        EntityId({ nullable: false })(proto, 'poolId');
        registerScopedEntity('poolScoped', target);
    };
}
