import { LogicalOperator } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';

import { VendureEntity } from '../../entity/base/base.entity';
import { Channel } from '../../entity/channel/channel.entity';
import type { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import type { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { Store } from '../../entity/store/store.entity';
import { Tag } from '../../entity/tag/tag.entity';

import { LocaleString } from './locale-types';

/**
 * @description
 * Entities which can be assigned to Channels should implement this interface.
 *
 * @deprecated Channel is being replaced by Store, Market and SalesChannel. An entity which is
 * assigned to Stores implements {@link StoreAware}, and order-book data which belongs to one Store
 * implements {@link StoreRecord}. Entities which one Store or Seller edits implement {@link Owned}.
 *
 * @docsCategory entities
 * @docsPage interfaces
 */
export interface ChannelAware {
    channels: Channel[];
}

/**
 * @description
 * An entity which is in Channels: a {@link ChannelAware} entity, or a {@link ProductVariant}, which a
 * Store lists through its {@link Listing}s instead of a `channels` relation. It is the type that
 * `ChannelService.assignToChannels()`, `ChannelService.removeFromChannels()`,
 * `TransactionalConnection.findOneInChannel()` and `findInChannel()`, and `ChangeChannelEvent` take.
 *
 * @deprecated Goes with Channel, as {@link ChannelAware} does.
 *
 * @docsCategory entities
 * @docsPage interfaces
 * @since 4.0.0
 */
export type StoreListed = (ChannelAware | ProductVariant) & VendureEntity;

/**
 * @description
 * Entities which are assigned to any number of Stores implement this interface, with a
 * many-to-many `stores` relation to {@link Store}:
 *
 * ```ts
 * \@Entity()
 * export class Brand extends VendureEntity implements StoreAware {
 *     \@ManyToMany(type => Store)
 *     \@JoinTable()
 *     stores: Store[];
 * }
 * ```
 *
 * Read them with {@link TransactionalConnection}`.findOneInStore()` and `findInStore()`, or the
 * `storeId` option of the {@link ListQueryBuilder}, and assign them with the
 * {@link StoreAssignmentService}, which publishes a {@link StoreAssignmentEvent}.
 *
 * Product and Collection are also assigned to Stores. While Channel still exists, they keep their
 * `channels` relation, whose rows are keyed by Store (see {@link StoreAssignment}). The read
 * methods above accept them. Assign them with `ProductService.assignProductsToChannel()` and
 * `CollectionService.assignCollectionsToChannel()`, which also update their related data.
 *
 * @docsCategory entities
 * @docsPage interfaces
 * @since 4.0.0
 */
export interface StoreAware {
    stores: Store[];
}

/**
 * @description
 * Order-book data which belongs to exactly one Store, such as a quote or a shopping list, implements
 * this interface. Its columns are declared with the {@link StoreRecordColumns} decorator: a non-null
 * `storeId` and the `store` relation.
 *
 * {@link TransactionalConnection}`.findOneInStore()` and `findInStore()`, and the `storeId`
 * option of the {@link ListQueryBuilder}, limit Store records to the given Store.
 *
 * @docsCategory entities
 * @docsPage interfaces
 * @since 4.0.0
 */
export interface StoreRecord {
    storeId: ID;
    store?: Store;
}

/**
 * @description
 * A buyer-side root which belongs to exactly one {@link CustomerPool}, such as a Customer or a
 * CustomerGroup, implements this interface. Its columns are declared with the
 * {@link PoolScopedColumn} decorator: a non-null `poolId` and the `pool` relation.
 *
 * {@link TransactionalConnection}`.findOneInPool()` and `findInPool()`, and the
 * {@link ListQueryBuilder}, limit pool-scoped entities to the pool of the context's Store, or to
 * every pool in a global context. The ListQueryBuilder does so by default, and its `poolId` option
 * names another pool.
 *
 * A record which hangs off a pool-scoped root, such as a Customer's addresses, needs no scope of
 * its own: it is visible wherever its root is.
 *
 * @docsCategory entities
 * @docsPage interfaces
 * @since 4.0.0
 */
export interface PoolScoped {
    poolId: ID;
    pool?: CustomerPool;
}

/**
 * @description
 * Entities which have an owner implement this interface. The owner decides who may edit the
 * entity. The owner is a Store or a Seller. When both are null, the entity is owned globally.
 *
 * The columns are declared with the {@link OwnerColumns} decorator, and queries can be limited to
 * owners with {@link TransactionalConnection}`.findOneOwnedBy()` and the `owners` option of the
 * {@link ListQueryBuilder}.
 *
 * @docsCategory entities
 * @docsPage interfaces
 * @since 4.0.0
 */
export interface Owned {
    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;
}

/**
 * @description
 * Entities which can be soft deleted should implement this interface.
 *
 * @docsCategory entities
 * @docsPage interfaces
 */
export interface SoftDeletable {
    deletedAt: Date | null;
}

/**
 * @description
 * Entities which can be ordered relative to their siblings in a list.
 *
 * @docsCategory entities
 * @docsPage interfaces
 */
export interface Orderable {
    position: number;
}

/**
 * @description
 * Entities which can have Tags applied to them.
 *
 * @docsCategory entities
 * @docsPage interfaces
 */
export interface Taggable {
    tags: Tag[];
}

/**
 * Creates a type based on T, but with all properties non-optional
 * and readonly.
 */
export type ReadOnlyRequired<T> = { +readonly [K in keyof T]-?: T[K] };

/**
 * Given an array type e.g. Array<string>, return the inner type e.g. string.
 */
export type UnwrappedArray<T extends any[]> = T[number];

/**
 * Parameters for list queries
 */
export interface ListQueryOptions<T extends VendureEntity> {
    take?: number | null;
    skip?: number | null;
    sort?: NullOptionals<SortParameter<T>> | null;
    filter?: NullOptionals<FilterParameter<T>> | null;
    filterOperator?: LogicalOperator;
}

/**
 * Returns a type T where any optional fields also have the "null" type added.
 * This is needed to provide interop with the Apollo-generated interfaces, where
 * nullable fields have the type `field?: <type> | null`.
 */
export type NullOptionals<T> = {
    [K in keyof T]: undefined extends T[K] ? NullOptionals<T[K]> | null : NullOptionals<T[K]>;
};

export type SortOrder = 'ASC' | 'DESC';

// prettier-ignore
export type PrimitiveFields<T extends VendureEntity> = {
    [K in keyof T]: NonNullable<T[K]> extends LocaleString | number | string | boolean | Date ? K : never
}[keyof T];

// prettier-ignore
export type SortParameter<T extends VendureEntity> = {
    [K in PrimitiveFields<T>]?: SortOrder
};

// prettier-ignore
export type CustomFieldSortParameter = {
    [customField: string]: SortOrder;
};

// prettier-ignore
export type FilterParameter<T extends VendureEntity> = {
    [K in PrimitiveFields<T>]?: NonNullable<T[K]> extends string | LocaleString ? StringOperators
        : NonNullable<T[K]> extends number ? NumberOperators
            : NonNullable<T[K]> extends boolean ? BooleanOperators
                : NonNullable<T[K]> extends Date ? DateOperators : StringOperators;
} & {
    _and?: Array<FilterParameter<T>>;
    _or?: Array<FilterParameter<T>>;
};

export interface StringOperators {
    eq?: string;
    notEq?: string;
    contains?: string;
    notContains?: string;
    in?: string[];
    notIn?: string[];
    regex?: string;
    isNull?: boolean;
}

export interface BooleanOperators {
    eq?: boolean;
    isNull?: boolean;
}

export interface NumberRange {
    start: number;
    end: number;
}

export interface NumberOperators {
    eq?: number;
    lt?: number;
    lte?: number;
    gt?: number;
    gte?: number;
    between?: NumberRange;
    isNull?: boolean;
}

export interface DateRange {
    start: Date;
    end: Date;
}

export interface DateOperators {
    eq?: Date;
    before?: Date;
    after?: Date;
    between?: DateRange;
    isNull?: boolean;
}

export interface ListOperators {
    inList?: string | number | boolean | Date;
}

export type PaymentMetadata = {
    [prop: string]: any;
} & {
    public?: any;
};

/**
 * @description
 * The {@link PriceList} that a price comes from, by its ID and code. An OrderLine keeps it as
 * `appliedPriceList`, with no foreign key, so a past order keeps the attribution after the list is
 * deleted.
 *
 * @docsCategory Common
 * @since 4.0.0
 */
export interface AppliedPriceList {
    id: ID;
    code: string;
}

/**
 * @description
 * The result of the price calculation from the {@link ProductVariantPriceCalculationStrategy}, the
 * {@link ProductVariantBuyerPriceStrategy} or the {@link OrderItemPriceCalculationStrategy}.
 *
 * @docsCategory Common
 */
export type PriceCalculationResult = {
    price: number;
    priceIncludesTax: boolean;
    /**
     * @description
     * Optional data about the calculation, for example the price rule that applied. Vendure saves
     * only `appliedPriceList`, an {@link AppliedPriceList}: when the result prices an OrderLine, the
     * line records it as its `appliedPriceList`, and a result without it clears the line's. The
     * {@link DefaultProductVariantBuyerPriceStrategy} sets it to the list that the price comes from.
     * The {@link DefaultOrderItemPriceCalculationStrategy} returns the metadata of the
     * {@link ProductVariantBuyerPriceStrategy}, so an outer layer can read it, for example to write
     * the rest to the OrderLine custom fields. An outer layer that replaces the price should leave
     * `appliedPriceList` out, or name its own list.
     *
     * @since 4.0.0
     */
    metadata?: Record<string, unknown>;
};

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
export type MiddlewareHandler = Type<any> | Function;

/**
 * @description
 * Defines API middleware, set in the {@link ApiOptions}. Middleware can be either
 * [Express middleware](https://expressjs.com/en/guide/using-middleware.html) or [NestJS middleware](https://docs.nestjs.com/middleware).
 *
 * ## Increasing the maximum request body size limit
 *
 * Internally, Vendure relies on Express's built-in JSON parser (`express.json()`, which itself wraps
 * the body-parser library) to parse incoming JSON data. By default, the maximum body size is set to
 * 100kb. Attempting to send a request with more than 100kb of JSON data will result in a
 * `PayloadTooLargeError`. To increase this limit, we can manually configure the middleware:
 *
 * @example
 * ```ts
 * import { VendureConfig } from '\@vendure/core';
 * import { json } from 'express';
 *
 * export const config: VendureConfig = {
 *   // ...
 *   apiOptions: {
 *     middleware: [{
 *       handler: json({ limit: '10mb' }),
 *       route: '*splat',
 *       beforeListen: true,
 *     }],
 *   },
 * };
 * ```
 *
 * The `route` may also be scoped to a single API path if you only want to raise the limit (or
 * otherwise customize body parsing) for that route, leaving the default parser in place everywhere
 * else:
 *
 * @example
 * ```ts
 * apiOptions: {
 *   middleware: [{
 *     handler: json({ limit: '10mb' }),
 *     route: '/admin-api',
 *     beforeListen: true,
 *   }],
 * },
 * ```
 *
 * @docsCategory Common
 */
export interface Middleware {
    /**
     * @description
     * The Express middleware function or NestJS `NestMiddleware` class.
     */
    handler: MiddlewareHandler;
    /**
     * @description
     * The route to which this middleware will apply. Pattern based routes are supported as well.
     *
     * The `'ab*cd'` route path will match `abcd`, `ab_cd`, `abecd`, and so on. The characters `?`, `+`, `*`, and `()` may be used in a route path,
     * and are subsets of their regular expression counterparts. The hyphen (`-`) and the dot (`.`) are interpreted literally.
     */
    route: string;
    /**
     * @description
     * When set to `true`, this will cause the middleware to be applied before the Vendure server (and underlying Express server) starts listening
     * for connections. In practical terms this means that the middleware will be at the very start of the middleware stack, before even the
     * JSON body-parsing middleware which is automatically applied by Express. This can be useful in certain cases such as when you need to access the
     * raw unparsed request for a specific route.
     *
     * @since 1.1.0
     * @default false
     */
    beforeListen?: boolean;
}
