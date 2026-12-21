import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common/injector';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { OrderTestingService } from '../../services/order-testing.service';
import { ShippingMethodService } from '../../services/shipping-method.service';

import { finding, fix, sampleCountryCode } from './store-readiness-types';
import { findSampleVariant } from './variant-queries';

/**
 * The Store has a shipping method, and for each Zone it ships to, one sample order to one country of
 * the Zone has at least one eligible method. The sample orders are built in memory by
 * {@link OrderTestingService} and never saved.
 */
export class ShippingCheck implements StoreReadinessCheck {
    readonly name = 'shipping';
    private connection: TransactionalConnection;
    private shippingMethodService: ShippingMethodService;
    private orderTestingService: OrderTestingService;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.shippingMethodService = injector.get(ShippingMethodService);
        this.orderTestingService = injector.get(OrderTestingService);
    }

    async check(ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!input.store) {
            return [];
        }
        const { store, defaultMarket, shippingZones } = input;
        const { totalItems } = await this.shippingMethodService.findAll(ctx, { take: 1 });
        const variant = await findSampleVariant(ctx, this.connection, store.id, defaultMarket.currencyCode);
        // Both gaps are reported together, so fixing one does not reveal the other.
        const gaps: StoreReadinessFinding[] = [];
        if (totalItems === 0) {
            gaps.push(
                finding(ctx, {
                    code: 'store.no-shipping-method',
                    severity: StoreReadinessSeverity.ERROR,
                    messageKey: 'no-shipping-method',
                    variables: { store: store.code },
                    storeId: store.id,
                    fixes: [fix(ctx, 'shipping-method.list-options', {}, 'fix-list-shipping-options')],
                }),
            );
        }
        if (!variant) {
            gaps.push(
                finding(ctx, {
                    code: 'store.no-sellable-variant',
                    severity: StoreReadinessSeverity.ERROR,
                    messageKey: 'no-sellable-variant',
                    variables: { store: store.code, currencyCode: defaultMarket.currencyCode },
                    storeId: store.id,
                }),
            );
        }
        if (gaps.length || !variant) {
            return gaps;
        }
        const findings: StoreReadinessFinding[] = [];
        for (const zone of shippingZones) {
            const countryCode = sampleCountryCode(zone);
            if (!countryCode) {
                continue;
            }
            const quotes = await this.orderTestingService.testEligibleShippingMethods(
                await input.newContext(),
                {
                    shippingAddress: { countryCode, streetLine1: 'Store check', city: 'Store check' },
                    lines: [{ productVariantId: variant.id, quantity: 1 }],
                },
            );
            if (quotes.length === 0) {
                findings.push(
                    finding(ctx, {
                        code: 'store.shipping.no-eligible-method',
                        severity: StoreReadinessSeverity.ERROR,
                        messageKey: 'no-eligible-shipping-method',
                        variables: { store: store.code, zone: zone.name, countryCode },
                        storeId: store.id,
                        entityType: 'Zone',
                        entityId: zone.id,
                        countryCode,
                        fixes: [fix(ctx, 'shipping-method.list', {}, 'fix-list-shipping-methods')],
                    }),
                );
            }
        }
        return findings;
    }
}
