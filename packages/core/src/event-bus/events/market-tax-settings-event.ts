import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { Market } from '../../entity/market/market.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * A tax setting of a {@link Market} which can change the prices of its variants.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export type MarketTaxSetting = 'taxCountryCode' | 'pricesIncludeTax' | 'defaultTaxZone';

/**
 * @description
 * The tax settings of a {@link Market} before a change.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export interface MarketTaxSettings {
    taxCountryCode: string | null;
    pricesIncludeTax: boolean;
    defaultTaxZoneId: ID | null;
}

/**
 * @description
 * This event is fired when a tax setting of a {@link Market} changes: its `taxCountryCode`,
 * `pricesIncludeTax` or default tax Zone. The tax country chooses the rate that tax-inclusive prices
 * include, and the tax rate of prices with no shipping country, and the default tax Zone the rate
 * of prices with no shipping address, so the prices of the Market's variants can change. Search
 * plugins subscribe to it to reindex the Market's Store.
 *
 * Unlike {@link MarketEvent}, it is only fired when a value actually changes. `market` holds the
 * new values, `changed` names the settings which changed, and `previous` holds the old values.
 *
 * It replaces the `ChannelTaxCountryEvent` of earlier v4 pre-releases: the tax settings belong to
 * the Market.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class MarketTaxSettingsEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public market: Market,
        public changed: MarketTaxSetting[],
        public previous: MarketTaxSettings,
    ) {
        super();
    }
}
