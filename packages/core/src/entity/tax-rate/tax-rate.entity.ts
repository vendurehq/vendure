import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { TaxRateLine } from '../../common/order-pricing/order-price-snapshot-types';
import { grossPriceOf, netPriceOf, taxComponentOf, taxPayableOn } from '../../common/tax-utils';
import { Owned } from '../../common/types/common-types';
import { idsAreEqual } from '../../common/utils';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomTaxRateFields } from '../custom-entity-fields';
import { CustomerGroup } from '../customer-group/customer-group.entity';
import { EntityId } from '../entity-id.decorator';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { Region } from '../region/region.entity';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';
import { TaxCategory } from '../tax-category/tax-category.entity';
import { DecimalTransformer } from '../value-transformers';
import { Zone } from '../zone/zone.entity';

/**
 * @description
 * A TaxRate defines the rate of tax to apply to a {@link ProductVariant} based on three factors:
 *
 * 1. the ProductVariant's {@link TaxCategory}
 * 2. the target of the rate: either a country {@link Region}, or a {@link Zone} ("applicable" being defined
 *    by the configured {@link TaxZoneStrategy}). Exactly one of the two is set. A country rate
 *    takes precedence over a zone rate for the country of the order's shipping address.
 * 3. the {@link CustomerGroup} of the current Customer
 *
 * A TaxRate is owned globally, and then applies in every Store, or by a Store, and then applies
 * only there. A Seller does not own TaxRates. Its Zone must be global or owned by the same Store.
 * When a Store's own rate and a global rate target the same country or Zone for a TaxCategory, the
 * Store's rate applies. A country rate still takes precedence over any zone rate.
 *
 * @docsCategory entities
 */
@OwnerColumns()
@Entity()
export class TaxRate extends VendureEntity implements HasCustomFields, Owned {
    constructor(input?: DeepPartial<TaxRate>) {
        super(input);
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    @Column() name: string;

    @Column() enabled: boolean;

    @Column({ type: 'decimal', precision: 5, scale: 2, transformer: new DecimalTransformer() }) value: number;

    @Index()
    @ManyToOne(type => TaxCategory, taxCategory => taxCategory.taxRates)
    category: TaxCategory;

    @EntityId({ nullable: true })
    categoryId: ID;

    @Index()
    @ManyToOne(type => Zone, zone => zone.taxRates, { nullable: true })
    zone?: Zone | null;

    @EntityId({ nullable: true })
    zoneId?: ID | null;

    /**
     * @description
     * The country Region this rate applies to. Mutually exclusive with `zone`.
     */
    @Index()
    @ManyToOne(type => Region, { nullable: true })
    region?: Region | null;

    @EntityId({ nullable: true })
    regionId?: ID | null;

    @Index()
    @ManyToOne(type => CustomerGroup, customerGroup => customerGroup.taxRates, { nullable: true })
    customerGroup?: CustomerGroup;

    @Column(type => CustomTaxRateFields)
    customFields: CustomTaxRateFields;

    /**
     * Returns the tax component of a given gross price.
     */
    taxComponentOf(grossPrice: number): number {
        return taxComponentOf(grossPrice, this.value);
    }

    /**
     * Given a gross (tax-inclusive) price, returns the net price.
     */
    netPriceOf(grossPrice: number): number {
        return netPriceOf(grossPrice, this.value);
    }

    /**
     * Returns the tax applicable to the given net price.
     */
    taxPayableOn(netPrice: number): number {
        return taxPayableOn(netPrice, this.value);
    }

    /**
     * Given a net price, return the gross price (net + tax)
     */
    grossPriceOf(netPrice: number): number {
        return grossPriceOf(netPrice, this.value);
    }

    /**
     * Returns the rate as a tax line, without an amount. The amount is set when the Order is priced.
     */
    apply(): TaxRateLine {
        return {
            description: this.name,
            taxRate: this.value,
        };
    }

    test(zone: Zone | ID, taxCategory: TaxCategory | ID): boolean {
        const taxCategoryId = this.isId(taxCategory) ? taxCategory : taxCategory.id;
        const zoneId = this.isId(zone) ? zone : zone.id;
        return (
            this.zoneId != null &&
            idsAreEqual(taxCategoryId, this.categoryId) &&
            idsAreEqual(zoneId, this.zoneId)
        );
    }

    /**
     * Returns true if this rate targets the country with the given code, and the tax category matches.
     */
    testRegion(countryCode: string, taxCategory: TaxCategory | ID): boolean {
        const taxCategoryId = this.isId(taxCategory) ? taxCategory : taxCategory.id;
        return (
            this.region != null &&
            this.region.type === 'country' &&
            this.region.code === countryCode &&
            idsAreEqual(taxCategoryId, this.categoryId)
        );
    }

    private isId<T>(entityOrId: T | ID): entityOrId is ID {
        return typeof entityOrId === 'string' || typeof entityOrId === 'number';
    }
}
