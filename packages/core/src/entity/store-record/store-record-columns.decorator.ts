import { Type } from '@vendure/common/lib/shared-types';
import { Index, ManyToOne } from 'typeorm';

import { StoreRecord } from '../../common/types/common-types';
import { EntityId } from '../entity-id.decorator';

import { registerStoreRecordEntity } from './store-record-registry';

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
 * Channel whose Store still has records returns `NOT_DELETED`, naming the tables.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export function StoreRecordColumns() {
    return (target: Type<StoreRecord>) => {
        const proto = target.prototype;
        // The target is named, not imported, as in OwnerColumns: Store imports entities which may
        // use this decorator.
        ManyToOne('Store', { nullable: false, onDelete: 'RESTRICT' })(proto, 'store');
        Index()(proto, 'store');
        EntityId({ nullable: false })(proto, 'storeId');
        registerStoreRecordEntity(target);
    };
}
