import { ID } from '@vendure/common/lib/shared-types';
import { Column } from 'typeorm';

import { Collection } from '../collection/collection.entity';
import {
    CustomCollectionFields,
    CustomProductFields,
    CustomStockLocationFields,
} from '../custom-entity-fields';
import { Product } from '../product/product.entity';
import { StockLocation } from '../stock-location/stock-location.entity';

import { StoreAssignment, StoreAssignmentEntity } from './channel-assignment';

/**
 * @description
 * The assignment of a {@link Collection} to a {@link Store}. See {@link StoreAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@StoreAssignmentEntity({
    entity: () => Collection,
    entityProperty: 'collection',
    tableName: 'collection_store',
})
export class CollectionStore extends StoreAssignment {
    collectionId: ID;
    collection: Collection;

    /**
     * @description
     * Whether the Collection is listed in this Store. A row with `enabled: false` hides a global
     * Collection in a Store whose `globalCatalog` is `ALL`, where it is listed without a row.
     *
     * @default true
     * @since 4.0.0
     */
    @Column({ default: true })
    enabled: boolean;

    /**
     * @description
     * The values of the Collection's Store-scoped custom fields in this Store. See
     * {@link StoreAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomCollectionFields>;
}

/**
 * @description
 * The assignment of a {@link Product} to a {@link Store}. See {@link StoreAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@StoreAssignmentEntity({
    entity: () => Product,
    entityProperty: 'product',
    tableName: 'product_store',
})
export class ProductStore extends StoreAssignment {
    productId: ID;
    product: Product;

    /**
     * @description
     * Whether the Product is enabled in this Store. It is available in the Store only if it is
     * also enabled globally (`Product.enabled`): see {@link isEnabledInChannel}.
     *
     * @default true
     * @since 4.0.0
     */
    @Column({ default: true })
    enabled: boolean;

    /**
     * @description
     * The values of the Product's Store-scoped custom fields in this Store. See
     * {@link StoreAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomProductFields>;
}

/**
 * @description
 * The assignment of a {@link StockLocation} to a {@link Store}. See {@link StoreAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@StoreAssignmentEntity({
    entity: () => StockLocation,
    entityProperty: 'stockLocation',
    tableName: 'stock_location_store',
})
export class StockLocationStore extends StoreAssignment {
    stockLocationId: ID;
    stockLocation: StockLocation;

    /**
     * @description
     * The values of the StockLocation's Store-scoped custom fields in this Store. See
     * {@link StoreAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomStockLocationFields>;
}
