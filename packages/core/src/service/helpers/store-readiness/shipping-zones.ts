import { RequestContext } from '../../../api/common/request-context';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';

import { countryMembers, finding, fix } from './store-readiness-types';

/**
 * A Zone with no enabled country is reported as a warning, because it covers no address. The
 * global Zones are reported with the shared setup, and the Zones a Store owns with the Store.
 */
export class ShippingZonesCheck implements StoreReadinessCheck {
    readonly name = 'shipping-zones';

    check(ctx: RequestContext, { store, zones }: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        const findings = zones
            .filter(zone => (store ? zone.ownerStoreId != null : zone.ownerStoreId == null))
            .filter(zone => !countryMembers(zone).some(member => member.enabled))
            .map(zone => {
                const codes = countryMembers(zone).map(member => member.code);
                return finding(ctx, {
                    code: 'store.zone.no-enabled-country',
                    severity: StoreReadinessSeverity.WARNING,
                    messageKey: 'zone-no-enabled-country',
                    variables: { zone: zone.name },
                    storeId: store?.id,
                    entityType: 'Zone',
                    entityId: zone.id,
                    fixes: [
                        codes.length
                            ? fix(ctx, 'country.enable', { codes }, 'fix-enable-zone-countries', {
                                  zone: zone.name,
                              })
                            : fix(ctx, 'zone.update-members', { id: zone.id }, 'fix-add-zone-countries', {
                                  zone: zone.name,
                              }),
                    ],
                });
            });
        return Promise.resolve(findings);
    }
}
