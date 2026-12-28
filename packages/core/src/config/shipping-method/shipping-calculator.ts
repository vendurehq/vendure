import { ConfigArg } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../api/common/request-context';
import {
    ConfigArgs,
    ConfigArgValues,
    ConfigurableOperationDef,
    ConfigurableOperationDefOptions,
} from '../../common/configurable-operation';
import { Order, ShippingMethod } from '../../entity';
import { TaxOrigin } from '../tax/tax-zone-strategy';

export interface ShippingCalculatorConfig<T extends ConfigArgs> extends ConfigurableOperationDefOptions<T> {
    calculate: CalculateShippingFn<T>;
}

/**
 * @description
 * The ShippingCalculator is used by a {@link ShippingMethod} to calculate the price of shipping on a given {@link Order}.
 *
 * @example
 * ```ts
 * const flatRateCalculator = new ShippingCalculator({
 *   code: 'flat-rate-calculator',
 *   description: [{ languageCode: LanguageCode.en, value: 'Default Flat-Rate Shipping Calculator' }],
 *   args: {
 *     rate: {
 *       type: 'int',
 *       ui: { component: 'currency-form-input' },
 *     },
 *     taxRate: {
         type: 'int',
         ui: { component: 'number-form-input', suffix: '%' },
       },
 *   },
 *   calculate: (ctx, order, args) => {
 *     return {
 *       price: args.rate,
 *       taxRate: args.taxRate,
 *       priceIncludesTax: ctx.requireMarket().pricesIncludeTax,
 *     };
 *   },
 * });
 * ```
 *
 * ## Several options per ShippingMethod
 *
 * A calculator may instead return an array of results, one for each ShippingOption it offers. This suits
 * carrier APIs which return several services with a price for each. Give every result a `code` which is
 * unique within the array, so the chosen option can be identified when the Order is recalculated, and a
 * `name` to show to the customer.
 *
 * The customer chooses an option with `setOrderShippingMethod(shippingMethods: [{ shippingMethodId, shippingOptionCode }])`.
 * Without a code, the cheapest option is used. The chosen code is stored as `ShippingLine.shippingOptionCode`.
 * Each time the Order is recalculated the calculator runs again and the result with the stored code is used.
 * If that code is no longer returned, or the calculator returns nothing, the ShippingLine falls back to the
 * cheapest option of any eligible ShippingMethod, as it does when a ShippingMethod becomes ineligible. The
 * transition to `ArrangingPayment` is refused if the chosen option is no longer offered.
 *
 * A calculator which calls a carrier API should therefore return the last rates it got for the Order
 * when the carrier cannot be reached, rather than nothing: an empty result replaces the customer's
 * choice, and throwing fails the whole recalculation of the Order.
 *
 * @example
 * ```ts
 * const carrierCalculator = new ShippingCalculator({
 *   code: 'carrier-rates',
 *   description: [{ languageCode: LanguageCode.en, value: 'Live carrier rates' }],
 *   args: {},
 *   calculate: async (ctx, order) => {
 *     const rates = await carrierApi.getRates(order);
 *     return rates.map(rate => ({
 *       code: rate.serviceCode,
 *       name: rate.serviceName,
 *       price: rate.amount,
 *       priceIncludesTax: false,
 *       taxRate: 20,
 *     }));
 *   },
 * });
 * ```
 *
 * ## Shipping of a Seller
 *
 * A {@link ShippingMethod} owned by a {@link Seller} ships that Seller's lines. Its calculator gets
 * the Seller's {@link TaxOrigin} as the fifth argument: the origin from which the
 * {@link TaxZoneStrategy} taxes the Seller's order lines. For a ShippingMethod of a Store it is
 * `undefined`. The built-in calculator returns its configured `taxRate`, or with `taxByDestination`
 * the rate of the default tax category in the zone and country the Seller's lines are taxed in. A custom
 * calculator that taxes a Seller's shipping from the origin looks up the rate of the origin's
 * country. The example below takes that rate in the Market's default tax Zone, so it matches the
 * rate of the Seller's lines when the {@link TaxZoneStrategy} taxes them in that Zone and only
 * chooses the country from the origin, as the strategy in the tax guide does. With a strategy
 * that returns another Zone for a Seller, look the rate up in that Zone instead:
 *
 * @example
 * ```ts
 * let taxRateService: TaxRateService;
 *
 * const originRateCalculator = new ShippingCalculator({
 *   code: 'origin-rate-calculator',
 *   description: [{ languageCode: LanguageCode.en, value: 'Flat rate, taxed from the Seller origin' }],
 *   args: {
 *     rate: { type: 'int', ui: { component: 'currency-form-input' } },
 *     taxRate: { type: 'int', ui: { component: 'number-form-input', suffix: '%' } },
 *     taxCategoryId: { type: 'ID' },
 *   },
 *   init: injector => {
 *     taxRateService = injector.get(TaxRateService);
 *   },
 *   calculate: async (ctx, order, args, method, origin) => {
 *     const market = ctx.requireMarket();
 *     // The rate of the Seller's country, else the configured rate
 *     const originRate =
 *       origin?.countryCode && market.defaultTaxZoneId != null
 *         ? await taxRateService.findApplicableTaxRate(
 *             ctx,
 *             { countryCode: origin.countryCode, zone: market.defaultTaxZoneId },
 *             args.taxCategoryId,
 *           )
 *         : undefined;
 *     return {
 *       price: args.rate,
 *       priceIncludesTax: market.pricesIncludeTax,
 *       taxRate: originRate?.value ?? args.taxRate,
 *     };
 *   },
 * });
 * ```
 *
 * @docsCategory shipping
 * @docsPage ShippingCalculator
 */
export class ShippingCalculator<T extends ConfigArgs = ConfigArgs> extends ConfigurableOperationDef<T> {
    private readonly calculateFn: CalculateShippingFn<T>;

    constructor(config: ShippingCalculatorConfig<T>) {
        super(config);
        this.calculateFn = config.calculate;
    }

    /**
     * @description
     * Calculates the price of shipping for the given Order.
     *
     * @internal
     */
    calculate(
        ctx: RequestContext,
        order: Order,
        args: ConfigArg[],
        method: ShippingMethod,
        origin?: TaxOrigin,
    ): CalculateShippingFnResult {
        return this.calculateFn(ctx, order, this.argsArrayToHash(args), method, origin);
    }
}

/**
 * @description
 * The return value of the {@link CalculateShippingFn}.
 *
 * @docsCategory shipping
 * @docsPage ShippingCalculator
 */
export interface ShippingCalculationResult {
    /**
     * @description
     * The shipping price without any taxes.
     */
    price: number;
    /**
     * @description
     * Whether or not the given price already includes taxes.
     */
    priceIncludesTax: boolean;
    /**
     * @description
     * The tax rate applied to the shipping price.
     */
    taxRate: number;
    /**
     * @description
     * Arbitrary metadata may be returned from the calculation function. This can be used
     * e.g. to return data on estimated delivery times or any other data which may be
     * needed in the storefront application when listing eligible shipping methods.
     */
    metadata?: Record<string, any>;
    /**
     * @description
     * Identifies this ShippingOption within its ShippingMethod, e.g. a carrier service code such as
     * `'ups_ground'`. Required, and unique within the array, when the calculator returns more than one
     * result: otherwise an error is logged and the ShippingMethod is unavailable for the Order. Stored on
     * the ShippingLine as `shippingOptionCode` when the option is chosen.
     *
     * Each recalculation of the Order looks the chosen option up by this code, so it must stay the same
     * from one call to the next. Use the carrier's service-level code (Shippo's `servicelevel.token`,
     * for example), not an id the carrier generates for each rate request (Shippo's rate `object_id`),
     * which would never match and make every recalculation fall back to the cheapest option.
     *
     * @since 4.0.0
     */
    code?: string;
    /**
     * @description
     * The name of this ShippingOption to show to the customer, e.g. `'UPS Ground'`. Stored on the
     * ShippingLine as `shippingOptionName` when the option is chosen.
     *
     * @since 4.0.0
     */
    name?: string;
}

type ShippingCalculationResults = ShippingCalculationResult | ShippingCalculationResult[] | undefined;

export type CalculateShippingFnResult = ShippingCalculationResults | Promise<ShippingCalculationResults>;

/**
 * @description
 * A function which implements the specific shipping calculation logic. It takes an {@link Order} and
 * an arguments object and should return the shipping price as an integer in cents.
 *
 * Should return a {@link ShippingCalculationResult} object, or an array of them if the ShippingMethod
 * offers several options. Returning `undefined` or an empty array means the ShippingMethod is not
 * available for the Order.
 *
 * `origin` is the {@link TaxOrigin} of the {@link Seller} that owns the ShippingMethod, and
 * `undefined` for a ShippingMethod of a Store. See "Shipping of a Seller" above.
 *
 * @docsCategory shipping
 * @docsPage ShippingCalculator
 */
export type CalculateShippingFn<T extends ConfigArgs> = (
    ctx: RequestContext,
    order: Order,
    args: ConfigArgValues<T>,
    method: ShippingMethod,
    origin?: TaxOrigin,
) => CalculateShippingFnResult;
