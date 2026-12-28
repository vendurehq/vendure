import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common/injector';
import { ConfigService } from '../../../config/config.service';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';
import { PaymentMethodService } from '../../services/payment-method.service';

import { finding, fix } from './store-readiness-types';

/** The Store has an enabled payment method. */
export class PaymentMethodsCheck implements StoreReadinessCheck {
    readonly name = 'payment-methods';
    private paymentMethodService: PaymentMethodService;
    private configService: ConfigService;

    init(injector: Injector) {
        this.paymentMethodService = injector.get(PaymentMethodService);
        this.configService = injector.get(ConfigService);
    }

    async check(ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!input.store) {
            return [];
        }
        const { store, defaultMarket } = input;
        const active = await this.paymentMethodService.getEnabledStorePaymentMethods(ctx);
        if (active.length > 0) {
            return [];
        }
        const handlerCode = this.configService.paymentOptions.paymentMethodHandlers[0]?.code;
        return [
            finding(ctx, {
                code: 'store.no-payment-method',
                severity: StoreReadinessSeverity.ERROR,
                messageKey: handlerCode ? 'no-payment-method' : 'no-payment-method-or-handler',
                variables: { store: store.code },
                storeId: store.id,
                fixes: handlerCode
                    ? [
                          fix(ctx, 'payment-method.list-handlers', {}, 'fix-list-payment-handlers'),
                          fix(
                              ctx,
                              'payment-method.create',
                              {
                                  code: `${store.code}-payment`,
                                  handler: { code: handlerCode, args: {} },
                                  translations: [
                                      { languageCode: defaultMarket.defaultLanguageCode, name: 'Payment' },
                                  ],
                              },
                              'fix-create-payment-method',
                          ),
                      ]
                    : [],
            }),
        ];
    }
}
