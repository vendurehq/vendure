import { RequestContext } from '../../../api/common/request-context';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';

import { finding } from './store-readiness-types';

/** Each Market of the Store has a default tax Zone and a default shipping Zone. */
export class DefaultZonesCheck implements StoreReadinessCheck {
    readonly name = 'default-zones';

    check(ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!input.store) {
            return Promise.resolve([]);
        }
        const { store, markets } = input;
        const findings: StoreReadinessFinding[] = [];
        for (const market of markets) {
            const common = {
                severity: StoreReadinessSeverity.ERROR,
                variables: { store: store.code, market: market.code },
                storeId: store.id,
                entityType: 'Market',
                entityId: market.id,
            };
            if (market.defaultTaxZoneId == null) {
                findings.push(
                    finding(ctx, {
                        ...common,
                        code: 'store.market.no-default-tax-zone',
                        messageKey: 'market-no-default-tax-zone',
                    }),
                );
            }
            if (market.defaultShippingZoneId == null) {
                findings.push(
                    finding(ctx, {
                        ...common,
                        code: 'store.market.no-default-shipping-zone',
                        messageKey: 'market-no-default-shipping-zone',
                    }),
                );
            }
        }
        return Promise.resolve(findings);
    }
}
