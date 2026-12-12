import { DeepPartial, ID, Type } from '@vendure/common/lib/shared-types';
import { Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { VendureEntity } from '../base/base.entity';
import { Channel } from '../channel/channel.entity';
import { EntityId } from '../entity-id.decorator';
import { Store } from '../store/store.entity';

import {
    AssignmentScope,
    ChannelAssignmentEntityOptions,
    getChannelAssignmentEntities,
    RegisteredAssignmentEntityOptions,
} from './channel-assignment-registry';

/**
 * @description
 * The base class of a channel assignment entity: one row per (entity, Channel), recording that the
 * entity is assigned to the Channel, plus any data that belongs to the entity *in that Channel*.
 *
 * Every {@link ChannelAware} entity has a `channels` many-to-many relation. Its junction table
 * (e.g. `promotion_channels_channel`) is owned by an assignment entity, so per-channel columns can be
 * added to the junction table without a separate table. The `channels` relation stays as it is,
 * so all the ChannelAware machinery (`ChannelService.assignToChannels()`, `findOneInChannel()`,
 * the ListQueryBuilder `channelId` option) keeps working.
 *
 * The assignment entity is a channel assignment entity, such as `PromotionChannel`, or a Store
 * assignment entity, such as `ProductStore` (see {@link StoreAssignment}).
 *
 * Subclasses are declared with the {@link ChannelAssignmentEntity} decorator, and the owning
 * entity's relation must be declared with `@JoinTable({ synchronize: false })`, since the
 * assignment entity manages the table's schema.
 *
 * Per-channel columns should be nullable or have a default. `ChannelService.assignToChannels()`
 * copies them from an existing assignment of the entity, but assignments created in other ways
 * (`ChannelService.assignToCurrentChannel()`, saving `entity.channels`, the FastImporterService)
 * start with the column defaults.
 *
 * Relations are only supported inside the `customFields` of an assignment entity.
 *
 * The `customFields` of an assignment entity hold the values of its entity's Store-scoped custom
 * fields (`scope: 'store'`) in that Store (or Channel's Store), and are only present if the entity
 * has any. Entities loaded with a RequestContext have the values of its Store on their own
 * `customFields`.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export abstract class ChannelAssignment {
    constructor(input?: DeepPartial<ChannelAssignment>) {
        if (input) {
            Object.assign(this, input);
        }
    }

    channelId: ID;

    channel: Channel;
}

/**
 * @description
 * The base class of a Store assignment entity: one row per (entity, Store), recording that the
 * entity is assigned to the Store, plus any data that belongs to the entity *in that Store*, such
 * as {@link ProductStore} and {@link CollectionStore}.
 *
 * It works like a {@link ChannelAssignment}, and owns the junction table of its entity's `channels`
 * relation in the same way, but its rows are keyed by `storeId`, which refers to the {@link Store}.
 * While every Store mirrors a Channel and has the Channel's id, the `channels` relation reads the
 * same rows: its junction column is `storeId`, and each id is also the id of the Store's Channel.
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
 * Declares a channel assignment entity for a {@link ChannelAware} entity. It defines the composite
 * primary key, the relations to the entity and to the Channel, and the indexes, all matching the
 * junction table TypeORM creates for the entity's `channels` many-to-many relation.
 *
 * ```ts
 * \@ChannelAssignmentEntity({
 *     entity: () => Promotion,
 *     entityProperty: 'promotion',
 *     tableName: 'promotion_channels_channel',
 * })
 * export class PromotionChannel extends ChannelAssignment {
 *     promotionId: ID;
 *     promotion: Promotion;
 * }
 * ```
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export function ChannelAssignmentEntity(options: ChannelAssignmentEntityOptions) {
    return (target: Type<ChannelAssignment>) => {
        declareAssignmentEntity(target, options, 'channel', () => Channel);
    };
}

/**
 * @description
 * Declares a Store assignment entity (see {@link StoreAssignment}) for a {@link ChannelAware}
 * entity. Like {@link ChannelAssignmentEntity}, but the rows are keyed by `storeId`, with a foreign
 * key to the {@link Store}. The entity's `channels` relation must name the table and its columns.
 * The naming strategy maps those names, and the property names of the key columns of the Store
 * assignment entity, to the database columns. So it must map a custom column name as it maps the
 * same property name, as the default strategy and the common snake_case strategies do. Otherwise
 * Vendure refuses to start, and names the columns which differ.
 *
 * ```ts
 * \@ManyToMany(type => Channel, channel => channel.products)
 * \@JoinTable({
 *     name: 'product_store',
 *     joinColumn: { name: 'productId' },
 *     inverseJoinColumn: { name: 'storeId' },
 *     synchronize: false,
 * })
 * channels: Channel[];
 * ```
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
 * decorator then only registers it, and the assigned entity has no `channels` relation.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export function StoreAssignmentEntity(options: StoreAssignmentEntityOptions) {
    return (target: Type<StoreAssignment> | Type<VendureEntity>) => {
        if (options.storage === 'entity') {
            // The entity declares its own table, key columns and relations, as Listing does
            getChannelAssignmentEntities().set(target, { ...options, scope: 'store' });
            return;
        }
        declareAssignmentEntity(target as Type<StoreAssignment>, options, 'store', () => Store);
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
          'channelOnUpdate' | 'scope' | 'storage' | 'tableName' | 'valuesOnly'
      > & {
          storage?: 'junction';
          tableName: string;
      })
    | (Omit<
          RegisteredAssignmentEntityOptions,
          'channelOnUpdate' | 'scope' | 'storage' | 'tableName' | 'valuesOnly'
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
        declareAssignmentEntity(target, { ...options, valuesOnly: true }, 'store', () => Store);
    };
}

function declareAssignmentEntity(
    target: Type<ChannelAssignment | StoreAssignment>,
    options: ChannelAssignmentEntityOptions & Omit<RegisteredAssignmentEntityOptions, 'tableName'>,
    scope: AssignmentScope,
    scopeEntity: () => Type<Channel | Store>,
) {
    const proto = target.prototype;
    const { entityProperty } = options;
    // The relation to the Channel or the Store, and its `channelId` or `storeId` key column
    const scopeProperty = scope;
    // The key columns get the type of the primary keys they reference, as the columns TypeORM
    // creates for a junction table do (see alignChannelAssignmentMetadata() for the length).
    EntityId({ primary: true })(proto, `${entityProperty}Id`);
    EntityId({ primary: true })(proto, `${scopeProperty}Id`);

    JoinColumn()(proto, entityProperty);
    ManyToOne(options.entity, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })(proto, entityProperty);
    Index()(proto, entityProperty);

    JoinColumn()(proto, scopeProperty);
    ManyToOne(scopeEntity, {
        onDelete: 'CASCADE',
        ...(options.channelOnUpdate ? { onUpdate: options.channelOnUpdate } : {}),
    })(proto, scopeProperty);
    Index()(proto, scopeProperty);

    Entity(options.tableName)(target);
    getChannelAssignmentEntities().set(target, { ...options, scope });
}

export {
    AssignmentScope,
    ChannelAssignmentEntityOptions,
    getChannelAssignmentEntities,
} from './channel-assignment-registry';
