import { PriceListEntryType } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomPriceListEntryFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { Money } from '../money.decorator';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { NullableDecimalTransformer } from '../value-transformers';

import { PriceList } from './price-list.entity';

/**
 * @description
 * The price of a {@link ProductVariant} in a {@link PriceList}, from a minimum quantity on. An
 * entry is unique per (list, variant, `minQuantity`). For a quantity, a list applies the entry with
 * the highest `minQuantity` at or below it. An entry only at a higher `minQuantity` counts as no
 * entry, so the list's `percentageAdjustment` applies instead, if it has one.
 *
 * It is named an entry rather than a price, because a `PERCENTAGE_DISCOUNT` entry is not a price.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
@Index(['priceListId', 'productVariantId', 'minQuantity'], { unique: true })
@Index(['productVariantId', 'priceListId'])
export class PriceListEntry extends VendureEntity implements HasCustomFields {
    constructor(input?: DeepPartial<PriceListEntry>) {
        super(input);
    }

    @ManyToOne(type => PriceList, list => list.entries, { onDelete: 'CASCADE' })
    priceList: PriceList;

    @EntityId()
    priceListId: ID;

    @ManyToOne(type => ProductVariant, { onDelete: 'CASCADE' })
    productVariant: ProductVariant;

    @EntityId()
    productVariantId: ID;

    /**
     * @description
     * `FIXED_PRICE`: the entry's `price` is the variant's price. `PERCENTAGE_DISCOUNT`: the
     * entry's `percentage` is taken off the variant's base price.
     */
    @Column('varchar', { length: 32 })
    type: PriceListEntryType;

    /**
     * @description
     * The price of a `FIXED_PRICE` entry, in the list's currency and with tax as the list's
     * `pricesIncludeTax` says. `null` for a `PERCENTAGE_DISCOUNT` entry.
     */
    @Money({ nullable: true })
    price: number | null;

    /**
     * @description
     * The discount of a `PERCENTAGE_DISCOUNT` entry, more than 0 and at most 100: `20` is 20% off
     * the base price. The result is rounded half up to an integer amount. `null` for a
     * `FIXED_PRICE` entry.
     */
    @Column({
        type: 'decimal',
        precision: 8,
        scale: 4,
        nullable: true,
        transformer: new NullableDecimalTransformer(),
    })
    percentage: number | null;

    /**
     * @description
     * The entry applies from this quantity on.
     *
     * @default 1
     */
    @Column({ default: 1 })
    minQuantity: number;

    @Column(type => CustomPriceListEntryFields)
    customFields: CustomPriceListEntryFields;
}
