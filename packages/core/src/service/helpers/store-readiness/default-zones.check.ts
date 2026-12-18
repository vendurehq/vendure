import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';

import { Market } from '../../../entity/market/market.entity';
import { Store } from '../../../entity/store/store.entity';

import {
    StoreReadinessFinding,
    StoreReadinessInput,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';

interface DefaultZoneDetails {
    store: Store;
    market: Market;
}

export const noMarketDefaultTaxZone = defineError<DefaultZoneDetails>({
    code: 'store.market.no-default-tax-zone',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ store, market }) =>
        `Market "${market.code}" of store "${store.code}" has no default tax zone, so tax cannot be ` +
        `calculated before an order has an address. Set its "defaultTaxZoneId" with the updateMarket mutation.`,
});

export const noMarketDefaultShippingZone = defineError<DefaultZoneDetails>({
    code: 'store.market.no-default-shipping-zone',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ store, market }) =>
        `Market "${market.code}" of store "${store.code}" has no default shipping zone. Set its ` +
        `"defaultShippingZoneId" with the updateMarket mutation.`,
});

/** Each Market of the Store has a default tax Zone and a default shipping Zone. */
export function checkDefaultZones({ store, markets }: StoreReadinessInput): StoreReadinessFinding[] {
    const findings: StoreReadinessFinding[] = [];
    // The Dashboard routes on API IDs, which an EntityIdStrategy may encode, so the link is to the list.
    const target = { storeId: store.id, dashboardUrl: '/markets' };
    for (const market of markets) {
        if (market.defaultTaxZoneId == null) {
            findings.push(
                toFinding(noMarketDefaultTaxZone, StoreReadinessSeverity.ERROR, { store, market }, target),
            );
        }
        if (market.defaultShippingZoneId == null) {
            findings.push(
                toFinding(
                    noMarketDefaultShippingZone,
                    StoreReadinessSeverity.ERROR,
                    { store, market },
                    target,
                ),
            );
        }
    }
    return findings;
}
