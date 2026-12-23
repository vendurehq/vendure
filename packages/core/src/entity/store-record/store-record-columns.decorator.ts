import { Type } from '@vendure/common/lib/shared-types';
import { Index, ManyToOne } from 'typeorm';

import { StoreRecord } from '../../common/types/common-types';
import { EntityId } from '../entity-id.decorator';
import { registerScopedEntity } from '../scoped-entity-registry';

/**
 * @description
 * Adds the columns of a {@link StoreRecord}: the non-null `storeId`, the `store` relation and an
 * index on it.
 *
 * The entity declares the properties of the {@link StoreRecord} interface without decorators:
 *
 * ```ts
 * \@StoreRecordColumns()
 * \@Entity()
 * export class ShoppingList extends VendureEntity implements StoreRecord {
 *     storeId: ID;
 *     store?: Store;
 *
 *     \@Column() name: string;
 * }
 * ```
 *
 * A Store record is not deleted with its Store: the foreign key uses RESTRICT, so deleting a
 * Store which still has records returns `NOT_DELETED`, naming the tables.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export function StoreRecordColumns() {
    // `abstract new`, so that the abstract base of a single-table inheritance hierarchy is accepted
    return (target: abstract new (...args: any[]) => StoreRecord) => {
        const proto = target.prototype;
        // The target is named, not imported, as in OwnedColumns: Store imports entities which may
        // use this decorator.
        ManyToOne('Store', { nullable: false, onDelete: 'RESTRICT' })(proto, 'store');
        Index()(proto, 'store');
        EntityId({ nullable: false })(proto, 'storeId');
        // The registry uses the class only as an identity, and never constructs it
        registerScopedEntity('storeRecord', target as Type<StoreRecord>);
    };
}
