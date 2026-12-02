import { CurrencyCode, GlobalFlag } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import {
    Column,
    Entity,
    Index,
    JoinTable,
    ManyToMany,
    ManyToOne,
    OneToMany,
    SelectQueryBuilder,
} from 'typeorm';

import type { RequestContext } from '../../api/common/request-context';
import { Calculated } from '../../common/calculated-decorator';
import { roundMoney } from '../../common/round-money';
import { ChannelAware, SoftDeletable } from '../../common/types/common-types';
import { LocaleString, Translatable, Translation } from '../../common/types/locale-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { Asset } from '../asset/asset.entity';
import { VendureEntity } from '../base/base.entity';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { Channel } from '../channel/channel.entity';
import { Collection } from '../collection/collection.entity';
import { CustomProductVariantFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { FacetValue } from '../facet-value/facet-value.entity';
import { OrderLine } from '../order-line/order-line.entity';
import { ProductOption } from '../product-option/product-option.entity';
import { Product } from '../product/product.entity';
import { StockLevel } from '../stock-level/stock-level.entity';
import { StockMovement } from '../stock-movement/stock-movement.entity';
import { TaxCategory } from '../tax-category/tax-category.entity';
import { TaxRate } from '../tax-rate/tax-rate.entity';

import { ProductVariantAsset } from './product-variant-asset.entity';
import { ProductVariantPrice } from './product-variant-price.entity';
import { ProductVariantTranslation } from './product-variant-translation.entity';

/** The alias under which the list query joins the prices, named in the `price` expressions. */
const PRICES_LIST_QUERY_ALIAS = 'productvariant__productVariantPrices';

/**
 * Joins the prices so that a list of variants can be sorted or filtered by price: those of the
 * Channel and currency of the list's RequestContext, so that each variant is sorted by the price it
 * is sold at there.
 *
 * ProductVariantPrice is joined as an entity, not through the `productVariantPrices` relation: the
 * rows are selected, as the paginated query needs for its sort, but not stored on the variants.
 * Stored there, the one row of the sort would pass for the variant's prices in the Channel, and
 * the other currencies would not be loaded.
 *
 * It is a `query` rather than a `relations` entry of `@Calculated()`, because the `@Relations()`
 * decorator loads the `relations` of every selected calculated field: selecting `price` would then
 * load the price of every Channel. The prices of the active Channel are loaded when a variant is
 * priced instead.
 */
function joinPricesForListQuery(qb: SelectQueryBuilder<any>, ctx?: RequestContext) {
    if (qb.expressionMap.joinAttributes.some(join => join.alias.name === PRICES_LIST_QUERY_ALIAS)) {
        return;
    }
    const onVariant = `${PRICES_LIST_QUERY_ALIAS}.variantId = ${qb.alias}.id`;
    if (!ctx) {
        qb.leftJoinAndSelect(ProductVariantPrice, PRICES_LIST_QUERY_ALIAS, onVariant);
        return;
    }
    qb.leftJoinAndSelect(
        ProductVariantPrice,
        PRICES_LIST_QUERY_ALIAS,
        `${onVariant} AND ${PRICES_LIST_QUERY_ALIAS}.channelId = :lqbPriceChannelId AND ` +
            `${PRICES_LIST_QUERY_ALIAS}.currencyCode = :lqbPriceCurrencyCode`,
        // TODO(v4-channels P2-4): list queries join the ProductVariantPrice of this channel and currency;
        //     prices move to price lists that apply per Market.
        { lqbPriceChannelId: ctx.channelId, lqbPriceCurrencyCode: ctx.currencyCode },
    );
}

/**
 * @description
 * A ProductVariant represents a single stock keeping unit (SKU) in the store's inventory.
 * Whereas a {@link Product} is a "container" of variants, the variant itself holds the
 * data on price, tax category etc. When one adds items to their cart, they are adding
 * ProductVariants, not Products.
 *
 * @docsCategory entities
 */
@Entity()
export class ProductVariant
    extends VendureEntity
    implements Translatable, HasCustomFields, SoftDeletable, ChannelAware
{
    constructor(input?: DeepPartial<ProductVariant>) {
        super(input);
    }

    @Column({ type: Date, nullable: true })
    deletedAt: Date | null;

    name: LocaleString;

    @Column({ default: true })
    enabled: boolean;

    @Column()
    sku: string;

    /**
     * Calculated at run-time
     */
    listPrice: number;

    /**
     * Calculated at run-time
     */
    listPriceIncludesTax: boolean;

    /**
     * Calculated at run-time
     */
    currencyCode: CurrencyCode;

    @Calculated({
        query: joinPricesForListQuery,
        expression: `${PRICES_LIST_QUERY_ALIAS}.price`,
    })
    get price(): number {
        if (this.listPrice == null) {
            return 0;
        }
        return roundMoney(
            this.listPriceIncludesTax ? this.taxRateApplied.netPriceOf(this.listPrice) : this.listPrice,
        );
    }

    @Calculated({
        query: joinPricesForListQuery,
        // Note: this works fine for sorting by priceWithTax, but filtering will return inaccurate
        // results due to this expression not taking taxes into account. This is because the tax
        // rate is calculated at run-time in the application layer based on the current context,
        // and is unknown to the database.
        expression: `${PRICES_LIST_QUERY_ALIAS}.price`,
    })
    get priceWithTax(): number {
        if (this.listPrice == null) {
            return 0;
        }
        return roundMoney(
            this.listPriceIncludesTax ? this.listPrice : this.taxRateApplied.grossPriceOf(this.listPrice),
        );
    }

    /**
     * Calculated at run-time
     */
    taxRateApplied: TaxRate;

    @Index()
    @ManyToOne(type => Asset, asset => asset.featuredInVariants, { onDelete: 'SET NULL' })
    featuredAsset: Asset;

    @EntityId({ nullable: true })
    featuredAssetId: ID;

    @OneToMany(type => ProductVariantAsset, productVariantAsset => productVariantAsset.productVariant, {
        onDelete: 'SET NULL',
    })
    assets: ProductVariantAsset[];

    @Index()
    @ManyToOne(type => TaxCategory, taxCategory => taxCategory.productVariants)
    taxCategory: TaxCategory;

    @EntityId({ nullable: true })
    taxCategoryId: ID;

    /**
     * @description
     * The prices of the ProductVariant, one per Channel and currency.
     *
     * Not loaded by default. Request the relation to read every price.
     * `ProductVariantService.getProductVariantPrices()` returns the prices of the active Channel.
     * {@link ProductPriceApplicator} adds the prices of the active Channel when it prices the
     * variant, so a priced variant may carry only those: saving it leaves the other prices
     * untouched.
     *
     * @since 4.0.0 - No longer an eager relation
     */
    @OneToMany(type => ProductVariantPrice, price => price.variant)
    productVariantPrices: ProductVariantPrice[];

    @OneToMany(type => ProductVariantTranslation, translation => translation.base, { eager: true })
    translations: Array<Translation<ProductVariant>>;

    @Index()
    @ManyToOne(type => Product, product => product.variants)
    product: Product;

    @EntityId({ nullable: true })
    productId: ID;

    /**
     * @description
     * Specifies the value of stockOnHand at which the ProductVariant is considered
     * out of stock.
     */
    @Column({ default: 0 })
    outOfStockThreshold: number;

    /**
     * @description
     * When true, the `outOfStockThreshold` of the Channel is used and the value set on this
     * ProductVariant is ignored. The Channel is the one of the request, or of the Order when stock
     * is allocated or sold.
     *
     * @since 4.0.0 - The threshold is taken from the Channel, not from the GlobalSettings
     */
    @Column({ default: true })
    useGlobalOutOfStockThreshold: boolean;

    @Column({ type: 'varchar', default: GlobalFlag.INHERIT })
    trackInventory: GlobalFlag;

    @OneToMany(type => StockLevel, stockLevel => stockLevel.productVariant)
    stockLevels: StockLevel[];

    @OneToMany(type => StockMovement, stockMovement => stockMovement.productVariant)
    stockMovements: StockMovement[];

    @ManyToMany(type => ProductOption, productOption => productOption.productVariants)
    @JoinTable()
    options: ProductOption[];

    @ManyToMany(type => FacetValue, facetValue => facetValue.productVariants)
    @JoinTable()
    facetValues: FacetValue[];

    @Column(type => CustomProductVariantFields)
    customFields: CustomProductVariantFields;

    /**
     * @description
     * Returns the values of the ProductVariant's channel-scoped custom fields in a Channel, or `undefined` if
     * it is not assigned to that Channel. A ProductVariant loaded with a RequestContext already has the
     * values of its Channel on `customFields`: see {@link ChannelAssignmentService.getChannelCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getChannelCustomFields(
        ctx: RequestContext,
        options?: ChannelCustomFieldsOptions<CustomProductVariantFields>,
    ): Promise<Partial<CustomProductVariantFields> | undefined> {
        return readChannelCustomFields(ctx, ProductVariant, this, options);
    }

    // Declared explicitly: TypeORM 1.1.1+ defaults an undeclared inverse junction FK rule to CASCADE (#5594).
    @ManyToMany(type => Collection, collection => collection.productVariants, {
        onDelete: 'NO ACTION',
        onUpdate: 'NO ACTION',
    })
    collections: Collection[];

    @ManyToMany(type => Channel, channel => channel.productVariants)
    // The junction table is owned by the channel assignment entity, which manages its schema.
    @JoinTable({ synchronize: false })
    channels: Channel[];

    @OneToMany(type => OrderLine, orderLine => orderLine.productVariant)
    lines: OrderLine[];
}
