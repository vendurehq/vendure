/**
 * The variants that `PricingTestPlugin` prices in a special way. A plain module, so the specs can
 * import it without loading the plugin, which needs SWC for its decorators.
 */
export const PRICING_TEST_SKUS = {
    /** "Tripod": its lines get a 5.00 deposit charge. */
    charge: 'B00XI87KV8',
    /** "Bonsai Tree": an order with it is priced as an estimate. */
    estimate: 'B01MXFLUSV',
    /** "Orchid": the strategy prices an order with it as an estimate, placed or not. */
    priceOnRequest: 'ROR00221',
};
