import { ID } from '@vendure/common/lib/shared-types';
import { Column } from 'typeorm';

import { Asset } from '../asset/asset.entity';
import { Collection } from '../collection/collection.entity';
import {
    CustomAssetFields,
    CustomCollectionFields,
    CustomFacetFields,
    CustomFacetValueFields,
    CustomOrderFields,
    CustomPaymentMethodFields,
    CustomProductFields,
    CustomProductOptionFields,
    CustomProductOptionGroupFields,
    CustomPromotionFields,
    CustomShippingMethodFields,
    CustomStockLocationFields,
} from '../custom-entity-fields';
import { FacetValue } from '../facet-value/facet-value.entity';
import { Facet } from '../facet/facet.entity';
import { Order } from '../order/order.entity';
import { PaymentMethod } from '../payment-method/payment-method.entity';
import { ProductOptionGroup } from '../product-option-group/product-option-group.entity';
import { ProductOption } from '../product-option/product-option.entity';
import { Product } from '../product/product.entity';
import { Promotion } from '../promotion/promotion.entity';
import { ShippingMethod } from '../shipping-method/shipping-method.entity';
import { StockLocation } from '../stock-location/stock-location.entity';

import {
    ChannelAssignment,
    ChannelAssignmentEntity,
    StoreAssignment,
    StoreAssignmentEntity,
    StoreValuesAssignmentEntity,
} from './channel-assignment';

// One channel assignment entity per ChannelAware entity in core. Each owns the junction table of the
// entity's `channels` relation, and is where per-channel columns of that entity are added.

/**
 * @description
 * The values of the Store-scoped custom fields of a {@link Asset} in a {@link Store}: one row
 * for each Store in which a value was written. A Store without a row reads the default values. The
 * rows do not say where the Asset can be read: its owner decides that. See {@link StoreAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@StoreValuesAssignmentEntity({
    entity: () => Asset,
    entityProperty: 'asset',
    tableName: 'asset_store',
})
export class AssetStore extends StoreAssignment {
    assetId: ID;
    asset: Asset;

    /**
     * @description
     * The values of the Asset's Store-scoped custom fields in this Store. See
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomAssetFields>;
}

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
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomCollectionFields>;
}

/**
 * @description
 * The values of the Store-scoped custom fields of a {@link Facet} in a {@link Store}: one row
 * for each Store in which a value was written. A Store without a row reads the default values. The
 * rows do not say where the Facet can be read: its owner decides that. See {@link StoreAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@StoreValuesAssignmentEntity({
    entity: () => Facet,
    entityProperty: 'facet',
    tableName: 'facet_store',
})
export class FacetStore extends StoreAssignment {
    facetId: ID;
    facet: Facet;

    /**
     * @description
     * The values of the Facet's Store-scoped custom fields in this Store. See
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomFacetFields>;
}

/**
 * @description
 * The values of the Store-scoped custom fields of a {@link FacetValue} in a {@link Store}: one row
 * for each Store in which a value was written. A Store without a row reads the default values. The
 * rows do not say where the FacetValue can be read: its owner decides that. See {@link StoreAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@StoreValuesAssignmentEntity({
    entity: () => FacetValue,
    entityProperty: 'facetValue',
    tableName: 'facet_value_store',
})
export class FacetValueStore extends StoreAssignment {
    facetValueId: ID;
    facetValue: FacetValue;

    /**
     * @description
     * The values of the FacetValue's Store-scoped custom fields in this Store. See
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomFacetValueFields>;
}

/**
 * @description
 * The assignment of a {@link Order} to a Channel. See {@link ChannelAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@ChannelAssignmentEntity({
    entity: () => Order,
    entityProperty: 'order',
    tableName: 'order_channels_channel',
    channelOnUpdate: 'CASCADE',
})
export class OrderChannel extends ChannelAssignment {
    orderId: ID;
    order: Order;

    /**
     * @description
     * The values of the Order's Store-scoped custom fields in the Store of this Channel. See
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomOrderFields>;
}

/**
 * @description
 * The assignment of a {@link PaymentMethod} to a Channel. See {@link ChannelAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@ChannelAssignmentEntity({
    entity: () => PaymentMethod,
    entityProperty: 'paymentMethod',
    tableName: 'payment_method_channels_channel',
})
export class PaymentMethodChannel extends ChannelAssignment {
    paymentMethodId: ID;
    paymentMethod: PaymentMethod;

    /**
     * @description
     * The values of the PaymentMethod's Store-scoped custom fields in the Store of this Channel. See
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomPaymentMethodFields>;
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
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomProductFields>;
}

/**
 * @description
 * The values of the Store-scoped custom fields of a {@link ProductOption} in a {@link Store}: one row
 * for each Store in which a value was written. A Store without a row reads the default values. The
 * rows do not say where the ProductOption can be read: its owner decides that. See {@link StoreAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@StoreValuesAssignmentEntity({
    entity: () => ProductOption,
    entityProperty: 'productOption',
    tableName: 'product_option_store',
    // An option is read where its group is
    ownerVia: { entity: () => ProductOptionGroup, idProperty: 'groupId' },
})
export class ProductOptionStore extends StoreAssignment {
    productOptionId: ID;
    productOption: ProductOption;

    /**
     * @description
     * The values of the ProductOption's Store-scoped custom fields in this Store. See
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomProductOptionFields>;
}

/**
 * @description
 * The values of the Store-scoped custom fields of a {@link ProductOptionGroup} in a {@link Store}: one row
 * for each Store in which a value was written. A Store without a row reads the default values. The
 * rows do not say where the ProductOptionGroup can be read: its owner decides that. See {@link StoreAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@StoreValuesAssignmentEntity({
    entity: () => ProductOptionGroup,
    entityProperty: 'productOptionGroup',
    tableName: 'product_option_group_store',
})
export class ProductOptionGroupStore extends StoreAssignment {
    productOptionGroupId: ID;
    productOptionGroup: ProductOptionGroup;

    /**
     * @description
     * The values of the ProductOptionGroup's Store-scoped custom fields in this Store. See
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomProductOptionGroupFields>;
}

/**
 * @description
 * The assignment of a {@link Promotion} to a Channel. See {@link ChannelAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@ChannelAssignmentEntity({
    entity: () => Promotion,
    entityProperty: 'promotion',
    tableName: 'promotion_channels_channel',
})
export class PromotionChannel extends ChannelAssignment {
    promotionId: ID;
    promotion: Promotion;

    /**
     * @description
     * The values of the Promotion's Store-scoped custom fields in the Store of this Channel. See
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomPromotionFields>;
}

/**
 * @description
 * The assignment of a {@link ShippingMethod} to a Channel. See {@link ChannelAssignment}.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@ChannelAssignmentEntity({
    entity: () => ShippingMethod,
    entityProperty: 'shippingMethod',
    tableName: 'shipping_method_channels_channel',
})
export class ShippingMethodChannel extends ChannelAssignment {
    shippingMethodId: ID;
    shippingMethod: ShippingMethod;

    /**
     * @description
     * The values of the ShippingMethod's Store-scoped custom fields in the Store of this Channel. See
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomShippingMethodFields>;
}

/**
 * @description
 * The assignment of a {@link StockLocation} to a {@link Store}, where the location serves the
 * shop's own lines (RFC 6.8). A location also serves the Store which owns it, without a row. See
 * {@link StoreAssignment}.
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
     * Whether the StockLocation serves the Store. Vendure writes `true`: a location stops serving
     * a Store when its row is removed.
     *
     * @default true
     * @since 4.0.0
     */
    @Column({ default: true })
    enabled: boolean;

    /**
     * @description
     * The values of the StockLocation's Store-scoped custom fields in this Store. See
     * {@link ChannelAssignment}.
     *
     * @since 4.0.0
     */
    customFields: Partial<CustomStockLocationFields>;
}
