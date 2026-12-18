import { DeepPartial, ID, Type } from '@vendure/common/lib/shared-types';
import { Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { VendureEntity } from '../base/base.entity';
import { EntityId } from '../entity-id.decorator';
import { Store } from '../store/store.entity';

import { getChannelAssignmentEntities, RegisteredAssignmentEntityOptions } from './channel-assignment-registry';

/**
 * @description
 * The base class of a Store assignment entity: one row per (entity, Store), recording that the
 * entity is assigned to the Store, plus any data that belongs to the entity *in that Store*, such
 * as {@link ProductStore} and {@link CollectionStore}.
 *
 * Its rows are keyed by the entity's id and `storeId`, which refers to the {@link Store}.
 *
 * Subclasses are declared with the {@link StoreAssignmentEntity} decorator.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export abstract class StoreAssignment {
    constructor(input?: DeepPartial<StoreAssignment>) {
        if (input) {
            Object.assign(this, input);
        }
    }

    storeId: ID;

    store: Store;
}

/**
 * @description
 * Declares a Store assignment entity (see {@link StoreAssignment}) for an entity which is
 * assigned to Stores. The rows are keyed by the entity's id and `storeId`, with a foreign key to
 * the {@link Store}, and the table has the given name.
 *
 * ```ts
 * \@StoreAssignmentEntity({
 *     entity: () => Product,
 *     entityProperty: 'product',
 *     tableName: 'product_store',
 * })
 * export class ProductStore extends StoreAssignment {
 *     productId: ID;
 *     product: Product;
 *
 *     \@Column({ default: true })
 *     enabled: boolean;
 * }
 * ```
 *
 * With `storage: 'entity'`, the assignment entity is a table of its own, which declares its own
 * `@Entity()`, key columns and relations, and has its own primary key, such as {@link Listing}. The
 * decorator then only registers it.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export function StoreAssignmentEntity(options: StoreAssignmentEntityOptions) {
    return (target: Type<StoreAssignment> | Type<VendureEntity>) => {
        if (options.storage === 'entity') {
            // The entity declares its own table, key columns and relations, as Listing does
            getChannelAssignmentEntities().set(target, options);
            return;
        }
        declareAssignmentEntity(target as Type<StoreAssignment>, options);
    };
}

/**
 * @description
 * The options of {@link StoreAssignmentEntity}. A junction table (the default storage) needs its
 * `tableName`; an assignment entity with `storage: 'entity'` names its table with its own `@Entity()`.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export type StoreAssignmentEntityOptions =
    | (Omit<
          RegisteredAssignmentEntityOptions,
          'storage' | 'tableName' | 'valuesOnly'
      > & {
          storage?: 'junction';
          tableName: string;
      })
    | (Omit<
          RegisteredAssignmentEntityOptions,
          'storage' | 'tableName' | 'valuesOnly'
      > & {
          storage: 'entity';
      });

/**
 * @description
 * Declares a Store assignment entity, with a junction table, whose rows only hold the values of
 * the entity's Store-scoped custom fields: its owner decides where the entity is read (see
 * `RegisteredAssignmentEntityOptions.valuesOnly`).
 *
 * @internal
 */
export function StoreValuesAssignmentEntity(
    options: Extract<StoreAssignmentEntityOptions, { tableName: string }>,
) {
    return (target: Type<StoreAssignment>) => {
        declareAssignmentEntity(target, { ...options, valuesOnly: true });
    };
}

function declareAssignmentEntity(
    target: Type<StoreAssignment>,
    options: Omit<RegisteredAssignmentEntityOptions, 'tableName'> & { tableName: string },
) {
    const proto = target.prototype;
    const { entityProperty } = options;
    // The key columns get the type of the primary keys they reference, as the columns TypeORM
    // creates for a junction table do.
    EntityId({ primary: true })(proto, `${entityProperty}Id`);
    EntityId({ primary: true })(proto, 'storeId');

    JoinColumn()(proto, entityProperty);
    ManyToOne(options.entity, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })(proto, entityProperty);
    Index()(proto, entityProperty);

    JoinColumn()(proto, 'store');
    ManyToOne(() => Store, { onDelete: 'CASCADE' })(proto, 'store');
    Index()(proto, 'store');

    Entity(options.tableName)(target);
    getChannelAssignmentEntities().set(target, options);
}

export { getChannelAssignmentEntities } from './channel-assignment-registry';
