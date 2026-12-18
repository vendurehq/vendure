import { ID } from '@vendure/common/lib/shared-types';

import { MarketTaxSetting, MarketTaxSettings } from '../../../event-bus/events/market-tax-settings-event';

/**
 * The tax settings of the Market, to compare before and after a change.
 *
 * @internal
 */
export function marketTaxSettingsOf(market: {
    taxCountryCode?: string | null;
    pricesIncludeTax: boolean;
    defaultTaxZoneId?: ID | null;
    defaultTaxZone?: { id: ID } | null;
}): MarketTaxSettings {
    return {
        taxCountryCode: market.taxCountryCode ?? null,
        pricesIncludeTax: Boolean(market.pricesIncludeTax),
        defaultTaxZoneId: market.defaultTaxZone?.id ?? market.defaultTaxZoneId ?? null,
    };
}

/**
 * The settings which differ between two snapshots of {@link marketTaxSettingsOf}.
 *
 * @internal
 */
export function changedMarketTaxSettings(
    before: MarketTaxSettings,
    after: MarketTaxSettings,
): MarketTaxSetting[] {
    const changed: MarketTaxSetting[] = [];
    if (before.taxCountryCode !== after.taxCountryCode) {
        changed.push('taxCountryCode');
    }
    if (before.pricesIncludeTax !== after.pricesIncludeTax) {
        changed.push('pricesIncludeTax');
    }
    if (String(before.defaultTaxZoneId ?? '') !== String(after.defaultTaxZoneId ?? '')) {
        changed.push('defaultTaxZone');
    }
    return changed;
}
