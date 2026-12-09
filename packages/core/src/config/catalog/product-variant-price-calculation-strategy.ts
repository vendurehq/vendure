import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { PriceCalculationResult } from '../../common/types/common-types';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { TaxCategory } from '../../entity/tax-category/tax-category.entity';
import { TaxRate } from '../../entity/tax-rate/tax-rate.entity';
import { Zone } from '../../entity/zone/zone.entity';

/**
 * @description
 * Defines how ProductVariant are calculated based on the input price, tax zone and current request context.
 *
 * :::info
 *
 * This is configured via the `catalogOptions.productVariantPriceCalculationStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory  products & stock
 * @docsPage ProductVariantPriceCalculationStrategy
 */
export interface ProductVariantPriceCalculationStrategy extends InjectableStrategy {
    calculate(args: ProductVariantPriceCalculationArgs): Promise<PriceCalculationResult>;
}

/**
 * @description
 * The arguments passed the `calculate` method of the configured {@link ProductVariantPriceCalculationStrategy}.
 *
 * The `productVariant` argument was added in v2.1.0.
 *
 * @docsCategory products & stock
 * @docsPage ProductVariantPriceCalculationStrategy
 */
export interface ProductVariantPriceCalculationArgs {
    /**
     * @description
     * The price to calculate from: the catalog price that the {@link PriceList}s resolve to, or the
     * buyer price of the {@link DefaultProductVariantBuyerPriceStrategy}.
     */
    inputPrice: number;
    /**
     * @description
     * Whether `inputPrice` includes tax: the `pricesIncludeTax` of the PriceList it comes from. When
     * it is not passed, or the list has no setting, the setting of the active Channel applies.
     *
     * @since 4.0.0
     */
    inputPriceIncludesTax?: boolean;
    /**
     * @description
     * The PriceList that `inputPrice` comes from. Replaces the `productVariantPrice` argument.
     *
     * @since 4.0.0
     */
    priceList?: { id: ID; code: string };
    productVariant: ProductVariant;
    taxCategory: TaxCategory;
    activeTaxZone: Zone;
    ctx: RequestContext;
    /**
     * @description
     * The TaxRate which applies to the variant: the result of `TaxRateService.getApplicableTaxRate()`
     * for the active tax Zone and, when the variant is priced for an Order with a shipping address,
     * the country of that address. It can be a country rate. When it is not passed,
     * {@link DefaultProductVariantPriceCalculationStrategy} compares the active Zone with the default
     * tax Zone instead.
     *
     * @since 4.0.0
     */
    taxRate?: TaxRate;
}
