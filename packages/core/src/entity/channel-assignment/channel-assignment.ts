import { DeepPartial, ID, Type } from '@vendure/common/lib/shared-types';
import { Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { VendureEntity } from '../base/base.entity';
import { EntityId } from '../entity-id.decorator';
import { Store } from '../store/store.entity';

import {
    getChannelAssignmentEntities,
    RegisteredAssignmentEntityOptions,
} from './channel-assignment-registry';

/**
 * @description
 * The base class of a Store assignment entity: one row per (entity, Store), recording that the
 * entity is assigned to the Store, plus any data that belongs to the entity *in that Store*, such
 * as {@link ProductStore}, {@link CollectionStore} and {@link StockLocationStore}.
 *
 * Subclasses are declared with the {@link StoreAssignmentEntity} decorator.
 *
 * The `customFields` of an assignment entity hold the values of its entity's Store-scoped custom
 * fields (`scope: 'store'`) in that Store, and are only present if the entity has any. Entities
 * loaded with a RequestContext have the values of its Store on their own `customFields`.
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
 * Declares a Store assignment entity (see {@link StoreAssignment}) for an entity assigned to Stores.
 * Its rows are keyed by `storeId`, with a foreign key to the {@link Store}.
 *
 * With `storage: 'entity'`, the assignment entity is a table of its own, which declares its own
 * `@Entity()`, key columns and relations, and has its own primary key, such as {@link Listing} or
 * {@link CustomerStore}. The decorator then only registers it.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export function StoreAssignmentEntity(options: StoreAssignmentEntityOptions) {
    return (target: Type<StoreAssignment> | Type<VendureEntity>) => {
        if (options.storage === 'entity') {
            getChannelAssignmentEntities().set(target, { ...options, scope: 'store' });
            return;
        }
        declareStoreAssignmentEntity(target as Type<StoreAssignment>, options);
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
    | (Omit<RegisteredAssignmentEntityOptions, 'scope' | 'storage' | 'tableName'> & {
          storage?: 'junction';
          tableName: string;
      })
    | (Omit<RegisteredAssignmentEntityOptions, 'scope' | 'storage' | 'tableName'> & {
          storage: 'entity';
      });

function declareStoreAssignmentEntity(
    target: Type<StoreAssignment>,
    options: Extract<StoreAssignmentEntityOptions, { tableName: string }>,
) {
    const proto = target.prototype;
    const { entityProperty } = options;
    EntityId({ primary: true })(proto, `${entityProperty}Id`);
    EntityId({ primary: true })(proto, 'storeId');

    JoinColumn()(proto, entityProperty);
    ManyToOne(options.entity, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })(proto, entityProperty);
    Index()(proto, entityProperty);

    JoinColumn()(proto, 'store');
    ManyToOne(() => Store, { onDelete: 'CASCADE' })(proto, 'store');
    Index()(proto, 'store');

    Entity(options.tableName)(target);
    getChannelAssignmentEntities().set(target, { ...options, scope: 'store' });
}

export {
    AssignmentScope,
    getChannelAssignmentEntities,
    StoreAssignmentBaseOptions,
} from './channel-assignment-registry';
