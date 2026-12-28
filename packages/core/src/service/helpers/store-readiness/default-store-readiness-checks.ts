import { StoreReadinessCheck } from '../../../config/store-readiness/store-readiness-check';

import { DefaultZonesCheck } from './default-zones.check';
import { MarketTaxCountryCheck } from './market-tax-country.check';
import { PaymentMethodsCheck } from './payment-methods.check';
import { PricesCheck } from './prices.check';
import { SearchIndexCheck } from './search-index.check';
import { SellerCouponCodesCheck } from './seller-coupon-codes.check';
import { ShippingZonesCheck } from './shipping-zones';
import { ShippingCheck } from './shipping.check';
import {
    MarketStockLocationsCheck,
    SalesChannelStockLocationsCheck,
    StockLocationsCheck,
} from './stock-locations.check';
import { SuperadminCredentialsCheck } from './superadmin-credentials.check';
import { TaxInclusiveRatesCheck } from './tax-inclusive-rates.check';
import { TaxRateOverlapsCheck } from './tax-rate-overlaps.check';
import { TaxRatesCheck } from './tax-rates.check';

/**
 * The core checks of the store readiness report, the default of
 * `systemOptions.storeReadinessChecks`. The Zone and tax rate checks come first, so their findings
 * lead the report.
 */
export function defaultStoreReadinessChecks(): StoreReadinessCheck[] {
    return [
        new ShippingZonesCheck(),
        new TaxRateOverlapsCheck(),
        new SuperadminCredentialsCheck(),
        new DefaultZonesCheck(),
        new MarketTaxCountryCheck(),
        new PricesCheck(),
        new SellerCouponCodesCheck(),
        new TaxRatesCheck(),
        new TaxInclusiveRatesCheck(),
        new ShippingCheck(),
        new PaymentMethodsCheck(),
        new StockLocationsCheck(),
        new MarketStockLocationsCheck(),
        new SalesChannelStockLocationsCheck(),
        new SearchIndexCheck(),
    ];
}
