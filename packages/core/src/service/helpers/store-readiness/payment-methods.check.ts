import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';

import { ConfigService } from '../../../config/config.service';
import { Market } from '../../../entity/market/market.entity';
import { Store } from '../../../entity/store/store.entity';
import { PaymentMethodService } from '../../services/payment-method.service';

import {
    adminToolPath,
    inStore,
    StoreReadinessFinding,
    StoreReadinessInput,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';

export const noEnabledPaymentMethod = defineError<{ store: Store; market?: Market; handlerCode?: string }>({
    code: 'store.no-payment-method',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ store, handlerCode }) =>
        `Store "${store.code}" has no enabled payment method, so no order can be paid.` +
        (handlerCode ? '' : ' The config registers no payment handler either.'),
    fix: ({ store, market, handlerCode }) =>
        handlerCode
            ? [
                  {
                      path: adminToolPath('list_payment_options'),
                      input: {},
                      description: 'See the payment handlers and the arguments each one takes.',
                  },
                  {
                      path: adminToolPath('create_payment_method'),
                      input: {
                          input: {
                              code: `${store.code}-payment`,
                              handler: { code: handlerCode, args: {} },
                              translations: [
                                  {
                                      languageCode: market?.defaultLanguageCode ?? store.defaultLanguageCode,
                                      name: 'Payment',
                                  },
                              ],
                          },
                      },
                      description: "Create a payment method. Fill in the handler's arguments.",
                  },
              ]
            : [],
});

/** The Store has an enabled payment method. */
export async function checkPaymentMethods(
    input: StoreReadinessInput,
    paymentMethodService: PaymentMethodService,
    configService: ConfigService,
): Promise<StoreReadinessFinding[]> {
    const { ctx, store, defaultMarket } = input;
    const active = await paymentMethodService.getEnabledStorePaymentMethods(ctx);
    if (active.length > 0) {
        return [];
    }
    const handlerCode = configService.paymentOptions.paymentMethodHandlers[0]?.code;
    const finding = toFinding(
        noEnabledPaymentMethod,
        StoreReadinessSeverity.ERROR,
        { store, market: defaultMarket, handlerCode },
        { storeId: store.id, dashboardUrl: '/payment-methods' },
    );
    return [{ ...finding, fixes: inStore(input, finding.fixes) }];
}
